// Shared display config for purchase (order) statuses in the admin dashboard.
// Keep labels in sync with the DB enum `purchase_status`
// (pending | paid | failed | refunded | pending_manual_review).

export interface PurchaseStatusStyle {
  label: string;
  /** Longer explanation, used as tooltip / screen reader hint. */
  description: string;
  bg: string;
  color: string;
}

export const PURCHASE_STATUS_STYLES: Record<string, PurchaseStatusStyle> = {
  paid: {
    label: "Payé",
    description: "Paiement confirmé, codes livrés.",
    bg: "rgba(16,185,129,0.12)",
    color: "#10b981",
  },
  pending: {
    label: "En attente",
    description: "Paiement pas encore confirmé par le prestataire.",
    bg: "rgba(245,158,11,0.12)",
    color: "#f59e0b",
  },
  pending_manual_review: {
    label: "Revue manuelle",
    description: "Paiement reçu mais stock insuffisant : codes non livrés, action admin requise.",
    bg: "rgba(99,102,241,0.14)",
    color: "#818cf8",
  },
  failed: {
    label: "Échoué",
    description: "Paiement échoué ou annulé.",
    bg: "rgba(239,68,68,0.12)",
    color: "#ef4444",
  },
  refunded: {
    label: "Remboursé",
    description: "Commande remboursée.",
    bg: "color-mix(in srgb, var(--text) 8%, transparent)",
    color: "var(--text-muted)",
  },
};

export function getPurchaseStatusStyle(status: string): PurchaseStatusStyle {
  return (
    PURCHASE_STATUS_STYLES[status] ?? {
      label: status,
      description: status,
      bg: "rgba(255,255,255,0.05)",
      color: "var(--text-muted)",
    }
  );
}

/** Filter options for status <select>, in display order. */
export const PURCHASE_STATUS_OPTIONS: Array<{ value: string; label: string }> = [
  "paid",
  "pending",
  "pending_manual_review",
  "failed",
  "refunded",
].map((value) => ({ value, label: PURCHASE_STATUS_STYLES[value].label }));
