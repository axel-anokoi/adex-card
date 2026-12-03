import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { getActiveAdminId } from "@/lib/admin-auth";
import { refundPurchaseAsAdmin } from "@/lib/admin-refund";
import { UUID_RE } from "@/lib/purchase-access";

const NO_STORE = { "Cache-Control": "no-store, private" };

const bodySchema = z
  .object({ amount: z.number().positive().optional() })
  .strict();

/**
 * POST /api/admin/refunds/<id>/process   Body (optional): { amount?: number > 0 }
 *
 * approved -> processed, and the purchase -> refunded through the same SQL
 * function as POST /api/admin/purchases/[id]/refund (admin_refund_purchase).
 * Active admins only. The money itself is returned outside the app
 * (GeniusPay / mobile money): this route records the refund.
 * 200 { data: { id, status: "processed", purchase_id, released_codes } }
 * 404 unknown request; 409 request not approved, or purchase already refunded.
 */
export async function POST(
  request: Request,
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

  const raw = await request.text();
  let body: unknown = {};
  if (raw.trim()) {
    try {
      body = JSON.parse(raw);
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
    }
  }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Requête invalide" }, { status: 400, headers: NO_STORE });
  }

  const supabase = createAdminClient();
  const { data: refundRequest, error: readError } = await supabase
    .from("refund_requests")
    .select("id, status, purchase_id, reason")
    .eq("id", id)
    .maybeSingle();
  if (readError) {
    console.error("refund process read error", { code: readError.code });
    return NextResponse.json({ error: "Erreur interne" }, { status: 500, headers: NO_STORE });
  }
  if (!refundRequest) {
    return NextResponse.json({ error: "Demande introuvable" }, { status: 404, headers: NO_STORE });
  }
  if (refundRequest.status !== "approved") {
    return NextResponse.json({ error: "La demande doit être approuvée avant d'être traitée" }, { status: 409, headers: NO_STORE });
  }

  // The SQL function re-checks the request status under lock.
  const result = await refundPurchaseAsAdmin({
    purchaseId: refundRequest.purchase_id,
    adminId,
    reason: `Demande de remboursement ${id.slice(0, 8)}`,
    refundRequestId: id,
    amount: parsed.data.amount ?? null,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.httpStatus, headers: NO_STORE });
  }

  return NextResponse.json(
    {
      data: {
        id,
        status: "processed",
        purchase_id: result.body.purchase_id,
        released_codes: result.body.released_codes,
      },
    },
    { headers: NO_STORE },
  );
}
