/**
 * Masking of gift codes in admin listings (L3-04). The full code is only
 * available through POST /api/admin/purchases/[id]/codes/reveal (audited,
 * rate limited).
 *
 * Rule (security review, lot 4): at least 8 characters always stay hidden,
 * and at most 4 leading + 4 trailing characters are shown. Codes of 9
 * characters or fewer are fully masked, so a short code cannot be brute
 * forced from what remains visible. Examples:
 *   "ABCD-EFGH-IJKL-MNOP" (19) -> "ABCD••••MNOP"   (11 hidden)
 *   "ABCDEFGHIJKL"        (12) -> "AB••••KL"       (8 hidden)
 *   "ABCDEFGHIJ"          (10) -> "A••••J"         (8 hidden)
 *   "ABCDEFGH"            (8)  -> "••••••••"
 *   "ABC123"              (6)  -> "••••••"
 */
export const MASK = "••••";

export function maskGiftCode(code: string | null | undefined): string | null {
  if (code === null || code === undefined) return null;
  const value = String(code);
  // Characters shown on each side: never more than 4, and at least 8 hidden.
  const keep = Math.min(4, Math.floor((value.length - 8) / 2));
  if (keep < 1) return "•".repeat(Math.max(value.length, 4));
  return `${value.slice(0, keep)}${MASK}${value.slice(-keep)}`;
}

/**
 * Returns a deep copy of `value` where every `code` property found inside a
 * `gift_code` object (or array of objects) is masked. Shape is unchanged,
 * so admin screens keep working with the same field.
 */
export function maskGiftCodesDeep<T>(value: T): T {
  return walk(value, null) as T;
}

function walk(value: unknown, parentKey: string | null): unknown {
  if (Array.isArray(value)) {
    return value.map((v) => walk(v, parentKey));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (parentKey === "gift_code" && k === "code" && (typeof v === "string" || v === null)) {
        out[k] = maskGiftCode(v as string | null);
      } else {
        out[k] = walk(v, k);
      }
    }
    return out;
  }
  return value;
}
