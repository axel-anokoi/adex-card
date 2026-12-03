import "server-only";

export const GENIUSPAY_BASE_URL = "https://pay.genius.ci/api/v1/merchant";

export interface GeniusPayTransaction {
  id?: number;
  reference?: string;
  amount?: number | string;
  currency?: string;
  status?: "pending" | "processing" | "completed" | "failed" | "cancelled" | "refunded";
  payment_method?: string;
  customer?: { name?: string; email?: string; phone?: string };
  metadata?: { purchase_id?: string };
  created_at?: string;
  completed_at?: string;
}

export interface PurchaseForPaymentCheck {
  id: string;
  total_amount: number | string;
  geniuspay_reference: string | null;
}

export type PaymentCheck = { ok: true } | { ok: false; reason: string };

/**
 * Fetches a transaction from the GeniusPay merchant API (server-side only).
 * Returns null when the API is unreachable or answers without data.
 */
export async function fetchGeniusPayTransaction(
  reference: string,
): Promise<GeniusPayTransaction | null> {
  const publicKey = process.env.GENIUSPAY_PUBLIC_KEY;
  const secretKey = process.env.GENIUSPAY_SECRET_KEY;
  if (!publicKey || !secretKey) {
    throw new Error("GeniusPay credentials are not configured");
  }

  const res = await fetch(
    `${GENIUSPAY_BASE_URL}/payments/${encodeURIComponent(reference)}`,
    {
      headers: {
        "X-API-Key": publicKey,
        "X-API-Secret": secretKey,
        "Content-Type": "application/json",
      },
      cache: "no-store",
    },
  );

  if (!res.ok) {
    console.error("GeniusPay transaction lookup failed", { status: res.status, reference });
    return null;
  }

  const body = (await res.json()) as { success?: boolean; data?: GeniusPayTransaction };
  return body.success && body.data ? body.data : null;
}

/**
 * Checks that a GeniusPay transaction really pays for the given purchase:
 * same reference as the one created at checkout, same purchase id in the
 * metadata, XOF currency and an amount covering the purchase total.
 * Does NOT check the status (callers branch on it).
 */
export function checkGeniusPayTransaction(
  tx: GeniusPayTransaction,
  purchase: PurchaseForPaymentCheck,
  reference: string,
): PaymentCheck {
  if (tx.reference && tx.reference !== reference) {
    return { ok: false, reason: "transaction_reference_mismatch" };
  }

  if (purchase.geniuspay_reference && purchase.geniuspay_reference !== reference) {
    return { ok: false, reason: "purchase_reference_mismatch" };
  }

  const txPurchaseId = tx.metadata?.purchase_id;
  if (txPurchaseId && txPurchaseId !== purchase.id) {
    return { ok: false, reason: "purchase_id_mismatch" };
  }
  // Without a stored reference, the signed provider metadata is the only link.
  if (!purchase.geniuspay_reference && txPurchaseId !== purchase.id) {
    return { ok: false, reason: "purchase_not_linked_to_transaction" };
  }

  if (tx.currency && tx.currency.toUpperCase() !== "XOF") {
    return { ok: false, reason: "currency_mismatch" };
  }

  const paid = Number(tx.amount);
  const expected = Math.round(Number(purchase.total_amount));
  if (!Number.isFinite(paid) || !Number.isFinite(expected) || paid < expected) {
    return { ok: false, reason: "amount_mismatch" };
  }

  return { ok: true };
}
