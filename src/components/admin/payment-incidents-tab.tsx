"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/lib/supabase/client";
import { adminRequest, readJsonSafe, type AdminActionResult } from "./admin-api-error";
import { getPurchaseStatusStyle } from "./purchase-status";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface PaymentIncident {
  id: string;
  purchase_id: string;
  kind: string;
  status: string;
  payment_reference: string | null;
  missing_codes: number;
  details: Record<string, unknown> | null;
  admin_note?: string | null;
  created_at: string;
  resolved_at: string | null;
  /** Embedded by GET /api/admin/payment-incidents (absent on the direct read fallback). */
  purchase?: {
    id: string;
    status: string;
    total_amount: number;
    payment_method: string | null;
    customer_name: string | null;
    customer_email: string | null;
    customer_phone: string | null;
    geniuspay_reference: string | null;
    created_at: string;
  } | null;
}

/** Minimal purchase shape needed here (compatible with the admin page data). */
export interface IncidentPurchase {
  id: string;
  total_amount: number;
  status: string;
  payment_method: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  customer_email: string | null;
  created_at: string;
  user: { email: string; nom: string | null; prenoms: string | null; telephone: string | null } | null;
  purchase_items: Array<{
    id: string;
    quantity: number;
    product: {
      amount: number;
      category: { name: string } | null;
    } | null;
  }>;
}

export type IncidentsSource = "api" | "supabase";

interface IncidentsState {
  incidents: PaymentIncident[];
  loading: boolean;
  error: string | null;
  source: IncidentsSource | null;
  reload: () => Promise<void>;
}

const INCIDENT_COLUMNS =
  "id, purchase_id, kind, status, payment_reference, missing_codes, details, created_at, resolved_at";

function extractIncidents(body: unknown): PaymentIncident[] | null {
  if (Array.isArray(body)) return body as PaymentIncident[];
  if (body && typeof body === "object") {
    const b = body as { data?: unknown; incidents?: unknown };
    if (Array.isArray(b.data)) return b.data as PaymentIncident[];
    if (Array.isArray(b.incidents)) return b.incidents as PaymentIncident[];
  }
  return null;
}

/**
 * Loads open payment incidents.
 * 1. `GET /api/admin/payment-incidents?status=open` when the route exists;
 * 2. otherwise (404) a direct read of `payment_incidents` with the admin's
 *    session: RLS `payment_incidents_admin_read` only lets admins read it.
 */
type IncidentsLoad =
  | { ok: true; incidents: PaymentIncident[]; source: IncidentsSource }
  | { ok: false; error: string };

async function loadOpenIncidents(): Promise<IncidentsLoad> {
  try {
    const res = await fetch("/api/admin/payment-incidents?status=open&limit=100", { cache: "no-store" });
    if (res.ok) {
      const list = extractIncidents(await readJsonSafe(res));
      if (list) return { ok: true, incidents: list.filter((i) => i.status === "open"), source: "api" };
    } else if (res.status === 401 || res.status === 403) {
      return { ok: false, error: "Accès refusé : reconnectez-vous avec un compte administrateur." };
    }
    // 404 (route not deployed yet) or any other failure: try the direct read.
  } catch {
    // network error on the route: try the direct read
  }

  if (!supabase) {
    return { ok: false, error: "Configuration Supabase absente : impossible de charger les incidents." };
  }
  const { data, error } = await supabase
    .from("payment_incidents")
    .select(INCIDENT_COLUMNS)
    .eq("status", "open")
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) {
    const missingTable = error.code === "42P01" || error.code === "PGRST205";
    return {
      ok: false,
      error: missingTable
        ? "La table des incidents n'existe pas encore (migration non appliquée). Seules les commandes en revue manuelle sont listées."
        : "Impossible de charger les incidents de paiement. Réessayez.",
    };
  }
  return { ok: true, incidents: (data ?? []) as PaymentIncident[], source: "supabase" };
}

export function usePaymentIncidents(): IncidentsState {
  const [incidents, setIncidents] = useState<PaymentIncident[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [source, setSource] = useState<IncidentsSource | null>(null);

  const apply = useCallback((result: IncidentsLoad) => {
    if (result.ok) {
      setIncidents(result.incidents);
      setSource(result.source);
      setError(null);
    } else {
      setIncidents([]);
      setError(result.error);
    }
    setLoading(false);
  }, []);

  const reload = useCallback(async () => {
    setLoading(true);
    apply(await loadOpenIncidents());
  }, [apply]);

  useEffect(() => {
    let active = true;
    void loadOpenIncidents().then((result) => {
      if (active) apply(result);
    });
    return () => {
      active = false;
    };
  }, [apply]);

  return { incidents, loading, error, source, reload };
}

// ─── Rows ─────────────────────────────────────────────────────────────────────

export interface IncidentRow {
  purchaseId: string;
  incident: PaymentIncident | null;
  purchase: IncidentPurchase | null;
  /** True while the admin still has something to do (finalize or refund). */
  needsAction: boolean;
}

export function buildIncidentRows(
  incidents: PaymentIncident[],
  purchases: IncidentPurchase[],
  extraPurchases: Record<string, IncidentPurchase> = {},
): IncidentRow[] {
  const byId = new Map(purchases.map((p) => [p.id, p]));
  const rows = new Map<string, IncidentRow>();

  for (const incident of incidents) {
    if (incident.status !== "open" || rows.has(incident.purchase_id)) continue;
    const embedded = incident.purchase
      ? { ...incident.purchase, user: null, purchase_items: [] }
      : null;
    const purchase = byId.get(incident.purchase_id) ?? extraPurchases[incident.purchase_id] ?? embedded;
    rows.set(incident.purchase_id, { purchaseId: incident.purchase_id, incident, purchase, needsAction: false });
  }
  for (const purchase of purchases) {
    if (purchase.status === "pending_manual_review" && !rows.has(purchase.id)) {
      rows.set(purchase.id, { purchaseId: purchase.id, incident: null, purchase, needsAction: false });
    }
  }

  return [...rows.values()]
    .map((row) => ({
      ...row,
      // An open incident on a refunded / paid order is history, not a to-do.
      needsAction: !row.purchase || !["refunded", "paid"].includes(row.purchase.status),
    }))
    .sort((a, b) => {
      if (a.needsAction !== b.needsAction) return a.needsAction ? -1 : 1;
      const da = a.incident?.created_at ?? a.purchase?.created_at ?? "";
      const db = b.incident?.created_at ?? b.purchase?.created_at ?? "";
      return db.localeCompare(da);
    });
}

export function countIncidentsToHandle(incidents: PaymentIncident[], purchases: IncidentPurchase[]): number {
  return buildIncidentRows(incidents, purchases).filter((r) => r.needsAction).length;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmt(n: number) {
  return n.toLocaleString("fr-FR") + " FCFA";
}

function shortId(id: string) {
  return id.slice(0, 8).toUpperCase();
}

function customerName(p: IncidentPurchase | null): string {
  if (!p) return "Client inconnu";
  const fromUser = [p.user?.prenoms, p.user?.nom].filter(Boolean).join(" ");
  return fromUser || p.customer_name || p.user?.email || p.customer_email || "Client inconnu";
}

function productsSummary(p: IncidentPurchase | null): string {
  if (!p || p.purchase_items.length === 0) return "—";
  const groups = new Map<string, number>();
  for (const item of p.purchase_items) {
    const label = `${item.product?.category?.name ?? "Produit"} ${item.product?.amount?.toLocaleString("fr-FR") ?? "?"} FCFA`;
    groups.set(label, (groups.get(label) ?? 0) + item.quantity);
  }
  return [...groups.entries()].map(([label, qty]) => `${label} × ${qty}`).join(", ");
}

function incidentAmount(row: IncidentRow): number | null {
  if (row.purchase) return row.purchase.total_amount;
  const fromDetails = row.incident?.details?.total_amount;
  return typeof fromDetails === "number" ? fromDetails : null;
}

const KIND_LABELS: Record<string, string> = {
  late_payment_no_stock: "Paiement reçu, stock insuffisant",
  late_payment_reallocated: "Paiement tardif, codes remplacés",
  late_payment_same_codes: "Paiement tardif, codes d'origine",
  paid_after_admin_decision: "Payée après un statut posé à la main (échec ou revue)",
};

function paymentReference(row: IncidentRow): string | null {
  return row.incident?.payment_reference || row.incident?.purchase?.geniuspay_reference || null;
}

type RowFeedback = { tone: "success" | "error" | "info"; text: string };

// ─── Component ────────────────────────────────────────────────────────────────

interface PaymentIncidentsTabProps {
  purchases: IncidentPurchase[];
  incidents: IncidentsState;
  /** Called after a successful finalization or refund so the page updates its data. */
  onPurchaseStatusChange: (purchaseId: string, status: string) => void;
  /**
   * Server refund (L3-02): `POST /api/admin/purchases/[id]/refund`. The route marks the
   * order refunded, releases its codes and closes its open incidents in one call.
   */
  onRefund: (purchaseId: string, reason?: string) => Promise<AdminActionResult>;
}

export function PaymentIncidentsTab({
  purchases,
  incidents,
  onPurchaseStatusChange,
  onRefund,
}: PaymentIncidentsTabProps) {
  const [extraPurchases, setExtraPurchases] = useState<Record<string, IncidentPurchase>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmRefund, setConfirmRefund] = useState<string | null>(null);
  const [refundReason, setRefundReason] = useState("");
  const [closing, setClosing] = useState<string | null>(null);
  const [closeNote, setCloseNote] = useState("");
  const [feedback, setFeedback] = useState<Record<string, RowFeedback>>({});
  const requestedPurchases = useRef(new Set<string>());

  const rows = useMemo(
    () => buildIncidentRows(incidents.incidents, purchases, extraPurchases),
    [incidents.incidents, purchases, extraPurchases],
  );
  const toHandle = rows.filter((r) => r.needsAction).length;

  // Incidents on orders older than the page's purchase list: load their details (items) one by one.
  useEffect(() => {
    const missing = rows
      .filter((r) => (!r.purchase || r.purchase.purchase_items.length === 0) && !requestedPurchases.current.has(r.purchaseId))
      .map((r) => r.purchaseId);
    if (missing.length === 0) return;
    missing.forEach((id) => requestedPurchases.current.add(id));
    void Promise.all(
      missing.map(async (id) => {
        try {
          const res = await fetch(`/api/admin/purchases/${encodeURIComponent(id)}`);
          if (!res.ok) return null;
          const body = (await readJsonSafe(res)) as { data?: IncidentPurchase } | null;
          return body?.data ? ([id, body.data] as const) : null;
        } catch {
          return null;
        }
      }),
    ).then((entries) => {
      const found = entries.filter((e): e is readonly [string, IncidentPurchase] => e !== null);
      if (found.length > 0) {
        setExtraPurchases((prev) => ({ ...prev, ...Object.fromEntries(found) }));
      }
    });
  }, [rows]);

  const setRowFeedback = (id: string, fb: RowFeedback | null) =>
    setFeedback((prev) => {
      const next = { ...prev };
      if (fb) next[id] = fb;
      else delete next[id];
      return next;
    });

  const updateLocalStatus = (id: string, status: string) => {
    onPurchaseStatusChange(id, status);
    setExtraPurchases((prev) => (prev[id] ? { ...prev, [id]: { ...prev[id], status } } : prev));
  };

  const handleFinalize = async (row: IncidentRow) => {
    const reference = paymentReference(row);
    if (!reference) return;
    setBusy(row.purchaseId);
    setRowFeedback(row.purchaseId, { tone: "info", text: "Finalisation en cours…" });
    const result = await adminRequest(
      "/api/admin/geniuspay-payments",
      {
        method: "PATCH",
        body: { action: "finalize", purchase_id: row.purchaseId, geniuspay_reference: reference },
      },
      { conflictFallback: "Finalisation refusée : vérifiez le stock et le paiement chez GeniusPay." },
    );
    setBusy(null);
    if (result.ok) {
      setRowFeedback(row.purchaseId, {
        tone: "success",
        text: "Commande finalisée : les codes sont livrés et l'email a été envoyé au client.",
      });
      updateLocalStatus(row.purchaseId, "paid");
      await incidents.reload();
      return;
    }
    const stockStillMissing = result.status === 409 && result.body?.status === "pending_manual_review";
    setRowFeedback(row.purchaseId, {
      tone: "error",
      text: stockStillMissing
        ? `Stock toujours insuffisant. ${result.message}`
        : result.message,
    });
  };

  const closeIncident = (incidentId: string, note: string) =>
    adminRequest(
      `/api/admin/payment-incidents/${encodeURIComponent(incidentId)}`,
      { method: "PATCH", body: { status: "resolved", ...(note.trim() ? { admin_note: note.trim().slice(0, 2000) } : {}) } },
      { conflictFallback: "Cet incident est déjà clos." },
    );

  const handleRefund = async (row: IncidentRow) => {
    setBusy(row.purchaseId);
    const result = await onRefund(row.purchaseId, refundReason.trim() || undefined);
    setBusy(null);
    setConfirmRefund(null);
    setRefundReason("");
    if (!result.ok) {
      setRowFeedback(row.purchaseId, { tone: "error", text: `Remboursement non enregistré. ${result.message}` });
      if (result.status === 409) await incidents.reload();
      return;
    }
    updateLocalStatus(row.purchaseId, "refunded");
    const released = Number(result.body?.released_codes);
    const releasedText = Number.isFinite(released)
      ? released === 0
        ? "aucun code n'était à remettre en stock"
        : `${released} code${released > 1 ? "s" : ""} remis en stock`
      : "codes remis en stock";
    setRowFeedback(row.purchaseId, {
      tone: "success",
      text: `Commande remboursée : ${releasedText}, incident clos.`,
    });
    await incidents.reload();
  };

  const handleClose = async (row: IncidentRow) => {
    if (!row.incident) return;
    setBusy(row.purchaseId);
    const result = await closeIncident(row.incident.id, closeNote);
    setBusy(null);
    if (result.ok) {
      setClosing(null);
      setCloseNote("");
      setRowFeedback(row.purchaseId, { tone: "success", text: "Incident clos." });
      await incidents.reload();
      return;
    }
    setRowFeedback(row.purchaseId, { tone: "error", text: result.message });
    if (result.status === 409) await incidents.reload();
  };

  return (
    <section aria-labelledby="incidents-title" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Intro */}
      <div
        style={{
          borderRadius: 14, border: "1px solid var(--border)",
          background: "color-mix(in srgb, var(--bg2) 70%, transparent)", padding: "16px 18px",
          display: "flex", flexWrap: "wrap", alignItems: "flex-start", gap: 16,
        }}
      >
        <div style={{ flex: 1, minWidth: 240 }}>
          <h2 id="incidents-title" style={{ fontSize: 16, fontWeight: 800, color: "var(--text)", marginBottom: 6 }}>
            Incidents de paiement
          </h2>
          <p style={{ fontSize: 13, color: "var(--text-muted)", lineHeight: 1.55 }}>
            Ces clients ont payé, mais leurs codes n&apos;ont pas été livrés : le stock manquait, ou la commande
            avait été passée à la main en « Échoué » ou « Revue manuelle ». Réapprovisionnez si besoin (onglet
            Code), puis cliquez sur « Finaliser » : le paiement est revérifié chez GeniusPay, les codes sont livrés
            et l&apos;email part au client. Si vous ne pouvez pas livrer, remboursez-le. Un incident réglé hors de
            l&apos;application peut être clos avec une note.
          </p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
          <span
            style={{
              fontSize: 13, fontWeight: 700, borderRadius: 99, padding: "4px 12px",
              background: toHandle > 0 ? "rgba(239,68,68,0.12)" : "rgba(16,185,129,0.12)",
              color: toHandle > 0 ? "#ef4444" : "#10b981",
            }}
          >
            {toHandle > 0 ? `${toHandle} à traiter` : "Rien à traiter"}
          </span>
          <button
            type="button"
            onClick={() => void incidents.reload()}
            disabled={incidents.loading}
            aria-busy={incidents.loading}
            style={{
              padding: "8px 14px", borderRadius: 10, border: "1px solid var(--border)",
              background: "transparent", color: "var(--text-muted)", fontSize: 13,
              cursor: incidents.loading ? "not-allowed" : "pointer", opacity: incidents.loading ? 0.6 : 1,
            }}
          >
            {incidents.loading ? "Chargement…" : "↻ Actualiser"}
          </button>
        </div>
      </div>

      {incidents.error && (
        <div
          role="alert"
          style={{
            padding: "10px 14px", borderRadius: 10, background: "rgba(239,68,68,0.1)",
            border: "1px solid rgba(239,68,68,0.3)", fontSize: 13, color: "#ef4444",
          }}
        >
          {incidents.error}
        </div>
      )}

      {!incidents.loading && rows.length === 0 && !incidents.error && (
        <p style={{ textAlign: "center", padding: "48px 0", color: "var(--text-muted)", fontSize: 14 }}>
          Aucun incident ouvert. Tous les paiements reçus ont été livrés.
        </p>
      )}

      {rows.length > 0 && (
        <ul style={{ display: "flex", flexDirection: "column", gap: 10, listStyle: "none", padding: 0, margin: 0 }}>
          {rows.map((row) => {
            const p = row.purchase;
            const status = p ? getPurchaseStatusStyle(p.status) : null;
            const reference = paymentReference(row);
            const amount = incidentAmount(row);
            const date = row.incident?.created_at ?? p?.created_at ?? null;
            const isBusy = busy === row.purchaseId;
            const fb = feedback[row.purchaseId];
            const email = p?.user?.email || p?.customer_email || null;
            const phone = p?.user?.telephone || p?.customer_phone || null;
            const titleId = `incident-${row.purchaseId}`;
            const canFinalize = row.needsAction && !!reference;
            const isConfirmingRefund = confirmRefund === row.purchaseId;
            const isClosing = closing === row.purchaseId && !!row.incident;
            const noteId = `${titleId}-note`;

            return (
              <li
                key={row.purchaseId}
                aria-labelledby={titleId}
                style={{
                  borderRadius: 14,
                  border: `1px solid ${row.needsAction ? "rgba(129,140,248,0.45)" : "var(--border)"}`,
                  background: "color-mix(in srgb, var(--bg2) 70%, transparent)",
                  padding: "14px 16px", display: "flex", flexDirection: "column", gap: 12,
                  opacity: row.needsAction ? 1 : 0.75,
                }}
              >
                {/* Header */}
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
                  <h3 id={titleId} style={{ fontSize: 13, fontWeight: 800, color: "var(--cyan)", fontFamily: "monospace" }}>
                    Commande #{shortId(row.purchaseId)}
                  </h3>
                  {status && (
                    <span
                      title={status.description}
                      style={{ fontSize: 11, fontWeight: 700, borderRadius: 6, padding: "3px 10px", background: status.bg, color: status.color }}
                    >
                      {status.label}
                    </span>
                  )}
                  {row.incident && (
                    <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                      {KIND_LABELS[row.incident.kind] ?? row.incident.kind}
                      {row.incident.missing_codes > 0 &&
                        ` · ${row.incident.missing_codes} code${row.incident.missing_codes > 1 ? "s" : ""} manquant${row.incident.missing_codes > 1 ? "s" : ""}`}
                    </span>
                  )}
                </div>

                {/* Facts */}
                <dl
                  style={{
                    display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
                    gap: "10px 16px", margin: 0,
                  }}
                >
                  {[
                    {
                      term: "Date",
                      value: date
                        ? new Date(date).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })
                        : "—",
                    },
                    {
                      term: "Client",
                      value: (
                        <>
                          <span style={{ display: "block", fontWeight: 600, color: "var(--text)" }}>{customerName(p)}</span>
                          {email && <span style={{ display: "block", fontSize: 11 }}>{email}</span>}
                          {phone && <span style={{ display: "block", fontSize: 11 }}>{phone}</span>}
                        </>
                      ),
                    },
                    { term: "Produit", value: productsSummary(p) },
                    {
                      term: "Montant",
                      value: (
                        <span style={{ fontWeight: 800, color: "var(--text)", fontVariantNumeric: "tabular-nums" }}>
                          {amount !== null ? fmt(amount) : "—"}
                        </span>
                      ),
                    },
                    {
                      term: "Référence de paiement",
                      value: (
                        <span style={{ fontFamily: "monospace", wordBreak: "break-all" }}>{reference ?? "Non renseignée"}</span>
                      ),
                    },
                  ].map(({ term, value }) => (
                    <div key={term} style={{ minWidth: 0 }}>
                      <dt style={{ fontSize: 10, color: "var(--text-faint)", textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: 2 }}>
                        {term}
                      </dt>
                      <dd style={{ fontSize: 12, color: "var(--text-muted)", margin: 0 }}>{value}</dd>
                    </div>
                  ))}
                </dl>

                {/* Feedback */}
                <div aria-live="polite">
                  {fb && (
                    <p
                      role={fb.tone === "error" ? "alert" : "status"}
                      style={{
                        fontSize: 12, fontWeight: 600, borderRadius: 8, padding: "8px 12px",
                        background:
                          fb.tone === "error" ? "rgba(239,68,68,0.1)" : fb.tone === "success" ? "rgba(16,185,129,0.1)" : "rgba(255,255,255,0.05)",
                        color: fb.tone === "error" ? "#ef4444" : fb.tone === "success" ? "#10b981" : "var(--text-muted)",
                      }}
                    >
                      {fb.text}
                    </p>
                  )}
                </div>

                {/* Actions */}
                {isClosing ? (
                  <form
                    onSubmit={(e) => { e.preventDefault(); void handleClose(row); }}
                    style={{
                      borderRadius: 10, border: "1px solid var(--border)",
                      background: "color-mix(in srgb, var(--bg) 50%, transparent)", padding: "12px 14px",
                      display: "flex", flexDirection: "column", gap: 8,
                    }}
                  >
                    <label htmlFor={noteId} style={{ fontSize: 12, fontWeight: 600, color: "var(--text)" }}>
                      Note de clôture (facultative)
                    </label>
                    <p id={`${noteId}-hint`} style={{ fontSize: 11, color: "var(--text-muted)" }}>
                      Clore l&apos;incident ne modifie pas la commande : aucun code n&apos;est livré, aucun remboursement
                      n&apos;est fait. Indiquez ce qui a été fait (ex. « remboursé chez GeniusPay le 03/12 »).
                    </p>
                    <textarea
                      id={noteId}
                      aria-describedby={`${noteId}-hint`}
                      value={closeNote}
                      onChange={(e) => setCloseNote(e.target.value)}
                      maxLength={2000}
                      rows={3}
                      style={{
                        width: "100%", borderRadius: 8, border: "1px solid var(--border)",
                        background: "color-mix(in srgb, var(--bg) 60%, transparent)", color: "var(--text)",
                        padding: "8px 10px", fontSize: 13, resize: "vertical", boxSizing: "border-box",
                      }}
                    />
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                      <button
                        type="submit"
                        disabled={isBusy}
                        aria-busy={isBusy}
                        style={{
                          padding: "8px 16px", borderRadius: 8, border: "1px solid var(--border-cyan)",
                          background: "var(--cyan-dim)", color: "var(--cyan)", fontSize: 12, fontWeight: 700,
                          cursor: isBusy ? "not-allowed" : "pointer", opacity: isBusy ? 0.6 : 1,
                        }}
                      >
                        {isBusy ? "Clôture…" : "Clore l'incident"}
                      </button>
                      <button
                        type="button"
                        onClick={() => { setClosing(null); setCloseNote(""); }}
                        disabled={isBusy}
                        style={{
                          padding: "8px 16px", borderRadius: 8, border: "1px solid var(--border)",
                          background: "transparent", color: "var(--text-muted)", fontSize: 12, fontWeight: 600,
                          cursor: isBusy ? "not-allowed" : "pointer",
                        }}
                      >
                        Annuler
                      </button>
                    </div>
                  </form>
                ) : row.needsAction ? (
                  isConfirmingRefund ? (
                    <div
                      role="group"
                      aria-label={`Confirmer le remboursement de la commande ${shortId(row.purchaseId)}`}
                      style={{
                        borderRadius: 10, border: "1px solid rgba(245,158,11,0.4)",
                        background: "rgba(245,158,11,0.06)", padding: "12px 14px",
                        display: "flex", flexDirection: "column", gap: 10,
                      }}
                    >
                      <p style={{ fontSize: 12, color: "var(--text)", lineHeight: 1.5 }}>
                        La commande passera en « Remboursé » et ne sera plus jamais livrée, même après
                        réapprovisionnement. Les codes éventuellement réservés seront remis en stock et l&apos;incident
                        sera clos. Assurez-vous que le client est bien remboursé
                        {amount !== null ? ` (${fmt(amount)})` : ""} depuis votre espace marchand GeniusPay.
                      </p>
                      <label htmlFor={`${titleId}-reason`} style={{ fontSize: 12, fontWeight: 600, color: "var(--text)" }}>
                        Motif (facultatif)
                      </label>
                      <input
                        id={`${titleId}-reason`}
                        type="text"
                        value={refundReason}
                        onChange={(e) => setRefundReason(e.target.value)}
                        maxLength={500}
                        placeholder="Ex. stock épuisé, client remboursé le 03/12"
                        style={{
                          width: "100%", borderRadius: 8, border: "1px solid var(--border)",
                          background: "color-mix(in srgb, var(--bg) 60%, transparent)", color: "var(--text)",
                          padding: "8px 10px", fontSize: 13, boxSizing: "border-box",
                        }}
                      />
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                        <button
                          type="button"
                          onClick={() => void handleRefund(row)}
                          disabled={isBusy}
                          aria-busy={isBusy}
                          style={{
                            padding: "8px 16px", borderRadius: 8, border: "1px solid rgba(245,158,11,0.5)",
                            background: "rgba(245,158,11,0.14)", color: "#f59e0b", fontSize: 12, fontWeight: 700,
                            cursor: isBusy ? "not-allowed" : "pointer", opacity: isBusy ? 0.6 : 1,
                          }}
                        >
                          {isBusy ? "Remboursement…" : "Confirmer le remboursement"}
                        </button>
                        <button
                          type="button"
                          onClick={() => { setConfirmRefund(null); setRefundReason(""); }}
                          disabled={isBusy}
                          style={{
                            padding: "8px 16px", borderRadius: 8, border: "1px solid var(--border)",
                            background: "transparent", color: "var(--text-muted)", fontSize: 12, fontWeight: 600,
                            cursor: isBusy ? "not-allowed" : "pointer",
                          }}
                        >
                          Annuler
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                      <button
                        type="button"
                        onClick={() => void handleFinalize(row)}
                        disabled={!canFinalize || isBusy}
                        aria-busy={isBusy}
                        aria-describedby={!reference ? `${titleId}-noref` : undefined}
                        style={{
                          padding: "8px 16px", borderRadius: 8, border: "1px solid rgba(16,185,129,0.5)",
                          background: "rgba(16,185,129,0.12)", color: "#10b981", fontSize: 12, fontWeight: 700,
                          cursor: !canFinalize || isBusy ? "not-allowed" : "pointer",
                          opacity: !canFinalize || isBusy ? 0.5 : 1,
                        }}
                      >
                        {isBusy ? "Traitement…" : "Finaliser"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmRefund(row.purchaseId)}
                        disabled={isBusy}
                        style={{
                          padding: "8px 16px", borderRadius: 8, border: "1px solid rgba(245,158,11,0.45)",
                          background: "transparent", color: "#f59e0b", fontSize: 12, fontWeight: 700,
                          cursor: isBusy ? "not-allowed" : "pointer", opacity: isBusy ? 0.6 : 1,
                        }}
                      >
                        Rembourser…
                      </button>
                      {row.incident && (
                        <button
                          type="button"
                          onClick={() => { setConfirmRefund(null); setCloseNote(""); setClosing(row.purchaseId); }}
                          disabled={isBusy}
                          style={{
                            padding: "8px 16px", borderRadius: 8, border: "1px solid var(--border)",
                            background: "transparent", color: "var(--text-muted)", fontSize: 12, fontWeight: 600,
                            cursor: isBusy ? "not-allowed" : "pointer", opacity: isBusy ? 0.6 : 1,
                          }}
                        >
                          Clore avec une note…
                        </button>
                      )}
                      {!reference && (
                        <p id={`${titleId}-noref`} style={{ fontSize: 11, color: "var(--text-muted)", flexBasis: "100%" }}>
                          « Finaliser » est indisponible : aucune référence de paiement GeniusPay n&apos;est enregistrée
                          pour cette commande. Retrouvez la transaction dans « Transactions GeniusPay » (onglet Paiement).
                        </p>
                      )}
                    </div>
                  )
                ) : (
                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                    <p style={{ fontSize: 11, color: "var(--text-muted)", flex: "1 1 220px" }}>
                      {p?.status === "refunded"
                        ? "Commande remboursée : il ne reste qu'à clore l'incident."
                        : "Commande livrée : il ne reste qu'à clore l'incident."}
                    </p>
                    {row.incident && (
                      <button
                        type="button"
                        onClick={() => { setCloseNote(""); setClosing(row.purchaseId); }}
                        disabled={isBusy}
                        style={{
                          padding: "6px 14px", borderRadius: 8, border: "1px solid var(--border)",
                          background: "transparent", color: "var(--text-muted)", fontSize: 12, fontWeight: 600,
                          cursor: isBusy ? "not-allowed" : "pointer",
                        }}
                      >
                        Clore l&apos;incident…
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

    </section>
  );
}
