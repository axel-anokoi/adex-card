"use client";

import { useState } from "react";
import { SearchEmptyState } from "./search-empty-state";
import { matchesSearch } from "@/lib/search";
import type { AdminActionResult } from "./admin-api-error";

interface RefundRequest {
  id: string;
  purchase_id: string;
  user_id: string;
  reason: string;
  status: string;
  admin_note: string | null;
  amount: number | null;
  created_at: string;
  user?: { email: string };
}

interface RefundManagerProps {
  refunds: RefundRequest[];
  onApprove: (id: string) => Promise<AdminActionResult>;
  onReject: (id: string, note: string) => Promise<AdminActionResult>;
  onProcess: (id: string) => Promise<AdminActionResult>;
  /** Debounced term from the admin header. */
  searchQuery?: string;
}

type Feedback = { tone: "success" | "error"; text: string };

const statusConfig: Record<string, { label: string; bg: string; color: string }> = {
  pending:   { label: "En attente", bg: "rgba(245,158,11,0.15)",  color: "#f59e0b" },
  approved:  { label: "Approuvé",   bg: "var(--cyan-dim)",         color: "var(--cyan)" },
  rejected:  { label: "Rejeté",     bg: "rgba(239,68,68,0.15)",    color: "#ef4444" },
  processed: { label: "Traité",     bg: "rgba(16,185,129,0.15)",   color: "#10b981" },
};

const filterLabels: Record<string, string> = {
  all: "Tout", pending: "En attente", approved: "Approuvé", processed: "Traité", rejected: "Rejeté",
};

const inputStyle: React.CSSProperties = {
  width: "100%", borderRadius: 8,
  border: "1px solid var(--border)",
  background: "color-mix(in srgb, var(--bg) 60%, transparent)",
  color: "var(--text)", padding: "8px 10px", fontSize: 13, outline: "none",
  boxSizing: "border-box",
};

export function RefundManager({ refunds, onApprove, onReject, onProcess, searchQuery = "" }: RefundManagerProps) {
  const [selectedRefund, setSelectedRefund] = useState<string | null>(null);
  const [adminNote, setAdminNote] = useState("");
  const [filter, setFilter] = useState("pending");
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Record<string, Feedback>>({});
  const [noteError, setNoteError] = useState<string | null>(null);

  // A search term looks across every status: the status tab ("En attente" by default)
  // would otherwise silently hide matches. The tab applies again once the term is cleared.
  const isSearching = searchQuery.trim() !== "";
  const effectiveFilter = isSearching ? "all" : filter;

  const filteredRefunds = refunds.filter(
    (r) =>
      (effectiveFilter === "all" || r.status === effectiveFilter) &&
      matchesSearch(searchQuery, [
        r.id,
        r.purchase_id,
        r.user?.email,
        r.reason,
        r.admin_note,
        r.amount,
        statusConfig[r.status]?.label ?? r.status,
      ]),
  );

  // Only a 2xx from the API counts as success; the error message comes from admin-api-error.
  const run = async (
    id: string,
    action: () => Promise<AdminActionResult>,
    success: string | ((result: AdminActionResult) => string),
  ) => {
    setBusy(id);
    setFeedback((prev) => { const n = { ...prev }; delete n[id]; return n; });
    const result = await action();
    setBusy(null);
    if (result.ok) {
      setSelectedRefund(null);
      setAdminNote("");
      setNoteError(null);
    }
    setFeedback((prev) => ({
      ...prev,
      [id]: result.ok
        ? { tone: "success", text: typeof success === "string" ? success : success(result) }
        : { tone: "error", text: result.message },
    }));
  };

  const handleApprove = (id: string) => run(id, () => onApprove(id), "Demande approuvée.");

  const handleReject = (id: string) => {
    if (!adminNote.trim()) {
      setNoteError("Ajoutez une note pour expliquer le rejet au client.");
      return;
    }
    setNoteError(null);
    return run(id, () => onReject(id, adminNote.trim()), "Demande rejetée.");
  };

  // The route records the refund (order -> refunded, codes released); the money
  // itself is returned outside the app (GeniusPay / mobile money).
  const handleProcess = (id: string) =>
    run(id, () => onProcess(id), (result) => {
      const data = result.body?.data as { released_codes?: unknown } | undefined;
      const released = Number(data?.released_codes);
      const codes = Number.isFinite(released)
        ? released === 0
          ? "aucun code à remettre en stock"
          : `${released} code${released > 1 ? "s" : ""} remis en stock`
        : "codes remis en stock";
      return `Remboursement enregistré : commande passée en « Remboursé », ${codes}. Pensez à rendre l'argent au client chez GeniusPay ou par mobile money.`;
    });

  return (
    <div>
      {/* Filter tabs */}
      <div className="mb-4 flex flex-wrap gap-2">
        {Object.entries(filterLabels).map(([status, label]) => {
          const isActive = !isSearching && filter === status;
          return (
            <button
              key={status}
              type="button"
              aria-pressed={isActive}
              onClick={() => setFilter(status)}
              className="rounded-lg px-3 py-1.5 text-sm font-medium transition-all"
              style={{
                background: isActive ? "var(--cyan)" : "color-mix(in srgb, var(--text) 6%, transparent)",
                color: isActive ? "#000" : "var(--text-muted)",
                border: `1px solid ${isActive ? "var(--border-cyan)" : "var(--border)"}`,
              }}
            >
              {label}
            </button>
          );
        })}
      </div>

      {isSearching && filter !== "all" && (
        <p className="-mt-2 mb-4 text-xs" style={{ color: "var(--text-muted)" }}>
          Recherche dans tous les statuts : le filtre « {filterLabels[filter]} » s&apos;appliquera de nouveau une fois la recherche effacée.
        </p>
      )}

      {filteredRefunds.length === 0 ? (
        <SearchEmptyState
          query={searchQuery}
          emptyLabel={
            effectiveFilter === "all"
              ? "Aucun remboursement"
              : `Aucun remboursement avec le statut « ${filterLabels[effectiveFilter] ?? effectiveFilter} »`
          }
        />
      ) : (
        <div className="space-y-3">
          {filteredRefunds.map((refund) => {
            const statusInfo = statusConfig[refund.status] ?? {
              label: refund.status,
              bg: "color-mix(in srgb, var(--text) 8%, transparent)",
              color: "var(--text-muted)",
            };

            return (
              <div
                key={refund.id}
                style={{
                  borderRadius: 12,
                  border: "1px solid var(--border)",
                  background: "var(--bg-card)",
                  padding: "16px",
                }}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="rounded-full px-2 py-0.5 text-xs font-semibold"
                        style={{ background: statusInfo.bg, color: statusInfo.color }}
                      >
                        {statusInfo.label}
                      </span>
                      {refund.amount && (
                        <span className="text-sm font-semibold" style={{ color: "var(--text)" }}>
                          {refund.amount.toFixed(0)} FCFA
                        </span>
                      )}
                    </div>
                    <p className="mt-2 text-sm" style={{ color: "var(--text)" }}>
                      {refund.reason}
                    </p>
                    <p className="mt-1 text-xs" style={{ color: "var(--text-faint)" }}>
                      Demandé le{" "}
                      {new Date(refund.created_at).toLocaleDateString("fr-FR", {
                        day: "numeric", month: "long", year: "numeric",
                      })}
                    </p>
                    {refund.user?.email && (
                      <p className="mt-1 text-xs" style={{ color: "var(--text-muted)" }}>
                        {refund.user.email}
                      </p>
                    )}
                    {refund.admin_note && (
                      <p
                        className="mt-2 rounded-lg p-2 text-xs"
                        style={{
                          background: "color-mix(in srgb, var(--text) 5%, transparent)",
                          border: "1px solid var(--border)",
                          color: "var(--text-muted)",
                        }}
                      >
                        <strong style={{ color: "var(--text)" }}>Note admin&nbsp;:</strong>{" "}
                        {refund.admin_note}
                      </p>
                    )}
                  </div>

                  <div className="flex gap-2">
                    {refund.status === "pending" && (
                      <button
                        type="button"
                        aria-expanded={selectedRefund === refund.id}
                        onClick={() => { setSelectedRefund(refund.id); setNoteError(null); }}
                        className="rounded-lg px-3 py-1.5 text-sm font-medium transition-all"
                        style={{
                          background: "rgba(245,158,11,0.12)",
                          color: "#f59e0b",
                          border: "1px solid rgba(245,158,11,0.25)",
                        }}
                      >
                        Traiter
                      </button>
                    )}
                    {refund.status === "approved" && (
                      <button
                        type="button"
                        onClick={() => void handleProcess(refund.id)}
                        disabled={busy === refund.id}
                        aria-busy={busy === refund.id}
                        className="rounded-lg px-3 py-1.5 text-sm font-medium transition-all"
                        style={{
                          background: "rgba(16,185,129,0.12)",
                          color: "#10b981",
                          border: "1px solid rgba(16,185,129,0.25)",
                          opacity: busy === refund.id ? 0.6 : 1,
                          cursor: busy === refund.id ? "not-allowed" : "pointer",
                        }}
                      >
                        {busy === refund.id ? "Remboursement…" : "Procéder au remboursement"}
                      </button>
                    )}
                  </div>
                </div>

                {feedback[refund.id] && (
                  <p
                    role={feedback[refund.id].tone === "error" ? "alert" : "status"}
                    className="mt-3 rounded-lg px-3 py-2 text-xs font-semibold"
                    style={{
                      background: feedback[refund.id].tone === "error" ? "rgba(239,68,68,0.1)" : "rgba(16,185,129,0.1)",
                      color: feedback[refund.id].tone === "error" ? "#ef4444" : "#10b981",
                    }}
                  >
                    {feedback[refund.id].text}
                  </p>
                )}

                {selectedRefund === refund.id && (
                  <div
                    className="mt-4 pt-4"
                    style={{ borderTop: "1px solid var(--border)" }}
                  >
                    <label htmlFor={`refund-note-${refund.id}`} className="mb-1 block text-xs font-semibold" style={{ color: "var(--text)" }}>
                      Note administrative (obligatoire pour un rejet)
                    </label>
                    <textarea
                      id={`refund-note-${refund.id}`}
                      value={adminNote}
                      onChange={(e) => setAdminNote(e.target.value)}
                      aria-invalid={noteError ? true : undefined}
                      aria-describedby={noteError ? `refund-note-error-${refund.id}` : undefined}
                      style={{ ...inputStyle, resize: "vertical" }}
                      rows={2}
                    />
                    {noteError && (
                      <p id={`refund-note-error-${refund.id}`} role="alert" className="mt-1 text-xs" style={{ color: "#ef4444" }}>
                        {noteError}
                      </p>
                    )}
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busy === refund.id}
                        aria-busy={busy === refund.id}
                        onClick={() => void handleApprove(refund.id)}
                        className="rounded-lg px-4 py-2 text-sm font-semibold transition-all"
                        style={{ background: "#059669", color: "white", border: "none" }}
                        onMouseEnter={(e) => (e.currentTarget.style.background = "#047857")}
                        onMouseLeave={(e) => (e.currentTarget.style.background = "#059669")}
                      >
                        Approuver
                      </button>
                      <button
                        type="button"
                        disabled={busy === refund.id}
                        onClick={() => void handleReject(refund.id)}
                        className="rounded-lg px-4 py-2 text-sm font-semibold transition-all"
                        style={{ background: "#dc2626", color: "white", border: "none" }}
                        onMouseEnter={(e) => (e.currentTarget.style.background = "#b91c1c")}
                        onMouseLeave={(e) => (e.currentTarget.style.background = "#dc2626")}
                      >
                        Rejeter
                      </button>
                      <button
                        type="button"
                        disabled={busy === refund.id}
                        onClick={() => { setSelectedRefund(null); setAdminNote(""); setNoteError(null); }}
                        className="rounded-lg px-4 py-2 text-sm font-medium transition-all"
                        style={{
                          border: "1px solid var(--border)",
                          background: "transparent",
                          color: "var(--text-muted)",
                        }}
                      >
                        Annuler
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
