import Papa from "papaparse";
import type { createClient } from "@/lib/supabase/server";

/* -------------------------------------------------------------------------- */
/* Normalization (must stay identical to public.normalize_gift_code and        */
/* public.clean_gift_code in                                                   */
/* supabase/migrations/20261030000000_gift_codes_dedup_and_created_by.sql)     */
/* -------------------------------------------------------------------------- */

/**
 * ASCII whitespace (U+0009..U+000D, U+0020) plus Unicode spaces and
 * invisible characters: NEL, NBSP, Ogham space, Mongolian vowel separator,
 * U+2000..U+200D (incl. zero-width space / non-joiner / joiner), line and
 * paragraph separators, narrow NBSP, medium math space, word joiner,
 * ideographic space and BOM.
 * Security review 2026-10-30: also soft hyphen (U+00AD), combining grapheme
 * joiner, Arabic letter mark, Hangul / Khmer fillers, Mongolian free
 * variation selectors, LRM / RLM, bidi embeddings / isolates (U+202A..U+202E,
 * U+2066..U+2069), invisible math operators (U+2061..U+2064), variation
 * selectors (U+FE00..U+FE0F) and tag characters (U+E0000..U+E007F).
 */
const WHITESPACE_CLASS =
  "\\u0009-\\u000D\\u0020\\u0085\\u00A0\\u1680\\u180E\\u2000-\\u200D\\u2028\\u2029\\u202F\\u205F\\u2060\\u3000\\uFEFF" +
  "\\u00AD\\u034F\\u061C\\u115F\\u1160\\u17B4\\u17B5\\u180B-\\u180D\\u200E\\u200F\\u202A-\\u202E\\u2061-\\u2064\\u2066-\\u2069\\u3164\\uFE00-\\uFE0F\\uFFA0\\u{E0000}-\\u{E007F}";

/**
 * Separators ignored by the uniqueness key (PO decision 2026-10-30:
 * "AB-CD" and "ABCD" are the same card): hyphen-minus, underscore, full
 * stop, middle dot, Unicode hyphens / dashes U+2010..U+2015, minus sign
 * U+2212, small em dash U+FE58, small hyphen-minus U+FE63, full-width
 * hyphen-minus U+FF0D. Hyphen-minus first so it can never form a range.
 */
const SEPARATOR_CLASS =
  "\\u002D\\u005F\\u002E\\u00B7\\u2010-\\u2015\\u2212\\uFE58\\uFE63\\uFF0D";

// "u" flag required for the astral tag range (U+E0000..U+E007F).
const ALL_WHITESPACE = new RegExp(`[${WHITESPACE_CLASS}]`, "gu");
const EDGE_WHITESPACE = new RegExp(`^[${WHITESPACE_CLASS}]+|[${WHITESPACE_CLASS}]+$`, "gu");
const KEY_IGNORED = new RegExp(`[${WHITESPACE_CLASS}${SEPARATOR_CLASS}]`, "gu");
const ASCII_LOWER = /[a-z]/g;

/** Value stored in gift_codes.code: trims ASCII and Unicode whitespace at both ends. */
export function cleanGiftCode(raw: string): string {
  return raw.replace(EDGE_WHITESPACE, "");
}

/**
 * Uniqueness key (gift_codes.code_normalized): removes every whitespace /
 * invisible character and every separator (dashes, underscore, dot...)
 * anywhere, then upper-cases ASCII letters only (locale independent, same as
 * the SQL translate()). The stored code keeps the separators as typed.
 */
export function normalizeGiftCode(raw: string): string {
  return raw.replace(KEY_IGNORED, "").replace(ASCII_LOWER, (c) => c.toUpperCase());
}

/* -------------------------------------------------------------------------- */
/* Limits                                                                      */
/* -------------------------------------------------------------------------- */

export const MAX_CODE_LENGTH = 128;
export const MAX_BATCH_ROWS = 5000;
export const MAX_CSV_BYTES = 2 * 1024 * 1024;
/** Keeps PostgREST `in.(...)` filters well below URL length limits. */
export const LOOKUP_CHUNK_SIZE = 200;
const INSERT_CHUNK_SIZE = 500;

// Anti-fraud (security review 2026-10-30): once trimmed, a code may only
// contain printable ASCII (U+0020..U+007E). This refuses control characters,
// internal non-ASCII spaces / invisible characters, full-width letters and
// homoglyphs (e.g. Cyrillic "А" vs Latin "A"), which would otherwise produce
// a different normalized key for the same physical card. Double quote and
// backslash are refused too: never part of a legitimate gift code and they
// would break PostgREST `in` filters. CSV delimiters (`;` `,` and tab) are
// refused inside a code: their presence means a mis-split CSV line (QA B1).
const FORBIDDEN_CHARS = /[^\u0020-\u007E]|["\\;,]/;

/* -------------------------------------------------------------------------- */
/* Response contract                                                           */
/* -------------------------------------------------------------------------- */

export type DuplicateReason = "in_batch" | "already_exists";

export interface GiftCodeDuplicate {
  code: string;
  line?: number;
  reason: DuplicateReason;
  existing_status?: string;
  existing_product_id?: string;
}

/**
 * Machine-readable reasons: empty_code, code_too_long, invalid_characters,
 * invalid_buy_price, invalid_expires_at, csv_parse_error, insert_failed.
 */
export interface GiftCodeInvalid {
  line?: number;
  code?: string;
  reason: string;
}

export interface GiftCodeImportResult {
  inserted: number;
  /** Same value as `inserted`, kept for backward compatibility. */
  count: number;
  data: Record<string, unknown>[];
  duplicates: GiftCodeDuplicate[];
  invalid: GiftCodeInvalid[];
}

/** 201 when at least one code was inserted, 409 otherwise (same body). */
export function importResultStatus(result: GiftCodeImportResult): 201 | 409 {
  return result.inserted > 0 ? 201 : 409;
}

/* -------------------------------------------------------------------------- */
/* Input validation                                                            */
/* -------------------------------------------------------------------------- */

export interface GiftCodeInputRow {
  /** 1-based CSV line, or 1-based position in a manual list. */
  line?: number;
  code: string;
  buy_price?: number | string | null;
  expires_at?: string | null;
}

interface PreparedCode {
  line?: number;
  code: string;
  normalized: string;
  buy_price: number;
  expires_at: string | null;
}

/** Empty -> 0 (historic behaviour). Accepts "12.5", "12,5", "1 500". */
export function parseBuyPrice(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return 0;
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? value : null;
  }
  const compact = value.replace(ALL_WHITESPACE, "").replace(",", ".");
  if (compact === "") return 0;
  if (!/^\d+(\.\d+)?$/.test(compact)) return null;
  const parsed = Number(compact);
  return Number.isFinite(parsed) ? parsed : null;
}

function isValidDate(year: number, month: number, day: number): boolean {
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

/**
 * Returns "YYYY-MM-DD", null when empty, or undefined when invalid.
 * Accepts YYYY-MM-DD (optionally followed by a time part) and DD/MM/YYYY.
 */
export function parseExpiresAt(value: string | null | undefined): string | null | undefined {
  if (value === null || value === undefined) return null;
  const v = cleanGiftCode(value);
  if (v === "") return null;

  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/.exec(v);
  if (iso) {
    const [, y, m, d] = iso;
    return isValidDate(Number(y), Number(m), Number(d)) ? `${y}-${m}-${d}` : undefined;
  }

  const fr = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(v);
  if (fr) {
    const [, d, m, y] = fr;
    return isValidDate(Number(y), Number(m), Number(d)) ? `${y}-${m}-${d}` : undefined;
  }

  return undefined;
}

function prepareRow(row: GiftCodeInputRow): PreparedCode | GiftCodeInvalid {
  const raw = typeof row.code === "string" ? row.code : "";
  const code = cleanGiftCode(raw);
  const normalized = normalizeGiftCode(raw);

  if (normalized === "") return { line: row.line, reason: "empty_code" };
  if (code.length > MAX_CODE_LENGTH) return { line: row.line, code: code.slice(0, 32), reason: "code_too_long" };
  if (FORBIDDEN_CHARS.test(code)) return { line: row.line, code, reason: "invalid_characters" };

  const buyPrice = parseBuyPrice(row.buy_price);
  if (buyPrice === null) return { line: row.line, code, reason: "invalid_buy_price" };

  const expiresAt = parseExpiresAt(row.expires_at);
  if (expiresAt === undefined) return { line: row.line, code, reason: "invalid_expires_at" };

  return { line: row.line, code, normalized, buy_price: buyPrice, expires_at: expiresAt };
}

/* -------------------------------------------------------------------------- */
/* CSV parsing                                                                 */
/* -------------------------------------------------------------------------- */

const HEADER_ALIASES: Record<"code" | "buy_price" | "expires_at", string[]> = {
  code: ["code", "codes", "gift_code", "code_carte"],
  buy_price: ["buy_price", "prix_achat", "prix d'achat", "cost"],
  expires_at: ["expires_at", "expiration", "date_expiration", "expiry"],
};

export interface CsvParseOutcome {
  rows: GiftCodeInputRow[];
  invalid: GiftCodeInvalid[];
  /** Set when the file is unusable as a whole (400). */
  error?: string;
}

/**
 * Delimiter taken from the first non-empty line, never guessed by papaparse
 * (QA B1: guessing picked "," on a 2-column ";" Excel FR export and split
 * "12,5"). Priority: ";" then tab then "," (default, also for 1 column).
 */
export function detectCsvDelimiter(text: string): ";" | "\t" | "," {
  const firstLine = text.split(/\r\n|\n|\r/).find((l) => cleanGiftCode(l) !== "") ?? "";
  if (firstLine.includes(";")) return ";";
  if (firstLine.includes("\t")) return "\t";
  return ",";
}

/**
 * Parses a "code,buy_price,expires_at" CSV (header optional, `;` tab or `,`
 * separated, quotes, CRLF and BOM supported). Line numbers are 1-based
 * physical rows; they may drift if a quoted field spans several lines.
 */
export function parseGiftCodesCsv(input: string): CsvParseOutcome {
  const text = input.replace(/^\uFEFF/, "");
  const parsed = Papa.parse<string[]>(text, {
    header: false,
    skipEmptyLines: false,
    delimiter: detectCsvDelimiter(text),
  });

  const invalid: GiftCodeInvalid[] = [];
  const brokenRows = new Set<number>();
  for (const err of parsed.errors) {
    // "Delimiter" errors only concern auto-detection: harmless.
    if (err.type === "Delimiter") continue;
    if (typeof err.row === "number") {
      brokenRows.add(err.row);
    } else {
      return { rows: [], invalid: [], error: "Unreadable CSV file" };
    }
  }

  let columns = { code: 0, buy_price: 1, expires_at: 2 };
  let headerIndex = -1;

  const firstIndex = parsed.data.findIndex((cells) => cells.some((c) => cleanGiftCode(c ?? "") !== ""));
  if (firstIndex === -1) {
    return { rows: [], invalid: [], error: "CSV file is empty" };
  }

  const headerCells = parsed.data[firstIndex].map((c) => cleanGiftCode(c ?? "").toLowerCase());
  const findColumn = (aliases: string[]) => headerCells.findIndex((c) => aliases.includes(c));
  const codeColumn = findColumn(HEADER_ALIASES.code);
  if (codeColumn !== -1) {
    headerIndex = firstIndex;
    columns = {
      code: codeColumn,
      buy_price: findColumn(HEADER_ALIASES.buy_price),
      expires_at: findColumn(HEADER_ALIASES.expires_at),
    };
  }

  const rows: GiftCodeInputRow[] = [];
  for (let i = 0; i < parsed.data.length; i++) {
    if (i === headerIndex) continue;
    const cells = parsed.data[i];
    const line = i + 1;
    if (!cells.some((c) => cleanGiftCode(c ?? "") !== "")) continue;

    if (brokenRows.has(i)) {
      invalid.push({ line, reason: "csv_parse_error" });
      continue;
    }

    rows.push({
      line,
      code: cells[columns.code] ?? "",
      buy_price: columns.buy_price >= 0 ? (cells[columns.buy_price] ?? null) : null,
      expires_at: columns.expires_at >= 0 ? (cells[columns.expires_at] ?? null) : null,
    });

    if (rows.length > MAX_BATCH_ROWS) {
      return { rows: [], invalid: [], error: `Too many rows (max ${MAX_BATCH_ROWS})` };
    }
  }

  return { rows, invalid };
}

/* -------------------------------------------------------------------------- */
/* Persistence                                                                 */
/* -------------------------------------------------------------------------- */

type ServerSupabase = Awaited<ReturnType<typeof createClient>>;

interface PgError {
  code?: string;
  message?: string;
}

const UNIQUE_VIOLATION = "23505";

/** Column missing: migration 20261030000000 not applied yet. */
export function isMissingColumnError(error: PgError | null | undefined): boolean {
  return error?.code === "42703" || error?.code === "PGRST204";
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Max cumulated (URL-encoded) length of the values of one `in.(...)` filter. */
export const IN_FILTER_MAX_CHARS = 6000;

/**
 * Splits values for PostgREST `.in()` filters: at most `maxCount` items and
 * at most `maxChars` cumulated URL-encoded characters (quotes and comma
 * included) per chunk, to stay below gateway URL length limits.
 */
export function chunkForInFilter<T>(
  items: T[],
  key: (item: T) => string,
  maxCount: number = LOOKUP_CHUNK_SIZE,
  maxChars: number = IN_FILTER_MAX_CHARS
): T[][] {
  const out: T[][] = [];
  let current: T[] = [];
  let size = 0;
  for (const item of items) {
    const cost = encodeURIComponent(key(item)).length + 3; // "value",
    if (current.length > 0 && (current.length >= maxCount || size + cost > maxChars)) {
      out.push(current);
      current = [];
      size = 0;
    }
    current.push(item);
    size += cost;
  }
  if (current.length > 0) out.push(current);
  return out;
}

interface ExistingCode {
  status: string;
  product_id: string;
}

interface LookupState {
  /** true when code_normalized / created_by do not exist yet. */
  legacySchema: boolean;
}

/**
 * Finds already stored codes, keyed by normalized value. Falls back to an
 * exact match on `code` when the migration is not applied (weaker check).
 */
async function lookupExisting(
  supabase: ServerSupabase,
  codes: PreparedCode[],
  state: LookupState
): Promise<Map<string, ExistingCode>> {
  const found = new Map<string, ExistingCode>();

  // Keyed on the longer of the two possible filter values (raw code may
  // contain spaces) so the same chunks work for both lookup modes.
  const parts = chunkForInFilter(codes, (c) => (c.code.length > c.normalized.length ? c.code : c.normalized));
  for (const part of parts) {
    if (!state.legacySchema) {
      const { data, error } = await supabase
        .from("gift_codes")
        .select("code_normalized, status, product_id")
        .in(
          "code_normalized",
          part.map((c) => c.normalized)
        );

      if (!error) {
        for (const row of (data ?? []) as { code_normalized: string; status: string; product_id: string }[]) {
          found.set(row.code_normalized, { status: row.status, product_id: row.product_id });
        }
        continue;
      }
      if (!isMissingColumnError(error)) throw new GiftCodeStoreError("lookup", error);
      state.legacySchema = true;
      console.warn("[gift-codes] code_normalized column missing, falling back to exact code match");
    }

    const { data, error } = await supabase
      .from("gift_codes")
      .select("code, status, product_id")
      .in(
        "code",
        part.map((c) => c.code)
      );
    if (error) throw new GiftCodeStoreError("lookup", error);
    for (const row of (data ?? []) as { code: string; status: string; product_id: string }[]) {
      found.set(normalizeGiftCode(row.code), { status: row.status, product_id: row.product_id });
    }
  }

  return found;
}

export class GiftCodeStoreError extends Error {
  readonly pgCode?: string;
  constructor(stage: string, error: PgError) {
    super(`gift_codes ${stage} failed`);
    this.pgCode = error.code;
  }
}

export interface InsertGiftCodesParams {
  productId: string;
  userId: string;
  batchReference: string | null;
  rows: GiftCodeInputRow[];
  /** Rows already rejected upstream (e.g. CSV parse errors). */
  invalid?: GiftCodeInvalid[];
}

/**
 * Validates, de-duplicates (in batch and against the database) and inserts
 * gift codes. Never exposes raw Postgres messages; unexpected database
 * failures on lookup throw GiftCodeStoreError (to be mapped to a 500).
 */
export async function insertGiftCodes(
  supabase: ServerSupabase,
  params: InsertGiftCodesParams
): Promise<GiftCodeImportResult> {
  const invalid: GiftCodeInvalid[] = [...(params.invalid ?? [])];
  const duplicates: GiftCodeDuplicate[] = [];
  const inserted: Record<string, unknown>[] = [];

  // 1. Validate + in-batch de-duplication (first occurrence wins).
  const unique = new Map<string, PreparedCode>();
  for (const row of params.rows) {
    const prepared = prepareRow(row);
    if (!("normalized" in prepared)) {
      invalid.push(prepared);
      continue;
    }
    if (unique.has(prepared.normalized)) {
      duplicates.push({ code: prepared.code, line: prepared.line, reason: "in_batch" });
      continue;
    }
    unique.set(prepared.normalized, prepared);
  }

  // 2. Codes already stored.
  const state: LookupState = { legacySchema: false };
  const candidates = [...unique.values()];
  const existing = candidates.length > 0 ? await lookupExisting(supabase, candidates, state) : new Map();

  const toInsert: PreparedCode[] = [];
  for (const c of candidates) {
    const hit = existing.get(c.normalized);
    if (hit) {
      duplicates.push({
        code: c.code,
        line: c.line,
        reason: "already_exists",
        existing_status: hit.status,
        existing_product_id: hit.product_id,
      });
    } else {
      toInsert.push(c);
    }
  }

  // 3. Insert by chunks.
  //    Normal path: INSERT ... ON CONFLICT (code_normalized) DO NOTHING via
  //    upsert(ignoreDuplicates); rows not returned were inserted concurrently
  //    by someone else -> already_exists. Non-conflict failures (unexpected)
  //    are retried row by row to isolate the faulty line.
  //    Legacy path (migration not applied): classic insert, row-by-row retry
  //    on failure, 23505 -> already_exists.
  const toRecord = (c: PreparedCode) => ({
    product_id: params.productId,
    code: c.code,
    buy_price: c.buy_price,
    batch_reference: params.batchReference,
    expires_at: c.expires_at,
    status: "available",
    ...(state.legacySchema ? {} : { created_by: params.userId }),
  });

  const raced: PreparedCode[] = [];

  const upsertIgnore = (part: PreparedCode[]) =>
    supabase
      .from("gift_codes")
      .upsert(part.map(toRecord), { onConflict: "code_normalized", ignoreDuplicates: true })
      .select();

  /** Classifies the rows of `part` from what the upsert returned. */
  const collectUpserted = (part: PreparedCode[], data: unknown) => {
    const rows = (data ?? []) as Record<string, unknown>[];
    const returned = new Set(rows.map((r) => String(r.code_normalized ?? normalizeGiftCode(String(r.code ?? "")))));
    inserted.push(...rows);
    for (const c of part) if (!returned.has(c.normalized)) raced.push(c);
  };

  const legacyInsertOne = async (c: PreparedCode): Promise<void> => {
    const { data, error } = await supabase.from("gift_codes").insert(toRecord(c)).select();
    if (!error) {
      inserted.push(...((data ?? []) as Record<string, unknown>[]));
      return;
    }
    if (error.code === UNIQUE_VIOLATION) {
      raced.push(c);
      return;
    }
    console.error("[gift-codes] row insert failed", { pgCode: error.code, line: c.line });
    invalid.push({ line: c.line, code: c.code, reason: "insert_failed" });
  };

  const legacyInsertChunk = async (part: PreparedCode[]): Promise<void> => {
    const { data, error } = await supabase.from("gift_codes").insert(part.map(toRecord)).select();
    if (!error) {
      inserted.push(...((data ?? []) as Record<string, unknown>[]));
      return;
    }
    if (error.code !== UNIQUE_VIOLATION) {
      console.error("[gift-codes] bulk insert failed, retrying row by row", {
        pgCode: error.code,
        rows: part.length,
      });
    }
    for (const c of part) await legacyInsertOne(c);
  };

  // 42P10: no unique index matching ON CONFLICT (index not created yet).
  const isSchemaNotReady = (error: PgError) => isMissingColumnError(error) || error.code === "42P10";

  for (const part of chunk(toInsert, INSERT_CHUNK_SIZE)) {
    if (state.legacySchema) {
      await legacyInsertChunk(part);
      continue;
    }

    const { data, error } = await upsertIgnore(part);
    if (!error) {
      collectUpserted(part, data);
      continue;
    }
    if (isSchemaNotReady(error)) {
      state.legacySchema = true;
      console.warn("[gift-codes] upsert on code_normalized unavailable, falling back to plain insert");
      await legacyInsertChunk(part);
      continue;
    }

    console.error("[gift-codes] bulk upsert failed, retrying row by row", {
      pgCode: error.code,
      rows: part.length,
    });
    for (const c of part) {
      const single = await upsertIgnore([c]);
      if (!single.error) {
        collectUpserted([c], single.data);
      } else if (single.error.code === UNIQUE_VIOLATION) {
        raced.push(c);
      } else {
        console.error("[gift-codes] row upsert failed", { pgCode: single.error.code, line: c.line });
        invalid.push({ line: c.line, code: c.code, reason: "insert_failed" });
      }
    }
  }

  // 4. Codes inserted concurrently by someone else in the meantime.
  if (raced.length > 0) {
    let racedExisting = new Map<string, ExistingCode>();
    try {
      racedExisting = await lookupExisting(supabase, raced, state);
    } catch {
      // Status details are best effort only.
    }
    for (const c of raced) {
      const hit = racedExisting.get(c.normalized);
      duplicates.push({
        code: c.code,
        line: c.line,
        reason: "already_exists",
        ...(hit ? { existing_status: hit.status, existing_product_id: hit.product_id } : {}),
      });
    }
  }

  // Fraud signal: attempt to re-import a code already delivered / in checkout.
  // Counts only, never the codes themselves.
  const deliveredDuplicates = duplicates.filter(
    (d) => d.existing_status === "sold" || d.existing_status === "refunded" || d.existing_status === "reserved"
  ).length;
  if (deliveredDuplicates > 0) {
    console.warn("[gift-codes] SECURITY re-import of codes already sold / refunded / reserved", {
      productId: params.productId,
      userId: params.userId,
      count: deliveredDuplicates,
    });
  }

  const byLine = (a: { line?: number }, b: { line?: number }) => (a.line ?? 0) - (b.line ?? 0);
  duplicates.sort(byLine);
  invalid.sort(byLine);

  return {
    inserted: inserted.length,
    count: inserted.length,
    data: inserted,
    duplicates,
    invalid,
  };
}

/* -------------------------------------------------------------------------- */
/* Request validation helpers                                                  */
/* -------------------------------------------------------------------------- */

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function productExists(supabase: ServerSupabase, productId: string): Promise<boolean> {
  const { data, error } = await supabase.from("products").select("id").eq("id", productId).maybeSingle();
  if (error) throw new GiftCodeStoreError("product lookup", error);
  return data !== null;
}
