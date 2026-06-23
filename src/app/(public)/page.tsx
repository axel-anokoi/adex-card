"use client";

import { useRef, useEffect } from "react";
import CategoriesSection from "@/components/categories/categorie-section";
import Link from "next/link";

// ─────────────────────────────────────────
//  DATA
// ─────────────────────────────────────────

const features = [
  { icon: "⚡", title: "Livraison < 2 min",  desc: "Code livré instantanément par email après paiement" },
  { icon: "🔐", title: "Paiement sécurisé",  desc: "Wave, Orange Money & Mobile Money acceptés" },
  { icon: "✅", title: "100% Officiel",       desc: "Codes authentiques garantis, jamais utilisés" },
  { icon: "💬", title: "Support 24/7",        desc: "Assistance rapide sur WhatsApp" },
];

const steps = [
  { num: "01", icon: "🛒", title: "Choisissez votre carte",  desc: "Parcourez le catalogue et sélectionnez la carte et le montant souhaités." },
  { num: "02", icon: "💳", title: "Payez en sécurité",       desc: "Réglez avec Wave, Orange Money ou Moov Money. 100% sécurisé et instantané." },
  { num: "03", icon: "📧", title: "Recevez votre code",      desc: "Votre code est livré par email en moins de 2 minutes. Prêt à l'emploi !" },
];

// ─────────────────────────────────────────
//  HERO
// ─────────────────────────────────────────

function HeroSection() {
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (window.matchMedia("(min-width: 768px)").matches) return;

    const CARD_W = 214; // 200px + 14px gap
    const TOTAL  = 4;
    let index    = 0;
    let paused   = false;
    let resumeId: ReturnType<typeof setTimeout>;

    const pause = () => {
      paused = true;
      clearTimeout(resumeId);
      resumeId = setTimeout(() => { paused = false; }, 4000);
    };

    el.addEventListener("touchstart", pause, { passive: true });

    const id = setInterval(() => {
      if (paused) return;
      index = (index + 1) % TOTAL;
      el.scrollTo({ left: index * CARD_W, behavior: "smooth" });
    }, 2800);

    return () => {
      clearInterval(id);
      clearTimeout(resumeId);
      el.removeEventListener("touchstart", pause);
    };
  }, []);

  return (
    <>
      <section className="hero-section">
        {/* ── Aurora background orbs ── */}
        <div className="hero-orb ho-violet" aria-hidden="true" />
        <div className="hero-orb ho-rose"   aria-hidden="true" />
        <div className="hero-orb ho-indigo" aria-hidden="true" />
        <div className="hero-orb ho-amber"  aria-hidden="true" />
        <div className="hero-orb ho-cyan"   aria-hidden="true" />
        <div className="hero-orb ho-mint"   aria-hidden="true" />

        <div className="hero-inner">
          {/* ── LEFT column ── */}
          <div className="hero-left">

            {/* Live delivery badge */}
            <div className="live-badge">
              <span className="live-ring" aria-hidden="true">
                <span className="live-dot" />
              </span>
              Livraison confirmée en <strong>moins de 2 min</strong>
            </div>

            {/* Heading */}
            <h1 className="hero-h1">
              Vos cartes<br />
              gaming &amp;<br />
              streaming
              <span className="hero-accent-block">
                <span className="hero-accent">instantanées</span>
                <span className="hero-underline" aria-hidden="true" />
              </span>
            </h1>

            {/* Sub text */}
            <p className="hero-sub">
              PlayStation · Xbox · iTunes · Google Play · Netflix<br className="sub-br" />
              <span className="sub-local">Payez en local — recevez en 2 minutes.</span>
            </p>

            {/* Payment method badges */}
            <div className="pay-row">
              <span className="pay-chip pc-wave">🌊 Wave</span>
              <span className="pay-chip pc-orange">🟠 Orange Money</span>
              <span className="pay-chip pc-moov">💙 Moov Money</span>
            </div>

            {/* CTAs */}
            <div className="hero-ctas">
              <Link href="/shop" className="cta-primary">
                Explorer les cartes
                <svg width="16" height="16" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 4.5L21 12m0 0l-7.5 7.5M21 12H3" />
                </svg>
              </Link>
              <Link href="/#comment-ca-marche" className="cta-ghost">
                Comment ça marche
              </Link>
            </div>

            {/* Trust chips */}
            <div className="trust-row">
              <span className="trust-item">✓ 100% Officiel</span>
              <span className="trust-sep" aria-hidden="true" />
              <span className="trust-item">⭐ 4.8 / 5 clients</span>
              <span className="trust-sep" aria-hidden="true" />
              <span className="trust-item">🔐 Codes garantis</span>
            </div>
          </div>

          {/* ── RIGHT column (desktop) / card scroll (mobile) ── */}
          <div className="hero-right" aria-hidden="true">

            {/* Delivery notification toast */}
            <div className="delivery-toast">
              <span className="toast-avatar">📧</span>
              <div className="toast-body">
                <div className="toast-title">Code envoyé !</div>
                <div className="toast-meta">PlayStation · 10 000 FCFA</div>
              </div>
              <div className="toast-elapsed">
                <span className="toast-dot" />
                <span>1 min 47 s</span>
              </div>
            </div>

            {/* 3-D card grid */}
            <div className="cards-scene" ref={scrollRef}>
              <div className="cards-grid">

                {/* PlayStation */}
                <div className="cg-card cg-ps cg-float-1">
                  <div className="cg-shine" />
                  <div className="cg-header">
                    <span className="cg-chip" />
                    <span className="cg-brand">PlayStation</span>
                  </div>
                  <div className="cg-center">
                    <span className="cg-mark ps-mark">PS</span>
                  </div>
                  <div className="cg-footer">
                    <span className="cg-dots">●●●● ●●●●</span>
                    <span>Gift Card</span>
                  </div>
                </div>

                {/* Xbox */}
                <div className="cg-card cg-xbox cg-float-2">
                  <div className="cg-shine" />
                  <div className="cg-header">
                    <span className="cg-chip" />
                    <span className="cg-brand">Xbox</span>
                  </div>
                  <div className="cg-center">
                    <span className="cg-mark xbox-mark">X</span>
                  </div>
                  <div className="cg-footer">
                    <span className="cg-dots">●●●● ●●●●</span>
                    <span>Game Pass</span>
                  </div>
                </div>

                {/* iTunes */}
                <div className="cg-card cg-apple cg-float-3">
                  <div className="cg-shine" />
                  <div className="cg-header">
                    <span className="cg-chip cg-chip-dark" />
                    <span className="cg-brand" style={{ color: "#888" }}>iTunes</span>
                  </div>
                  <div className="cg-center">
                    <span style={{ fontSize: 30 }}>🍎</span>
                  </div>
                  <div className="cg-footer" style={{ color: "#999" }}>
                    <span className="cg-dots">●●●● ●●●●</span>
                    <span>App Store</span>
                  </div>
                </div>

                {/* Netflix */}
                <div className="cg-card cg-netflix cg-float-4">
                  <div className="cg-shine" />
                  <div className="cg-header">
                    <span className="cg-chip" />
                    <span className="cg-brand">Netflix</span>
                  </div>
                  <div className="cg-center">
                    <span className="cg-mark nf-mark">N</span>
                  </div>
                  <div className="cg-footer">
                    <span className="cg-dots">●●●● ●●●●</span>
                    <span>Premium</span>
                  </div>
                </div>

              </div>
            </div>

            {/* Floating stock badge */}
            <div className="stock-badge">
              <span className="stock-pulse" />
              En stock maintenant
            </div>

            {/* Mobile-only swipe hint */}
            <div className="m-swipe-hint" aria-hidden="true">
              <span className="m-swipe-line" />
              <span>Glisser pour explorer</span>
              <span className="m-swipe-line" />
            </div>
          </div>
        </div>
      </section>

      <style>{`
        /* ══════════════════════════════
           HERO SECTION
        ══════════════════════════════ */
        .hero-section {
          position: relative;
          overflow: hidden;
          padding-top: 64px;
          min-height: 94vh;
          display: flex;
          flex-direction: column;
          justify-content: center;
          border-bottom: 1px solid var(--border);
        }
        html.light .hero-section {
          background: #fafbff;
        }
        html.dark .hero-section {
          background: var(--bg);
        }

        /* ═══════════════════════════
           AURORA ORBS — 6 cercles flous
        ═══════════════════════════ */
        .hero-orb {
          position: absolute;
          border-radius: 50%;
          pointer-events: none;
          will-change: transform;
        }

        /* 1 ── Violet  |  grand, coin haut-gauche, ancre du thème */
        .ho-violet {
          width: 640px; height: 640px;
          top: -220px; left: -140px;
          filter: blur(100px);
          animation: orbA 14s ease-in-out infinite alternate;
        }
        html.light .ho-violet { background: rgba(124, 58, 237, 0.18); }
        html.dark  .ho-violet { background: rgba(139, 92, 246, 0.26); }

        /* 2 ── Rose  |  coin haut-droit, contrepoint chaud */
        .ho-rose {
          width: 360px; height: 360px;
          top: -80px; right: -90px;
          filter: blur(75px);
          animation: orbB 11s ease-in-out 1.8s infinite alternate;
        }
        html.light .ho-rose { background: rgba(236, 72, 153, 0.11); }
        html.dark  .ho-rose { background: rgba(236, 72, 153, 0.19); }

        /* 3 ── Indigo  |  centre-haut, pont entre violet et rose */
        .ho-indigo {
          width: 260px; height: 260px;
          top: 8%; left: 38%;
          filter: blur(65px);
          animation: orbC 9s ease-in-out 4s infinite alternate;
        }
        html.light .ho-indigo { background: rgba(99, 102, 241, 0.1); }
        html.dark  .ho-indigo { background: rgba(99, 102, 241, 0.18); }

        /* 4 ── Amber  |  bas-gauche, chaleur de contraste */
        .ho-amber {
          width: 310px; height: 310px;
          bottom: 8%; left: 2%;
          filter: blur(80px);
          animation: orbD 12s ease-in-out 2.5s infinite alternate;
        }
        html.light .ho-amber { background: rgba(245, 158, 11, 0.1); }
        html.dark  .ho-amber { background: rgba(245, 158, 11, 0.14); }

        /* 5 ── Cyan / Bleu  |  grand, bas-droit, profondeur froide */
        .ho-cyan {
          width: 520px; height: 520px;
          bottom: -130px; right: -100px;
          filter: blur(95px);
          animation: orbE 10s ease-in-out 1s infinite alternate;
        }
        html.light .ho-cyan { background: rgba(37, 99, 235, 0.13); }
        html.dark  .ho-cyan { background: rgba(59, 130, 246, 0.21); }

        /* 6 ── Mint / Teal  |  centre-droit, halo zone cartes */
        .ho-mint {
          width: 380px; height: 380px;
          top: 28%; right: 10%;
          filter: blur(72px);
          animation: orbF 8s ease-in-out 6s infinite alternate;
        }
        html.light .ho-mint { background: rgba(6, 214, 160, 0.09); }
        html.dark  .ho-mint { background: rgba(6, 214, 160, 0.16); }

        /* Chaque orb dérive dans une direction différente pour un mouvement organique */
        @keyframes orbA { from { transform: translate(  0px,   0px) scale(1);    } to { transform: translate( 55px,  40px) scale(1.08); } }
        @keyframes orbB { from { transform: translate(  0px,   0px) scale(1);    } to { transform: translate(-50px,  55px) scale(0.92); } }
        @keyframes orbC { from { transform: translate(  0px,   0px) scale(1);    } to { transform: translate( 30px, -35px) scale(1.18); } }
        @keyframes orbD { from { transform: translate(  0px,   0px) scale(1);    } to { transform: translate( 45px, -50px) scale(1.12); } }
        @keyframes orbE { from { transform: translate(  0px,   0px) scale(1);    } to { transform: translate(-50px, -60px) scale(0.90); } }
        @keyframes orbF { from { transform: translate(  0px,   0px) scale(1);    } to { transform: translate( 35px, -42px) scale(1.22); } }

        /* ── Inner layout ── */
        .hero-inner {
          position: relative;
          z-index: 1;
          max-width: 1200px;
          margin: 0 auto;
          width: 100%;
          padding: 3.5rem 1.5rem 3rem;
          display: flex;
          align-items: center;
          gap: 4rem;
        }

        /* ════════════════
           LEFT COLUMN
        ════════════════ */
        .hero-left {
          flex: 1.1;
          min-width: 0;
          display: flex;
          flex-direction: column;
          gap: 1.4rem;
          animation: hFadeUp 0.6s ease both;
        }

        /* Live badge */
        .live-badge {
          display: inline-flex;
          align-items: center;
          gap: 10px;
          font-size: 13px;
          color: var(--text-muted);
          width: fit-content;
        }
        .live-badge strong { color: var(--text); font-weight: 700; }
        .live-ring {
          position: relative;
          display: flex;
          align-items: center;
          justify-content: center;
          width: 18px; height: 18px;
          flex-shrink: 0;
        }
        .live-ring::before {
          content: '';
          position: absolute;
          inset: 0;
          border-radius: 50%;
          background: rgba(34,197,94,0.2);
          animation: ringPulse 1.8s ease-in-out infinite;
        }
        .live-dot {
          width: 8px; height: 8px;
          border-radius: 50%;
          background: #22c55e;
          display: block;
          position: relative;
          z-index: 1;
        }
        @keyframes ringPulse {
          0%,100% { transform: scale(1); opacity: 0.6; }
          50%      { transform: scale(1.6); opacity: 0; }
        }

        /* Heading */
        .hero-h1 {
          font-size: clamp(2.2rem, 4.5vw, 3.6rem);
          font-weight: 800;
          line-height: 1.08;
          color: var(--text);
          margin: 0;
          letter-spacing: -1px;
        }
        .hero-accent-block {
          display: block;
          position: relative;
          width: fit-content;
          margin-top: 2px;
        }
        .hero-accent {
          background: linear-gradient(90deg, var(--violet) 0%, var(--cyan) 50%, #06d6a0 100%);
          background-size: 200% auto;
          -webkit-background-clip: text;
          -webkit-text-fill-color: transparent;
          background-clip: text;
          animation: gradShift 4s linear infinite;
        }
        .hero-underline {
          position: absolute;
          left: 0; bottom: -4px;
          height: 3px;
          width: 100%;
          border-radius: 2px;
          background: linear-gradient(90deg, var(--violet), var(--cyan), #06d6a0);
          background-size: 200% auto;
          animation: gradShift 4s linear infinite;
          opacity: 0.5;
        }
        @keyframes gradShift {
          0%   { background-position: 0% center; }
          100% { background-position: 200% center; }
        }

        /* Sub text */
        .hero-sub {
          font-size: 14px;
          color: var(--text-muted);
          margin: 0;
          line-height: 1.7;
        }
        .sub-local { color: var(--text-faint); font-size: 13px; }

        /* Payment chips */
        .pay-row {
          display: flex;
          flex-wrap: wrap;
          gap: 8px;
        }
        .pay-chip {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 5px 12px;
          border-radius: 999px;
          font-size: 12px;
          font-weight: 600;
          border: 1px solid var(--border);
          color: var(--text-muted);
          background: color-mix(in srgb, var(--bg-card) 80%, transparent);
          backdrop-filter: blur(8px);
          transition: border-color 0.2s, color 0.2s;
        }
        .pay-chip:hover { border-color: var(--cyan); color: var(--text); }

        /* CTAs */
        .hero-ctas {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 12px;
        }
        .cta-primary {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          padding: 13px 28px;
          border-radius: 999px;
          font-size: 15px;
          font-weight: 700;
          color: #fff;
          background: linear-gradient(135deg, var(--violet) 0%, #6366f1 100%);
          text-decoration: none;
          transition: transform 0.2s, box-shadow 0.2s;
          box-shadow: 0 4px 24px var(--violet-glow);
        }
        .cta-primary:hover { transform: translateY(-2px); box-shadow: 0 8px 32px var(--violet-glow); }
        .cta-primary:active { transform: translateY(0); }
        .cta-ghost {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 13px 20px;
          border-radius: 999px;
          font-size: 14px;
          font-weight: 600;
          color: var(--text-muted);
          text-decoration: none;
          border: 1px solid var(--border);
          background: transparent;
          transition: border-color 0.2s, color 0.2s, background 0.2s;
        }
        .cta-ghost:hover {
          border-color: var(--violet);
          color: var(--violet);
          background: var(--violet-dim);
        }

        /* Trust row */
        .trust-row {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 8px;
          font-size: 12px;
          color: var(--text-faint);
        }
        .trust-sep {
          width: 3px; height: 3px;
          border-radius: 50%;
          background: var(--border);
          flex-shrink: 0;
        }

        /* ════════════════
           RIGHT COLUMN
        ════════════════ */
        .hero-right {
          flex: 1;
          position: relative;
          display: flex;
          align-items: center;
          justify-content: center;
          min-height: 320px;
          animation: hFadeUp 0.6s ease 0.2s both;
        }
        @media (max-width: 767px) {
          .hero-right { display: none; }
          .hero-inner  { padding: 2.5rem 1.25rem 2rem; gap: 0; }
        }

        /* Delivery toast */
        .delivery-toast {
          position: absolute;
          top: 0; right: -20px;
          z-index: 10;
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 10px 14px;
          border-radius: 14px;
          background: var(--bg-card);
          border: 1px solid var(--border);
          box-shadow: 0 8px 32px rgba(0,0,0,0.14);
          white-space: nowrap;
          animation: toastLoop 5s ease-in-out infinite;
        }
        html.light .delivery-toast { background: #fff; }
        .toast-avatar { font-size: 18px; }
        .toast-title { font-size: 12px; font-weight: 700; color: var(--text); }
        .toast-meta  { font-size: 11px; color: var(--text-muted); margin-top: 1px; }
        .toast-elapsed {
          display: flex;
          align-items: center;
          gap: 5px;
          font-size: 11px;
          font-weight: 600;
          color: #22c55e;
          margin-left: 4px;
        }
        .toast-dot {
          width: 5px; height: 5px;
          border-radius: 50%;
          background: #22c55e;
        }
        @keyframes toastLoop {
          0%   { opacity: 0; transform: translateY(-8px); }
          12%  { opacity: 1; transform: translateY(0); }
          80%  { opacity: 1; transform: translateY(0); }
          100% { opacity: 0; transform: translateY(-6px); }
        }

        /* 3-D card scene */
        .cards-scene {
          perspective: 1000px;
          perspective-origin: 55% 50%;
        }
        .cards-grid {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 14px;
          transform: rotateY(-12deg) rotateX(6deg);
          transform-style: preserve-3d;
          transition: transform 0.5s ease;
        }
        .cards-scene:hover .cards-grid {
          transform: rotateY(-5deg) rotateX(2deg);
        }

        /* Individual gift cards */
        .cg-card {
          position: relative;
          width: 162px;
          height: 104px;
          border-radius: 14px;
          overflow: hidden;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          padding: 10px 12px;
          cursor: default;
          transition: transform 0.3s, box-shadow 0.3s;
          transform-style: preserve-3d;
          will-change: transform;
        }
        .cg-card:hover {
          transform: translateZ(18px) scale(1.04);
        }

        /* Float animations per card */
        .cg-float-1 { animation: cf1 4s ease-in-out infinite; }
        .cg-float-2 { animation: cf2 4s ease-in-out 0.7s infinite; }
        .cg-float-3 { animation: cf3 4s ease-in-out 1.4s infinite; }
        .cg-float-4 { animation: cf4 4s ease-in-out 2.1s infinite; }

        @keyframes cf1 { 0%,100%{ transform: translateY(0) rotate(-1.5deg); }  50%{ transform: translateY(-7px) rotate(-1.5deg); } }
        @keyframes cf2 { 0%,100%{ transform: translateY(0) rotate(1.5deg);  }  50%{ transform: translateY(-9px) rotate(1.5deg);  } }
        @keyframes cf3 { 0%,100%{ transform: translateY(0) rotate(1deg);    }  50%{ transform: translateY(-6px) rotate(1deg);    } }
        @keyframes cf4 { 0%,100%{ transform: translateY(0) rotate(-1deg);   }  50%{ transform: translateY(-8px) rotate(-1deg);   } }

        /* Card shine sweep */
        .cg-shine {
          position: absolute;
          inset: 0;
          background: linear-gradient(115deg, transparent 30%, rgba(255,255,255,0.12) 50%, transparent 70%);
          background-size: 200% 100%;
          animation: shineSweep 4s ease-in-out infinite;
          pointer-events: none;
          z-index: 1;
        }
        @keyframes shineSweep {
          0%,100% { background-position: -100% 0; }
          50%      { background-position: 200% 0; }
        }

        .cg-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          position: relative; z-index: 2;
        }
        .cg-chip {
          width: 24px; height: 16px;
          border-radius: 3px;
          background: rgba(255,255,255,0.25);
        }
        .cg-chip-dark { background: rgba(0,0,0,0.12); }
        .cg-brand {
          font-size: 9px;
          font-weight: 700;
          letter-spacing: 0.08em;
          text-transform: uppercase;
          color: rgba(255,255,255,0.75);
        }
        .cg-center {
          display: flex;
          justify-content: center;
          align-items: center;
          position: relative; z-index: 2;
        }
        .cg-mark { font-weight: 900; line-height: 1; }
        .ps-mark   { font-size: 24px; color: #fff; letter-spacing: -1px; }
        .xbox-mark { font-size: 26px; color: #fff; }
        .nf-mark   {
          font-size: 32px; color: #E50914;
          font-family: Georgia, serif;
          text-shadow: -2px 2px 0 rgba(0,0,0,0.3);
        }
        .cg-footer {
          display: flex;
          align-items: center;
          justify-content: space-between;
          font-size: 8.5px;
          font-weight: 600;
          color: rgba(255,255,255,0.6);
          letter-spacing: 0.04em;
          position: relative; z-index: 2;
        }
        .cg-dots { letter-spacing: 2px; }

        /* Card color themes */
        .cg-ps {
          background: linear-gradient(135deg, #003791 0%, #0070d1 60%, #00a0e9 100%);
          box-shadow: 0 18px 40px rgba(0,80,200,0.5);
        }
        .cg-xbox {
          background: linear-gradient(135deg, #0a1f0a 0%, #107C10 60%, #1aaa1a 100%);
          box-shadow: 0 18px 40px rgba(16,124,16,0.5);
        }
        .cg-apple {
          background: linear-gradient(135deg, #e0e0e0 0%, #f8f8f8 100%);
          box-shadow: 0 18px 40px rgba(0,0,0,0.18);
          border: 1px solid rgba(0,0,0,0.06);
        }
        .cg-netflix {
          background: linear-gradient(135deg, #141414 0%, #1a1a1a 60%, #222 100%);
          box-shadow: 0 18px 40px rgba(0,0,0,0.5);
          border: 1px solid rgba(229,9,20,0.25);
        }

        /* Stock floating badge */
        .stock-badge {
          position: absolute;
          bottom: 10px; left: -30px;
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 7px 14px;
          border-radius: 999px;
          background: var(--bg-card);
          border: 1px solid var(--border);
          box-shadow: 0 4px 16px rgba(0,0,0,0.12);
          font-size: 12px;
          font-weight: 600;
          color: var(--text-muted);
          animation: stockBounce 6s ease-in-out 1s infinite;
          white-space: nowrap;
        }
        html.light .stock-badge { background: #fff; }
        .stock-pulse {
          width: 7px; height: 7px;
          border-radius: 50%;
          background: #22c55e;
          animation: ringPulse 1.8s ease-in-out 0.5s infinite;
          flex-shrink: 0;
        }
        @keyframes stockBounce {
          0%,100% { transform: translateY(0); }
          50%      { transform: translateY(-6px); }
        }

        /* ════════════════
           ANIMATIONS
        ════════════════ */
        @keyframes hFadeUp {
          from { opacity: 0; transform: translateY(28px); }
          to   { opacity: 1; transform: translateY(0); }
        }

        /* ══════════════════════════════
           MOBILE HERO (< 768px)
        ══════════════════════════════ */
        .m-swipe-hint { display: none; }

        @media (max-width: 767px) {

          /* Section */
          .hero-section { min-height: auto; }

          /* Stack layout */
          .hero-inner {
            flex-direction: column;
            padding: 2.5rem 1.25rem 0;
            gap: 0;
          }

          /* Left column — centered */
          .hero-left {
            align-items: center;
            text-align: center;
            padding-bottom: 2rem;
          }
          .hero-h1 { font-size: clamp(2rem, 9vw, 2.8rem); }
          .hero-accent-block { margin-left: auto; margin-right: auto; }
          .hero-sub { font-size: 13px; }
          .sub-br { display: none; }
          .pay-row { justify-content: center; }

          /* Full-width CTAs — easy tap targets */
          .hero-ctas {
            flex-direction: column;
            width: 100%;
            gap: 10px;
          }
          .cta-primary {
            width: 100%;
            justify-content: center;
            padding: 15px 28px;
            font-size: 16px;
          }
          .cta-ghost {
            width: 100%;
            justify-content: center;
            padding: 14px 28px;
          }
          .trust-row { justify-content: center; }

          /* Right column — full bleed */
          .hero-right {
            display: block;
            position: relative;
            min-height: auto;
            width: calc(100% + 2.5rem);
            margin-left: -1.25rem;
            padding-bottom: 2rem;
            animation: hFadeUp 0.6s ease 0.25s both;
          }

          /* Toast — inline above cards */
          .delivery-toast {
            position: relative;
            top: auto; right: auto;
            margin: 0 1.25rem 20px;
            width: calc(100% - 2.5rem);
            justify-content: space-between;
            animation: toastLoop 5s ease-in-out 1s infinite;
          }

          /* Cards — horizontal snap scroll */
          .cards-scene {
            perspective: none;
            overflow-x: auto;
            overflow-y: visible;
            scroll-snap-type: x mandatory;
            -webkit-overflow-scrolling: touch;
            scrollbar-width: none;
            padding: 12px 32px 8px;
            /* Fade edges for scroll hint */
            -webkit-mask-image: linear-gradient(
              to right,
              transparent 0%,
              black 10%,
              black 88%,
              transparent 100%
            );
            mask-image: linear-gradient(
              to right,
              transparent 0%,
              black 10%,
              black 88%,
              transparent 100%
            );
          }
          .cards-scene::-webkit-scrollbar { display: none; }

          .cards-grid {
            display: flex;
            flex-direction: row;
            gap: 14px;
            transform: none !important;
            transition: none !important;
            width: max-content;
          }
          .cards-scene:hover .cards-grid {
            transform: none !important;
          }

          /* Larger cards on mobile */
          .cg-card {
            width: 200px;
            height: 128px;
            scroll-snap-align: center;
            flex-shrink: 0;
            border-radius: 18px;
          }
          .cg-card:hover { transform: translateY(-4px) scale(1.02) !important; }

          /* Simplified float on mobile (no rotation) */
          .cg-float-1 { animation: mFloat 3.5s ease-in-out 0s    infinite !important; }
          .cg-float-2 { animation: mFloat 3.5s ease-in-out 0.6s  infinite !important; }
          .cg-float-3 { animation: mFloat 3.5s ease-in-out 1.2s  infinite !important; }
          .cg-float-4 { animation: mFloat 3.5s ease-in-out 1.8s  infinite !important; }

          /* Stock badge — inline centered */
          .stock-badge {
            position: relative;
            bottom: auto; left: auto;
            margin: 14px auto 0;
            display: inline-flex;
            animation: none;
            left: 50%;
            transform: translateX(-50%);
          }

          /* Swipe hint */
          .m-swipe-hint {
            display: flex;
            align-items: center;
            justify-content: center;
            gap: 10px;
            padding: 10px 1.25rem 0;
            font-size: 11px;
            color: var(--text-faint);
            letter-spacing: 0.06em;
          }
          .m-swipe-line {
            flex: 1;
            height: 1px;
            background: var(--border);
            max-width: 60px;
          }
        }

        @keyframes mFloat {
          0%, 100% { transform: translateY(0); }
          50%       { transform: translateY(-7px); }
        }

        /* ── Very small screens (< 380px) ── */
        @media (max-width: 379px) {
          .hero-h1 { font-size: 1.85rem; }
          .cg-card { width: 176px; height: 114px; }
          .pay-chip { font-size: 11px; padding: 4px 10px; }
        }
      `}</style>
    </>
  );
}

// ─────────────────────────────────────────
//  SECTIONS
// ─────────────────────────────────────────

const FEAT_COLORS = [
  { bg: "rgba(245,158,11,0.1)",  border: "rgba(245,158,11,0.28)" },
  { bg: "rgba(124,58,237,0.1)",  border: "rgba(124,58,237,0.28)" },
  { bg: "rgba(34,197,94,0.1)",   border: "rgba(34,197,94,0.28)"  },
  { bg: "rgba(37,99,235,0.1)",   border: "rgba(37,99,235,0.28)"  },
];

function FeaturesSection() {
  return (
    <>
      <section className="feat-section">
        <div className="feat-header">
          <p className="feat-overline">Pourquoi nous choisir</p>
          <h2 className="feat-heading">
            Simple, rapide, <span className="feat-heading-accent">fiable</span>
          </h2>
        </div>

        <div className="feat-grid">
          {features.map((f, i) => {
            const c = FEAT_COLORS[i] ?? FEAT_COLORS[0];
            return (
              <article
                key={f.title}
                className="feat-card-v2"
                style={{ animationDelay: `${i * 0.1}s` }}
              >
                <div className="feat-icon-box" style={{ background: c.bg, borderColor: c.border }}>
                  <span style={{ fontSize: 22 }}>{f.icon}</span>
                </div>
                <h3 className="feat-card-title">{f.title}</h3>
                <p className="feat-card-desc">{f.desc}</p>
                <div
                  className="feat-card-glow"
                  style={{ background: `radial-gradient(ellipse at 0% 110%, ${c.bg.replace("0.1)", "0.6)")} 0%, transparent 65%)` }}
                />
              </article>
            );
          })}
        </div>
      </section>

      <style>{`
        .feat-section {
          max-width: 1180px; margin: 0 auto;
          padding: 4.5rem 1.25rem 3rem;
        }
        .feat-header { text-align: center; margin-bottom: 2.5rem; }
        .feat-overline {
          font-size: 11px; font-weight: 700;
          text-transform: uppercase; letter-spacing: 0.14em;
          color: var(--text-faint); margin-bottom: 8px;
        }
        .feat-heading {
          font-size: clamp(1.6rem, 4vw, 2.4rem); font-weight: 800;
          color: var(--text); letter-spacing: -0.5px; margin: 0;
          line-height: 1.15;
        }
        .feat-heading-accent {
          background: linear-gradient(90deg, var(--violet), var(--cyan));
          -webkit-background-clip: text; -webkit-text-fill-color: transparent;
          background-clip: text;
        }
        .feat-grid {
          display: grid; grid-template-columns: repeat(2, 1fr); gap: 14px;
        }
        @media (min-width: 768px) { .feat-grid { grid-template-columns: repeat(4, 1fr); gap: 16px; } }
        @media (max-width: 479px) { .feat-grid { grid-template-columns: 1fr; } }

        .feat-card-v2 {
          position: relative; overflow: hidden;
          display: flex; flex-direction: column; gap: 12px;
          padding: 24px 20px; border-radius: 20px;
          border: 1px solid var(--border); background: var(--bg-card);
          transition: transform 0.25s, box-shadow 0.25s, border-color 0.25s;
          animation: hFadeUp 0.5s ease both;
        }
        html.light .feat-card-v2 { background: #fff; }
        .feat-card-v2:hover {
          transform: translateY(-5px);
          border-color: var(--border-violet);
          box-shadow: 0 16px 40px var(--violet-glow);
        }
        .feat-icon-box {
          width: 50px; height: 50px; border-radius: 14px; flex-shrink: 0;
          display: flex; align-items: center; justify-content: center;
          border: 1px solid;
        }
        .feat-card-title {
          font-size: 14px; font-weight: 700; color: var(--text); margin: 0;
        }
        .feat-card-desc {
          font-size: 12px; color: var(--text-muted); line-height: 1.65;
          margin: 0; flex: 1;
        }
        .feat-card-glow {
          position: absolute; inset: 0; pointer-events: none;
          opacity: 0; transition: opacity 0.3s; border-radius: inherit;
        }
        .feat-card-v2:hover .feat-card-glow { opacity: 1; }

        @keyframes hFadeUp2 {
          from { opacity: 0; transform: translateY(20px); }
          to   { opacity: 1; transform: translateY(0); }
        }
      `}</style>
    </>
  );
}

function StepsSection() {
  return (
    <>
      <section id="comment-ca-marche" className="steps-section">
        {/* Header */}
        <div className="steps-header">
          <p className="steps-overline">Processus</p>
          <h2 className="steps-heading">
            En <span className="steps-heading-accent">3 étapes</span> simples
          </h2>
          <p className="steps-subtext">
            De l&apos;achat à la réception du code en moins de 2 minutes
          </p>
        </div>

        {/* Steps */}
        <div className="steps-grid">
          {steps.map((s, i) => (
            <article
              key={s.num}
              className="step-card-v2"
              style={{ animationDelay: `${i * 0.12}s` }}
            >
              {/* Decorative large number */}
              <div className="step-deco-num" aria-hidden="true">{s.num}</div>

              {/* Badge + icon */}
              <div className="step-top">
                <span className="step-badge">{s.num}</span>
                <div className="step-icon-circle">{s.icon}</div>
              </div>

              <h3 className="step-title-v2">{s.title}</h3>
              <p className="step-desc-v2">{s.desc}</p>
            </article>
          ))}
        </div>

        {/* CTA */}
        <div className="steps-cta-row">
          <Link href="/shop" className="steps-cta-btn">
            Commencer maintenant
            <svg width="16" height="16" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 4.5L21 12m0 0l-7.5 7.5M21 12H3" />
            </svg>
          </Link>
        </div>
      </section>

      <style>{`
        .steps-section {
          max-width: 1180px; margin: 0 auto;
          padding: 3rem 1.25rem 5.5rem;
        }
        .steps-header { text-align: center; margin-bottom: 3rem; }
        .steps-overline {
          font-size: 11px; font-weight: 700;
          text-transform: uppercase; letter-spacing: 0.14em;
          color: var(--text-faint); margin-bottom: 8px;
        }
        .steps-heading {
          font-size: clamp(1.6rem, 4vw, 2.4rem); font-weight: 800;
          color: var(--text); letter-spacing: -0.5px; margin: 0 0 12px;
          line-height: 1.15;
        }
        .steps-heading-accent {
          background: linear-gradient(90deg, var(--violet), var(--cyan));
          -webkit-background-clip: text; -webkit-text-fill-color: transparent;
          background-clip: text;
        }
        .steps-subtext { font-size: 14px; color: var(--text-muted); margin: 0; }

        /* Grid */
        .steps-grid {
          display: grid; grid-template-columns: 1fr;
          gap: 16px; position: relative;
        }
        @media (min-width: 768px) {
          .steps-grid { grid-template-columns: repeat(3, 1fr); gap: 24px; }
          /* Dashed connector between steps */
          .steps-grid::before {
            content: '';
            position: absolute;
            top: 43px;
            left: calc(33.33% + 10px);
            right: calc(33.33% + 10px);
            height: 0;
            border-top: 1.5px dashed var(--border);
            pointer-events: none;
            z-index: 0;
          }
        }

        .step-card-v2 {
          position: relative; overflow: hidden;
          display: flex; flex-direction: column; gap: 14px;
          padding: 28px 24px; border-radius: 20px;
          border: 1px solid var(--border); background: var(--bg-card);
          transition: transform 0.25s, box-shadow 0.25s, border-color 0.25s;
          animation: hFadeUp 0.5s ease both;
          z-index: 1;
        }
        html.light .step-card-v2 { background: #fff; }
        .step-card-v2:hover {
          transform: translateY(-5px);
          border-color: var(--border-violet);
          box-shadow: 0 16px 40px var(--violet-glow);
        }

        /* Decorative number */
        .step-deco-num {
          position: absolute; top: -10px; right: 14px;
          font-size: 100px; font-weight: 900; line-height: 1;
          letter-spacing: -6px; color: var(--text); opacity: 0.04;
          pointer-events: none; user-select: none;
          font-family: var(--font-display, inherit);
          transition: opacity 0.3s;
        }
        .step-card-v2:hover .step-deco-num { opacity: 0.08; }

        /* Top row */
        .step-top { display: flex; align-items: center; gap: 12px; }
        .step-badge {
          display: inline-flex; align-items: center; justify-content: center;
          width: 28px; height: 28px; border-radius: 999px;
          font-size: 11px; font-weight: 800; flex-shrink: 0;
          background: linear-gradient(135deg, var(--violet), var(--cyan));
          color: #fff;
        }
        .step-icon-circle {
          width: 50px; height: 50px; border-radius: 14px; flex-shrink: 0;
          display: flex; align-items: center; justify-content: center;
          font-size: 24px;
          background: linear-gradient(135deg, rgba(124,58,237,0.1), rgba(37,99,235,0.08));
          border: 1px solid var(--border-violet);
        }

        .step-title-v2 {
          font-size: 16px; font-weight: 700; color: var(--text); margin: 0;
        }
        .step-desc-v2 {
          font-size: 13px; color: var(--text-muted); line-height: 1.65;
          margin: 0; flex: 1;
        }

        /* CTA */
        .steps-cta-row { display: flex; justify-content: center; margin-top: 2.5rem; }
        .steps-cta-btn {
          display: inline-flex; align-items: center; gap: 8px;
          padding: 14px 32px; border-radius: 999px;
          font-size: 15px; font-weight: 700; color: #fff;
          background: linear-gradient(135deg, var(--violet), #6366f1);
          text-decoration: none;
          transition: transform 0.2s, box-shadow 0.2s;
          box-shadow: 0 4px 24px var(--violet-glow);
        }
        .steps-cta-btn:hover { transform: translateY(-2px); box-shadow: 0 8px 32px var(--violet-glow); }
        .steps-cta-btn:active { transform: translateY(0); }
      `}</style>
    </>
  );
}

// ─────────────────────────────────────────
//  PAGE
// ─────────────────────────────────────────

export default function HomePage() {
  return (
    <main style={{ background: "var(--bg)" }}>
      <HeroSection />
      <CategoriesSection />
      <FeaturesSection />
      <StepsSection />
    </main>
  );
}
