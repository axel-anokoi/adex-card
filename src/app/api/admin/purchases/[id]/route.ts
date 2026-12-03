import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getActiveAdminId } from "@/lib/admin-auth";
import { refundPurchaseAsAdmin } from "@/lib/admin-refund";
import { maskGiftCodesDeep } from "@/lib/gift-code-mask";
import { UUID_RE } from "@/lib/purchase-access";

interface RouteContext {
  params: Promise<{ id: string }>;
}

// Active admins only (role = admin and not blocked)
async function checkAdmin() {
  const supabase = await createClient();
  const adminId = await getActiveAdminId();
  return { isAdmin: adminId !== null, adminId, supabase };
}

const VALID_STATUSES = ["paid", "pending", "pending_manual_review", "failed", "refunded"] as const;

export async function GET(_: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const { isAdmin, supabase } = await checkAdmin();
    if (!isAdmin || !supabase) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    if (!UUID_RE.test(id)) {
      return NextResponse.json({ error: "Invalid id" }, { status: 400 });
    }

    const { data, error } = await supabase
      .from("purchases")
      .select(`
        id,
        total_amount,
        total_cost,
        total_profit,
        status,
        payment_method,
        customer_name,
        customer_phone,
        customer_email,
        created_at,
        user:user_id(
          email,
          nom,
          prenoms,
          telephone
        ),
        purchase_items(
          id,
          quantity,
          unit_price,
          unit_cost,
          total_price,
          product:product_id(
            id,
            amount,
            sell_price,
            buy_price,
            category:category_id(
              name,
              slug,
              logo_url
            )
          ),
          gift_code:gift_code_id(
            code
          )
        )
      `)
      .eq("id", id)
      .single();

    if (error) {
      return NextResponse.json({ error: "Commande introuvable" }, { status: 404 });
    }

    // L3-04: codes masked; full codes via POST /api/admin/purchases/[id]/codes/reveal
    return NextResponse.json({ data: maskGiftCodesDeep(data) });
  } catch (error) {
    console.error("Purchase fetch error:", error);
    return NextResponse.json({ error: "Failed to fetch purchase" }, { status: 500 });
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const { isAdmin, adminId, supabase } = await checkAdmin();
    if (!isAdmin || !adminId || !supabase) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    if (!UUID_RE.test(id)) {
      return NextResponse.json({ error: "Invalid id" }, { status: 400 });
    }

    const body = await request.json().catch(() => ({}));
    const { status } = body as { status?: string; reason?: unknown };

    if (!status || !(VALID_STATUSES as readonly string[]).includes(status)) {
      return NextResponse.json({ error: "Statut invalide" }, { status: 400 });
    }

    // S4: a purchase only becomes "paid" through finalize_purchase after a
    // provider-verified payment (webhook, /api/payment/verify, or the
    // GeniusPay remediation in /api/admin/geniuspay-payments). A raw update
    // would leave the codes "reserved" (later released and resold) and is
    // refused in the database as well (trg_guard_purchases_client_writes).
    if (status === "paid" || status === "pending") {
      return NextResponse.json(
        {
          error:
            status === "paid"
              ? "Une commande ne peut pas être marquée payée à la main. Utilisez « Finaliser » dans l'onglet Paiements GeniusPay : le paiement y est vérifié auprès du prestataire."
              : "Une commande ne peut pas être remise en attente.",
        },
        { status: 409 },
      );
    }

    // L3-02: "refunded" goes through the same SQL function as
    // POST /api/admin/purchases/[id]/refund (release of never-delivered
    // codes, incidents closed, audit). Direct updates to "refunded" are
    // refused in the database (trg_guard_purchases_client_writes).
    if (status === "refunded") {
      const reason = (body as { reason?: unknown }).reason;
      if (reason !== undefined && (typeof reason !== "string" || reason.length > 2000)) {
        return NextResponse.json({ error: "Requête invalide" }, { status: 400 });
      }
      const result = await refundPurchaseAsAdmin({ purchaseId: id, adminId, reason: reason ?? null });
      if (!result.ok) {
        return NextResponse.json({ error: result.error }, { status: result.httpStatus });
      }
      return NextResponse.json({ success: true, ...result.body });
    }

    const { error } = await supabase
      .from("purchases")
      .update({ status })
      .eq("id", id);

    if (error) {
      if (error.code === "42501") {
        return NextResponse.json({ error: "Modification non autorisée" }, { status: 403 });
      }
      console.error("Admin purchase update error:", { code: error.code });
      return NextResponse.json({ error: "Erreur lors de la mise à jour" }, { status: 500 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Purchase update error:", error);
    return NextResponse.json({ error: "Failed to update purchase" }, { status: 500 });
  }
}
