import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";

export type AdminRefundResult =
  | {
      ok: true;
      body: {
        purchase_id: string;
        status: "refunded";
        released_codes: number;
        refunded_codes: number;
        delivered: boolean;
      };
    }
  | { ok: false; httpStatus: 400 | 404 | 409 | 500; error: string };

/**
 * Single refund path for admins (L3-02): PATCH /api/admin/purchases/[id]
 * with status "refunded", POST /api/admin/purchases/[id]/refund and
 * POST /api/admin/refunds/[id]/process all call public.admin_refund_purchase
 * (service_role, locked, search_path ''). Delivered codes become
 * "refunded" (never resold); codes of a never-delivered order are detached
 * and put back on sale.
 */
export async function refundPurchaseAsAdmin(params: {
  purchaseId: string;
  adminId: string;
  reason?: string | null;
  refundRequestId?: string | null;
  amount?: number | null;
}): Promise<AdminRefundResult> {
  const supabase = createAdminClient();
  const { data, error } = await supabase.rpc("admin_refund_purchase", {
    p_purchase_id: params.purchaseId,
    p_admin_id: params.adminId,
    p_reason: params.reason ?? null,
    p_refund_request_id: params.refundRequestId ?? null,
    p_amount: params.amount ?? null,
  });

  if (error) {
    const msg = error.message ?? "";
    if (msg.includes("purchase_not_found")) {
      return { ok: false, httpStatus: 404, error: "Commande introuvable" };
    }
    if (msg.includes("refund_request_not_found")) {
      return { ok: false, httpStatus: 404, error: "Demande de remboursement introuvable" };
    }
    if (msg.includes("purchase_already_refunded")) {
      return { ok: false, httpStatus: 409, error: "Commande déjà remboursée" };
    }
    if (msg.includes("refund_request_not_approved")) {
      return { ok: false, httpStatus: 409, error: "La demande doit être approuvée avant d'être traitée" };
    }
    if (msg.includes("reason_too_long") || msg.includes("invalid_amount")) {
      return { ok: false, httpStatus: 400, error: "Requête invalide" };
    }
    console.error("admin_refund_purchase error", { code: error.code });
    return { ok: false, httpStatus: 500, error: "Erreur lors du remboursement" };
  }

  const r = data as {
    purchase_id: string;
    released_codes: number;
    refunded_codes: number;
    delivered: boolean;
  };
  return {
    ok: true,
    body: {
      purchase_id: r.purchase_id,
      status: "refunded",
      released_codes: Number(r.released_codes ?? 0),
      refunded_codes: Number(r.refunded_codes ?? 0),
      delivered: Boolean(r.delivered),
    },
  };
}
