import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import {
  GiftCodeStoreError,
  importResultStatus,
  insertGiftCodes,
  MAX_CSV_BYTES,
  parseGiftCodesCsv,
  productExists,
  UUID_RE,
} from "@/lib/gift-codes";

const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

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

// POST: Import codes from CSV (multipart: file, product_id, batch_reference?)
// CSV columns: code,buy_price,expires_at (header optional; `,` `;` or tab).
// Response: { inserted, count, data, duplicates, invalid }
// 201 if at least one code inserted, 409 if none (all duplicates / invalid).
export async function POST(request: Request) {
  try {
    const { isAdmin, user, supabase } = await checkAdmin();

    if (!isAdmin || !user) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    // Refuse oversized uploads before reading the body (formData() buffers
    // everything). Allowance for multipart boundaries and the other fields.
    // Without Content-Length (chunked upload), file.size is checked below.
    const declaredLength = Number(request.headers.get("content-length") ?? NaN);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_CSV_BYTES + MULTIPART_OVERHEAD_BYTES) {
      return NextResponse.json(
        { error: `CSV file too large (max ${MAX_CSV_BYTES / (1024 * 1024)} MB)` },
        { status: 400 }
      );
    }

    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return NextResponse.json({ error: "Invalid multipart body" }, { status: 400 });
    }

    const file = formData.get("file");
    const productId = formData.get("product_id");
    const batchReferenceRaw = formData.get("batch_reference");

    if (!(file instanceof Blob) || typeof productId !== "string") {
      return NextResponse.json({ error: "Missing file or product_id" }, { status: 400 });
    }

    if (!UUID_RE.test(productId)) {
      return NextResponse.json({ error: "Invalid product_id" }, { status: 400 });
    }

    if (file.size === 0) {
      return NextResponse.json({ error: "CSV file is empty" }, { status: 400 });
    }

    if (file.size > MAX_CSV_BYTES) {
      return NextResponse.json(
        { error: `CSV file too large (max ${MAX_CSV_BYTES / (1024 * 1024)} MB)` },
        { status: 400 }
      );
    }

    const batchReference =
      typeof batchReferenceRaw === "string" && batchReferenceRaw.trim() !== ""
        ? batchReferenceRaw.trim().slice(0, 200)
        : null;

    const parsed = parseGiftCodesCsv(await file.text());

    if (parsed.error) {
      return NextResponse.json({ error: parsed.error }, { status: 400 });
    }

    if (parsed.rows.length === 0 && parsed.invalid.length === 0) {
      return NextResponse.json({ error: "No codes found in CSV" }, { status: 400 });
    }

    if (!(await productExists(supabase, productId))) {
      return NextResponse.json({ error: "Unknown product_id" }, { status: 400 });
    }

    const result = await insertGiftCodes(supabase, {
      productId,
      userId: user.id,
      batchReference,
      rows: parsed.rows,
      invalid: parsed.invalid,
    });

    console.info("[admin/codes/import] import done", {
      productId,
      userId: user.id,
      rows: parsed.rows.length,
      inserted: result.inserted,
      duplicates: result.duplicates.length,
      invalid: result.invalid.length,
    });

    return NextResponse.json(result, { status: importResultStatus(result) });
  } catch (error) {
    console.error("CSV import error:", {
      pgCode: error instanceof GiftCodeStoreError ? error.pgCode : undefined,
      message: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json({ error: "Failed to import codes" }, { status: 500 });
  }
}
