import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getActiveAdminId } from "@/lib/admin-auth";

const NO_STORE = { "Cache-Control": "no-store, private" };
const STATUSES = ["pending", "approved", "rejected", "processed"] as const;

/**
 * GET /api/admin/refunds?status=pending|approved|rejected|processed&limit=100
 *
 * Refund requests for active admins, newest first. Shape expected by
 * src/components/admin/refund-manager.tsx:
 * { data: [{ id, purchase_id, user_id, reason, status, admin_note, amount,
 *            created_at, reviewed_at, reviewed_by,
 *            user: { email, nom, prenoms } | null,
 *            purchase: { status, total_amount, customer_name, customer_email } | null }] }
 * Explicit columns only (no select("*")): no tokens, activation links or
 * payment internals.
 */
export async function GET(request: Request) {
  const adminId = await getActiveAdminId();
  if (!adminId) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE });
  }

  const { searchParams } = new URL(request.url);
  const status = searchParams.get("status");
  const limit = Number(searchParams.get("limit") ?? "100");
  if ((status && !(STATUSES as readonly string[]).includes(status)) || !Number.isInteger(limit) || limit < 1 || limit > 200) {
    return NextResponse.json({ error: "Invalid parameters" }, { status: 400, headers: NO_STORE });
  }

  const supabase = createAdminClient();
  let query = supabase
    .from("refund_requests")
    .select(`
      id, purchase_id, user_id, reason, status, admin_note, amount,
      created_at, reviewed_at, reviewed_by,
      user:user_id ( email, nom, prenoms ),
      purchase:purchase_id ( status, total_amount, customer_name, customer_email )
    `)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (status) query = query.eq("status", status);

  const { data, error } = await query;
  if (error) {
    console.error("Admin refunds list error", { code: error.code });
    return NextResponse.json({ error: "Erreur interne" }, { status: 500, headers: NO_STORE });
  }

  const rows = (data ?? []).map((r) => ({
    ...r,
    user: Array.isArray(r.user) ? r.user[0] ?? null : r.user ?? null,
    purchase: Array.isArray(r.purchase) ? r.purchase[0] ?? null : r.purchase ?? null,
  }));

  return NextResponse.json({ data: rows }, { headers: NO_STORE });
}
