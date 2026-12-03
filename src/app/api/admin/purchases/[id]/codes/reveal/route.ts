import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getActiveAdminId } from "@/lib/admin-auth";
import { UUID_RE } from "@/lib/purchase-access";
import { RATE_LIMITS, hitRateLimit } from "@/lib/rate-limit";

const NO_STORE = { "Cache-Control": "no-store, private" };

type RawItem = {
  gift_code: { id: string; code: string } | { id: string; code: string }[] | null;
  product: { amount?: number; category?: { name?: string } | { name?: string }[] | null }
    | { amount?: number; category?: { name?: string } | { name?: string }[] | null }[]
    | null;
};

/**
 * POST /api/admin/purchases/<id>/codes/reveal
 *
 * Returns the gift codes of a purchase in clear (L3-04), for active admins
 * only, at most 30 calls per hour per admin. Every call is written to
 * audit_logs (admin, purchase, date, code ids — never the codes) BEFORE the
 * codes are returned: if the audit fails, nothing is revealed.
 * 200 { codes: [{ id, code, product_name }] }   (id = gift code id)
 * 404 unknown purchase, 429 rate limited.
 */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const adminId = await getActiveAdminId();
  if (!adminId) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE });
  }

  const { id } = await params;
  if (!id || !UUID_RE.test(id)) {
    return NextResponse.json({ error: "Invalid id" }, { status: 400, headers: NO_STORE });
  }

  const rl = await hitRateLimit("admin_reveal:user", adminId, RATE_LIMITS.adminRevealPerAdmin);
  if (rl !== "allowed") {
    return NextResponse.json(
      { error: rl === "limited" ? "Trop d'affichages de codes. Réessayez plus tard." : "Service momentanément indisponible." },
      { status: rl === "limited" ? 429 : 503, headers: NO_STORE },
    );
  }

  const supabase = createAdminClient();
  const { data: purchase, error } = await supabase
    .from("purchases")
    .select(`
      id, status,
      purchase_items (
        gift_code:gift_code_id ( id, code ),
        product:product_id ( amount, category:category_id ( name ) )
      )
    `)
    .eq("id", id)
    .maybeSingle();

  if (error) {
    console.error("codes/reveal lookup error", { code: error.code });
    return NextResponse.json({ error: "Erreur interne" }, { status: 500, headers: NO_STORE });
  }
  if (!purchase) {
    return NextResponse.json({ error: "Commande introuvable" }, { status: 404, headers: NO_STORE });
  }

  const codes = ((purchase.purchase_items ?? []) as unknown as RawItem[]).flatMap((item) => {
    const gc = Array.isArray(item.gift_code) ? item.gift_code[0] : item.gift_code;
    if (!gc?.code) return [];
    const prod = Array.isArray(item.product) ? item.product[0] : item.product;
    const cat = Array.isArray(prod?.category) ? prod?.category[0] : prod?.category;
    return [{
      id: gc.id,
      code: gc.code,
      product_name: cat?.name ? `${cat.name} ${prod?.amount ?? ""} FCFA` : "Produit",
    }];
  });

  // Audit first (without the codes); fail closed.
  const { error: auditError } = await supabase.from("audit_logs").insert({
    actor_id: adminId,
    action: "update",
    table_name: "gift_code_reveal",
    record_id: id,
    new_data: {
      action: "reveal_codes",
      purchase_status: purchase.status,
      codes_count: codes.length,
      gift_code_ids: codes.map((c) => c.id),
    },
  });
  if (auditError) {
    console.error("codes/reveal audit error", { code: auditError.code });
    return NextResponse.json({ error: "Erreur interne" }, { status: 500, headers: NO_STORE });
  }

  return NextResponse.json({ codes }, { headers: NO_STORE });
}
