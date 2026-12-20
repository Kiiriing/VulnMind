import { useEffect, useMemo, useRef, useState } from "react";
import type { ScanDetail } from "../../api/types";
import { useAccount } from "../../lib/account";
import { buildContextInfo, formatNumberCompact } from "../../lib/agent/model";

interface ContextIndicatorProps {
  scan: ScanDetail | undefined;
  open: boolean;
  disabled?: boolean;
  onToggle: (trigger: HTMLElement) => void;
  onClose: (refocus?: boolean) => void;
}

export function ContextIndicator({ scan, open, disabled = false, onToggle, onClose }: ContextIndicatorProps) {
  const { t, language } = useAccount();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [hover, setHover] = useState(false);
  const info = useMemo(() => buildContextInfo(scan), [scan]);
  const visible = open || hover;
  const radius = 9;
  const circumference = 2 * Math.PI * radius;
  const percent = info.percent;
  const dash = percent !== null ? (Math.max(0, Math.min(100, percent)) / 100) * circumference : 0;

  useEffect(() => {
    setHover(false);
  }, [scan?.id]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) onClose(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setHover(false);
      onClose(true);
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  const unavailable = t("agent.context.unavailable");

  return (
    <div
      className="aw-context"
      ref={rootRef}
      onMouseEnter={() => {
        if (!disabled) setHover(true);
      }}
      onMouseLeave={() => setHover(false)}
      onFocusCapture={() => {
        if (!disabled) setHover(true);
      }}
      onBlurCapture={() => setHover(false)}
    >
      <button
        type="button"
        ref={triggerRef}
        className={`aw-context-btn${open ? " is-open" : ""}`}
        aria-label={t("agent.context.aria")}
        aria-haspopup="dialog"
        aria-expanded={visible}
        disabled={disabled}
        onClick={(event) => {
          // 悬停预览与点击固定共用同一状态，点击收起时同步清掉悬停，避免浮层立即又出现。
          if (open) setHover(false);
          onToggle(event.currentTarget);
        }}
      >
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
          <circle cx="12" cy="12" r={radius} fill="none" stroke="currentColor" strokeWidth="2" opacity="0.24" />
          {percent !== null ? (
            <circle
              cx="12"
              cy="12"
              r={radius}
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray={`${dash} ${circumference}`}
              transform="rotate(-90 12 12)"
            />
          ) : null}
        </svg>
        {percent !== null ? <span className="aw-context-pct">{percent}%</span> : null}
      </button>

      {visible && !disabled ? (
        <div className="aw-pop aw-context-pop" role="dialog" aria-label={t("agent.context.title")}>
          <div className="aw-context-head">
            <span className="aw-context-title">{t("agent.context.title")}</span>
            {percent !== null ? <span className="aw-context-badge">{percent}%</span> : null}
          </div>
          <div className="aw-context-rows">
            <div className="aw-context-row">
              <span>{t("agent.context.used")}</span>
              <strong>{info.used !== null ? formatNumberCompact(info.used, language) : unavailable}</strong>
            </div>
            <div className="aw-context-row">
              <span>{t("agent.context.limit")}</span>
              <strong>{info.limit !== null ? formatNumberCompact(info.limit, language) : unavailable}</strong>
            </div>
            <div className="aw-context-row">
              <span>{t("agent.context.compactions")}</span>
              <strong>
                {info.compactions !== null
                  ? t(info.compactions === 1 ? "agent.context.times_one" : "agent.context.times", {
                      count: info.compactions,
                    })
                  : unavailable}
              </strong>
            </div>
          </div>
          <div className="aw-context-divider" aria-hidden="true" />
          <div className="aw-context-row aw-context-row--total">
            <span>{t("agent.context.taskUsage")}</span>
            <strong>
              {info.taskTokens !== null
                ? t("agent.context.tokens", { count: formatNumberCompact(info.taskTokens, language) })
                : unavailable}
            </strong>
          </div>
        </div>
      ) : null}
    </div>
  );
}
