import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getActiveAdminId } from "@/lib/admin-auth";
import { UUID_RE } from "@/lib/purchase-access";

const NO_STORE = { "Cache-Control": "no-store, private" };

/**
 * POST /api/admin/refunds/<id>/approve   (no body)
 * pending -> approved. Active admins only.
 * 200 { data: { id, status: "approved", reviewed_at, reviewed_by } }
 * 404 unknown request; 409 not pending, or purchase already refunded.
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

  const supabase = createAdminClient();
  const { data: current, error: readError } = await supabase
    .from("refund_requests")
    .select("id, status, purchase:purchase_id ( status )")
    .eq("id", id)
    .maybeSingle();
  if (readError) {
    console.error("refund approve read error", { code: readError.code });
    return NextResponse.json({ error: "Erreur interne" }, { status: 500, headers: NO_STORE });
  }
  if (!current) {
    return NextResponse.json({ error: "Demande introuvable" }, { status: 404, headers: NO_STORE });
  }
  const purchase = Array.isArray(current.purchase) ? current.purchase[0] : current.purchase;
  if ((purchase as { status?: string } | null)?.status === "refunded") {
    return NextResponse.json({ error: "Commande déjà remboursée" }, { status: 409, headers: NO_STORE });
  }
  if (current.status !== "pending") {
    return NextResponse.json({ error: "Seule une demande en attente peut être approuvée" }, { status: 409, headers: NO_STORE });
  }

  const { data, error } = await supabase
    .from("refund_requests")
    .update({ status: "approved", reviewed_by: adminId, reviewed_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", "pending")
    .select("id, status, reviewed_at, reviewed_by")
    .maybeSingle();
  if (error) {
    console.error("refund approve error", { code: error.code });
    return NextResponse.json({ error: "Erreur interne" }, { status: 500, headers: NO_STORE });
  }
  if (!data) {
    // Changed concurrently
    return NextResponse.json({ error: "Seule une demande en attente peut être approuvée" }, { status: 409, headers: NO_STORE });
  }
  return NextResponse.json({ data }, { headers: NO_STORE });
}
