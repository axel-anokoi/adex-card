"use client";

import { useState } from "react";

type Theme = "dark" | "light";

function getThemeFromDomOrStorage(): Theme {
  if (typeof window === "undefined") return "light";
  const root = document.documentElement;
  if (root.classList.contains("dark")) return "dark";
  if (root.classList.contains("light")) return "light";
  const saved = localStorage.getItem("theme");
  return saved === "dark" ? "dark" : "light";
}

function applyTheme(theme: Theme) {
  const root = document.documentElement;
  root.classList.remove("dark", "light");
  root.classList.add(theme);
  localStorage.setItem("theme", theme);
}

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(() => getThemeFromDomOrStorage());

  const toggle = () => {
    const next: Theme = theme === "dark" ? "light" : "dark";
    setTheme(next);
    applyTheme(next);
  };

  const isDark = theme === "dark";

  return (
    <>
      <button
        type="button"
        onClick={toggle}
        role="switch"
        aria-checked={isDark}
        aria-label={isDark ? "Activer le mode clair" : "Activer le mode sombre"}
        className="tt-pill"
        data-dark={isDark ? "true" : "false"}
      >
        <span className="tt-track" aria-hidden>
          <span className="tt-icon">☀️</span>
          <span className="tt-icon">🌙</span>
        </span>
        <span
          className="tt-thumb"
          style={{ transform: isDark ? "translateX(26px)" : "translateX(3px)" }}
          aria-hidden
        />
      </button>
      <style>{`
        .tt-pill {
          position: relative;
          display: inline-flex;
          align-items: center;
          width: 54px;
          height: 28px;
          border-radius: 999px;
          cursor: pointer;
          border: none;
          padding: 0;
          flex-shrink: 0;
          transition: background 0.3s;
        }
        .tt-pill[data-dark="false"] {
          background: #dce8ff;
          box-shadow: inset 0 0 0 1px #b8cdf5;
        }
        .tt-pill[data-dark="true"] {
          background: #1a2438;
          box-shadow: inset 0 0 0 1px rgba(255,255,255,0.1);
        }
        .tt-track {
          position: absolute;
          inset: 0;
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 0 7px;
          pointer-events: none;
          z-index: 1;
        }
        .tt-icon { font-size: 11px; line-height: 1; }
        .tt-thumb {
          position: absolute;
          width: 22px;
          height: 22px;
          border-radius: 50%;
          transition: transform 0.3s cubic-bezier(0.34, 1.56, 0.64, 1);
          z-index: 2;
          pointer-events: none;
        }
        .tt-pill[data-dark="false"] .tt-thumb {
          background: #facc15;
          box-shadow: 0 1px 5px rgba(0,0,0,0.18);
        }
        .tt-pill[data-dark="true"] .tt-thumb {
          background: #3b82f6;
          box-shadow: 0 0 10px rgba(59,130,246,0.6);
        }
      `}</style>
    </>
  );
}
