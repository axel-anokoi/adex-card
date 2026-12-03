import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { z } from "zod";
import {
  GiftCodeStoreError,
  importResultStatus,
  insertGiftCodes,
  MAX_BATCH_ROWS,
  productExists,
} from "@/lib/gift-codes";

/**
 * Hard limit on the whole JSON body (5000 codes of 128 chars + prices and
 * dates fit easily). Individual codes are not length-limited by the schema:
 * a code longer than MAX_CODE_LENGTH is reported per line in `invalid`
 * (reason code_too_long) instead of rejecting the whole batch (QA B3).
 */
const MAX_BODY_BYTES = 1024 * 1024;

// Empty / blank / too long codes are accepted by the schema on purpose: they
// are reported per line in `invalid` instead of rejecting the whole request.
const addCodesSchema = z.object({
  product_id: z.string().uuid(),
  codes: z
    .array(
      z.object({
        code: z.string(),
        buy_price: z.number().nonnegative(),
        expires_at: z.string().nullable().optional(),
      })
    )
    .min(1)
    .max(MAX_BATCH_ROWS),
  batch_reference: z.string().max(200).nullable().optional(),
});

async function checkAdmin() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { isAdmin: false, user: null, supabase };
  }

  const { data: userData } = await supabase
    .from("users")
    .select("role")
    .eq("id", user.id)
    .single();

  return { isAdmin: userData?.role === "admin", user, supabase };
}

// POST: Add codes manually
// Response: { inserted, count, data, duplicates, invalid }
// 201 if at least one code inserted, 409 if none (all duplicates / invalid).
export async function POST(request: Request) {
  try {
    const { isAdmin, user, supabase } = await checkAdmin();

    if (!isAdmin || !user) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const tooLarge = () =>
      NextResponse.json({ error: `Request body too large (max ${MAX_BODY_BYTES / 1024} KB)` }, { status: 400 });

    const declaredLength = Number(request.headers.get("content-length") ?? NaN);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
      return tooLarge();
    }

    const rawBody = await request.text();
    if (Buffer.byteLength(rawBody, "utf8") > MAX_BODY_BYTES) {
      return tooLarge();
    }

    let body: unknown;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const parsed = addCodesSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid request", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const { codes, product_id, batch_reference } = parsed.data;

    if (!(await productExists(supabase, product_id))) {
      return NextResponse.json({ error: "Unknown product_id" }, { status: 400 });
    }

    const result = await insertGiftCodes(supabase, {
      productId: product_id,
      userId: user.id,
      batchReference: batch_reference?.trim() || null,
      rows: codes.map((c, index) => ({
        line: index + 1,
        code: c.code,
        buy_price: c.buy_price,
        expires_at: c.expires_at ?? null,
      })),
    });

    console.info("[admin/codes/manual] import done", {
      productId: product_id,
      userId: user.id,
      submitted: codes.length,
      inserted: result.inserted,
      duplicates: result.duplicates.length,
      invalid: result.invalid.length,
    });

    return NextResponse.json(result, { status: importResultStatus(result) });
  } catch (error) {
    console.error("Add codes error:", {
      pgCode: error instanceof GiftCodeStoreError ? error.pgCode : undefined,
      message: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json({ error: "Failed to add codes" }, { status: 500 });
  }
}
