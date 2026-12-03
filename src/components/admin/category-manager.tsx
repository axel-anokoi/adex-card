"use client";

import { useEffect, useState } from "react";
import { Pagination } from "./pagination";
import { SearchEmptyState } from "./search-empty-state";
import { extractStatusTerms, matchesSearch } from "@/lib/search";

// Status keywords matched as whole words ("actif" must not match "inactif").
const STATUS_TERMS: Record<string, "active" | "inactive"> = {
  actif: "active", active: "active", inactif: "inactive", inactive: "inactive",
};


interface Category {
  id: string;
  name: string;
  slug: string;
  logo_url: string | null;
  is_active: boolean;
  usage_guide_steps: string[];
  region_notice_title: string | null;
  region_notice_body: string | null;
  region_notice_steps: string[];
  created_at: string;
  updated_at: string;
}

// Upload image to storage
async function uploadImage(file: File, folder: string): Promise<string | null> {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("folder", folder);

  const res = await fetch("/api/admin/upload", {
    method: "POST",
    body: formData,
  });

  if (res.ok) {
    const data = await res.json();
    return data.url;
  }
  return null;
}

interface CategoryManagerProps {
  /** Debounced term from the admin header. */
  searchQuery?: string;
}

export function CategoryManager({ searchQuery = "" }: CategoryManagerProps = {}) {
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(10);

  // Back to the first page whenever the term changes (state adjusted during render).
  const [prevSearch, setPrevSearch] = useState(searchQuery);
  if (prevSearch !== searchQuery) {
    setPrevSearch(searchQuery);
    setPage(0);
  }

const [formData, setFormData] = useState({
    name: "",
    slug: "",
    logo_url: "",
is_active: true,
    usage_guide_steps: "",
    region_notice_title: "",
    region_notice_body: "",
    region_notice_steps: "",
  });
  const [logoFile, setLogoFile] = useState<File | null>(null);

  const linesToArray = (value: string) =>
    value.split("\n").map((s) => s.trim()).filter(Boolean);

  const fetchCategories = async () => {
    try {
      const res = await fetch("/api/admin/categories");
      if (res.ok) {
        const { data } = await res.json();
        setCategories(data || []);
      }
    } catch (error) {
      console.error("Failed to fetch categories:", error);
    } finally {
      setLoading(false);
    }
  };

useEffect(() => {
    fetchCategories();
  }, []);

  const generateSlug = (name: string) => {
    return name
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
  };

const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMessage(null);

    try {
      // Upload image if a file was selected
      let logoUrl = formData.logo_url;
      if (logoFile) {
        const uploadedUrl = await uploadImage(logoFile, "categories");
        if (uploadedUrl) {
          logoUrl = uploadedUrl;
        }
      }

      const payload = {
        ...(editingId ? { id: editingId } : {}),
        ...formData,
        logo_url: logoUrl,
        usage_guide_steps: linesToArray(formData.usage_guide_steps),
        region_notice_title: formData.region_notice_title.trim() || null,
        region_notice_body: formData.region_notice_body.trim() || null,
        region_notice_steps: linesToArray(formData.region_notice_steps),
      };
      const url = editingId
        ? `/api/admin/categories?id=${editingId}`
        : "/api/admin/categories";
      const method = editingId ? "PUT" : "POST";

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (res.ok) {
        setMessage({ type: "success", text: editingId ? "Catégorie mise à jour" : "Catégorie créée" });
        resetForm();
        fetchCategories();
      } else {
        const { error } = await res.json();
        setMessage({ type: "error", text: error || "Erreur" });
      }
    } catch (error) {
      setMessage({ type: "error", text: "Erreur lors de l'enregistrement" });
    } finally {
      setSaving(false);
    }
  };

  const handleEdit = (category: Category) => {
    setEditingId(category.id);
    setFormData({
      name: category.name,
      slug: category.slug,
      logo_url: category.logo_url || "",
      is_active: category.is_active,
      usage_guide_steps: (category.usage_guide_steps || []).join("\n"),
      region_notice_title: category.region_notice_title || "",
      region_notice_body: category.region_notice_body || "",
      region_notice_steps: (category.region_notice_steps || []).join("\n"),
    });
    setShowCreate(true);
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Supprimer cette catégorie ?")) return;

    try {
      const res = await fetch(`/api/admin/categories?id=${id}`, {
        method: "DELETE",
      });

      if (res.ok) {
        setMessage({ type: "success", text: "Catégorie supprimée" });
        fetchCategories();
      } else {
        const { error } = await res.json();
        setMessage({ type: "error", text: error || "Erreur" });
      }
    } catch (error) {
      setMessage({ type: "error", text: "Erreur lors de la suppression" });
    }
  };

  const handleToggleActive = async (id: string, isActive: boolean) => {
    try {
      const res = await fetch("/api/admin/categories", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, is_active: isActive }),
      });

      if (res.ok) {
        fetchCategories();
      }
    } catch (error) {
      console.error("Failed to toggle category:", error);
    }
  };

const resetForm = () => {
    setFormData({
      name: "",
      slug: "",
      logo_url: "",
      is_active: true,
      usage_guide_steps: "",
      region_notice_title: "",
      region_notice_body: "",
      region_notice_steps: "",
    });
    setLogoFile(null);
    setShowCreate(false);
    setEditingId(null);
  };

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <p style={{ color: "var(--text-muted)" }}>Chargement...</p>
      </div>
    );
  }

  const { statuses: searchStatuses, rest: searchText } = extractStatusTerms(searchQuery, STATUS_TERMS);
  const filteredCategories = categories.filter(
    (c) =>
      searchStatuses.every((s) => s === (c.is_active ? "active" : "inactive")) &&
      matchesSearch(searchText, [c.name, c.slug]),
  );

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <h3 className="text-lg font-bold" style={{ color: "var(--text)" }}>
          Gestion des catégories
        </h3>
        <button
          onClick={() => { resetForm(); setShowCreate(!showCreate); }}
          className="rounded-lg bg-cyan-500 px-4 py-2 text-sm font-bold text-white shadow-sm hover:bg-cyan-600 transition-colors"
        >
          + Nouvelle catégorie
        </button>
      </div>

      {message && (
        <div
          className={`mb-4 rounded-lg p-3 text-sm ${
            message.type === "success"
              ? "bg-emerald-500/10 text-emerald-600"
              : "bg-red-500/10 text-red-600"
          }`}
        >
          {message.text}
        </div>
      )}

      {showCreate && (
        <form onSubmit={handleSubmit} className="mb-6 rounded-xl border border-cyan/30 bg-white p-6">
          <h4 className="mb-4 text-lg font-bold">
            {editingId ? "Modifier la catégorie" : "Nouvelle catégorie"}
          </h4>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-sm font-medium">Nom</label>
              <input
                type="text"
                value={formData.name}
                onChange={(e) => {
                  setFormData({
                    ...formData,
                    name: e.target.value,
                    slug: editingId ? formData.slug : generateSlug(e.target.value),
                  });
                }}
                placeholder="PlayStation"
                required
                className="w-full rounded-lg border border-black/20 p-2"
              />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium">Slug</label>
              <input
                type="text"
                value={formData.slug}
                onChange={(e) => setFormData({ ...formData, slug: e.target.value })}
                placeholder="playstation"
                required
                className="w-full rounded-lg border border-black/20 p-2"
              />
            </div>
<div>
              <label className="mb-1 block text-sm font-medium">Logo</label>
              <input
                type="file"
                accept="image/*"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) setLogoFile(file);
                }}
                className="w-full rounded-lg border border-black/20 p-2 file:mr-2 file:rounded-lg file:border-0 file:bg-cyan file:px-2 file:py-1 file:text-black"
              />
              {logoFile && (
                <p className="mt-1 text-xs text-black/60">{logoFile.name}</p>
              )}
              {formData.logo_url && !logoFile && (
                <div className="mt-2">
                  <img src={formData.logo_url} alt="Preview" className="h-16 w-16 rounded-lg object-cover" />
                  <button
                    type="button"
                    onClick={() => setFormData({ ...formData, logo_url: "" })}
                    className="ml-2 text-xs text-red-500"
                  >
                    Supprimer
                  </button>
                </div>
              )}
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium">Statut</label>
              <select
                value={formData.is_active ? "true" : "false"}
                onChange={(e) => setFormData({ ...formData, is_active: e.target.value === "true" })}
                className="w-full rounded-lg border border-black/20 p-2"
              >
                <option value="true">Active</option>
                <option value="false">Inactive</option>
              </select>
            </div>
          </div>

          <div className="mt-4">
            <label className="mb-1 block text-sm font-medium">
              Guide d&apos;utilisation (une étape par ligne)
            </label>
            <textarea
              value={formData.usage_guide_steps}
              onChange={(e) => setFormData({ ...formData, usage_guide_steps: e.target.value })}
              placeholder={"Ouvrez l'App Store ou iTunes\nAppuyez sur votre profil → \"Entrer le code cadeau\"\nSaisissez le code reçu par email"}
              rows={4}
              className="w-full rounded-lg border border-black/20 p-2 font-mono text-sm"
            />
            <p className="mt-1 text-xs text-black/50">
              Affiché sous &quot;Comment utiliser votre carte&quot; sur la fiche produit et le modal d&apos;achat.
            </p>
          </div>

          <div className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/5 p-4">
            <p className="mb-3 text-sm font-medium">Avertissement régional (optionnel)</p>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-sm font-medium">Titre</label>
                <input
                  type="text"
                  value={formData.region_notice_title}
                  onChange={(e) => setFormData({ ...formData, region_notice_title: e.target.value })}
                  placeholder="🇫🇷 Région France"
                  className="w-full rounded-lg border border-black/20 p-2"
                />
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium">Corps</label>
                <input
                  type="text"
                  value={formData.region_notice_body}
                  onChange={(e) => setFormData({ ...formData, region_notice_body: e.target.value })}
                  placeholder="Cette carte est valable uniquement sur un compte configuré en France."
                  className="w-full rounded-lg border border-black/20 p-2"
                />
              </div>
            </div>
            <div className="mt-4">
              <label className="mb-1 block text-sm font-medium">Étapes spécifiques (une par ligne)</label>
              <textarea
                value={formData.region_notice_steps}
                onChange={(e) => setFormData({ ...formData, region_notice_steps: e.target.value })}
                placeholder={"Connectez-vous avec un Apple ID région France\nApp Store → Profil → Entrer le code cadeau\nSaisissez votre code"}
                rows={3}
                className="w-full rounded-lg border border-black/20 p-2 font-mono text-sm"
              />
            </div>
            <p className="mt-2 text-xs text-black/50">
              Laisser le titre et le corps vides pour ne rien afficher.
            </p>
          </div>

          <div className="mt-4 flex gap-2">
            <button type="button" onClick={resetForm} className="rounded-lg border border-black/20 px-4 py-2">
              Annuler
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-cyan px-4 py-2 font-medium text-black hover:bg-cyan/80 disabled:opacity-50"
            >
              {saving ? "Enregistrement..." : editingId ? "Mettre à jour" : "Créer"}
            </button>
          </div>
        </form>
      )}

      {filteredCategories.length === 0 ? (
        <SearchEmptyState query={searchQuery} emptyLabel="Aucune catégorie" />
      ) : (
        <div className="space-y-2">
          {filteredCategories.slice(page * pageSize, (page + 1) * pageSize).map((category) => (
            <div
              key={category.id}
              className={`flex items-center justify-between rounded-xl border p-4 ${
                category.is_active ? "border-black/10 bg-white" : "border-black/5 bg-black/5"
              }`}
            >
              <div className="flex items-center gap-4">
                {category.logo_url && (
                  <img src={category.logo_url} alt={category.name} className="h-10 w-10 rounded-lg object-cover" />
                )}
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-bold">{category.name}</span>
                    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                      category.is_active ? "bg-emerald-100 text-emerald-700" : "bg-gray-100 text-gray-600"
                    }`}>
                      {category.is_active ? "Active" : "Inactive"}
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-black/60">{category.slug}</p>
                </div>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => handleEdit(category)}
                  className="rounded-lg border border-black/20 px-3 py-1 text-sm hover:bg-black/5"
                >
                  Modifier
                </button>
                <button
                  onClick={() => handleToggleActive(category.id, !category.is_active)}
                  className="rounded-lg border border-black/20 px-3 py-1 text-sm hover:bg-black/5"
                >
                  {category.is_active ? "Désactiver" : "Activer"}
                </button>
                <button
                  onClick={() => handleDelete(category.id)}
                  className="rounded-lg border border-red-200 px-3 py-1 text-sm text-red-600 hover:bg-red-50"
                >
                  Supprimer
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      <Pagination
        page={page}
        pageSize={pageSize}
        total={filteredCategories.length}
        onPageChange={setPage}
        onPageSizeChange={(s) => { setPageSize(s); setPage(0); }}
      />
    </div>
  );
}
