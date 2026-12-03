import { NextRequest, NextResponse } from "next/server";
import { verifyGeniusPayPurchase } from "@/lib/payments/verify-purchase";
import { RATE_LIMITS, getClientIp, hitRateLimit } from "@/lib/rate-limit";

const NO_STORE = { "Cache-Control": "no-store, private" };

/**
 * LEGACY — GET /api/payment/verify?pid=<purchase_id>&reference=<ref>
 *
 * Replaced by /api/purchases/<id>/verify (S3-02), which requires the guest
 * access cookie or the owner's session. Kept during the transition for
 * success pages loaded from an older bundle: the payment is still verified
 * and finalized server-side (harmless: it only acts on a payment GeniusPay
 * confirms for this very order), but the answer no longer discloses
 * whether the order exists or its status — always 202 { status: "processing" }.
 * The success page then reads the real status from /api/purchases/<id>,
 * which enforces the proof of access.
 */
export async function GET(req: NextRequest) {
  const pid       = req.nextUrl.searchParams.get("pid")       ?? "";
  const reference = req.nextUrl.searchParams.get("reference") ?? "";

  if (!pid || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(pid)) {
    return NextResponse.json({ error: "Invalid pid" }, { status: 400, headers: NO_STORE });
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

  await verifyGeniusPayPurchase(pid, reference);
  return NextResponse.json({ status: "processing" }, { status: 202, headers: NO_STORE });
}
