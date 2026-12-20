import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import { useAuth, useToast } from "../../lib/context";
import { useAccount } from "../../lib/account";
import {
  buildChangeSummary,
  extractFileDiff,
  fileIconKind,
  type ChangeFile,
  type ChangeSummaryData,
  type FileIconKind,
} from "../../lib/agent/model";
import type { Message } from "../../lib/agent/session";
import type { UiBag } from "../../lib/agent/ui";
import { Markdown } from "../Markdown";
import { DiffView } from "../DiffView";

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      className={`aw-chevron${open ? " is-open" : ""}`}
      viewBox="0 0 24 24"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

function CopyIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15V6a2 2 0 0 1 2-2h9" />
    </svg>
  );
}

function ArrowIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7 17 17 7M9 7h8v8" />
    </svg>
  );
}

function MoreIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
      <circle cx="6" cy="12" r="1.4" />
      <circle cx="12" cy="12" r="1.4" />
      <circle cx="18" cy="12" r="1.4" />
    </svg>
  );
}

function FileBadge({ kind }: { kind: FileIconKind }) {
  const glyph: Record<FileIconKind, string> = {
    ts: "TS",
    tsx: "TS",
    js: "JS",
    css: "#",
    py: "PY",
    json: "{}",
    md: "MD",
    html: "<>",
    generic: "•",
  };
  return (
    <span className={`aw-file-icon aw-file-icon--${kind}`} aria-hidden="true">
      {glyph[kind]}
    </span>
  );
}

function formatCount(value: number | null, prefix: "+" | "−"): string {
  return value === null ? "—" : `${prefix}${value}`;
}

function FileChangeRow({
  file,
  expanded,
  onToggle,
}: {
  file: ChangeFile;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { t } = useAccount();
  const diffQuery = useQuery({
    queryKey: ["patch", file.patchId],
    queryFn: () => api.patches.get(file.patchId),
    enabled: expanded && Boolean(file.patchId),
    staleTime: 60_000,
  });

  const segment = useMemo(() => {
    if (!expanded || !diffQuery.data) return null;
    return extractFileDiff(diffQuery.data.diff_text || "", file.path);
  }, [expanded, diffQuery.data, file.path]);

  const hasHunk = Boolean(segment && segment.text.split("\n").some((line) => line.startsWith("@@")));

  return (
    <li className={`aw-file-item${expanded ? " is-open" : ""}`}>
      <button
        type="button"
        className="aw-file-row"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <span className="aw-file-chevron" aria-hidden="true">
          <Chevron open={expanded} />
        </span>
        <FileBadge kind={fileIconKind(file.path, file.language)} />
        <span className="aw-file-ident">
          <span className="aw-file-name">{file.name}</span>
          <span className="aw-file-dir">{file.dir || "./"}</span>
        </span>
        <span className="aw-file-stats">
          <span className="aw-file-add">{formatCount(file.added, "+")}</span>
          <span className="aw-file-del">{formatCount(file.removed, "−")}</span>
        </span>
      </button>
      {expanded ? (
        <div className="aw-file-diff-body">
          {diffQuery.isLoading ? (
            <div className="aw-file-note">{t("agent.files.loading")}</div>
          ) : diffQuery.isError ? (
            <div className="aw-file-note aw-file-note--error">
              <span>{t("agent.files.load_failed")}</span>
              <button type="button" className="aw-inline-btn" onClick={() => void diffQuery.refetch()}>
                {t("common.retry")}
              </button>
            </div>
          ) : segment?.binary ? (
            <div className="aw-file-note">{t("agent.files.binary_preview")}</div>
          ) : segment && hasHunk ? (
            <DiffView
              text={segment.text}
              dualLineNumbers
              maxHeight={280}
              className="aw-file-diff"
            />
          ) : segment ? (
            <div className="aw-file-note">{t("agent.files.preview_empty")}</div>
          ) : (
            <div className="aw-file-note">{t("agent.files.preview_not_found")}</div>
          )}
        </div>
      ) : null}
    </li>
  );
}

function ChangeSummary({
  scanId,
  summary,
  loading,
  ui,
  uiKey,
  focusSignal,
}: {
  scanId: string;
  summary: ChangeSummaryData;
  loading: boolean;
  ui: UiBag;
  uiKey: string;
  focusSignal: number;
}) {
  const { t, language, prefs } = useAccount();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const cardKey = `${uiKey}:changes`;
  const filesKey = `${uiKey}:files`;
  const [expanded, setExpanded] = useState(() => ui.get<boolean>(cardKey, false));
  const [expandedFiles, setExpandedFiles] = useState<Record<string, boolean>>(() =>
    ui.get<Record<string, boolean>>(filesKey, {}),
  );

  useEffect(() => {
    if (!focusSignal) return;
    if (!expanded) {
      setExpanded(true);
      ui.set(cardKey, true);
    }
    window.requestAnimationFrame(() => {
      cardRef.current?.scrollIntoView({
        block: "nearest",
        behavior: prefs.reduce_motion ? "auto" : "smooth",
      });
    });
    // 仅在快捷项触发定位时展开一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusSignal]);

  if (loading) return null;
  if (!summary.files.length) return null;

  const count = summary.files.length;
  const title = t(language === "en" && count === 1 ? "agent.files.proposed_one" : "agent.files.proposed", {
    count,
  });
  const totalChange = (summary.added ?? 0) + (summary.removed ?? 0);
  const addRatio =
    summary.added !== null && summary.removed !== null && totalChange > 0
      ? summary.added / totalChange
      : null;

  const toggleCard = () => {
    const next = !expanded;
    setExpanded(next);
    ui.set(cardKey, next);
  };

  const toggleFile = (path: string) => {
    setExpandedFiles((current) => {
      const next = { ...current, [path]: !current[path] };
      ui.set(filesKey, next);
      return next;
    });
  };

  return (
    <div className="aw-changes" ref={cardRef} data-scan-id={scanId}>
      <div className="aw-changes-head">
        <button type="button" className="aw-changes-toggle" aria-expanded={expanded} onClick={toggleCard}>
          <Chevron open={expanded} />
          <span className="aw-changes-title">{title}</span>
        </button>
        <div className="aw-changes-totals">
          <span className="aw-file-add">{formatCount(summary.added, "+")}</span>
          <span className="aw-file-del">{formatCount(summary.removed, "−")}</span>
          {addRatio !== null ? (
            <span className="aw-ratio" aria-hidden="true">
              {Array.from({ length: 10 }, (_, index) => {
                const addCells = Math.min(
                  10,
                  Math.max(addRatio > 0 ? 1 : 0, Math.round(addRatio * 10)),
                );
                return <i key={index} className={index < addCells ? "is-add" : "is-del"} />;
              })}
            </span>
          ) : null}
        </div>
      </div>
      {expanded ? (
        <ul className="aw-files">
          {summary.files.map((file) => (
            <FileChangeRow
              key={file.path}
              file={file}
              expanded={Boolean(expandedFiles[file.path])}
              onToggle={() => toggleFile(file.path)}
            />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

interface ReplyBodyProps {
  message: Message;
  scanId?: string;
  ui: UiBag;
  uiKey: string;
  focusChangeSignal: number;
  onOpenTerminal: (scanId: string) => void;
}

export function ReplyBody({
  message,
  scanId,
  ui,
  uiKey,
  focusChangeSignal,
  onOpenTerminal,
}: ReplyBodyProps) {
  const { t } = useAccount();
  const { user } = useAuth();
  const toast = useToast();
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement | null>(null);

  const findings = useQuery({
    queryKey: ["findings", "scan", scanId ?? ""],
    queryFn: () => api.findings.list({ scan_id: scanId as string, limit: 100 }),
    enabled: Boolean(scanId && user),
    staleTime: 60_000,
  });

  const patches = useQuery({
    queryKey: ["patches", ""],
    queryFn: () => api.patches.list(),
    enabled: Boolean(scanId && user),
    staleTime: 30_000,
  });

  const summary = useMemo(
    () => buildChangeSummary(findings.data, patches.data),
    [findings.data, patches.data],
  );

  useEffect(() => {
    if (!moreOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!moreRef.current?.contains(event.target as Node)) setMoreOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMoreOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [moreOpen]);

  const replyText = (message.text || message.summary || "").trim() || t("agent.done.finished");

  const copyReply = async () => {
    try {
      await navigator.clipboard.writeText(replyText);
      toast.push(t("agent.reply.copied"), "success");
    } catch {
      toast.push(t("agent.reply.copy_failed"), "error");
    }
  };

  const filesLoading = Boolean(scanId && user) && (findings.isLoading || patches.isLoading);

  return (
    <div className="aw-reply">
      <div className="aw-prose">
        <Markdown text={replyText} />
      </div>

      {scanId ? (
        <ChangeSummary
          scanId={scanId}
          summary={summary}
          loading={filesLoading}
          ui={ui}
          uiKey={uiKey}
          focusSignal={focusChangeSignal}
        />
      ) : null}

      <div className="aw-reply-actions">
        <button type="button" className="aw-action-btn" onClick={() => void copyReply()}>
          <CopyIcon />
          <span>{t("agent.reply.copy")}</span>
        </button>
        {scanId ? (
          <Link className="aw-action-btn" to={`/scans/${scanId}`}>
            <ArrowIcon />
            <span>{t("agent.reply.view_details")}</span>
          </Link>
        ) : null}
        {scanId ? (
          <div className="aw-more" ref={moreRef}>
            <button
              type="button"
              className="aw-action-btn aw-action-icon"
              aria-label={t("agent.reply.more")}
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((value) => !value)}
            >
              <MoreIcon />
            </button>
            {moreOpen ? (
              <div className="aw-pop aw-more-menu" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  className="aw-more-item"
                  onClick={() => {
                    setMoreOpen(false);
                    onOpenTerminal(scanId);
                  }}
                >
                  <span>{t("agent.reply.view_terminal")}</span>
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
