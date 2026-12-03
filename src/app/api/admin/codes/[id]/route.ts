import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { z } from "zod";
import { parseExpiresAt, UUID_RE } from "@/lib/gift-codes";

// `code` and `created_by` are intentionally not updatable (zod strips them).
const updateCodeSchema = z.object({
  buy_price: z.number().nonnegative().optional(),
  expires_at: z.string().nullable().optional(),
  status: z.enum(["available", "sold", "reserved", "refunded", "expired"]).optional(),
});

/**
 * Manual status changes allowed through the admin API: only between
 * "available" and "expired", on a code that was never delivered.
 * sold / reserved / refunded are owned by the checkout, finalization and
 * refund flows (and "sold" requires a buyer). A delivered code (sold /
 * refunded) can never go back on sale; the database enforces it too
 * (trigger trg_gift_codes_guard_resale).
 */
const MANUALLY_SETTABLE_STATUSES = ["available", "expired"] as const;
type ManualStatus = (typeof MANUALLY_SETTABLE_STATUSES)[number];

function isManualStatus(value: string): value is ManualStatus {
  return (MANUALLY_SETTABLE_STATUSES as readonly string[]).includes(value);
}

/**
 * Error contract shared by PUT and DELETE: { error: string, code: string }.
 * Codes: forbidden (403), not_found (404), invalid_request (400, PUT only),
 * status_not_settable (400, PUT only), status_locked (409),
 * code_referenced (409, DELETE only), internal_error (500).
 */
type ErrorCode =
  | "forbidden"
  | "not_found"
  | "invalid_request"
  | "status_not_settable"
  | "status_locked"
  | "code_referenced"
  | "internal_error";

function apiError(status: number, code: ErrorCode, error: string, extra?: Record<string, unknown>) {
  return NextResponse.json({ error, code, ...extra }, { status });
}

interface RouteContext {
  params: Promise<{ id: string }>;
}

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

// PUT: Update a code (buy_price, expires_at, status available <-> expired)
export async function PUT(request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const { isAdmin, supabase } = await checkAdmin();

    if (!isAdmin || !supabase) {
      return apiError(403, "forbidden", "Forbidden");
    }

    if (!UUID_RE.test(id)) {
      return apiError(400, "invalid_request", "Invalid code id");
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return apiError(400, "invalid_request", "Invalid JSON body");
    }

    const parsed = updateCodeSchema.safeParse(body);

    if (!parsed.success) {
      return apiError(400, "invalid_request", "Invalid request", { details: parsed.error.flatten() });
    }

    const update: { buy_price?: number; expires_at?: string | null; status?: ManualStatus } = {};

    if (parsed.data.buy_price !== undefined) update.buy_price = parsed.data.buy_price;

    if (parsed.data.expires_at !== undefined) {
      const expiresAt = parseExpiresAt(parsed.data.expires_at);
      if (expiresAt === undefined) {
        return apiError(400, "invalid_request", "Invalid expires_at");
      }
      update.expires_at = expiresAt;
    }

    const { data: current, error: readError } = await supabase
      .from("gift_codes")
      .select("status, sold_at, sold_to_user_id")
      .eq("id", id)
      .maybeSingle();

    if (readError) {
      console.error("Code update error:", { stage: "read", pgCode: readError.code });
      return apiError(500, "internal_error", "Failed to update code");
    }

    if (!current) {
      return apiError(404, "not_found", "Code not found");
    }

    const targetStatus = parsed.data.status;
    const statusChanges = targetStatus !== undefined && targetStatus !== current.status;

    if (statusChanges) {
      if (!isManualStatus(targetStatus)) {
        return apiError(400, "status_not_settable", `Status '${targetStatus}' cannot be set manually`);
      }
      const delivered = current.sold_at !== null || current.sold_to_user_id !== null;
      if (!isManualStatus(current.status) || delivered) {
        console.warn("[admin/codes] SECURITY refused status change on delivered / in-flight code", {
          codeId: id,
          from: current.status,
          to: targetStatus,
        });
        return apiError(409, "status_locked", `A '${current.status}' code cannot change status`);
      }
      update.status = targetStatus;
    }

    if (Object.keys(update).length === 0) {
      return apiError(400, "invalid_request", "Nothing to update");
    }

    let query = supabase.from("gift_codes").update(update).eq("id", id);
    // Guards against a concurrent reservation / sale between read and write.
    if (statusChanges) query = query.in("status", [...MANUALLY_SETTABLE_STATUSES]);

    const { data, error } = await query.select();

    if (error) {
      if (error.message?.includes("gift_code_resale_forbidden")) {
        return apiError(409, "status_locked", "A delivered code cannot be put back on sale");
      }
      console.error("Code update error:", { stage: "update", pgCode: error.code });
      return apiError(500, "internal_error", "Failed to update code");
    }

    if (!data || data.length === 0) {
      return apiError(409, "status_locked", "Code status changed meanwhile, reload and retry");
    }

    return NextResponse.json(data[0]);
  } catch (error) {
    console.error("Code update error:", {
      message: error instanceof Error ? error.message : String(error),
    });
    return apiError(500, "internal_error", "Failed to update code");
  }
}

// DELETE: Delete a code (available codes only)
// Errors: { error, code } with code in not_found (404), status_locked (409),
// code_referenced (409), forbidden (403), internal_error (500).
export async function DELETE(_: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const { isAdmin, supabase } = await checkAdmin();

    if (!isAdmin || !supabase) {
      return apiError(403, "forbidden", "Forbidden");
    }

    // A malformed id cannot exist.
    if (!UUID_RE.test(id)) {
      return apiError(404, "not_found", "Code not found");
    }

    const { data: current, error: readError } = await supabase
      .from("gift_codes")
      .select("status")
      .eq("id", id)
      .maybeSingle();

    if (readError) {
      console.error("Code deletion error:", { stage: "read", pgCode: readError.code });
      return apiError(500, "internal_error", "Failed to delete code");
    }

    if (!current) {
      return apiError(404, "not_found", "Code not found");
    }

    if (current.status !== "available") {
      return apiError(409, "status_locked", "Only available codes can be deleted");
    }

    // Conditional delete: no-op if the code was reserved / sold meanwhile.
    const { data, error } = await supabase
      .from("gift_codes")
      .delete()
      .eq("id", id)
      .eq("status", "available")
      .select("id");

    if (error) {
      if (error.code === "23503") {
        // Still referenced by a purchase item (e.g. cancelled order).
        return apiError(409, "code_referenced", "Code is referenced by an order and cannot be deleted");
      }
      console.error("Code deletion error:", { stage: "delete", pgCode: error.code });
      return apiError(500, "internal_error", "Failed to delete code");
    }

    if (!data || data.length === 0) {
      return apiError(409, "status_locked", "Code status changed meanwhile, reload and retry");
    }

    return NextResponse.json({ message: "Code deleted" }, { status: 200 });
  } catch (error) {
    console.error("Code deletion error:", {
      message: error instanceof Error ? error.message : String(error),
    });
    return apiError(500, "internal_error", "Failed to delete code");
  }
}
