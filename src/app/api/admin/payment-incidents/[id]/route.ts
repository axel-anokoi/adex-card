import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { getActiveAdminId } from "@/lib/admin-auth";
import { UUID_RE } from "@/lib/purchase-access";

const NO_STORE = { "Cache-Control": "no-store, private" };

const patchSchema = z
  .object({
    status: z.literal("resolved"),
    admin_note: z.string().trim().max(2000).optional(),
  })
  .strict();

/**
 * PATCH /api/admin/payment-incidents/<id>
 * Body: { "status": "resolved", "admin_note"?: string (≤ 2000) }
 *
 * Closes an OPEN incident (active admins only). Closing does not change the
 * purchase: deliver with « Finaliser » (PATCH /api/admin/geniuspay-payments,
 * action "finalize", which also closes the incident) or refund first.
 * Contract documented in docs/06-securite/correctifs-s2-s5.md (section 2.6).
 */
export async function PATCH(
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

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
  }
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400, headers: NO_STORE });
  }

  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("payment_incidents")
    .update({
      status: "resolved",
      resolved_at: new Date().toISOString(),
      resolved_by: adminId,
      admin_note: parsed.data.admin_note || null,
    })
    .eq("id", id)
    .eq("status", "open")
    .select("id, purchase_id, kind, status, admin_note, resolved_at, resolved_by")
    .maybeSingle();

  if (error) {
    console.error("payment-incidents close error", { code: error.code });
    return NextResponse.json({ error: "Internal error" }, { status: 500, headers: NO_STORE });
  }
  if (!data) {
    // Unknown id or already resolved
    const { data: existing } = await supabase
      .from("payment_incidents")
      .select("id")
      .eq("id", id)
      .maybeSingle();
    return existing
      ? NextResponse.json({ error: "Incident déjà clos" }, { status: 409, headers: NO_STORE })
      : NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
  }

  return NextResponse.json({ data }, { headers: NO_STORE });
}
