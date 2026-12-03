import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendPurchaseConfirmationEmail } from "@/app/api/checkout/route";
import {
  checkGeniusPayTransaction,
  fetchGeniusPayTransaction,
  type GeniusPayTransaction,
} from "@/lib/payments/geniuspay";

interface PurchaseResult {
  purchase_id: string;
  status?: "paid" | "pending_manual_review";
  customer_email: string | null;
  customer_name: string;
  total_amount: number;
  codes: Array<{ code: string; product_name: string; unit_price: number }>;
}

export type VerifyOutcome =
  | { kind: "unavailable" }
  | { kind: "not_found" }
  | { kind: "mismatch" }
  | { kind: "status"; status: string };

/**
 * Re-reads a GeniusPay transaction server-side and acts on it (shared by
 * /api/purchases/[id]/verify and the legacy /api/payment/verify).
 * The transaction must match the purchase (stored reference,
 * metadata.purchase_id, XOF, amount) before anything is finalized or
 * cancelled. Codes are never returned here.
 *   - completed            → finalize_purchase (service_role) + email,
 *                            or "pending_manual_review" when paid too late
 *                            without stock (S5-01)
 *   - failed / cancelled   → cancel_purchase
 *   - pending / processing → current status
 */
export async function verifyGeniusPayPurchase(
  pid: string,
  reference: string,
): Promise<VerifyOutcome> {
  if (!process.env.GENIUSPAY_PUBLIC_KEY || !process.env.GENIUSPAY_SECRET_KEY) {
    return { kind: "unavailable" };
  }

  const supabase = createAdminClient();

  const { data: purchase, error: purchaseError } = await supabase
    .from("purchases")
    .select("id, status, total_amount, geniuspay_reference")
    .eq("id", pid)
    .maybeSingle();

  if (purchaseError || !purchase) {
    return { kind: "not_found" };
  }

  if (purchase.status === "paid" || purchase.status === "refunded") {
    return { kind: "status", status: purchase.status };
  }

  let gpTx: GeniusPayTransaction | null = null;
  try {
    gpTx = await fetchGeniusPayTransaction(reference);
  } catch {
    console.error("verify: GeniusPay fetch error", { pid });
    return { kind: "status", status: purchase.status ?? "pending" };
  }
  if (!gpTx) {
    return { kind: "status", status: purchase.status ?? "pending" };
  }

  const check = checkGeniusPayTransaction(gpTx, purchase, reference);
  if (!check.ok) {
    console.warn("verify: transaction does not match purchase", { pid, reason: check.reason });
    return { kind: "mismatch" };
  }

  const gpStatus = gpTx.status;

  if (gpStatus === "completed") {
    const { data: finalized, error: finalizeError } = await supabase.rpc(
      "finalize_purchase",
      { p_purchase_id: pid, p_geniuspay_reference: reference },
    );

    if (finalizeError) {
      // Could be a race with the webhook — refetch to check the real status
      console.error("verify: finalize_purchase error", { code: finalizeError.code, pid });
      const { data: refetched } = await supabase
        .from("purchases")
        .select("status")
        .eq("id", pid)
        .maybeSingle();
      return { kind: "status", status: refetched?.status === "paid" ? "paid" : "pending" };
    }

    const result = finalized as PurchaseResult;
    if (result?.status === "pending_manual_review") {
      console.warn("verify: late payment, manual review", { pid });
      return { kind: "status", status: "pending_manual_review" };
    }

    let emailTo = result?.customer_email;
    if (!emailTo && result?.purchase_id) {
      const { data: pd } = await supabase
        .from("purchases")
        .select("customer_email, user:user_id(email)")
        .eq("id", result.purchase_id)
        .single();
      const rawUser = pd?.user;
      const userEmail = ((Array.isArray(rawUser) ? rawUser[0] : rawUser) as { email?: string } | null)?.email ?? null;
      emailTo = pd?.customer_email || userEmail || null;
    }
    if (emailTo) {
      // Awaited (F-14): a fire-and-forget promise can be dropped on serverless
      try {
        await sendPurchaseConfirmationEmail(emailTo, { ...result, customer_email: emailTo });
      } catch {
        console.error("verify: confirmation email failed", { pid });
      }
    }
    return { kind: "status", status: "paid" };
  }

  if (gpStatus === "failed" || gpStatus === "cancelled") {
    const { error: cancelError } = await supabase.rpc("cancel_purchase", { p_purchase_id: pid });
    if (cancelError) {
      console.error("verify: cancel_purchase error", { code: cancelError.code, pid });
    }
    return { kind: "status", status: gpStatus };
  }

  return { kind: "status", status: gpStatus ?? purchase.status ?? "pending" };
}
