"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, useRef, useEffect } from "react";
import { useCart } from "@/context/CartContext";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/lib/supabase/client";
import { setInterval } from "timers";

const categories = [
  { slug: "playstation", name: "PlayStation", icon: "🎮", colorClass: "text-blue-400" },
  { slug: "xbox",        name: "Xbox",        icon: "🎯", colorClass: "text-green-400" },
  { slug: "nintendo",    name: "Nintendo",    icon: "🍄", colorClass: "text-red-400" },
  { slug: "apple",       name: "Apple",       icon: "🍎", colorClass: "text-gray-400" },
];

const navLinks = [
  { href: "/shop",               label: "Produits",          icon: "🛍️" },
  { href: "/#comment-ca-marche", label: "Comment ça marche", icon: "❓" },
  { href: "/contact",            label: "Contact",           icon: "💬" },
];

export function Header() {
  const pathname      = usePathname();
  const router = useRouter();
  const { isAuthenticated, isAdmin, user, profile } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [catsOpen, setCatsOpen]     = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const { totalItems: cartCount }          = useCart();
  const dropdownRef                 = useRef<HTMLDivElement>(null);
  const userDropdownRef            = useRef<HTMLDivElement>(null);

  // Close user dropdown on outside click
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (userDropdownRef.current && !userDropdownRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  // Close dropdown on outside click
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setCatsOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  // Close mobile menu on route change
  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      setMobileOpen(false);
      setCatsOpen(false);
    }, 0);

    return () => window.clearTimeout(timeoutId);
  }, [pathname]);

  // Lock body scroll when mobile menu is open
  useEffect(() => {
    if (mobileOpen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => { document.body.style.overflow = ""; };
  }, [mobileOpen]);

  const softSurface = {
    border: "1px solid var(--border)",
    background: "color-mix(in srgb, var(--text) 6%, transparent)",
    color: "var(--text-muted)",
  } as const;

  const hoverSurface = "color-mix(in srgb, var(--text) 10%, transparent)";

  const handleSignOut = async () => {
    if (signingOut) return;

    setSigningOut(true);

    try {
      const response = await fetch("/api/auth/logout", { method: "POST" });
      console.log("Logout response:", response);

      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error || "Logout failed");
      }

      // await supabase?.auth.signOut();

    

      setInterval(() => {
        window.location.href = "/";
      }, 1000);
    } catch (error) {
      console.error("Logout error:", error);
      await supabase?.auth.signOut();
    } finally {
      setSigningOut(false);
      window.location.href = "/";
    }
  };

  const displayName =
    [profile?.prenoms, profile?.nom].filter(Boolean).join(" ") ||
    user?.email?.split("@")[0] ||
    "Mon compte";

  return (
    <>
      <header
        className="site-header"
        style={{
          background: "color-mix(in srgb, var(--bg) 88%, transparent)",
          borderBottom: "1px solid var(--border)",
          backdropFilter: "blur(20px)",
          WebkitBackdropFilter: "blur(20px)",
        }}
      >
        {/* ── Aurora orbs ── */}
        <div className="h-orb-layer" aria-hidden="true">
          <div className="h-orb h-orb-violet" />
          <div className="h-orb h-orb-rose"   />
          <div className="h-orb h-orb-amber"  />
          <div className="h-orb h-orb-cyan"   />
        </div>

        <div className="header-inner">

          {/* ── Logo ── */}
          <Link href="/" className="header-logo group">
            <div
              className="logo-box glitch-box"
              style={{
                background: "linear-gradient(135deg, var(--cyan), var(--violet))",
                boxShadow: "0 0 20px var(--cyan-glow)",
                animation: "logoPulse 3s ease-in-out infinite",
              }}
            >
              A
              <div className="glitch-layer" style={{ position: "absolute", inset: 0, borderRadius: "inherit" }} />
            </div>
            <span
              className="logo-text relative glitch-text"
              style={{ fontFamily: "var(--font-display)", color: "var(--text)" }}
            >
              AdexCard<span style={{ color: "var(--cyan)" }}>.ci</span>
              <span className="glitch-layer-text" style={{ position: "absolute", inset: 0 }} />
            </span>
          </Link>

          {/* ── Desktop nav ── */}
          <nav className="desktop-nav" aria-label="Navigation principale">
            {/* Categories dropdown */}
            <div className="relative" ref={dropdownRef}>
              <button
                onClick={() => setCatsOpen(!catsOpen)}
                style={{
                  color: catsOpen ? "var(--text)" : "var(--text-muted)",
                  background: catsOpen ? hoverSurface : "transparent",
                }}
                className="nav-link flex items-center gap-1.5"
                aria-expanded={catsOpen}
                aria-haspopup="true"
              >
                Catégories
                <svg
                  className={`dropdown-chevron ${catsOpen ? "rotated" : ""}`}
                  fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                </svg>
              </button>

              {catsOpen && (
                <div className="dropdown-menu dropdown-anim" role="menu">
                  <div style={{ padding: "6px" }}>
                    {categories.map((cat) => (
                      <Link
                        key={cat.slug}
                        href={`/shop?category=${cat.slug}`}
                        onClick={() => setCatsOpen(false)}
                        role="menuitem"
                        className="dropdown-item"
                        style={{ color: "var(--text-muted)" }}
                        onMouseEnter={(e) => {
                          e.currentTarget.style.background = hoverSurface;
                          e.currentTarget.style.color = "var(--text)";
                        }}
                        onMouseLeave={(e) => {
                          e.currentTarget.style.background = "transparent";
                          e.currentTarget.style.color = "var(--text-muted)";
                        }}
                      >
                        <span className="text-base">{cat.icon}</span>
                        <span className={cat.colorClass}>{cat.name}</span>
                      </Link>
                    ))}

                    <div style={{ margin: "4px 0", borderTop: "1px solid var(--border)" }} />

                    <Link
                      href="/shop"
                      onClick={() => setCatsOpen(false)}
                      role="menuitem"
                      className="dropdown-item"
                      style={{ color: "var(--text-muted)" }}
                      onMouseEnter={(e) => {
                        e.currentTarget.style.background = hoverSurface;
                        e.currentTarget.style.color = "var(--text)";
                      }}
                      onMouseLeave={(e) => {
                        e.currentTarget.style.background = "transparent";
                        e.currentTarget.style.color = "var(--text-muted)";
                      }}
                    >
                      <span className="text-base">🛍️</span>
                      <span style={{ color: "var(--cyan)" }}>Toutes les cartes</span>
                    </Link>
                  </div>
                </div>
              )}
            </div>

            {/* Other nav links */}
            {navLinks.map((link) => {
              const active = pathname === link.href;
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  style={{
                    color: active ? "var(--text)" : "var(--text-muted)",
                    background: active ? hoverSurface : "transparent",
                  }}
                  className="nav-link"
                  aria-current={active ? "page" : undefined}
                  onMouseEnter={(e) => {
                    if (!active) {
                      e.currentTarget.style.background = hoverSurface;
                      e.currentTarget.style.color = "var(--text)";
                    }
                  }}
                  onMouseLeave={(e) => {
                    if (!active) {
                      e.currentTarget.style.background = "transparent";
                      e.currentTarget.style.color = "var(--text-muted)";
                    }
                  }}
                >
                  {link.label}
                </Link>
              );
            })}
          </nav>

{/* ── Desktop actions ── */}
          <div className="desktop-actions">
            <ThemeToggle />

            <Link
              href="/cart"
              style={{ ...softSurface }}
              className="cart-btn relative"
              aria-label="Panier"
              onMouseEnter={(e) => {
                e.currentTarget.style.background = hoverSurface;
                e.currentTarget.style.color = "var(--text)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = softSurface.background;
                e.currentTarget.style.color = softSurface.color;
              }}
            >
              <svg className="w-icon" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 3h1.386c.51 0 .955.343 1.087.835l.383 1.437M7.5 14.25a3 3 0 00-3 3h15.75m-12.75-3h11.218c1.121-2.3 2.1-4.684 2.924-7.138a60.114 60.114 0 00-16.536-1.84M7.5 14.25L5.106 5.272M6 20.25a.75.75 0 11-1.5 0 .75.75 0 011.5 0zm12.75 0a.75.75 0 11-1.5 0 .75.75 0 011.5 0z" />
              </svg>
              {cartCount > 0 && (
                <span className="cart-badge" aria-label={`${cartCount} article${cartCount > 1 ? "s" : ""}`}>
                  {cartCount}
                </span>
              )}
            </Link>

            {isAuthenticated ? (
              <div className="relative" ref={userDropdownRef}>
                <button
                  onClick={() => setUserMenuOpen(!userMenuOpen)}
                  style={{
                    color: "var(--text)",
                    background: userMenuOpen ? hoverSurface : "var(--bg)",
                    border: isAdmin ? "1px solid rgba(0,255,224,0.4)" : "1px solid var(--border)",
                    boxShadow: isAdmin ? "0 0 10px rgba(0,255,224,0.12)" : "none",
                  }}
                  className="nav-link flex items-center gap-1.5"
                  aria-expanded={userMenuOpen}
                  aria-haspopup="true"
                >
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z" />
                  </svg>
                  {isAdmin && (
                    <span style={{
                      fontSize: "9px", fontWeight: 800, letterSpacing: "0.06em",
                      background: "linear-gradient(135deg, var(--cyan), var(--violet))",
                      color: "#000", borderRadius: "4px", padding: "1px 5px",
                      textTransform: "uppercase", lineHeight: 1,
                    }}>
                      ADMIN
                    </span>
                  )}
                  {displayName}
                  <svg
                    className={`dropdown-chevron ${userMenuOpen ? "rotated" : ""}`}
                    fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                  </svg>
                </button>

{userMenuOpen && (
                  <div className="dropdown-menu dropdown-anim" role="menu">
                    <div style={{ padding: "6px" }}>
                      <Link
                        href="/dashboard"
                        onClick={() => setUserMenuOpen(false)}
                        role="menuitem"
                        className="dropdown-item"
                        style={{ color: "var(--text-muted)" }}
                        onMouseEnter={(e) => {
                          e.currentTarget.style.background = hoverSurface;
                          e.currentTarget.style.color = "var(--text)";
                        }}
                        onMouseLeave={(e) => {
                          e.currentTarget.style.background = "transparent";
                          e.currentTarget.style.color = "var(--text-muted)";
                        }}
                      >
                        <svg style={{ width: 16, height: 16, flexShrink: 0 }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6" />
                        </svg>
                        <span>Mon compte</span>
                      </Link>

                      <Link
                        href="/profile"
                        onClick={() => setUserMenuOpen(false)}
                        role="menuitem"
                        className="dropdown-item"
                        style={{ color: "var(--text-muted)" }}
                        onMouseEnter={(e) => {
                          e.currentTarget.style.background = hoverSurface;
                          e.currentTarget.style.color = "var(--text)";
                        }}
                        onMouseLeave={(e) => {
                          e.currentTarget.style.background = "transparent";
                          e.currentTarget.style.color = "var(--text-muted)";
                        }}
                      >
                        <svg style={{ width: 16, height: 16, flexShrink: 0 }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z" />
                        </svg>
                        <span>Mon profil</span>
                      </Link>

                      <Link
                        href="/dashboard"
                        onClick={() => setUserMenuOpen(false)}
                        role="menuitem"
                        className="dropdown-item"
                        style={{ color: "var(--text-muted)" }}
                        onMouseEnter={(e) => {
                          e.currentTarget.style.background = hoverSurface;
                          e.currentTarget.style.color = "var(--text)";
                        }}
                        onMouseLeave={(e) => {
                          e.currentTarget.style.background = "transparent";
                          e.currentTarget.style.color = "var(--text-muted)";
                        }}
                      >
                        <span>🎁</span>
                        <span>Mes achats</span>
                      </Link>

                      <div style={{ margin: "4px 0", borderTop: "1px solid var(--border)" }} />

                      <button
                        type="button"
                        onClick={() => {
                          setUserMenuOpen(false);
                          handleSignOut();
                        }}
                        disabled={signingOut}
                        role="menuitem"
                        className="dropdown-item"
                        style={{ color: "var(--text-muted)", width: "100%", border: "none", background: "transparent", cursor: signingOut ? "wait" : "pointer" }}
                        onMouseEnter={(e) => {
                          e.currentTarget.style.background = hoverSurface;
                          e.currentTarget.style.color = "var(--text)";
                        }}
                        onMouseLeave={(e) => {
                          e.currentTarget.style.background = "transparent";
                          e.currentTarget.style.color = "var(--text-muted)";
                        }}
                      >
                        <span>🚪</span>
                        <span>Déconnexion</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <>
                <Link
                  href="/login"
                  className="nav-link"
                  style={{ color: "var(--text-muted)" }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.background = hoverSurface;
                    e.currentTarget.style.color = "var(--text)";
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.background = "transparent";
                    e.currentTarget.style.color = "var(--text-muted)";
                  }}
                >
                  Connexion
                </Link>

                <Link
                  href="/register"
                  style={{
                    background: "linear-gradient(135deg, var(--violet), #6366f1)",
                    color: "#fff",
                    fontWeight: 700,
                    boxShadow: "0 4px 16px var(--violet-glow)",
                  }}
                  className="btn-sm btn-register"
                >
                  S&apos;inscrire
                </Link>
              </>
            )}
          </div>

          {/* ── Mobile actions ── */}
          <div className="mobile-actions">
            <ThemeToggle />

            <Link
              href="/cart"
              style={{ ...softSurface }}
              className="cart-btn relative"
              aria-label="Panier"
            >
              <svg className="w-icon" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 3h1.386c.51 0 .955.343 1.087.835l.383 1.437M7.5 14.25a3 3 0 00-3 3h15.75m-12.75-3h11.218c1.121-2.3 2.1-4.684 2.924-7.138a60.114 60.114 0 00-16.536-1.84M7.5 14.25L5.106 5.272M6 20.25a.75.75 0 11-1.5 0 .75.75 0 011.5 0zm12.75 0a.75.75 0 11-1.5 0 .75.75 0 011.5 0z" />
              </svg>
              {cartCount > 0 && (
                <span className="cart-badge" aria-label={`${cartCount} article${cartCount > 1 ? "s" : ""}`}>
                  {cartCount}
                </span>
              )}
            </Link>

            {isAuthenticated && (
              <Link
                href="/dashboard"
                aria-label="Mon compte"
                className="cart-btn"
                style={{
                  ...softSurface,
                  border: isAdmin ? "1px solid rgba(0,255,224,0.4)" : softSurface.border,
                  boxShadow: isAdmin ? "0 0 10px rgba(0,255,224,0.12)" : "none",
                }}
              >
                <svg className="w-icon" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z" />
                </svg>
              </Link>
            )}

            <button
              onClick={() => setMobileOpen(!mobileOpen)}
              className="hamburger-btn"
              aria-label={mobileOpen ? "Fermer le menu" : "Ouvrir le menu"}
              aria-expanded={mobileOpen}
            >
              <span className={`ham-line ${mobileOpen ? "ham-open-1" : ""}`} />
              <span className={`ham-line ${mobileOpen ? "ham-open-2" : ""}`} />
              <span className={`ham-line ${mobileOpen ? "ham-open-3" : ""}`} />
            </button>
          </div>
        </div>

      </header>

      {/* ── Mobile drawer v2 ── hors du <header> pour éviter le containing block backdrop-filter */}
      {mobileOpen && (
        <>
          {/* Backdrop */}
          <div className="md-backdrop" onClick={() => setMobileOpen(false)} aria-hidden="true" />

            <nav className="mobile-drawer" aria-label="Menu mobile">

              {/* ── User profile card (authenticated) ── */}
              {isAuthenticated && (
                <div className="md-profile">
                  <div className="md-avatar">
                    {displayName.charAt(0).toUpperCase()}
                  </div>
                  <div className="md-profile-info">
                    <div className="md-profile-name">{displayName}</div>
                    <div className="md-profile-email">{user?.email}</div>
                  </div>
                  {isAdmin && <span className="md-admin-tag">ADMIN</span>}
                </div>
              )}

              {/* ── Category grid ── */}
              <div>
                <p className="md-section-label">Catégories</p>
                <div className="md-cats-grid">
                  {categories.map((cat) => (
                    <Link
                      key={cat.slug}
                      href={`/shop?category=${cat.slug}`}
                      onClick={() => setMobileOpen(false)}
                      className={`md-cat-tile md-cat-${cat.slug}`}
                    >
                      <span className="md-cat-icon">{cat.icon}</span>
                      <span className="md-cat-name">{cat.name}</span>
                    </Link>
                  ))}
                </div>
              </div>

              {/* ── Nav links ── */}
              <div>
                <p className="md-section-label">Navigation</p>
                <div className="md-nav-links">
                  {navLinks.map((link) => {
                    const active = pathname === link.href;
                    return (
                      <Link
                        key={link.href}
                        href={link.href}
                        onClick={() => setMobileOpen(false)}
                        className={`md-nav-link${active ? " md-nav-link--active" : ""}`}
                        aria-current={active ? "page" : undefined}
                      >
                        <span className="md-nav-icon">{link.icon}</span>
                        <span className="md-nav-label">{link.label}</span>
                        <svg className="md-nav-arrow" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                        </svg>
                      </Link>
                    );
                  })}

                  {isAuthenticated && (
                    <>
                      <Link href="/dashboard" onClick={() => setMobileOpen(false)} className="md-nav-link">
                        <span className="md-nav-icon">🏠</span>
                        <span className="md-nav-label">Mon compte</span>
                        <svg className="md-nav-arrow" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                        </svg>
                      </Link>
                      <Link href="/profile" onClick={() => setMobileOpen(false)} className="md-nav-link">
                        <span className="md-nav-icon">👤</span>
                        <span className="md-nav-label">Mon profil</span>
                        <svg className="md-nav-arrow" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                        </svg>
                      </Link>
                      <Link href="/dashboard" onClick={() => setMobileOpen(false)} className="md-nav-link">
                        <span className="md-nav-icon">🎁</span>
                        <span className="md-nav-label">Mes achats</span>
                        <svg className="md-nav-arrow" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                        </svg>
                      </Link>
                    </>
                  )}
                </div>
              </div>

              {/* ── Auth section (bottom) ── */}
              <div className="md-auth-section">
                {isAuthenticated ? (
                  <button
                    type="button"
                    onClick={() => { setMobileOpen(false); handleSignOut(); }}
                    disabled={signingOut}
                    className="md-signout-btn"
                  >
                    🚪 {signingOut ? "Déconnexion…" : "Se déconnecter"}
                  </button>
                ) : (
                  <>
                    <Link href="/login" onClick={() => setMobileOpen(false)} className="md-login-btn">
                      Connexion
                    </Link>
                    <Link href="/register" onClick={() => setMobileOpen(false)} className="md-register-btn">
                      S&apos;inscrire gratuitement
                    </Link>
                  </>
                )}
              </div>

            </nav>
          </>
        )}

      {/* ── Styles ── */}
      <style>{`
        /* ── Header shell ── */
        .site-header {
          position: fixed;
          left: 0; right: 0; top: 0;
          z-index: 50;
          height: 64px;
        }
        .header-inner {
          position: relative;
          z-index: 1;
          margin: 0 auto;
          max-width: 1200px;
          height: 100%;
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 0 1rem;
          gap: 8px;
        }
        @media (min-width: 640px) {
          .header-inner { padding: 0 1.5rem; }
        }

        /* ── Logo ── */
        .header-logo {
          display: flex;
          align-items: center;
          gap: 10px;
          flex-shrink: 0;
          text-decoration: none;
        }
        .logo-box {
          position: relative;
          display: flex;
          align-items: center;
          justify-content: center;
          width: 36px; height: 36px;
          border-radius: 12px;
          font-size: 14px;
          font-weight: 900;
          color: #000;
          flex-shrink: 0;
        }
        .logo-text {
          font-size: 17px;
          font-weight: 700;
          letter-spacing: -0.02em;
          transition: color 0.2s;
          white-space: nowrap;
        }

        /* ── Desktop nav ── */
        .desktop-nav {
          display: none;
          align-items: center;
          gap: 2px;
          font-size: 13px;
          font-weight: 500;
        }
        @media (min-width: 768px) {
          .desktop-nav { display: flex; }
        }
        .nav-link {
          display: flex;
          align-items: center;
          border-radius: 8px;
          padding: 7px 12px;
          transition: all 0.15s;
          white-space: nowrap;
          text-decoration: none;
        }
        .dropdown-chevron {
          width: 14px; height: 14px;
          transition: transform 0.2s;
        }
        .dropdown-chevron.rotated { transform: rotate(180deg); }

        /* ── Dropdown ── */
        .dropdown-menu {
          position: absolute;
          left: 0; top: 100%;
          margin-top: 8px;
          width: 208px;
          border-radius: 14px;
          overflow: hidden;
          box-shadow: 0 20px 40px rgba(0,0,0,0.35);
          border: 1px solid var(--border);
          background: color-mix(in srgb, var(--bg2) 92%, transparent);
          backdrop-filter: blur(20px);
        }
        .dropdown-item {
          display: flex;
          align-items: center;
          gap: 12px;
          border-radius: 8px;
          padding: 9px 12px;
          font-size: 13px;
          transition: all 0.15s;
          text-decoration: none;
        }

        /* ── Desktop actions ── */
        .desktop-actions {
          display: none;
          align-items: center;
          gap: 8px;
        }
        @media (min-width: 768px) {
          .desktop-actions { display: flex; }
        }
        .cart-btn {
          position: relative;
          display: flex;
          align-items: center;
          justify-content: center;
          width: 36px; height: 36px;
          border-radius: 8px;
          transition: all 0.15s;
          text-decoration: none;
          flex-shrink: 0;
        }
        .w-icon { width: 18px; height: 18px; }
        .cart-badge {
          position: absolute;
          right: -4px; top: -4px;
          display: flex;
          align-items: center;
          justify-content: center;
          width: 16px; height: 16px;
          border-radius: 50%;
          font-size: 10px;
          font-weight: 700;
          color: #000;
          background: var(--cyan);
          animation: badgePulse 2s ease-in-out infinite;
        }
        .btn-register {
          border-radius: 999px;
          padding: 8px 20px;
          transition: transform 0.15s, box-shadow 0.15s;
          font-size: 13px;
          white-space: nowrap;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          text-decoration: none;
        }
        .btn-register:hover {
          transform: translateY(-1px);
          box-shadow: 0 6px 20px var(--violet-glow);
        }

        /* ── Mobile actions ── */
        .mobile-actions {
          display: flex;
          align-items: center;
          gap: 8px;
        }
        @media (min-width: 768px) {
          .mobile-actions { display: none; }
        }

        /* ── Hamburger ── */
        .hamburger-btn {
          display: flex;
          flex-direction: column;
          gap: 5px;
          padding: 8px;
          background: transparent;
          border: none;
        }
        .ham-line {
          display: block;
          width: 20px;
          height: 2px;
          border-radius: 2px;
          background: var(--text);
          transition: all 0.3s;
          transform-origin: center;
        }
        .ham-open-1 { transform: translateY(7px) rotate(45deg); }
        .ham-open-2 { transform: scaleX(0); opacity: 0; }
        .ham-open-3 { transform: translateY(-7px) rotate(-45deg); }

/* ── Mobile drawer v2 ── */
        .md-backdrop {
          position: fixed;
          inset: 0;
          top: 64px;
          background: rgba(0,0,0,0.45);
          z-index: 48;
          animation: mdFadeIn 0.22s ease;
        }
        @keyframes mdFadeIn { from { opacity: 0; } to { opacity: 1; } }

        .mobile-drawer {
          position: fixed;
          left: 0; right: 0;
          top: 64px; bottom: 0;
          z-index: 49;
          overflow-y: auto;
          -webkit-overflow-scrolling: touch;
          display: flex;
          flex-direction: column;
          gap: 22px;
          padding: 20px 16px 40px;
          border-top: 1px solid var(--border);
          animation: mdSlideDown 0.28s cubic-bezier(0.22,1,0.36,1) both;
        }
        html.light .mobile-drawer { background: #fafbff; }
        html.dark  .mobile-drawer { background: var(--bg); }
        @keyframes mdSlideDown {
          from { opacity: 0; transform: translateY(-10px); }
          to   { opacity: 1; transform: translateY(0); }
        }
        @media (min-width: 768px) {
          .mobile-drawer { display: none; }
          .md-backdrop   { display: none; }
        }

        /* Profile card */
        .md-profile {
          display: flex; align-items: center; gap: 12px;
          padding: 14px 16px; border-radius: 16px;
          border: 1px solid var(--border);
          background: color-mix(in srgb, var(--bg2) 80%, transparent);
        }
        .md-avatar {
          width: 44px; height: 44px; border-radius: 50%;
          display: flex; align-items: center; justify-content: center;
          font-size: 18px; font-weight: 800; color: #fff; flex-shrink: 0;
          background: linear-gradient(135deg, var(--violet), #6366f1);
        }
        .md-profile-name  { font-size: 15px; font-weight: 700; color: var(--text); }
        .md-profile-email { font-size: 11px; color: var(--text-faint); margin-top: 2px; }
        .md-admin-tag {
          margin-left: auto; font-size: 9px; font-weight: 800;
          letter-spacing: 0.06em; text-transform: uppercase;
          background: linear-gradient(135deg, var(--cyan), var(--violet));
          color: #000; border-radius: 6px; padding: 3px 8px;
        }

        /* Section labels */
        .md-section-label {
          font-size: 10px; font-weight: 700;
          text-transform: uppercase; letter-spacing: 0.12em;
          color: var(--text-faint); margin-bottom: 10px;
        }

        /* Category grid */
        .md-cats-grid {
          display: grid; grid-template-columns: 1fr 1fr; gap: 10px;
        }
        .md-cat-tile {
          display: flex; flex-direction: column;
          align-items: center; justify-content: center;
          gap: 8px; padding: 18px 12px; border-radius: 16px;
          border: 1px solid var(--border); text-decoration: none;
          background: color-mix(in srgb, var(--bg2) 60%, transparent);
          transition: transform 0.15s;
          -webkit-tap-highlight-color: transparent;
        }
        .md-cat-tile:active { transform: scale(0.96); }
        .md-cat-icon { font-size: 28px; }
        .md-cat-name { font-size: 13px; font-weight: 700; color: var(--text); }
        .md-cat-playstation { border-color: rgba(59,130,246,0.3); }
        .md-cat-playstation:active { background: rgba(59,130,246,0.1); }
        .md-cat-xbox        { border-color: rgba(34,197,94,0.3); }
        .md-cat-xbox:active { background: rgba(34,197,94,0.1); }
        .md-cat-nintendo    { border-color: rgba(239,68,68,0.3); }
        .md-cat-nintendo:active { background: rgba(239,68,68,0.08); }
        .md-cat-apple       { border-color: rgba(163,163,163,0.2); }
        .md-cat-apple:active { background: rgba(163,163,163,0.06); }

        /* Nav links */
        .md-nav-links { display: flex; flex-direction: column; gap: 2px; }
        .md-nav-link {
          display: flex; align-items: center; gap: 14px;
          padding: 14px 16px; border-radius: 14px;
          text-decoration: none; font-size: 15px; font-weight: 600;
          color: var(--text-muted); border: 1px solid transparent;
          transition: background 0.15s, color 0.15s;
          -webkit-tap-highlight-color: transparent;
        }
        .md-nav-link:active { background: color-mix(in srgb, var(--text) 6%, transparent); }
        .md-nav-link--active {
          color: var(--violet); background: var(--violet-dim);
          border-color: var(--border-violet);
        }
        .md-nav-icon  { font-size: 18px; width: 26px; text-align: center; flex-shrink: 0; }
        .md-nav-label { flex: 1; }
        .md-nav-arrow { width: 14px; height: 14px; opacity: 0.3; flex-shrink: 0; }

        /* Auth section */
        .md-auth-section {
          margin-top: auto; display: flex;
          flex-direction: column; gap: 10px;
          padding-top: 20px; border-top: 1px solid var(--border);
        }
        .md-login-btn {
          display: flex; align-items: center; justify-content: center;
          padding: 14px 24px; border-radius: 999px;
          border: 1px solid var(--border); font-size: 15px; font-weight: 600;
          color: var(--text-muted); text-decoration: none;
          transition: border-color 0.15s, color 0.15s;
          -webkit-tap-highlight-color: transparent;
        }
        .md-login-btn:active { border-color: var(--violet); color: var(--violet); }
        .md-register-btn {
          display: flex; align-items: center; justify-content: center;
          padding: 15px 24px; border-radius: 999px;
          font-size: 15px; font-weight: 700; color: #fff; text-decoration: none;
          background: linear-gradient(135deg, var(--violet), #6366f1);
          box-shadow: 0 4px 20px var(--violet-glow);
          -webkit-tap-highlight-color: transparent;
        }
        .md-register-btn:active { opacity: 0.9; }
        .md-signout-btn {
          display: flex; align-items: center; justify-content: center;
          padding: 14px; border-radius: 999px; width: 100%;
          border: 1px solid var(--border); font-size: 14px; font-weight: 600;
          color: var(--text-muted); background: transparent; cursor: pointer;
          -webkit-tap-highlight-color: transparent;
        }
        .md-signout-btn:active {
          background: rgba(239,68,68,0.06); color: #ef4444;
          border-color: rgba(239,68,68,0.3);
        }
        .md-signout-btn:disabled { opacity: 0.5; cursor: wait; }

        /* ── Animations ── */
        @keyframes logoPulse {
          0%,100% { box-shadow: 0 0 20px var(--cyan-glow); }
          50% { box-shadow: 0 0 40px var(--cyan-glow), 0 0 80px color-mix(in srgb, var(--violet) 40%, transparent); }
        }
        @keyframes badgePulse {
          0%,100% { transform: scale(1); }
          50% { transform: scale(1.25); }
        }
        @keyframes glitch {
          0% { transform: translate(0); }
          20% { transform: translate(-2px,2px); }
          40% { transform: translate(-2px,-2px); }
          60% { transform: translate(2px,2px); }
          80% { transform: translate(2px,-2px); }
          100% { transform: translate(0); }
        }
        @keyframes glitch-clip {
          0%   { clip-path: inset(50% 0 30% 0); }
          20%  { clip-path: inset(10% 0 80% 0); }
          40%  { clip-path: inset(40% 0 40% 0); }
          60%  { clip-path: inset(80% 0 10% 0); }
          80%  { clip-path: inset(30% 0 60% 0); }
          100% { clip-path: inset(50% 0 30% 0); }
        }
        .glitch-box:hover .glitch-layer {
          animation: glitch 0.2s linear infinite;
          background: var(--cyan);
          opacity: 0.5;
          mix-blend-mode: screen;
        }
        .glitch-text:hover {
          animation: glitch 0.3s linear infinite;
        }
        .glitch-text:hover .glitch-layer-text {
          animation: glitch-clip 0.2s linear infinite;
          background: var(--cyan);
          color: var(--text);
          mix-blend-mode: difference;
          pointer-events: none;
        }

        /* ── Tablet: show a compact nav (≥ 640px < 768px) ── */
        @media (min-width: 640px) and (max-width: 767px) {
          .desktop-nav {
            display: flex;
          }
          .desktop-actions {
            display: none;
          }
          .mobile-actions {
            display: flex;
          }
        }

        /* ═══════════════════════════════════════
           HEADER AURORA ORBS
           Clippés dans h-orb-layer (overflow:hidden)
           sans bloquer les dropdowns qui sont
           dans header-inner (z-index:1 au-dessus)
        ═══════════════════════════════════════ */
        .h-orb-layer {
          position: absolute;
          inset: 0;
          overflow: hidden;
          pointer-events: none;
          z-index: 0;
        }
        .h-orb {
          position: absolute;
          border-radius: 50%;
          pointer-events: none;
          will-change: transform;
        }

        /* 1 ── Violet  |  coin haut-gauche, ancre du thème */
        .h-orb-violet {
          width: 260px; height: 260px;
          top: -120px; left: -70px;
          filter: blur(65px);
          animation: hOrbA 12s ease-in-out infinite alternate;
        }
        html.light .h-orb-violet { background: rgba(124, 58, 237, 0.18); }
        html.dark  .h-orb-violet { background: rgba(139, 92, 246, 0.26); }

        /* 2 ── Rose  |  tiers gauche, pont chaud */
        .h-orb-rose {
          width: 200px; height: 200px;
          top: -90px; left: 22%;
          filter: blur(55px);
          animation: hOrbB 9s ease-in-out 2s infinite alternate;
        }
        html.light .h-orb-rose { background: rgba(236, 72, 153, 0.12); }
        html.dark  .h-orb-rose { background: rgba(236, 72, 153, 0.18); }

        /* 3 ── Amber  |  centre-droit, chaleur */
        .h-orb-amber {
          width: 180px; height: 180px;
          top: -70px; right: 28%;
          filter: blur(50px);
          animation: hOrbC 10s ease-in-out 4s infinite alternate;
        }
        html.light .h-orb-amber { background: rgba(245, 158, 11, 0.1); }
        html.dark  .h-orb-amber { background: rgba(245, 158, 11, 0.14); }

        /* 4 ── Cyan  |  coin haut-droit, froid */
        .h-orb-cyan {
          width: 240px; height: 240px;
          top: -110px; right: -60px;
          filter: blur(60px);
          animation: hOrbD 11s ease-in-out 1s infinite alternate;
        }
        html.light .h-orb-cyan { background: rgba(37,  99, 235, 0.14); }
        html.dark  .h-orb-cyan { background: rgba(59, 130, 246, 0.22); }

        /* Dérives douces, chaque orb va dans une direction opposée */
        @keyframes hOrbA { from { transform: translate(  0px,  0px); } to { transform: translate( 25px, 18px); } }
        @keyframes hOrbB { from { transform: translate(  0px,  0px); } to { transform: translate(-20px, 22px); } }
        @keyframes hOrbC { from { transform: translate(  0px,  0px); } to { transform: translate( 18px,-15px); } }
        @keyframes hOrbD { from { transform: translate(  0px,  0px); } to { transform: translate(-22px, 20px); } }
      `}</style>
    </>
  );
}
