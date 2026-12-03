import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import {
  PURCHASE_ACCESS_COOKIE,
  UUID_RE,
  canAccessPurchase,
} from "@/lib/purchase-access";
import { verifyGeniusPayPurchase } from "@/lib/payments/verify-purchase";
import { RATE_LIMITS, getClientIp, hitRateLimit } from "@/lib/rate-limit";

const NO_STORE = { "Cache-Control": "no-store, private" };

/**
 * GET /api/purchases/<id>/verify?reference=<geniuspay_reference>
 *
 * Called by the success page when GeniusPay redirects back with
 * status=success. Lives under /api/purchases/<id> so that the guest access
 * cookie (Path=/api/purchases/<id>) is sent: the order status is only
 * disclosed to its owner or to the buying browser (S3-02). Unknown id and
 * missing proof give the same 404.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const reference = req.nextUrl.searchParams.get("reference") ?? "";

  if (!id || !UUID_RE.test(id)) {
    return NextResponse.json({ error: "Invalid id" }, { status: 400, headers: NO_STORE });
  }
  if (!reference || reference.length > 128) {
    return NextResponse.json({ error: "Missing reference" }, { status: 400, headers: NO_STORE });
  }

  const rl = await hitRateLimit("verify:ip", getClientIp(req.headers), RATE_LIMITS.verifyPerIp);
  if (rl !== "allowed") {
    return NextResponse.json(
      { error: "Trop de requêtes" },
      { status: rl === "limited" ? 429 : 503, headers: NO_STORE },
    );
  }

  const admin = createAdminClient();
  const { data: purchase } = await admin
    .from("purchases")
    .select("user_id, access_token_hash, created_at")
    .eq("id", id)
    .maybeSingle();

  const session = await createClient();
  const { data: { user } } = await session.auth.getUser();
  const cookieToken = req.cookies.get(PURCHASE_ACCESS_COOKIE)?.value ?? null;

  if (!purchase || !canAccessPurchase(purchase, user?.id, cookieToken)) {
    return NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
  }

  const outcome = await verifyGeniusPayPurchase(id, reference);
  switch (outcome.kind) {
    case "unavailable":
      return NextResponse.json({ error: "Payment service unavailable" }, { status: 503, headers: NO_STORE });
    case "not_found":
      return NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
    case "mismatch":
      return NextResponse.json({ error: "Payment does not match this order" }, { status: 409, headers: NO_STORE });
    default:
      return NextResponse.json({ status: outcome.status }, { headers: NO_STORE });
  }
}
