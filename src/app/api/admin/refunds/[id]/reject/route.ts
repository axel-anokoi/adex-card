import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { getActiveAdminId } from "@/lib/admin-auth";
import { UUID_RE } from "@/lib/purchase-access";

const NO_STORE = { "Cache-Control": "no-store, private" };

const bodySchema = z
  .object({ admin_note: z.string().trim().min(1).max(2000) })
  .strict();

/**
 * POST /api/admin/refunds/<id>/reject   Body: { admin_note: string (1..2000) }
 * pending | approved -> rejected. Active admins only.
 * 200 { data: { id, status: "rejected", admin_note, reviewed_at, reviewed_by } }
 * 400 missing note; 404 unknown request; 409 already rejected or processed.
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

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Une note de rejet est requise (2000 caractères max.)" }, { status: 400, headers: NO_STORE });
  }

  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("refund_requests")
    .update({
      status: "rejected",
      admin_note: parsed.data.admin_note,
      reviewed_by: adminId,
      reviewed_at: new Date().toISOString(),
    })
    .eq("id", id)
    .in("status", ["pending", "approved"])
    .select("id, status, admin_note, reviewed_at, reviewed_by")
    .maybeSingle();
  if (error) {
    console.error("refund reject error", { code: error.code });
    return NextResponse.json({ error: "Erreur interne" }, { status: 500, headers: NO_STORE });
  }
  if (!data) {
    const { data: existing } = await supabase.from("refund_requests").select("id").eq("id", id).maybeSingle();
    return existing
      ? NextResponse.json({ error: "Demande déjà rejetée ou traitée" }, { status: 409, headers: NO_STORE })
      : NextResponse.json({ error: "Demande introuvable" }, { status: 404, headers: NO_STORE });
  }
  return NextResponse.json({ data }, { headers: NO_STORE });
}
