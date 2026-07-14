import Link from "next/link";
import Image from "next/image";
import { createClient } from "@/lib/supabase/server";

const DEFAULTS = {
  location: "Abidjan, Côte d'Ivoire",
  contact_email: "support@AdexCard.ci",
  contact_phone: "+225 07 05 89 80 80",
  context: "La plateforme gaming ivoirienne",
  description:
    "La plateforme gaming ivoirienne pour acheter tes cartes USA, Xbox, Nintendo, iTunes. Livraison instantanée, paiement local sécurisé.",
};

async function getPlatformSettings() {
  try {
    const supabase = await createClient();
    const { data } = await supabase
      .from("platform_settings")
      .select("location, contact_email, contact_phone, context, description")
      .single();
    return data ?? DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

export async function Footer() {
  const year = new Date().getFullYear();
  const settings = await getPlatformSettings();

  return (
    <>
      <footer
        style={{
          borderTop: "1px solid var(--border)",
          background: "var(--bg)",
          backdropFilter: "blur(16px)",
        }}
      >
      <div className="mx-auto w-full max-w-6xl px-4 py-14">
        <div className="grid gap-10 md:grid-cols-4">

          {/* Brand */}
          <div className="md:col-span-1">
            <Link href="/" className="inline-flex items-center">
              <Image
                src="/logo-adex-store-card.png"
                alt="AdexCard.ci"
                width={140}
                height={33}
                className="footer-logo-img"
              />
            </Link>
            <p className="mt-4 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
              {settings.description}
            </p>
            <div className="mt-4 flex items-center gap-2 flex-wrap">
              <span className="badge badge-green">⚡ Livraison {"<"} 2 min</span>
              <span className="badge badge-cyan">🔒 Paiement securise</span>
            </div>
          </div>

          {/* Produits */}
          <div>
            <h3 className="mb-4 text-xs font-bold uppercase tracking-widest" style={{ color: "var(--text-muted)" }}>
              Produits
            </h3>
            <ul className="space-y-2.5">
              {[
                { href: "/shop",                      label: "Toutes les cartes" },
                { href: "/shop?category=playstation", label: "PlayStation" },
                { href: "/shop?category=xbox",        label: "Xbox" },
                { href: "/shop?category=nintendo",    label: "Nintendo" },
              ].map((l) => (
                <li key={l.href}>
                  <Link
                    href={l.href}
                    style={{ color: "var(--text-muted)", fontSize: 13 }}
                    className="transition-colors hover:text-[var(--cyan)]"
                  >
                    {l.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          {/* Informations */}
          <div>
            <h3 className="mb-4 text-xs font-bold uppercase tracking-widest" style={{ color: "var(--text-muted)" }}>
              Informations
            </h3>
            <ul className="space-y-2.5">
              {[
                { href: "#", label: "FAQ" },
                { href: "#", label: "Contact" },
                { href: "#", label: "Mentions legales" },
              ].map((l) => (
                <li key={l.label}>
                  <Link
                    href={l.href}
                    style={{ color: "var(--text-muted)", fontSize: 13 }}
                    className="transition-colors hover:text-[var(--text)]"
                  >
                    {l.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          {/* Contact */}
          <div>
            <h3 className="mb-4 text-xs font-bold uppercase tracking-widest" style={{ color: "var(--text-muted)" }}>
              Contact
            </h3>
            <ul className="space-y-2" style={{ fontSize: 13, color: "var(--text-muted)", lineHeight: 1.8 }}>
              <li>📍 {settings.location}</li>
              <li>📧 {settings.contact_email}</li>
              <li>📱 {settings.contact_phone}</li>
              <li style={{ fontSize: 11, color: "var(--text-faint)" }}>Disponible 7j/7 — 8h a 22h</li>
            </ul>
          </div>
        </div>

        {/* Bottom bar */}
        <div
          className="mt-12 flex flex-col items-start justify-between gap-4 pt-7 sm:flex-row sm:items-center"
          style={{ borderTop: "1px solid var(--border)", fontSize: 12, color: "var(--text-faint)" }}
        >
          <p>© {year} AdexCard.ci — Tous droits reserves.</p>
          <div className="flex flex-wrap items-center gap-3">
            <span className="badge" style={{ background: "var(--payment-cyan-dim)", border: "1px solid var(--payment-cyan)", color: "var(--cyan)" }}>
              💳 Djamo
            </span>
            <span className="badge" style={{ background: "var(--payment-amber-dim)", border: "1px solid var(--payment-amber)", color: "var(--amber)" }}>
              📱 Moov Money
            </span>
            <span className="badge" style={{ background: "rgba(0,154,68,0.08)", border: "1px solid rgba(0,154,68,0.2)", color: "var(--green)" }}>
              🇨🇮 Paiement local
            </span>
          </div>
        </div>
      </div>
    </footer>
    <style>{`
      .footer-logo-img {
        height: 32px;
        width: auto;
      }
      html.dark .footer-logo-img {
        filter: invert(1);
      }
    `}</style>
    </>
  );
}
