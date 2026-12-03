import "server-only";
import crypto from "crypto";
import net from "net";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Fixed-window rate limiting backed by Postgres (S5-02): no external
 * service. Counters live in public.rate_limit_counters and are incremented
 * by public.rate_limit_hit() (service_role only). Identifiers (IP, email,
 * user id) are hashed before leaving the server: no IP or email in clear
 * in the database.
 *
 * Limits are defined here (RATE_LIMITS) and can be tuned without a
 * migration.
 */

export interface RateLimitRule {
  /** Max allowed calls per window */
  limit: number;
  /** Window length in seconds */
  windowSeconds: number;
}

export const RATE_LIMITS = {
  /** Checkout attempts per client IP */
  checkoutPerIp:        { limit: 10, windowSeconds: 10 * 60 },
  /** Checkout attempts per customer email (guest or logged-in) */
  checkoutPerEmail:     { limit: 5,  windowSeconds: 10 * 60 },
  /** Implicit guest accounts created per client IP */
  guestAccountPerIp:    { limit: 3,  windowSeconds: 60 * 60 },
  /** Customer "resend my codes" calls per client IP */
  resendEmailPerIp:     { limit: 10, windowSeconds: 60 * 60 },
  /** Admin resend-email calls per admin */
  adminResendPerAdmin:  { limit: 30, windowSeconds: 60 * 60 },
  /** Admin generic mail endpoint per admin */
  adminMailPerAdmin:    { limit: 20, windowSeconds: 60 * 60 },
  /** Payment verification calls per client IP */
  verifyPerIp:          { limit: 30, windowSeconds: 10 * 60 },
  /** Admin "reveal gift codes" calls per admin (L3-04) */
  adminRevealPerAdmin:  { limit: 30, windowSeconds: 60 * 60 },
} satisfies Record<string, RateLimitRule>;

/**
 * Client IP as seen by the hosting platform.
 *   - Netlify sets x-nf-client-connection-ip from the TCP connection; it is
 *     the only header trusted first.
 *   - Fallback for other hosts: the RIGHT-most x-forwarded-for entry (the one
 *     appended by the closest proxy). The left-most entry is whatever the
 *     client sent and would let anyone pick a fresh bucket on every request.
 *   - Values that are not an IP address are ignored.
 * Returns "unknown" when nothing usable is found (shared bucket: watch the
 * "rate_limit: no client ip" log after deployment).
 */
export function getClientIp(headers: Headers): string {
  const candidates = [
    headers.get("x-nf-client-connection-ip"),
    headers.get("x-forwarded-for")?.split(",").pop(),
    headers.get("x-real-ip"),
  ];
  for (const raw of candidates) {
    const ip = raw?.trim();
    if (ip && net.isIP(ip) !== 0) return ip;
  }
  console.warn("rate_limit: no client ip header");
  return "unknown";
}

function digest(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex").slice(0, 40);
}

export type RateLimitResult = "allowed" | "limited" | "error";

/**
 * Counts one call for `scope` + `identifier` and tells whether it is
 * allowed. Any database error, including a missing function, returns
 * "error" and callers fail closed (503): migration 20261203100700 is applied
 * BEFORE the code is deployed (see correctifs-s2-s5.md, section 4).
 * Emergency switch only: RATE_LIMIT_FAIL_OPEN_IF_MISSING=true lets calls
 * through while the function is missing (logged on every call).
 */
export async function hitRateLimit(
  scope: string,
  identifier: string,
  rule: RateLimitRule,
): Promise<RateLimitResult> {
  const bucket = `${scope}:${digest(identifier.trim().toLowerCase())}`;
  const supabase = createAdminClient();
  const { data, error } = await supabase.rpc("rate_limit_hit", {
    p_bucket: bucket,
    p_limit: rule.limit,
    p_window_seconds: rule.windowSeconds,
  });

  if (error) {
    const missing = error.code === "PGRST202" || error.code === "42883";
    const failOpen = missing && process.env.RATE_LIMIT_FAIL_OPEN_IF_MISSING === "true";
    console.error("rate_limit_hit error", { scope, code: error.code, missing, failOpen });
    return failOpen ? "allowed" : "error";
  }
  return data === true ? "allowed" : "limited";
}

/** Runs several limits; the first non-allowed result wins. */
export async function hitRateLimits(
  checks: Array<{ scope: string; identifier: string | null | undefined; rule: RateLimitRule }>,
): Promise<RateLimitResult> {
  for (const c of checks) {
    if (!c.identifier) continue;
    const r = await hitRateLimit(c.scope, c.identifier, c.rule);
    if (r !== "allowed") return r;
  }
  return "allowed";
}
