import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getActiveAdminId } from "@/lib/admin-auth";

const NO_STORE = { "Cache-Control": "no-store, private" };
const STATUSES = ["open", "resolved", "all"] as const;

/**
 * GET /api/admin/payment-incidents?status=open|resolved|all&limit=50&offset=0
 *
 * Lists payment incidents (late payments, orders paid after an admin
 * decision) for active admins. Newest first. Contract documented in
 * docs/06-securite/correctifs-s2-s5.md (section 2.6).
 */
export async function GET(request: Request) {
  const adminId = await getActiveAdminId();
  if (!adminId) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE });
  }

  const { searchParams } = new URL(request.url);
  const status = (searchParams.get("status") ?? "open") as (typeof STATUSES)[number];
  if (!STATUSES.includes(status)) {
    return NextResponse.json({ error: "Invalid status" }, { status: 400, headers: NO_STORE });
  }
  const limit = Number(searchParams.get("limit") ?? "50");
  const offset = Number(searchParams.get("offset") ?? "0");
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0) {
    return NextResponse.json({ error: "Invalid pagination" }, { status: 400, headers: NO_STORE });
  }

  const supabase = createAdminClient();
  let query = supabase
    .from("payment_incidents")
    .select(
      `
      id, purchase_id, kind, status, payment_reference, missing_codes,
      details, admin_note, resolved_at, resolved_by, created_at,
      purchase:purchase_id (
        id, status, total_amount, payment_method, customer_name,
        customer_email, customer_phone, geniuspay_reference, created_at
      )
    `,
      { count: "exact" },
    )
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (status !== "all") {
    query = query.eq("status", status);
  }

  const { data, count, error } = await query;
  if (error) {
    console.error("payment-incidents list error", { code: error.code });
    return NextResponse.json({ error: "Internal error" }, { status: 500, headers: NO_STORE });
  }

  return NextResponse.json({ data: data ?? [], count: count ?? 0 }, { headers: NO_STORE });
}
