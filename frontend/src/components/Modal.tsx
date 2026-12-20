import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** 关闭时延迟卸载，保证淡出与缩放动画完整执行。 */
function usePresence(open: boolean, duration = 180): { mounted: boolean; closing: boolean } {
  const [mounted, setMounted] = useState(open);
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    let timer = 0;
    if (open) {
      setMounted(true);
      setClosing(false);
    } else if (mounted) {
      setClosing(true);
      timer = window.setTimeout(() => {
        setMounted(false);
        setClosing(false);
      }, duration);
    }
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, duration]);

  return { mounted, closing };
}

/** 模态层焦点管理：初始聚焦、Tab 陷阱、Esc 关闭、关闭后焦点归还。 */
function useDialogFocus(
  active: boolean,
  panelRef: React.RefObject<HTMLElement | null>,
  onClose: () => void,
  initialFocusSelector = "[data-autofocus]",
): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!active) return;
    const previous = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    const focusables = () =>
      Array.from(
        panel?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((el) => el.offsetParent !== null || el === document.activeElement);

    const initial =
      panel?.querySelector<HTMLElement>(initialFocusSelector) ??
      focusables()[0] ??
      panel ??
      null;
    // 面板挂载后立即聚焦，避免快照或读屏读到焦点落在 body；若被动画或浏览器打断则下一帧补一次。
    initial?.focus();
    const focusFrame = window.requestAnimationFrame(() => {
      if (document.activeElement === document.body) initial?.focus();
    });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const elements = focusables();
      if (!elements.length) return;
      const first = elements[0];
      const last = elements[elements.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      window.cancelAnimationFrame(focusFrame);
      if (previous && document.contains(previous)) {
        window.requestAnimationFrame(() => previous.focus());
      }
    };
  }, [active, panelRef, initialFocusSelector]);
}

interface DialogShellProps {
  open: boolean;
  onClose: () => void;
  className?: string;
  labelledBy?: string;
  children: ReactNode;
  dismissOnBackdrop?: boolean;
  initialFocusSelector?: string;
  duration?: number;
}

export function DialogShell({
  open,
  onClose,
  className = "",
  labelledBy,
  children,
  dismissOnBackdrop = true,
  initialFocusSelector,
  duration = 180,
}: DialogShellProps) {
  const { mounted, closing } = usePresence(open, duration);
  const panelRef = useRef<HTMLDivElement | null>(null);
  useDialogFocus(mounted && open, panelRef, onClose, initialFocusSelector);

  useEffect(() => {
    if (!mounted) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [mounted]);

  if (!mounted) return null;

  return createPortal(
    <div className={`dialog-layer ${closing ? "is-closing" : ""} ${className}`.trim()}>
      <div
        className="dialog-backdrop"
        aria-hidden="true"
        onMouseDown={(event) => {
          if (dismissOnBackdrop && event.target === event.currentTarget) onClose();
        }}
      />
      <div
        ref={panelRef}
        className="dialog-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        tabIndex={-1}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
