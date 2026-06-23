"use client";

import { useEffect, useState } from "react";

interface PlatformSettings {
  id: string;
  location: string;
  contact_email: string;
  contact_phone: string;
  context: string;
  description: string;
  updated_at: string;
}

export function PlatformSettingsEditor() {
  const [settings, setSettings] = useState<PlatformSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [form, setForm] = useState({
    location: "",
    contact_email: "",
    contact_phone: "",
    context: "",
    description: "",
  });

  useEffect(() => {
    fetch("/api/admin/platform-settings")
      .then((r) => r.json())
      .then(({ data }) => {
        if (data) {
          setSettings(data);
          setForm({
            location: data.location,
            contact_email: data.contact_email,
            contact_phone: data.contact_phone,
            context: data.context,
            description: data.description,
          });
        }
      })
      .catch(() => setError("Impossible de charger les paramètres"))
      .finally(() => setLoading(false));
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSuccess(false);

    try {
      const res = await fetch("/api/admin/platform-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });

      const json = await res.json();
      if (!res.ok) {
        setError(json.error || "Erreur lors de la sauvegarde");
      } else {
        setSettings(json.data as PlatformSettings);
        setSuccess(true);
        setTimeout(() => setSuccess(false), 3000);
      }
    } catch {
      setError("Erreur réseau");
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <p style={{ color: "var(--text-muted)" }}>Chargement...</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold" style={{ color: "var(--text)", fontFamily: "var(--font-display)" }}>
          Paramètres de la plateforme
        </h2>
        <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
          Ces informations s&apos;affichent dans le footer du site.
        </p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-5">
        <div className="grid gap-5 sm:grid-cols-2">
          {/* Localisation */}
          <div>
            <label className="mb-2 block text-sm font-medium" style={{ color: "var(--text-muted)" }}>
              📍 Localisation
            </label>
            <input
              type="text"
              value={form.location}
              onChange={(e) => setForm((f) => ({ ...f, location: e.target.value }))}
              placeholder="Abidjan, Côte d'Ivoire"
              required
              className="w-full rounded-xl px-4 py-3 text-sm transition-all focus:outline-none"
              style={{
                background: "var(--bg3)",
                border: "1px solid var(--border)",
                color: "var(--text)",
              }}
              onFocus={(e) => (e.currentTarget.style.borderColor = "var(--cyan)")}
              onBlur={(e) => (e.currentTarget.style.borderColor = "var(--border)")}
            />
          </div>

          {/* Email */}
          <div>
            <label className="mb-2 block text-sm font-medium" style={{ color: "var(--text-muted)" }}>
              📧 Email de contact
            </label>
            <input
              type="email"
              value={form.contact_email}
              onChange={(e) => setForm((f) => ({ ...f, contact_email: e.target.value }))}
              placeholder="support@AdexCard.ci"
              required
              className="w-full rounded-xl px-4 py-3 text-sm transition-all focus:outline-none"
              style={{
                background: "var(--bg3)",
                border: "1px solid var(--border)",
                color: "var(--text)",
              }}
              onFocus={(e) => (e.currentTarget.style.borderColor = "var(--cyan)")}
              onBlur={(e) => (e.currentTarget.style.borderColor = "var(--border)")}
            />
          </div>

          {/* Téléphone */}
          <div>
            <label className="mb-2 block text-sm font-medium" style={{ color: "var(--text-muted)" }}>
              📱 Téléphone de contact
            </label>
            <input
              type="tel"
              value={form.contact_phone}
              onChange={(e) => setForm((f) => ({ ...f, contact_phone: e.target.value }))}
              placeholder="+225 07 05 89 80 80"
              required
              className="w-full rounded-xl px-4 py-3 text-sm transition-all focus:outline-none"
              style={{
                background: "var(--bg3)",
                border: "1px solid var(--border)",
                color: "var(--text)",
              }}
              onFocus={(e) => (e.currentTarget.style.borderColor = "var(--cyan)")}
              onBlur={(e) => (e.currentTarget.style.borderColor = "var(--border)")}
            />
          </div>
        </div>

        {/* Contexte */}
        <div>
          <label className="mb-2 block text-sm font-medium" style={{ color: "var(--text-muted)" }}>
            🏷️ Contexte (slogan court)
          </label>
          <input
            type="text"
            value={form.context}
            onChange={(e) => setForm((f) => ({ ...f, context: e.target.value }))}
            placeholder="La plateforme gaming ivoirienne"
            required
            className="w-full rounded-xl px-4 py-3 text-sm transition-all focus:outline-none"
            style={{
              background: "var(--bg3)",
              border: "1px solid var(--border)",
              color: "var(--text)",
            }}
            onFocus={(e) => (e.currentTarget.style.borderColor = "var(--cyan)")}
            onBlur={(e) => (e.currentTarget.style.borderColor = "var(--border)")}
          />
        </div>

        {/* Description */}
        <div>
          <label className="mb-2 block text-sm font-medium" style={{ color: "var(--text-muted)" }}>
            📝 Description (footer — section marque)
          </label>
          <textarea
            value={form.description}
            onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
            placeholder="La plateforme gaming ivoirienne pour acheter tes cartes..."
            required
            rows={4}
            className="w-full resize-none rounded-xl px-4 py-3 text-sm transition-all focus:outline-none"
            style={{
              background: "var(--bg3)",
              border: "1px solid var(--border)",
              color: "var(--text)",
            }}
            onFocus={(e) => (e.currentTarget.style.borderColor = "var(--cyan)")}
            onBlur={(e) => (e.currentTarget.style.borderColor = "var(--border)")}
          />
        </div>

        {/* Feedback */}
        {error && (
          <div
            className="rounded-xl px-4 py-3 text-sm"
            style={{ background: "rgba(239,68,68,0.08)", border: "1px solid rgba(239,68,68,0.2)", color: "#f87171" }}
          >
            {error}
          </div>
        )}
        {success && (
          <div
            className="rounded-xl px-4 py-3 text-sm"
            style={{ background: "var(--green-dim)", border: "1px solid var(--border-green)", color: "var(--green)" }}
          >
            ✅ Paramètres sauvegardés avec succès
          </div>
        )}

        {/* Preview */}
        <div
          className="rounded-xl p-4 space-y-1"
          style={{ background: "var(--bg3)", border: "1px solid var(--border)" }}
        >
          <p className="text-xs font-bold uppercase tracking-widest mb-3" style={{ color: "var(--text-muted)" }}>
            Aperçu footer
          </p>
          <p className="text-sm" style={{ color: "var(--text-muted)" }}>{form.description || "—"}</p>
          <p className="text-xs mt-2" style={{ color: "var(--text-faint)" }}>
            📍 {form.location || "—"} &nbsp;·&nbsp; 📧 {form.contact_email || "—"} &nbsp;·&nbsp; 📱 {form.contact_phone || "—"}
          </p>
        </div>

        {/* Submit */}
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="rounded-xl px-6 py-3 text-sm font-semibold transition-all"
            style={{
              background: saving ? "var(--cyan-dim)" : "linear-gradient(135deg, var(--cyan), var(--violet))",
              color: saving ? "var(--text-muted)" : "var(--bg)",
              border: "1px solid var(--border-cyan)",
              opacity: saving ? 0.7 : 1,
              cursor: saving ? "not-allowed" : "pointer",
            }}
          >
            {saving ? "Sauvegarde..." : "Sauvegarder"}
          </button>
        </div>
      </form>

      {settings?.updated_at && (
        <p className="text-xs" style={{ color: "var(--text-faint)" }}>
          Dernière mise à jour :{" "}
          {new Date(settings.updated_at).toLocaleString("fr-FR")}
        </p>
      )}
    </div>
  );
}
