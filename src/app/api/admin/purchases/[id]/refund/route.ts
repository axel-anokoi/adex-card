import { NextResponse } from "next/server";
import { z } from "zod";
import { getActiveAdminId } from "@/lib/admin-auth";
import { refundPurchaseAsAdmin } from "@/lib/admin-refund";
import { UUID_RE } from "@/lib/purchase-access";

const NO_STORE = { "Cache-Control": "no-store, private" };

const bodySchema = z
  .object({ reason: z.string().trim().max(2000).optional() })
  .strict();

/**
 * POST /api/admin/purchases/<id>/refund   Body: { reason?: string (≤ 2000) }
 *
 * Refunds a purchase (L3-02), active admins only, through
 * public.admin_refund_purchase:
 *   - status "refunded";
 *   - never delivered (pending, failed, pending_manual_review): reserved or
 *     linked codes detached and put back "available";
 *   - delivered ("paid"): codes become "refunded", never resold;
 *   - open payment incidents closed with the reason; audited.
 * 200 { purchase_id, status: "refunded", released_codes }
 * 404 unknown purchase, 409 already refunded.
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

  // Empty body allowed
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

  const result = await refundPurchaseAsAdmin({
    purchaseId: id,
    adminId,
    reason: parsed.data.reason || null,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.httpStatus, headers: NO_STORE });
  }

  return NextResponse.json(
    {
      purchase_id: result.body.purchase_id,
      status: result.body.status,
      released_codes: result.body.released_codes,
    },
    { headers: NO_STORE },
  );
}
