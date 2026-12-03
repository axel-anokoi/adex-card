import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendPurchaseConfirmationEmail } from "@/app/api/checkout/route";
import { checkGeniusPayTransaction, fetchGeniusPayTransaction } from "@/lib/payments/geniuspay";
import { getActiveAdminId } from "@/lib/admin-auth";
import { UUID_RE } from "@/lib/purchase-access";
import { maskGiftCodesDeep } from "@/lib/gift-code-mask";

interface PurchaseResult {
  purchase_id: string;
  customer_email: string | null;
  customer_name: string;
  total_amount: number;
  codes: Array<{ code: string; product_name: string; unit_price: number }>;
}

// Active admins only (role = admin AND not blocked): a blocked admin must
// not list payments (codes, customer data) nor force a delivery.
async function checkAdmin() {
  return (await getActiveAdminId()) !== null;
}

export async function GET(request: Request) {
  try {
    const isAdmin = await checkAdmin();
    if (!isAdmin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    const publicKey = process.env.GENIUSPAY_PUBLIC_KEY;
    const secretKey = process.env.GENIUSPAY_SECRET_KEY;

    if (!publicKey || !secretKey) {
      return NextResponse.json({ error: "GeniusPay non configuré" }, { status: 503 });
    }

    const { searchParams } = new URL(request.url);
    const page   = searchParams.get("page")   ?? "1";
    const limit  = searchParams.get("limit")  ?? "50";
    const status = searchParams.get("status") ?? "";

    const url = new URL("https://pay.genius.ci/api/v1/merchant/payments");
    url.searchParams.set("page", page);
    url.searchParams.set("limit", limit);
    if (status) url.searchParams.set("status", status);

    const res = await fetch(url.toString(), {
      headers: {
        "X-API-Key":    publicKey,
        "X-API-Secret": secretKey,
        "Content-Type": "application/json",
      },
      next: { revalidate: 30 },
    });

    const data = await res.json();

    if (!res.ok || !data.success) {
      console.error("GeniusPay payments list error", { status: res.status });
      return NextResponse.json(
        { error: data.error?.message || "Erreur GeniusPay" },
        { status: res.status },
      );
    }

    const transactions: Array<{ metadata?: { purchase_id?: string } }> = data.data ?? [];

    // Collect purchase IDs from GeniusPay metadata
    const purchaseIds = transactions
      .map((tx) => tx.metadata?.purchase_id)
      .filter((id): id is string => !!id);

    // Enrich with our Supabase data in a single batch query
    let purchaseMap: Record<string, unknown> = {};
    if (purchaseIds.length > 0) {
      const supabase = createAdminClient();
      const { data: purchases, error } = await supabase
        .from("purchases")
        .select(`
          id, customer_name, customer_email, customer_phone, status,
          total_amount,
          user:users(email, nom, prenoms, telephone),
          purchase_items(
            id, quantity, unit_price, unit_cost, total_price,
            product:products(
              id, amount, sell_price, buy_price,
              category:categories(name, slug, logo_url)
            ),
            gift_code:gift_codes(code)
          )
        `)
        .in("id", purchaseIds);

      if (error) {
        console.error("GeniusPay payments Supabase enrich error", { code: error.code });
      } else if (purchases) {
        purchaseMap = Object.fromEntries(
          purchases.map((p) => {
            const items = (p.purchase_items ?? []) as Array<{ unit_cost?: number | null; quantity: number }>;
            const total_buy_cost = items.reduce((s, i) => s + (i.unit_cost ?? 0) * i.quantity, 0);
            const profit = p.total_amount - total_buy_cost;
            // L3-04: codes masked; full code via POST /api/admin/purchases/[id]/codes/reveal
            return [p.id, maskGiftCodesDeep({ ...p, total_buy_cost, profit })];
          }),
        );
      }
    }

    // Merge Supabase purchase data into each GeniusPay transaction
    const enriched = transactions.map((tx) => {
      const pid = tx.metadata?.purchase_id;
      return pid && purchaseMap[pid]
        ? { ...tx, db_purchase: purchaseMap[pid] }
        : tx;
    });

    return NextResponse.json({ data: enriched, meta: data.meta ?? null });
  } catch (err) {
    console.error("GeniusPay payments route error:", err);
    return NextResponse.json({ error: "Erreur interne" }, { status: 500 });
  }
}

// Admin-triggered remediation for discordant transactions
export async function PATCH(request: Request) {
  try {
    const isAdmin = await checkAdmin();
    if (!isAdmin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    const { action, purchase_id, geniuspay_reference } = await request.json();

    if (typeof purchase_id !== "string" || !UUID_RE.test(purchase_id)) {
      return NextResponse.json({ error: "purchase_id manquant ou invalide" }, { status: 400 });
    }

    const supabase = createAdminClient();

    // Force-deliver codes when GeniusPay confirmed success but webhook was missed
    if (action === "finalize") {
      if (typeof geniuspay_reference !== "string" || !geniuspay_reference) {
        return NextResponse.json({ error: "geniuspay_reference manquant" }, { status: 400 });
      }

      // Even for an admin, codes are only released for a payment GeniusPay
      // confirms as completed and that matches this purchase.
      const { data: purchase } = await supabase
        .from("purchases")
        .select("id, status, total_amount, geniuspay_reference")
        .eq("id", purchase_id)
        .maybeSingle();
      if (!purchase) {
        return NextResponse.json({ error: "Commande introuvable" }, { status: 404 });
      }

      const tx = await fetchGeniusPayTransaction(geniuspay_reference);
      if (!tx || tx.status !== "completed") {
        return NextResponse.json(
          { error: "Paiement non confirmé par GeniusPay" },
          { status: 409 },
        );
      }
      const check = checkGeniusPayTransaction(tx, purchase, geniuspay_reference);
      if (!check.ok) {
        console.warn("Force finalize refused", { purchase_id, reason: check.reason });
        return NextResponse.json(
          { error: `Paiement incohérent avec la commande (${check.reason})` },
          { status: 409 },
        );
      }

      const { data: finalized, error } = await supabase.rpc("finalize_purchase", {
        p_purchase_id:         purchase_id,
        p_geniuspay_reference: geniuspay_reference,
        // L2-04: explicit admin decision — delivers even if an admin had set
        // the order to failed / pending_manual_review (never "refunded").
        p_admin_decision:      true,
      });

      if (error) {
        console.error("Force finalize error:", { code: error.code, purchase_id });
        if (error.message?.includes("purchase_not_pending")) {
          return NextResponse.json({ error: "Commande déjà payée ou remboursée." }, { status: 409 });
        }
        return NextResponse.json({ error: "Erreur lors de la finalisation" }, { status: 500 });
      }

      const result = finalized as PurchaseResult & { status?: string; missing_codes?: number };
      if (result?.status === "pending_manual_review") {
        return NextResponse.json(
          {
            error: `Stock insuffisant : ${result.missing_codes ?? "?"} code(s) manquant(s). Réapprovisionnez le produit puis relancez « Finaliser », ou remboursez le client.`,
            status: "pending_manual_review",
          },
          { status: 409 },
        );
      }
      if (result?.customer_email) {
        // Awaited (F-14): a fire-and-forget promise can be dropped on serverless
        try {
          await sendPurchaseConfirmationEmail(result.customer_email, result);
        } catch {
          console.error("Force finalize email failed", { purchase_id });
        }
      }

      return NextResponse.json({ success: true });
    }

    // Release stuck reservation when GeniusPay failed/expired but purchase is still pending
    if (action === "cancel") {
      const { error } = await supabase.rpc("cancel_purchase", { p_purchase_id: purchase_id });
      if (error) {
        console.error("Force cancel error", { code: error.code, purchase_id });
        return NextResponse.json({ error: "Erreur lors de l'annulation" }, { status: 500 });
      }
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: "Action inconnue" }, { status: 400 });
  } catch (err) {
    console.error("GeniusPay PATCH error:", err);
    return NextResponse.json({ error: "Erreur interne" }, { status: 500 });
  }
}
