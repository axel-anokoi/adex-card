// UsageGuide.tsx — "Comment utiliser votre carte" + avertissement régional
"use client";

interface RegionNotice {
  title: string | null;
  body: string | null;
  steps: string[];
}

interface UsageGuideProps {
  steps: string[];
  regionNotice?: RegionNotice | null;
  accent: string;
  accentRgb: string;
  isLight?: boolean;
}

export function UsageGuide({ steps, regionNotice, accent, accentRgb, isLight = false }: UsageGuideProps) {
  const hasNotice = !!(regionNotice && (regionNotice.title || regionNotice.body));
  const hasSteps = steps.length > 0;

  if (!hasNotice && !hasSteps) return null;

  return (
    <div className="ug-wrap" style={{ "--ug-accent": accent, "--ug-accent-rgb": accentRgb } as React.CSSProperties}>
      {hasNotice && (
        <div className="ug-notice">
          <div className="ug-notice-glow" />
          <div className="ug-notice-head">
            <span className="ug-notice-icon">⚠️</span>
            <div>
              {regionNotice?.title && <p className="ug-notice-title">{regionNotice.title}</p>}
              <span className="ug-notice-badge">Zone d&apos;utilisation limitée</span>
            </div>
          </div>
          {regionNotice?.body && <p className="ug-notice-body">{regionNotice.body}</p>}
          {regionNotice && regionNotice.steps.length > 0 && (
            <>
              <div className="ug-notice-divider" />
              <p className="ug-notice-steps-label">Marche à suivre</p>
              <ol className="ug-notice-list">
                {regionNotice.steps.map((step, i) => (
                  <li key={i}>
                    <span className="ug-notice-num">{i + 1}</span>
                    <span>{step}</span>
                  </li>
                ))}
              </ol>
            </>
          )}
        </div>
      )}

      {hasSteps && (
        <div className="ug-guide">
          <div className="ug-guide-head">
            <span className="ug-guide-icon">📋</span>
            <div>
              <p className="ug-guide-title">Comment utiliser votre carte</p>
              <span className="ug-guide-sub">{steps.length} étape{steps.length > 1 ? "s" : ""} à suivre</span>
            </div>
          </div>
          <ol className="ug-guide-list">
            {steps.map((step, i) => (
              <li key={i} className="ug-guide-item" style={{ animationDelay: `${i * 0.06}s` }}>
                <div className="ug-guide-num-col">
                  <span className="ug-guide-num">{i + 1}</span>
                  {i < steps.length - 1 && <span className="ug-guide-line" />}
                </div>
                <p className="ug-guide-text">{step}</p>
              </li>
            ))}
          </ol>
        </div>
      )}

      <style>{`
        .ug-wrap {
          display: flex; flex-direction: column; gap: 14px;
          margin-top: 4px;
        }

        /* ── Region notice ── */
        .ug-notice {
          position: relative; overflow: hidden;
          border-radius: 16px; padding: 16px 18px;
          border: 1px solid rgba(245,158,11,0.35);
          background: linear-gradient(160deg, rgba(245,158,11,${isLight ? "0.1" : "0.14"}) 0%, rgba(245,158,11,0.03) 100%);
        }
        .ug-notice-glow {
          position: absolute; top: -30px; right: -30px;
          width: 110px; height: 110px; border-radius: 50%;
          background: radial-gradient(circle, rgba(245,158,11,0.3), transparent 70%);
          pointer-events: none;
        }
        .ug-notice-head {
          position: relative; z-index: 1;
          display: flex; align-items: flex-start; gap: 10px; margin-bottom: 10px;
        }
        .ug-notice-icon {
          flex-shrink: 0; width: 30px; height: 30px; border-radius: 9px;
          display: flex; align-items: center; justify-content: center;
          font-size: 15px; background: rgba(245,158,11,0.18);
        }
        .ug-notice-title {
          margin: 0 0 3px; font-size: 13.5px; font-weight: 800;
          color: #f59e0b; line-height: 1.3;
        }
        .ug-notice-badge {
          font-size: 10px; font-weight: 700; text-transform: uppercase;
          letter-spacing: 0.05em; color: #f59e0b; opacity: 0.75;
        }
        .ug-notice-body {
          position: relative; z-index: 1;
          margin: 0; font-size: 12.5px; line-height: 1.65;
          color: var(--text, #eee); opacity: 0.92;
        }
        .ug-notice-divider {
          height: 1px; margin: 12px 0 10px;
          background: linear-gradient(90deg, rgba(245,158,11,0.35), transparent);
        }
        .ug-notice-steps-label {
          margin: 0 0 8px; font-size: 10.5px; font-weight: 800;
          text-transform: uppercase; letter-spacing: 0.06em;
          color: #f59e0b; opacity: 0.8;
        }
        .ug-notice-list {
          position: relative; z-index: 1;
          margin: 0; padding: 0; list-style: none;
          display: flex; flex-direction: column; gap: 7px;
        }
        .ug-notice-list li {
          display: flex; align-items: flex-start; gap: 9px;
          font-size: 12.5px; line-height: 1.55;
          color: var(--text, #eee); opacity: 0.92;
        }
        .ug-notice-num {
          flex-shrink: 0; width: 17px; height: 17px; margin-top: 1px;
          border-radius: 50%; display: flex; align-items: center; justify-content: center;
          font-size: 9.5px; font-weight: 800;
          background: rgba(245,158,11,0.22); color: #f59e0b;
        }

        /* ── Usage guide (timeline) ── */
        .ug-guide {
          border-radius: 16px; padding: 16px 18px;
          border: 1px solid rgba(var(--ug-accent-rgb),0.22);
          background: rgba(var(--ug-accent-rgb),${isLight ? "0.045" : "0.065"});
        }
        .ug-guide-head {
          display: flex; align-items: center; gap: 10px; margin-bottom: 14px;
        }
        .ug-guide-icon {
          flex-shrink: 0; width: 30px; height: 30px; border-radius: 9px;
          display: flex; align-items: center; justify-content: center;
          font-size: 15px; background: rgba(var(--ug-accent-rgb),0.16);
        }
        .ug-guide-title {
          margin: 0; font-size: 13.5px; font-weight: 800;
          color: var(--text, #fff); line-height: 1.3;
        }
        .ug-guide-sub {
          font-size: 10.5px; font-weight: 600;
          color: var(--text-muted, #888); letter-spacing: 0.02em;
        }
        .ug-guide-list { margin: 0; padding: 0; list-style: none; }
        .ug-guide-item {
          display: flex; gap: 12px;
          animation: ugSlideUp 0.4s ease both;
        }
        .ug-guide-num-col {
          display: flex; flex-direction: column; align-items: center;
          flex-shrink: 0;
        }
        .ug-guide-num {
          flex-shrink: 0; width: 24px; height: 24px;
          border-radius: 50%; display: flex; align-items: center; justify-content: center;
          font-size: 11px; font-weight: 800; color: #000;
          background: linear-gradient(135deg, var(--ug-accent), rgba(var(--ug-accent-rgb),0.65));
          box-shadow: 0 0 0 3px rgba(var(--ug-accent-rgb),0.12), 0 2px 10px rgba(var(--ug-accent-rgb),0.35);
        }
        .ug-guide-line {
          flex: 1; width: 2px; min-height: 14px; margin: 5px 0;
          background: linear-gradient(to bottom, rgba(var(--ug-accent-rgb),0.5), rgba(var(--ug-accent-rgb),0.06));
        }
        .ug-guide-text {
          margin: 0; padding: 2px 0 18px;
          font-size: 12.5px; line-height: 1.6;
          color: var(--text, #eee); opacity: 0.94;
        }
        .ug-guide-item:last-child .ug-guide-text { padding-bottom: 0; }

        @keyframes ugSlideUp {
          from { opacity: 0; transform: translateY(8px); }
          to   { opacity: 1; transform: translateY(0); }
        }

        @media (max-width: 540px) {
          .ug-notice, .ug-guide { padding: 13px 14px; border-radius: 14px; }
          .ug-notice-title, .ug-guide-title { font-size: 13px; }
          .ug-notice-body, .ug-notice-list li, .ug-guide-text { font-size: 12px; }
        }
      `}</style>
    </div>
  );
}
