import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canAccessPurchase, createPurchaseAccessToken, hashAccessToken, escapeHtml,
  setPurchaseAccessCookie, PURCHASE_ACCESS_TTL_SECONDS, UUID_RE,
} from "./pa-copy.mts";

const OWNER = "11111111-1111-1111-1111-111111111111";
const now = Date.now();
const { token, hash } = createPurchaseAccessToken();
const fresh = { user_id: OWNER, access_token_hash: hash, created_at: new Date(now - 60_000).toISOString() };

test("token: 256-bit base64url, hash is sha256 hex", () => {
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(hashAccessToken(token), hash);
  assert.notEqual(createPurchaseAccessToken().token, token);
});
test("owner session grants access without cookie", () => {
  assert.equal(canAccessPurchase(fresh, OWNER, null, now), true);
});
test("other session without cookie is refused", () => {
  assert.equal(canAccessPurchase(fresh, "22222222-2222-2222-2222-222222222222", null, now), false);
});
test("anonymous without cookie is refused (UUID alone not enough)", () => {
  assert.equal(canAccessPurchase(fresh, null, null, now), false);
});
test("valid guest cookie grants access", () => {
  assert.equal(canAccessPurchase({ ...fresh, user_id: null }, null, token, now), true);
});
test("wrong cookie refused", () => {
  assert.equal(canAccessPurchase(fresh, null, createPurchaseAccessToken().token, now), false);
  assert.equal(canAccessPurchase(fresh, null, "", now), false);
  assert.equal(canAccessPurchase(fresh, null, hash, now), false); // the hash itself is not a valid token
});
test("cookie for a purchase without stored hash refused", () => {
  assert.equal(canAccessPurchase({ ...fresh, access_token_hash: null }, null, token, now), false);
});
test("expired guest proof refused (TTL)", () => {
  const old = { ...fresh, created_at: new Date(now - PURCHASE_ACCESS_TTL_SECONDS * 1000 - 1000).toISOString() };
  assert.equal(canAccessPurchase(old, null, token, now), false);
  assert.equal(canAccessPurchase(old, OWNER, null, now), true); // owner still OK
});
test("malformed stored hash does not throw", () => {
  assert.equal(canAccessPurchase({ ...fresh, access_token_hash: "zz" }, null, token, now), false);
});
test("cookie scoped to the purchase path, httpOnly, lax", () => {
  const calls: unknown[] = [];
  setPurchaseAccessCookie({ cookies: { set: (...a: unknown[]) => calls.push(a) } } as never, "abc", "tok");
  const [name, value, opts] = calls[0] as [string, string, Record<string, unknown>];
  assert.equal(name, "adex_order_access"); assert.equal(value, "tok");
  assert.equal(opts.path, "/api/purchases/abc"); assert.equal(opts.httpOnly, true);
  assert.equal(opts.sameSite, "lax"); assert.equal(opts.maxAge, PURCHASE_ACCESS_TTL_SECONDS);
});
test("escapeHtml", () => {
  assert.equal(escapeHtml(`<a href="x">'&`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;");
  assert.equal(escapeHtml(null), "");
});
test("UUID_RE", () => {
  assert.ok(UUID_RE.test(OWNER));
  assert.ok(!UUID_RE.test("------------------------------------"));
});
