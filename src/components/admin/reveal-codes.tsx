"use client";

import { useState } from "react";
import { adminRequest } from "./admin-api-error";

// L3-04: admin lists receive masked codes (e.g. ABCD••••WXYZ). The clear codes
// are only fetched on demand through POST /api/admin/purchases/[id]/codes/reveal
// (logged server side) and kept in this component's state: nothing is written
// to localStorage / sessionStorage, and they disappear when the view closes.

interface RevealedCode {
  id: string;
  code: string;
  product_name: string;
}

type Phase = "idle" | "confirming" | "loading" | "revealed";

function isRevealedCode(value: unknown): value is RevealedCode {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return typeof v.id === "string" && typeof v.code === "string";
}

function CopyCodeButton({ code, label }: { code: string; label: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setState("copied");
    } catch {
      setState("failed");
    }
    setTimeout(() => setState("idle"), 2500);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void copy()}
        aria-label={`Copier le code ${label}`}
        style={{
          padding: "4px 10px", borderRadius: 6, border: "1px solid var(--border-cyan)",
          background: state === "copied" ? "rgba(16,185,129,0.12)" : "var(--cyan-dim)",
          color: state === "copied" ? "#10b981" : "var(--cyan)",
          fontSize: 11, fontWeight: 700, cursor: "pointer", flexShrink: 0,
        }}
      >
        {state === "copied" ? "✓ Copié" : "Copier"}
      </button>
      <span role="status" className="sr-only">
        {state === "copied" ? "Code copié dans le presse-papiers." : state === "failed" ? "Copie impossible : sélectionnez le code à la main." : ""}
      </span>
    </>
  );
}

export function RevealCodes({ purchaseId, compact = false }: { purchaseId: string; compact?: boolean }) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [codes, setCodes] = useState<RevealedCode[]>([]);
  const [error, setError] = useState<string | null>(null);
  const shortId = purchaseId.slice(0, 8).toUpperCase();

  const reveal = async () => {
    setPhase("loading");
    setError(null);
    const result = await adminRequest(
      `/api/admin/purchases/${encodeURIComponent(purchaseId)}/codes/reveal`,
      { method: "POST" },
      { conflictFallback: "Les codes de cette commande ne peuvent pas être affichés." },
    );
    if (!result.ok) {
      setError(result.message);
      setPhase("idle");
      return;
    }
    const list = Array.isArray(result.body?.codes) ? result.body.codes.filter(isRevealedCode) : [];
    setCodes(list);
    setPhase("revealed");
  };

  const hide = () => {
    setCodes([]);
    setPhase("idle");
  };

  const smallBtn: React.CSSProperties = {
    padding: compact ? "6px 12px" : "8px 14px", borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: "pointer",
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {phase === "idle" && (
        <button
          type="button"
          onClick={() => setPhase("confirming")}
          style={{ ...smallBtn, alignSelf: "flex-start", border: "1px solid var(--border-cyan)", background: "var(--cyan-dim)", color: "var(--cyan)" }}
        >
          👁 Afficher les codes
        </button>
      )}

      {(phase === "confirming" || phase === "loading") && (
        <div
          role="group"
          aria-label={`Confirmer l'affichage des codes de la commande ${shortId}`}
          style={{
            borderRadius: 10, border: "1px solid rgba(245,158,11,0.4)", background: "rgba(245,158,11,0.06)",
            padding: "10px 12px", display: "flex", flexDirection: "column", gap: 8,
          }}
        >
          <p style={{ fontSize: 12, color: "var(--text)", lineHeight: 1.5 }}>
            Les codes en clair donnent accès à la valeur des cartes. Cet affichage est journalisé à votre nom
            (date, commande). N&apos;affichez les codes que pour aider ce client.
          </p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <button
              type="button"
              onClick={() => void reveal()}
              disabled={phase === "loading"}
              aria-busy={phase === "loading"}
              style={{
                ...smallBtn, border: "1px solid rgba(245,158,11,0.5)", background: "rgba(245,158,11,0.14)", color: "#f59e0b",
                cursor: phase === "loading" ? "not-allowed" : "pointer", opacity: phase === "loading" ? 0.6 : 1,
              }}
            >
              {phase === "loading" ? "Chargement…" : "Afficher les codes"}
            </button>
            <button
              type="button"
              onClick={() => setPhase("idle")}
              disabled={phase === "loading"}
              style={{ ...smallBtn, border: "1px solid var(--border)", background: "transparent", color: "var(--text-muted)", fontWeight: 600 }}
            >
              Annuler
            </button>
          </div>
        </div>
      )}

      {error && (
        <p role="alert" style={{ fontSize: 12, color: "#ef4444" }}>
          Codes non affichés. {error}
        </p>
      )}

      {phase === "revealed" && (
        <div
          role="region"
          aria-label={`Codes en clair de la commande ${shortId}`}
          style={{
            borderRadius: 10, border: "1px solid var(--border-cyan)", background: "var(--cyan-dim)",
            padding: "10px 12px", display: "flex", flexDirection: "column", gap: 8,
          }}
        >
          {codes.length === 0 ? (
            <p style={{ fontSize: 12, color: "var(--text-muted)" }}>Aucun code attribué à cette commande.</p>
          ) : (
            <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 6 }}>
              {codes.map((c, i) => {
                const label = `${c.product_name || "Produit"} (${i + 1}/${codes.length})`;
                return (
                  <li key={c.id} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
                    <span style={{ fontSize: 11, color: "var(--text-muted)", minWidth: 120 }}>{c.product_name || "Produit"}</span>
                    <code
                      style={{
                        flex: 1, minWidth: 140, fontSize: 14, fontWeight: 800, color: "var(--cyan)",
                        letterSpacing: "0.05em", wordBreak: "break-all", userSelect: "all",
                      }}
                    >
                      {c.code}
                    </code>
                    <CopyCodeButton code={c.code} label={label} />
                  </li>
                );
              })}
            </ul>
          )}
          <button
            type="button"
            onClick={hide}
            style={{ ...smallBtn, alignSelf: "flex-start", border: "1px solid var(--border)", background: "transparent", color: "var(--text-muted)", fontWeight: 600 }}
          >
            Masquer les codes
          </button>
        </div>
      )}
    </div>
  );
}
