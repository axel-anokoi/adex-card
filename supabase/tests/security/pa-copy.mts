import crypto from "crypto";
type NextResponse = { cookies: { set: (n: string, v: string, o: Record<string, unknown>) => void } };

/**
 * Proof of access to a purchase for guests (S3).
 *
 * At checkout the server generates a random 256-bit token, stores only its
 * SHA-256 in purchases.access_token_hash and gives the token to the buying
 * browser in an httpOnly cookie scoped to /api/purchases/<id>. The success
 * page (same browser) can then read the codes; knowing the purchase UUID
 * alone is no longer enough.
 *
 * Logged-in owners (purchases.user_id = session user) do not need the cookie.
 */

export const PURCHASE_ACCESS_COOKIE = "adex_order_access";

/** Lifetime of the guest proof (cookie and server-side check). */
export const PURCHASE_ACCESS_TTL_SECONDS = 24 * 60 * 60;

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function hashAccessToken(token: string): string {
  return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

export function createPurchaseAccessToken(): { token: string; hash: string } {
  const token = crypto.randomBytes(32).toString("base64url");
  return { token, hash: hashAccessToken(token) };
}

export function setPurchaseAccessCookie(
  response: NextResponse,
  purchaseId: string,
  token: string,
): void {
  response.cookies.set(PURCHASE_ACCESS_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    // Only sent to /api/purchases/<id> and its sub-routes (resend-email)
    path: `/api/purchases/${purchaseId}`,
    maxAge: PURCHASE_ACCESS_TTL_SECONDS,
  });
}

export interface PurchaseAccessRecord {
  user_id: string | null;
  access_token_hash: string | null;
  created_at: string | null;
}

/**
 * True when the caller may read this purchase:
 *   - the logged-in user owns it, or
 *   - the request carries the guest token whose hash is stored on the
 *     purchase, and the purchase is younger than the TTL.
 */
export function canAccessPurchase(
  purchase: PurchaseAccessRecord,
  sessionUserId: string | null | undefined,
  cookieToken: string | null | undefined,
  now: number = Date.now(),
): boolean {
  if (sessionUserId && purchase.user_id && sessionUserId === purchase.user_id) {
    return true;
  }

  if (!cookieToken || !purchase.access_token_hash || !purchase.created_at) {
    return false;
  }

  const createdAt = Date.parse(purchase.created_at);
  if (Number.isNaN(createdAt) || now - createdAt > PURCHASE_ACCESS_TTL_SECONDS * 1000) {
    return false;
  }

  const expected = Buffer.from(purchase.access_token_hash, "hex");
  const actual = Buffer.from(hashAccessToken(cookieToken), "hex");
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

/** Escape a value interpolated into an HTML email body. */
export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
