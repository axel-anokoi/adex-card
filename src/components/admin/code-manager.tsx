"use client";

import { useEffect, useState, useCallback } from "react";
import { Pagination } from "./pagination";
import { SearchEmptyState } from "./search-empty-state";
import { matchesSearch, normalizeSearch } from "@/lib/search";

interface Product {
  id: string;
  category: { name: string };
  amount: number;
  buy_price: number;
}

interface CodeCreator {
  id: string;
  email: string;
}

interface CodeBuyer {
  name: string | null;
  email: string | null;
}

interface GiftCode {
  id: string;
  product_id?: string;
  product: Product;
  code: string;
  status: string;
  buy_price: number;
  sold_to_user_id: string | null;
  sold_at: string | null;
  batch_reference: string | null;
  expires_at: string | null;
  created_at: string;
  // Added by the extended API; absent on older deployments, null for legacy rows.
  created_by?: CodeCreator | null;
  buyer?: CodeBuyer | null;
}

interface DuplicateEntry {
  code: string;
  line?: number;
  reason: "in_batch" | "already_exists";
  existing_status?: string;
  existing_product_id?: string;
}

interface InvalidEntry {
  line?: number;
  code?: string;
  reason: string;
}

/** Body of POST /api/admin/codes/manual (201 when something was inserted, 409 otherwise). */
interface ManualAddReport {
  inserted?: number;
  count?: number;
  data?: unknown[];
  duplicates?: DuplicateEntry[];
  invalid?: InvalidEntry[];
  error?: string;
}

interface FeedbackMessage {
  type: "success" | "warning" | "error";
  text: string;
  details?: string[];
}

const STATUS_LABELS: Record<string, string> = {
  available: "Disponible",
  sold: "Vendu",
  reserved: "Réservé",
  refunded: "Remboursé",
  expired: "Expiré",
};

const MAX_REPORT_LINES = 15;

// Machine reasons returned by the back end (src/lib/gift-codes.ts); unknown ones are shown as-is.
const INVALID_REASON_LABELS: Record<string, string> = {
  empty_code: "code vide",
  code_too_long: "code trop long",
  invalid_characters: "caractères non autorisés",
  invalid_buy_price: "prix d'achat invalide",
  invalid_expires_at: "date d'expiration invalide",
  csv_parse_error: "ligne illisible",
  insert_failed: "échec de l'enregistrement",
};

// Error codes of DELETE /api/admin/codes/{id}.
const DELETE_ERROR_MESSAGES: Record<string, string> = {
  not_found: "Ce code n'existe plus : il a déjà été supprimé. La liste a été actualisée.",
  status_locked: "Ce code n'est plus disponible (vendu, réservé, remboursé ou expiré) et ne peut pas être supprimé. La liste a été actualisée.",
  code_referenced: "Ce code est lié à une commande ou à une réservation et ne peut pas être supprimé.",
  forbidden: "Vous n'avez pas les droits nécessaires pour supprimer ce code.",
  internal_error: "Erreur serveur lors de la suppression du code. Réessayez plus tard.",
};
const DELETE_ERROR_FALLBACK = "La suppression du code a échoué. Réessayez plus tard.";
// Codes whose state changed on the server: reload so the list reflects reality.
const DELETE_ERRORS_TRIGGERING_RELOAD = new Set(["not_found", "status_locked"]);

/**
 * Code without separators (spaces, dashes, underscores, dots), mirroring the PO's dedup rule,
 * so that "abcd-1234" finds "ABCD1234" and vice versa. Kept local on purpose.
 */
function compactCode(value: string | null | undefined): string {
  return normalizeSearch(value).replace(/[\s\-_.]+/g, "");
}

function statusLabel(status: string | undefined): string {
  if (!status) return "";
  return STATUS_LABELS[status] ?? status;
}

function formatDateTime(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString("fr-FR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function productLabel(product: Product | undefined): string {
  if (!product) return "";
  // Same wording as the card header, so that "FCFA" is searchable.
  return `${product.category?.name ?? "Produit"} ${product.amount} FCFA`;
}

function buyerLabel(buyer: CodeBuyer | null | undefined): string | null {
  if (!buyer) return null;
  if (buyer.name && buyer.email) return `${buyer.name} (${buyer.email})`;
  return buyer.name || buyer.email || null;
}

function plural(n: number, singular: string, pluralForm: string): string {
  return `${n} ${n > 1 ? pluralForm : singular}`;
}

function describeDuplicate(d: DuplicateEntry, currentProductId: string): string {
  const where = d.line !== undefined ? ` (ligne ${d.line})` : "";
  if (d.reason === "in_batch") return `${d.code}${where} — en double dans la saisie`;
  const details = [
    d.existing_status ? statusLabel(d.existing_status).toLowerCase() : null,
    d.existing_product_id && d.existing_product_id !== currentProductId ? "autre produit" : null,
  ].filter(Boolean);
  return `${d.code}${where} — déjà en base${details.length ? ` (${details.join(", ")})` : ""}`;
}

function describeInvalid(i: InvalidEntry): string {
  const where = i.line !== undefined ? `Ligne ${i.line}` : "Entrée";
  return `${where}${i.code ? ` : ${i.code}` : ""} — ${INVALID_REASON_LABELS[i.reason] ?? i.reason}`;
}

/** Turns the manual-add report into a readable message (409 is a report, not a failure). */
function buildReportMessage(
  report: ManualAddReport,
  fallbackInserted: number,
  productId: string,
  sourceLines: number[],
): FeedbackMessage {
  const inserted = report.inserted ?? report.count ?? fallbackInserted;
  // The API numbers entries by their 1-based position in the submitted list; blank lines are
  // removed before sending, so map back to the line number the admin sees in the textarea.
  const toTextareaLine = <T extends { line?: number }>(entry: T): T =>
    entry.line !== undefined && sourceLines[entry.line - 1] !== undefined
      ? { ...entry, line: sourceLines[entry.line - 1] }
      : entry;
  const duplicates = (report.duplicates ?? []).map(toTextareaLine);
  const invalid = (report.invalid ?? []).map(toTextareaLine);

  const parts = [`${plural(inserted, "code ajouté", "codes ajoutés")}`];
  if (duplicates.length) parts.push(plural(duplicates.length, "doublon ignoré", "doublons ignorés"));
  if (invalid.length) parts.push(plural(invalid.length, "ligne invalide", "lignes invalides"));

  const lines = [...duplicates.map((d) => describeDuplicate(d, productId)), ...invalid.map(describeInvalid)];
  const details = lines.slice(0, MAX_REPORT_LINES);
  if (lines.length > MAX_REPORT_LINES) details.push(`… et ${lines.length - MAX_REPORT_LINES} autre(s)`);

  return {
    // Nothing inserted (409) is a business outcome, not a technical error: warning, not error.
    type: inserted > 0 && !duplicates.length && !invalid.length ? "success" : "warning",
    text: parts.join(" · "),
    details: details.length ? details : undefined,
  };
}

const MESSAGE_CLASSES: Record<FeedbackMessage["type"], string> = {
  success: "bg-emerald-500/10 text-emerald-600",
  warning: "bg-amber-500/10 text-amber-700",
  error: "bg-red-500/10 text-red-600",
};

interface CodeManagerProps {
  /** Debounced term from the admin header. */
  searchQuery?: string;
}

export function CodeManager({ searchQuery = "" }: CodeManagerProps = {}) {
  const [codes, setCodes] = useState<GiftCode[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<FeedbackMessage | null>(null);
  const [filterStatus, setFilterStatus] = useState<string | null>(null);
  const [filterProduct, setFilterProduct] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(10);

  // Back to the first page whenever the term changes (state adjusted during render).
  const [prevSearch, setPrevSearch] = useState(searchQuery);
  if (prevSearch !== searchQuery) {
    setPrevSearch(searchQuery);
    setPage(0);
  }

  const [formData, setFormData] = useState({
    product_id: "",
    codes: "",
    buy_price: 0,
    batch_reference: "",
  });

  const fetchData = useCallback(async () => {
    try {
      const productsRes = await fetch("/api/admin/products");
      if (!productsRes.ok) return;
      const { data } = await productsRes.json();
      const productList: Product[] = data || [];
      setProducts(productList);

      const perProduct = await Promise.all(
        productList.map(async (p) => {
          const res = await fetch(`/api/admin/products/${p.id}/codes`);
          if (!res.ok) return [];
          const body = await res.json();
          return ((body?.data as GiftCode[] | undefined) ?? []).map((c) => ({ ...c, product: p }));
        }),
      );
      setCodes(perProduct.flat());
    } catch (error) {
      console.error("Failed to fetch codes:", error);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const handleAddCodes = async () => {
    if (!formData.product_id || !formData.codes.trim()) {
      setMessage({ type: "error", text: "Veuillez sélectionner un produit et entrer au moins un code" });
      return;
    }

    setSaving(true);
    setMessage(null);

    try {
      const entries = formData.codes
        .split("\n")
        .map((raw, i) => ({ code: raw.trim(), line: i + 1 }))
        .filter((e) => e.code !== "");
      const codeList = entries.map((e) => e.code);
      const sourceLines = entries.map((e) => e.line);
      const res = await fetch("/api/admin/codes/manual", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          product_id: formData.product_id,
          codes: codeList.map((code) => ({ code, buy_price: formData.buy_price })),
          batch_reference: formData.batch_reference || undefined,
        }),
      });
      const body: ManualAddReport = await res.json().catch(() => ({}));

      if (res.ok || res.status === 409) {
        const report = buildReportMessage(body, res.ok ? codeList.length : 0, formData.product_id, sourceLines);
        setMessage(report);
        const inserted = body.inserted ?? body.count ?? (res.ok ? codeList.length : 0);
        if (inserted > 0) {
          // Keep product and batch to ease a corrected re-submission; clear only the codes.
          setFormData((prev) => ({ ...prev, codes: "" }));
          fetchData();
        }
      } else {
        setMessage({ type: "error", text: body.error || "Erreur lors de l'ajout" });
      }
    } catch {
      setMessage({ type: "error", text: "Erreur lors de l'ajout" });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteCode = async (id: string) => {
    if (!confirm("Supprimer ce code ?")) return;

    try {
      const res = await fetch(`/api/admin/codes/${id}`, { method: "DELETE" });
      if (res.ok) {
        setMessage({ type: "success", text: "Code supprimé" });
        fetchData();
        return;
      }
      const body: { error?: string; code?: string } = await res.json().catch(() => ({}));
      const errorCode = body.code ?? (res.status === 404 ? "not_found" : res.status === 403 ? "forbidden" : undefined);
      setMessage({
        type: "error",
        text: (errorCode && DELETE_ERROR_MESSAGES[errorCode]) || DELETE_ERROR_FALLBACK,
      });
      if (errorCode && DELETE_ERRORS_TRIGGERING_RELOAD.has(errorCode)) fetchData();
    } catch (error) {
      console.error("Failed to delete code:", error);
      setMessage({ type: "error", text: "Impossible de joindre le serveur pour supprimer le code." });
    }
  };

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <p style={{ color: "var(--text-muted)" }}>Chargement...</p>
      </div>
    );
  }

  const compactQuery = compactCode(searchQuery);
  const filteredCodes = codes.filter((c) => {
    if (filterStatus && c.status !== filterStatus) return false;
    if (filterProduct && c.product?.id !== filterProduct) return false;
    if (compactQuery && compactCode(c.code).includes(compactQuery)) return true;
    return matchesSearch(searchQuery, [
      c.code,
      c.batch_reference,
      productLabel(c.product),
      c.status,
      statusLabel(c.status),
      c.buyer?.name,
      c.buyer?.email,
      c.created_by?.email,
    ]);
  });
  const paginatedCodes = filteredCodes.slice(page * pageSize, (page + 1) * pageSize);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          <select
            value={filterStatus || ""}
            onChange={(e) => { setFilterStatus(e.target.value || null); setPage(0); }}
            className="rounded-lg border border-black/20 p-2"
            aria-label="Filtrer par statut"
          >
            <option value="">Tous les statuts</option>
            <option value="available">Disponible</option>
            <option value="sold">Vendu</option>
            <option value="reserved">Réservé</option>
            <option value="refunded">Remboursé</option>
            <option value="expired">Expiré</option>
          </select>
          <select
            value={filterProduct || ""}
            onChange={(e) => { setFilterProduct(e.target.value || null); setPage(0); }}
            className="rounded-lg border border-black/20 p-2"
            aria-label="Filtrer par produit"
          >
            <option value="">Tous les produits</option>
            {products.map((p) => (
              <option key={p.id} value={p.id}>{p.category?.name} {p.amount} FCFA</option>
            ))}
          </select>
        </div>
        <button
          onClick={() => setShowAdd(!showAdd)}
          className="rounded-lg bg-cyan px-4 py-2 text-sm font-medium text-black hover:bg-cyan/80"
          aria-expanded={showAdd}
        >
          + Ajouter des codes
        </button>
      </div>

      {message && (
        <div
          role={message.type === "error" ? "alert" : "status"}
          className={`mb-4 rounded-lg p-3 text-sm ${MESSAGE_CLASSES[message.type]}`}
        >
          <p className="font-medium">{message.text}</p>
          {message.details && (
            <ul className="mt-2 list-disc space-y-0.5 pl-5 font-mono text-xs">
              {message.details.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {showAdd && (
        <div className="mb-6 rounded-xl border border-cyan/30 bg-white p-6">
          <h4 className="mb-4 text-lg font-bold">Ajouter des codes</h4>
          <div className="grid gap-4">
            <div>
              <label htmlFor="code-add-product" className="mb-1 block text-sm font-medium">Produit</label>
              <select
                id="code-add-product"
                value={formData.product_id}
                onChange={(e) => {
                  const selected = products.find((p) => p.id === e.target.value);
                  setFormData({ ...formData, product_id: e.target.value, buy_price: selected?.buy_price ?? 0 });
                }}
                className="w-full rounded-lg border border-black/20 p-2"
              >
                <option value="">Sélectionner...</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>{p.category?.name} {p.amount} FCFA</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="code-add-codes" className="mb-1 block text-sm font-medium">Codes (un par ligne)</label>
              <textarea
                id="code-add-codes"
                value={formData.codes}
                onChange={(e) => setFormData({ ...formData, codes: e.target.value })}
                placeholder={"ABCD-1234-EFGH-5678\nABCD-1234-EFGH-5679"}
                rows={4}
                className="w-full rounded-lg border border-black/20 p-2 font-mono text-sm"
              />
            </div>
            <div>
              <label htmlFor="code-add-batch" className="mb-1 block text-sm font-medium">Référence batch</label>
              <input
                id="code-add-batch"
                type="text"
                value={formData.batch_reference}
                onChange={(e) => setFormData({ ...formData, batch_reference: e.target.value })}
                placeholder="Optionnel"
                className="w-full rounded-lg border border-black/20 p-2"
              />
            </div>
          </div>
          <div className="mt-4 flex gap-2">
            <button onClick={() => setShowAdd(false)} className="rounded-lg border border-black/20 px-4 py-2">Annuler</button>
            <button onClick={handleAddCodes} disabled={saving} className="rounded-lg bg-cyan px-4 py-2 font-medium text-black hover:bg-cyan/80 disabled:opacity-50">
              {saving ? "Ajout..." : "Ajouter"}
            </button>
          </div>
        </div>
      )}

      {filteredCodes.length === 0 ? (
        <SearchEmptyState query={searchQuery} emptyLabel="Aucun code" />
      ) : (
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {paginatedCodes.map((code) => {
            const addedAt = formatDateTime(code.created_at);
            const soldAt = formatDateTime(code.sold_at);
            const buyer = buyerLabel(code.buyer);
            const hasCreatorField = "created_by" in code;
            return (
              <div key={code.id} className={`rounded-lg border p-3 ${code.status === "available" ? "border-black/10 bg-white" : "border-black/5 bg-black/5"}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium">{code.product?.category?.name} {code.product?.amount} FCFA</span>
                  <span className={`rounded-full px-2 py-0.5 text-xs ${
                    code.status === "available" ? "bg-emerald-100 text-emerald-700" :
                    code.status === "sold" ? "bg-blue-100 text-blue-700" :
                    "bg-gray-100 text-gray-600"
                  }`}>
                    {statusLabel(code.status)}
                  </span>
                </div>
                <p className="mt-2 break-all font-mono text-sm">{code.code}</p>

                <dl className="mt-2 space-y-0.5 text-xs text-black/60">
                  {code.batch_reference && (
                    <div>
                      <dt className="inline">Lot : </dt>
                      <dd className="inline font-mono">{code.batch_reference}</dd>
                    </div>
                  )}
                  {addedAt && (
                    <div>
                      <dt className="sr-only">Ajout</dt>
                      <dd>
                        Ajouté le {addedAt}
                        {code.created_by?.email ? (
                          <> par <span className="break-all">{code.created_by.email}</span></>
                        ) : hasCreatorField ? (
                          <span className="text-black/40"> · admin inconnu</span>
                        ) : null}
                      </dd>
                    </div>
                  )}
                  {soldAt && (
                    <div>
                      <dt className="sr-only">Vente</dt>
                      <dd className="text-blue-700">
                        Vendu le {soldAt}
                        {buyer && <> à <span className="break-all">{buyer}</span></>}
                      </dd>
                    </div>
                  )}
                </dl>

                <div className="mt-2 flex gap-1">
                  {code.status === "available" && (
                    <button onClick={() => handleDeleteCode(code.id)} className="rounded border border-red-200 px-2 py-1 text-xs text-red-600 hover:bg-red-50">
                      Supprimer
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
      <Pagination
        page={page}
        pageSize={pageSize}
        total={filteredCodes.length}
        onPageChange={setPage}
        onPageSizeChange={(s) => { setPageSize(s); setPage(0); }}
      />
    </div>
  );
}
