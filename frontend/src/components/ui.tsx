import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import { createPortal } from "react-dom";
import type { FindingStatus, PatchStatus, ScanStatus, Severity } from "../api/types";
import {
  findingStatusLabel,
  patchStatusLabel,
  scanStatusLabel,
  severityLabel,
  verificationLabel,
} from "../lib/format";
import { useAccount } from "../lib/account";

export function SeverityChip({ severity }: { severity: Severity }) {
  useAccount();
  return <span className={`chip chip-${severity}`}>{severityLabel(severity)}</span>;
}

export function ScanStatusChip({ status }: { status: ScanStatus | string }) {
  useAccount();
  const className =
    status === "completed"
      ? "chip-success"
      : status === "running" || status === "queued"
        ? "chip-warn"
        : status === "failed"
          ? "chip-danger"
          : "chip-muted";
  return (
    <span className={`chip ${className}`}>
      {scanStatusLabel(status)}
    </span>
  );
}

export function FindingStatusChip({ status }: { status: FindingStatus | string }) {
  useAccount();
  const className =
    status === "accepted" ? "chip-success" : status === "deferred" ? "chip-warn" : "chip-muted";
  return (
    <span className={`chip ${className}`}>
      {findingStatusLabel(status)}
    </span>
  );
}

export function PatchStatusChip({ status }: { status: PatchStatus | string }) {
  useAccount();
  const className =
    status === "accepted"
      ? "chip-success"
      : status === "draft"
        ? "chip-warn"
        : status === "discarded"
          ? "chip-danger"
          : "chip-muted";
  return <span className={`chip ${className}`}>{patchStatusLabel(status)}</span>;
}

export function VerificationChip({ state }: { state: string }) {
  useAccount();
  const className =
    state === "verified" ? "chip-success" : state === "failed" ? "chip-danger" : "chip-warn";
  return (
    <span className={`chip ${className} no-dot`}>
      <StatusIcon state={state} />
      {verificationLabel(state)}
    </span>
  );
}

function StatusIcon({ state }: { state: string }) {
  if (state === "verified") {
    return (
      <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6">
        <path d="M2 6.2 4.6 9 10 3.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (state === "failed") {
    return (
      <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6">
        <path d="M3 3l6 6M9 3l-6 6" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6">
      <circle cx="6" cy="6" r="4" />
      <path d="M6 4v2.4l1.6 1" strokeLinecap="round" />
    </svg>
  );
}

export function Modal({
  title,
  children,
  footer,
  onClose,
  wide,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode | ((close: () => void) => ReactNode);
  onClose: () => void;
  wide?: boolean;
}) {
  const { t } = useAccount();
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const requestClose = () => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    timerRef.current = window.setTimeout(() => onCloseRef.current(), 180);
  };

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const dialog = dialogRef.current;
    const selector =
      'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const focusFirst = () => {
      const target = dialog?.querySelector<HTMLElement>(selector);
      (target ?? dialog)?.focus();
    };
    const focusTimer = window.setTimeout(focusFirst, 30);
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        requestClose();
        return;
      }
      if (event.key !== "Tab" || !dialog) return;
      const elements = Array.from(dialog.querySelectorAll<HTMLElement>(selector)).filter(
        (el) => el.offsetParent !== null,
      );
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
    window.addEventListener("keydown", handler);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", handler);
      if (timerRef.current) window.clearTimeout(timerRef.current);
      if (previous && document.contains(previous)) previous.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      className={`modal-backdrop${closing ? " is-closing" : ""}`}
      onMouseDown={(event) => event.target === event.currentTarget && requestClose()}
    >
      <div
        ref={dialogRef}
        className={`modal ${wide ? "wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className="modal-head">
          <h3 className="modal-title" id={titleId}>
            {title}
          </h3>
          <button className="side-close" onClick={requestClose} aria-label={t("common.close")}>
            ×
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? (
          <div className="modal-foot">{typeof footer === "function" ? footer(requestClose) : footer}</div>
        ) : null}
      </div>
    </div>
  );
}

interface SelectOption {
  value: string;
  label: string;
}

export function Select({
  value,
  options,
  onChange,
  placeholder,
  width,
  className = "",
  ariaLabel,
}: {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  width?: number | string;
  className?: string;
  ariaLabel?: string;
}) {
  const { t } = useAccount();
  const resolvedPlaceholder = placeholder ?? t("common.select_placeholder");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [anchor, setAnchor] = useState<{
    left: number;
    top: number;
    bottom: number;
    width: number;
    drop: "down" | "up";
  } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  const selectedIndex = options.findIndex((option) => option.value === value);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  const measure = () => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const estimated = Math.min(options.length * 35 + 14, 300);
    const drop =
      rect.bottom + 6 + estimated > window.innerHeight - 8 && rect.top - 6 - estimated > 8
        ? "up"
        : "down";
    const width = Math.min(Math.max(rect.width, 168), window.innerWidth - 16);
    const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8);
    setAnchor({
      left,
      top: rect.bottom + 6,
      bottom: window.innerHeight - rect.top + 6,
      width,
      drop,
    });
  };

  const close = (focusTrigger = false) => {
    setOpen(false);
    if (focusTrigger) triggerRef.current?.focus();
  };

  const openMenu = () => {
    measure();
    setActive(selectedIndex >= 0 ? selectedIndex : 0);
    setOpen(true);
  };

  const choose = (index: number) => {
    const option = options[index];
    if (!option) return;
    onChange(option.value);
    close(true);
  };

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const dismiss = () => setOpen(false);
    const onScroll = (event: Event) => {
      const target = event.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    window.addEventListener("resize", dismiss);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !menuRef.current) return;
    menuRef.current
      .querySelector<HTMLElement>(`[data-index="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (!open) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openMenu();
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      close(true);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => Math.min(index + 1, options.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(index - 1, 0));
    } else if (event.key === "Home") {
      event.preventDefault();
      setActive(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setActive(options.length - 1);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      choose(active);
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  };

  const menuStyle: CSSProperties | undefined = anchor
    ? {
        left: anchor.left,
        width: anchor.width,
        ...(anchor.drop === "down" ? { top: anchor.top } : { bottom: anchor.bottom }),
        transformOrigin: anchor.drop === "down" ? "top center" : "bottom center",
      }
    : undefined;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`select ui-select ${selected ? "" : "placeholder"} ${open ? "open" : ""} ${className}`}
        style={{ width: width ?? "100%" }}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        title={selected ? selected.label : resolvedPlaceholder}
        onClick={() => (open ? close() : openMenu())}
        onKeyDown={onKeyDown}
      >
        <span className="ui-select-value">{selected ? selected.label : resolvedPlaceholder}</span>
        <span className="ui-select-caret" aria-hidden="true">
          <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6">
            <path d="M2.5 4.5 6 8l3.5-3.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      </button>
      {open && anchor
        ? createPortal(
            <div
              ref={menuRef}
              id={listboxId}
              className={`ui-select-menu drop-${anchor.drop}`}
              style={menuStyle}
              role="listbox"
              aria-label={ariaLabel}
            >
              {options.map((option, index) => (
                <button
                  key={option.value}
                  type="button"
                  data-index={index}
                  role="option"
                  aria-selected={index === selectedIndex}
                  className={`ui-select-option ${index === active ? "active" : ""} ${
                    index === selectedIndex ? "selected" : ""
                  }`}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => choose(index)}
                >
                  <span className="ui-select-option-label">{option.label}</span>
                  {index === selectedIndex ? (
                    <svg
                      className="ui-select-check"
                      width="11"
                      height="11"
                      viewBox="0 0 12 12"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                    >
                      <path d="M2 6.2 4.6 9 10 3.4" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  ) : null}
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
