import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import type { PatchBrief, PatchDetail } from "../api/types";
import { api, ApiError, downloadWithAuth } from "../api/client";
import { useToast } from "../lib/context";
import { useAccount } from "../lib/account";
import { formatDateTime, relativeTime, shortId } from "../lib/format";
import { PointsInsufficientDialog } from "./PointsInsufficientDialog";
import {
  FindingStatusChip,
  Modal,
  PatchStatusChip,
  Select,
  SeverityChip,
  VerificationChip,
} from "./ui";
import { DiffView } from "./DiffView";
import { Collapse } from "./Collapse";

interface FindingPanelProps {
  findingId: string;
  onClose?: () => void;
  onCollapse?: () => void;
  onDelete?: () => void;
  deleting?: boolean;
  /** 桌面常驻面板 / 平板右侧抽屉 / 手机全屏详情 */
  variant?: "panel" | "drawer" | "full";
}

// 补丁生成是长耗时请求，切换到其他页面再回来时用本地标记恢复「生成中」状态。
const PATCH_GEN_PREFIX = "vh.patchGen.";
const PATCH_GEN_TTL = 5 * 60 * 1000;
const PATCH_GEN_POLL_MS = 4000;

function readPatchGen(findingId: string): number | null {
  try {
    const raw = sessionStorage.getItem(PATCH_GEN_PREFIX + findingId);
    if (!raw) return null;
    const startedAt = Number(raw);
    if (!Number.isFinite(startedAt) || Date.now() - startedAt > PATCH_GEN_TTL) {
      sessionStorage.removeItem(PATCH_GEN_PREFIX + findingId);
      return null;
    }
    return startedAt;
  } catch {
    return null;
  }
}

function markPatchGen(findingId: string, startedAt: number | null): void {
  try {
    if (startedAt) sessionStorage.setItem(PATCH_GEN_PREFIX + findingId, String(startedAt));
    else sessionStorage.removeItem(PATCH_GEN_PREFIX + findingId);
  } catch {
    // sessionStorage 不可用时退化为仅当前页面内生效
  }
}

function ChevronLeft() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14.5 6 8.5 12l6 6" />
    </svg>
  );
}

function ChevronRight() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9.5 6l6 6-6 6" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
      <path d="M5.5 5.5l13 13M18.5 5.5l-13 13" />
    </svg>
  );
}

export function FindingPanel({
  findingId,
  onClose,
  onCollapse,
  onDelete,
  deleting,
  variant = "panel",
}: FindingPanelProps) {
  const { t, language } = useAccount();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [pointsOpen, setPointsOpen] = useState(false);
  const [openPatchId, setOpenPatchId] = useState<string | null>(null);
  const [showDiff, setShowDiff] = useState(true);
  const [showGenerate, setShowGenerate] = useState(false);
  const [showVerify, setShowVerify] = useState(false);
  const [patchInstructions, setPatchInstructions] = useState("");
  const [associateVersion, setAssociateVersion] = useState("");
  const [error, setError] = useState("");
  const [locateError, setLocateError] = useState("");
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [generatingSince, setGeneratingSince] = useState<number | null>(() => readPatchGen(findingId));
  const genSettled = useRef(false);
  const [verifyForm, setVerifyForm] = useState({
    test_name: "",
    base_result: "fail",
    patched_result: "pass",
    environment: "Local",
    log_excerpt: "",
  });

  const detail = useQuery({
    queryKey: ["finding", findingId],
    queryFn: () => api.findings.get(findingId),
  });
  const sources = useQuery({ queryKey: ["sources"], queryFn: () => api.sources.list() });
  const patchDetail = useQuery<PatchDetail>({
    queryKey: ["patch", openPatchId],
    queryFn: () => api.patches.get(openPatchId as string),
    enabled: Boolean(openPatchId),
  });

  const finding = detail.data;
  const linkedSource = (sources.data ?? []).find((item) => item.id === finding?.source_version_id);
  const versionOptions = (sources.data ?? []).map((item) => ({ value: item.id, label: item.filename }));
  const manySources = (sources.data ?? []).length > 1;

  useEffect(() => {
    setError("");
    setLocateError("");
    setAssociateVersion("");
    setOpenPatchId(null);
    setShowGenerate(false);
    setEvidenceOpen(false);
  }, [findingId]);

  useEffect(() => {
    if (!finding?.patches?.length) {
      setOpenPatchId(null);
      return;
    }
    const exists = openPatchId && finding.patches.some((item) => item.id === openPatchId);
    if (!exists) setOpenPatchId(finding.patches[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finding?.patches]);

  useEffect(() => {
    if (finding) {
      setVerifyForm((current) => ({
        ...current,
        test_name: current.test_name || t("finding.regression_test", { title: finding.title }),
      }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finding]);

  function refresh() {
    queryClient.invalidateQueries({ queryKey: ["finding", findingId] });
    queryClient.invalidateQueries({ queryKey: ["findings"] });
    queryClient.invalidateQueries({ queryKey: ["overview"] });
    queryClient.invalidateQueries({ queryKey: ["patches"] });
  }

  const associate = useMutation({
    mutationFn: (payload: { source_version_id?: string } = {}) =>
      api.findings.associate(findingId, payload),
    onSuccess: (matches) => {
      const first = matches[0];
      toast.push(
        first
          ? t("finding.associated_located", { path: first.path, line: first.line_start })
          : t("finding.associated_auto"),
        "success",
      );
      setLocateError("");
      refresh();
    },
    onError: (err: Error) => setLocateError(err.message),
  });

  const generate = useMutation({
    mutationFn: () => {
      const startedAt = Date.now();
      genSettled.current = false;
      markPatchGen(findingId, startedAt);
      setGeneratingSince(startedAt);
      return api.findings.generatePatch(findingId, { instructions: patchInstructions });
    },
    onSuccess: (patch) => {
      genSettled.current = true;
      markPatchGen(findingId, null);
      setGeneratingSince(null);
      toast.push(t("finding.patch_generated", { version: patch.version_no }), "success");
      setShowGenerate(false);
      setPatchInstructions("");
      setOpenPatchId(patch.id);
      refresh();
    },
    onError: (err: Error) => {
      genSettled.current = true;
      markPatchGen(findingId, null);
      setGeneratingSince(null);
      if (err instanceof ApiError && err.status === 402) {
        setShowGenerate(false);
        setPointsOpen(true);
        return;
      }
      setError(err.message);
    },
  });

  // 面板可能在生成期间被卸载，重新挂载时按本地标记恢复「生成中」状态。
  useEffect(() => {
    genSettled.current = false;
    setGeneratingSince(readPatchGen(findingId));
  }, [findingId]);

  // 生成期间轮询补丁列表：即使切换页面后才完成，也能在回到面板时自动刷新。
  useEffect(() => {
    if (!generatingSince) return;
    let cancelled = false;
    const tick = async () => {
      if (cancelled) return;
      try {
        const list = await api.findings.patches(findingId);
        if (cancelled || genSettled.current) return;
        const fresh = list.find(
          (item) => new Date(item.created_at).getTime() >= generatingSince - 5000,
        );
        if (fresh) {
          genSettled.current = true;
          markPatchGen(findingId, null);
          setGeneratingSince(null);
          setOpenPatchId(fresh.id);
          toast.push(t("finding.patch_generated", { version: fresh.version_no }), "success");
          refresh();
          return;
        }
        if (Date.now() - generatingSince > PATCH_GEN_TTL) {
          genSettled.current = true;
          markPatchGen(findingId, null);
          setGeneratingSince(null);
          toast.push(t("finding.patch_timeout"), "error");
        }
      } catch {
        // 网络抖动时保持轮询，下一轮继续
      }
    };
    void tick();
    const timer = window.setInterval(tick, PATCH_GEN_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
    // refresh 依赖 queryClient 与回调，无需重复订阅
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [generatingSince, findingId]);

  const decide = useMutation({
    mutationFn: (action: "defer" | "reopen") =>
      action === "defer" ? api.findings.defer(findingId, "") : api.findings.reopen(findingId),
    onSuccess: () => {
      toast.push(t("finding.status_updated"), "success");
      refresh();
    },
    onError: (err: Error) => toast.push(err.message, "error"),
  });

  const patchAction = useMutation({
    mutationFn: async (input: { id: string; action: "accept" | "discard" }) =>
      input.action === "accept" ? api.patches.accept(input.id) : api.patches.discard(input.id),
    onSuccess: (patch) => {
      toast.push(
        t(patch.status === "accepted" ? "finding.patch_accepted" : "finding.patch_discarded"),
        "success",
      );
      refresh();
    },
    onError: (err: Error) => toast.push(err.message, "error"),
  });

  const verify = useMutation({
    mutationFn: () => api.verifications.create(openPatchId as string, verifyForm),
    onSuccess: () => {
      toast.push(t("finding.verify_saved"), "success");
      setShowVerify(false);
      queryClient.invalidateQueries({ queryKey: ["patch", openPatchId] });
      refresh();
    },
    onError: (err: Error) => setError(err.message),
  });

  const panelClass = `side-panel${variant !== "panel" ? ` side-panel--${variant}` : ""}`;

  const mobileBar =
    variant !== "panel" ? (
      <div className="detail-nav">
        <button type="button" className="detail-back" onClick={onClose}>
          <ChevronLeft />
          <span>{t("finding.queue")}</span>
        </button>
        {variant === "drawer" && onClose ? (
          <button type="button" className="side-icon-btn detail-close" onClick={onClose} aria-label={t("finding.close_detail")}>
            <CloseIcon />
          </button>
        ) : null}
      </div>
    ) : null;

  if (detail.isLoading) {
    return (
      <aside className={panelClass} aria-busy="true">
        {mobileBar}
        <div className="side-body">
          <div className="panel-state">
            <span className="spinner" />
            <span className="muted">{t("finding.loading")}</span>
          </div>
        </div>
      </aside>
    );
  }

  if (detail.isError || !finding) {
    return (
      <aside className={panelClass}>
        {mobileBar}
        <div className="side-body">
          <div className="hint-box">
            {t("finding.load_error", { error: (detail.error as Error)?.message ?? "" })}
          </div>
        </div>
      </aside>
    );
  }

  const patches = finding.patches ?? [];
  const validOpenPatchId = patches.some((item) => item.id === openPatchId)
    ? openPatchId
    : patches[0]?.id ?? null;
  const activePatch: PatchBrief | undefined =
    patches.find((item) => item.id === validOpenPatchId) ?? patches[0];
  const diffText =
    patchDetail.data && patchDetail.data.finding_id === finding.id && patchDetail.data.id === validOpenPatchId
      ? patchDetail.data.diff_text ?? ""
      : "";
  const hasAcceptable = patches.some((item) => item.status === "draft");

  return (
    <aside className={panelClass} aria-label={t("finding.detail_aria")}>
      {mobileBar}
      <div className="side-head">
        <div className="side-head-main">
          <h2 className="side-head-title">{finding.title}</h2>
          <div className="side-head-meta">
            <SeverityChip severity={finding.severity} />
            <FindingStatusChip status={finding.status} />
            {finding.verified ? (
              <span className="chip chip-success">{t("finding.evidence_verified")}</span>
            ) : (
              <span className="chip chip-warn">{t("finding.evidence_unverified")}</span>
            )}
            {finding.category ? <span className="chip chip-muted no-dot">{finding.category}</span> : null}
          </div>
        </div>
        <div className="side-head-actions">
          {onCollapse ? (
            <button className="side-icon-btn" onClick={onCollapse} title={t("finding.collapse_panel")} aria-label={t("finding.collapse_panel")}>
              <ChevronRight />
            </button>
          ) : null}
        </div>
      </div>

      <div className="side-body">
        <div className="side-section side-section--actions">
          <div className="action-row">
            <button
              className={`btn btn-sm ${hasAcceptable ? "" : "btn-primary"}`}
              disabled={!finding.source_matched || Boolean(generatingSince)}
              title={
                !finding.source_matched
                  ? t("finding.need_locate")
                  : generatingSince
                    ? t("finding.patch_pending_hint")
                    : undefined
              }
              onClick={() => {
                setError("");
                setShowGenerate(true);
              }}
            >
              {generatingSince ? (
                <>
                  <span className="spinner" /> {t("finding.patch_generating")}
                </>
              ) : (
                t("finding.generate")
              )}
            </button>
            {finding.status === "deferred" ? (
              <button className="btn btn-sm" onClick={() => decide.mutate("reopen")}>
                {t("finding.reopen")}
              </button>
            ) : (
              <button className="btn btn-sm" onClick={() => decide.mutate("defer")}>
                {t("finding.defer")}
              </button>
            )}
            <Link className="btn btn-sm btn-ghost" to={`/scans/${finding.scan_id}`}>
              {t("finding.view_scan")}
            </Link>
            {onDelete && variant !== "panel" ? (
              <button
                className="btn btn-sm btn-danger"
                disabled={deleting}
                onClick={() => {
                  if (window.confirm(t("finding.delete_confirm", { title: finding.title }))) onDelete();
                }}
              >
                {deleting ? t("finding.deleting") : t("finding.delete")}
              </button>
            ) : null}
          </div>
        </div>

        <div className="side-section">
          <div className="side-label side-label--strong">{t("finding.section.summary")}</div>
          <div className="side-text">{finding.summary || t("finding.no_summary")}</div>
          {finding.impact ? (
            <>
              <div className="side-label side-label--strong" style={{ marginTop: 16 }}>
                {t("finding.impact")}
              </div>
              <div className="side-text">{finding.impact}</div>
            </>
          ) : null}
          {finding.conditions?.length ? (
            <>
              <div className="side-label side-label--strong" style={{ marginTop: 16 }}>
                {t("finding.conditions")}
              </div>
              <div className="side-text">
                {finding.conditions.map((item) => `· ${item}`).join("\n")}
              </div>
            </>
          ) : null}
          {finding.remediation ? (
            <>
              <div className="side-label side-label--strong" style={{ marginTop: 16 }}>
                {t("finding.remediation")}
              </div>
              <div className="side-text">{finding.remediation}</div>
            </>
          ) : null}
        </div>

        <div className="side-section">
          <button
            type="button"
            className="section-toggle"
            aria-expanded={evidenceOpen}
            onClick={() => setEvidenceOpen((value) => !value)}
          >
            <span className={`section-caret ${evidenceOpen ? "open" : ""}`} aria-hidden="true">
              <ChevronRight />
            </span>
            <span className="side-label side-label--strong" style={{ margin: 0 }}>
              {t("finding.evidence_title", { count: finding.evidence.length })}
            </span>
            <span className="section-toggle-meta">{finding.location || "-"}</span>
          </button>
          <Collapse open={evidenceOpen}>
            <div className="section-toggle-body">
              {finding.evidence.map((item, index) => {
                const location = item.path
                  ? `${item.path}${item.line_start ? `:${item.line_start}` : ""}`
                  : item.url || "";
                return (
                  <div className="evidence-item" key={index}>
                    <div className="evidence-head">
                      {item.verified ? (
                        <span className="chip chip-success">{t("finding.evidence.verified")}</span>
                      ) : (
                        <span className="chip chip-warn">{t("finding.evidence.unverified")}</span>
                      )}
                      <span className="evidence-loc">{location || item.kind}</span>
                      {item.header ? <span className="chip chip-muted no-dot">{item.header}</span> : null}
                    </div>
                    {item.snippet ? <pre className="evidence-snippet">{item.snippet}</pre> : null}
                    {item.note ? <div className="evidence-note">{item.note}</div> : null}
                    {item.candidates?.length ? (
                      <div className="muted-2" style={{ fontSize: 12, marginTop: 4 }}>
                        {t("finding.candidates")}
                        {item.candidates.map((candidate, idx) => (
                          <span key={idx} className="mono">
                            {" "}
                            {candidate.path}:{candidate.line}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </Collapse>
        </div>

        <div className="side-section">
          <div className="side-label side-label--strong">{t("finding.locate")}</div>
          {finding.source_matches.length ? (
            finding.source_matches.map((match) => (
              <div className="evidence-item" key={match.id}>
                <div className="evidence-head">
                  <span className="chip chip-success">
                    {t(match.method === "auto" ? "finding.method.auto" : "finding.method.manual")}
                  </span>
                  <span className="evidence-loc">
                    {match.path}:{match.line_start}-{match.line_end}
                  </span>
                </div>
                <div className="row" style={{ marginTop: 6 }}>
                  <Link
                    className="btn btn-sm"
                    to={`/sources?source=${match.source_version_id}&path=${encodeURIComponent(
                      match.path,
                    )}&line=${match.line_start}`}
                  >
                    {t("finding.open_source")}
                  </Link>
                  <span className="muted-2" style={{ fontSize: 12 }}>
                    {t("finding.confidence", { value: Math.round(match.confidence * 100) })}
                  </span>
                </div>
              </div>
            ))
          ) : finding.source_version_id ? (
            <div className="hint-box">
              {t("finding.linked_source", {
                name: linkedSource?.filename ?? shortId(finding.source_version_id),
              })}
              <div className="muted-2" style={{ marginTop: 6 }}>
                {t("finding.generate_scan_hint")}
              </div>
              {manySources ? (
                <div className="field" style={{ marginTop: 10 }}>
                  <label className="field-label">{t("finding.select_source")}</label>
                  <Select
                    value={associateVersion}
                    onChange={setAssociateVersion}
                    placeholder={t("finding.select_source_placeholder")}
                    ariaLabel={t("finding.source_version")}
                    options={versionOptions}
                  />
                </div>
              ) : null}
              <div style={{ marginTop: 8 }}>
                <button
                  className="btn btn-sm"
                  disabled={associate.isPending || (manySources && !associateVersion)}
                  onClick={() => {
                    setLocateError("");
                    associate.mutate(associateVersion ? { source_version_id: associateVersion } : {});
                  }}
                >
                  {associate.isPending ? <span className="spinner" /> : null}
                  {t(manySources ? "finding.associate_selected" : "finding.associate_latest")}
                </button>
              </div>
              {locateError ? (
                <div className="error-text" style={{ marginTop: 8 }}>
                  {locateError}
                </div>
              ) : null}
            </div>
          ) : (
            <div className="hint-box">
              {t("finding.web_no_source")}
              {manySources ? (
                <div className="field" style={{ marginTop: 10 }}>
                  <label className="field-label">{t("finding.select_source")}</label>
                  <Select
                    value={associateVersion}
                    onChange={setAssociateVersion}
                    placeholder={t("finding.select_source_placeholder")}
                    ariaLabel={t("finding.source_version")}
                    options={versionOptions}
                  />
                </div>
              ) : null}
              <div style={{ marginTop: 8 }}>
                <button
                  className="btn btn-sm"
                  disabled={associate.isPending || (manySources && !associateVersion)}
                  onClick={() => {
                    setLocateError("");
                    associate.mutate(associateVersion ? { source_version_id: associateVersion } : {});
                  }}
                >
                  {associate.isPending ? <span className="spinner" /> : null}
                  {t(manySources ? "finding.associate_selected_source" : "finding.auto_link_latest")}
                </button>
              </div>
              {locateError ? (
                <div className="error-text" style={{ marginTop: 8 }}>
                  {locateError}
                </div>
              ) : null}
              {!sources.data?.length ? (
                <div className="field-hint" style={{ marginTop: 8 }}>
                  {t("finding.no_sources")}
                </div>
              ) : null}
            </div>
          )}
        </div>

        <div className="side-section">
          <div className="row-between" style={{ marginBottom: 10 }}>
            <div className="side-label side-label--strong" style={{ marginBottom: 0 }}>
              {t("finding.patch_history", { count: patches.length })}
            </div>
            <span className="muted-2" style={{ fontSize: 12 }}>
              {t("finding.baseline", {
                id: patchDetail.data ? shortId(patchDetail.data.source_version_id) : t("finding.unlinked"),
              })}
            </span>
          </div>

          {generatingSince ? (
            <div className="patch-generating">
              <span className="spinner" />
              <span>{t("finding.generating_note")}</span>
            </div>
          ) : null}

          {patches.length === 0 ? (
            generatingSince ? null : (
              <div className="hint-box">
                {t("finding.no_patches_title")}{" "}
                {t(finding.source_matched ? "finding.no_patches_matched" : "finding.no_patches_unmatched")}
              </div>
            )
          ) : (
            patches.map((patch) => {
              const isOpen = patch.id === validOpenPatchId;
              return (
                <div className={`patch-card ${isOpen ? "active" : ""}`} key={patch.id}>
                  <button
                    type="button"
                    className="patch-head"
                    aria-expanded={isOpen}
                    onClick={() => setOpenPatchId(isOpen ? null : patch.id)}
                  >
                    <span className={`patch-caret ${isOpen ? "open" : ""}`} aria-hidden="true">
                      <ChevronRight />
                    </span>
                    <span className="patch-version">v{patch.version_no}</span>
                    <span className="patch-kind">{t("finding.patch_kind")}</span>
                    <PatchStatusChip status={patch.status} />
                    <VerificationChip state={patch.verification_state} />
                    <span className="patch-time">{formatDateTime(patch.created_at, language)}</span>
                  </button>
                  {isOpen ? (
                    <div className="patch-body">
                      <div className="side-text">{patch.summary || t("finding.no_patch_summary")}</div>
                      {patch.reason ? (
                        <div className="hint-box" style={{ marginTop: 8 }}>
                          {patch.reason}
                        </div>
                      ) : null}

                      <div className="patch-files">
                        {patch.files_changed.map((file) => (
                          <div className="patch-file" key={file.path}>
                            <span className="patch-file-path">{file.path}</span>
                            <span className="stat-add">+{file.added ?? 0}</span>
                            <span className="stat-del">−{file.removed ?? 0}</span>
                          </div>
                        ))}
                      </div>

                      <div className="row" style={{ marginTop: 8, flexWrap: "wrap" }}>
                        <span
                          className={`chip ${
                            patch.apply_check === "passed" ? "chip-success" : "chip-danger"
                          }`}
                        >
                          {t(patch.apply_check === "passed" ? "finding.apply_ok" : "finding.apply_fail")}
                        </span>
                        {patch.accepted_at ? (
                          <span className="muted-2" style={{ fontSize: 12 }}>
                            {t("finding.accepted_at", {
                              time: formatDateTime(patch.accepted_at, language),
                            })}
                          </span>
                        ) : null}
                      </div>

                      <Collapse open={showDiff}>
                        {patchDetail.isLoading ? (
                          <div className="row" style={{ marginTop: 10 }}>
                            <span className="spinner" />
                            <span className="muted">{t("finding.reading_diff")}</span>
                          </div>
                        ) : (
                          <DiffView text={diffText} maxHeight={360} />
                        )}
                      </Collapse>

                      <div className="patch-actions">
                        {patch.status === "draft" ? (
                          <>
                            <button
                              className="btn btn-sm btn-primary"
                              disabled={patchAction.isPending}
                              onClick={() => {
                                if (
                                  window.confirm(
                                    t("finding.accept_confirm", { version: patch.version_no }),
                                  )
                                ) {
                                  patchAction.mutate({ id: patch.id, action: "accept" });
                                }
                              }}
                            >
                              {t("finding.accept_version")}
                            </button>
                            <button
                              className="btn btn-sm"
                              disabled={patchAction.isPending}
                              onClick={() => patchAction.mutate({ id: patch.id, action: "discard" })}
                            >
                              {t("finding.discard")}
                            </button>
                          </>
                        ) : null}
                        <button
                          className="btn btn-sm btn-ghost"
                          onClick={() => setShowDiff((value) => !value)}
                        >
                          {t(showDiff ? "finding.hide_diff" : "finding.show_diff")}
                        </button>
                        <button
                          className="btn btn-sm"
                          onClick={async () => {
                            try {
                              const slug = `vulnhunter-${finding.title.slice(0, 20)}-v${patch.version_no}`;
                              await downloadWithAuth(api.patches.downloadUrl(patch.id, "patch"), `${slug}.patch`);
                            } catch (err) {
                              toast.push((err as Error).message, "error");
                            }
                          }}
                        >
                          {t("finding.download_patch")}
                        </button>
                        <button
                          className="btn btn-sm"
                          onClick={async () => {
                            try {
                              const slug = `vulnhunter-${finding.title.slice(0, 20)}-v${patch.version_no}`;
                              await downloadWithAuth(api.patches.downloadUrl(patch.id, "package"), `${slug}-fixed.zip`);
                            } catch (err) {
                              toast.push((err as Error).message, "error");
                            }
                          }}
                        >
                          {t("finding.download_package")}
                        </button>
                        <button
                          className="btn btn-sm btn-ghost"
                          onClick={() => {
                            setVerifyForm((current) => ({
                              ...current,
                              test_name:
                                current.test_name ||
                                ` ${t("finding.regression_test", { title: finding.title })}`.trim(),
                            }));
                            setShowVerify(true);
                          }}
                        >
                          {t("finding.register_verify")}
                        </button>
                      </div>

                      {patchDetail.data?.verifications?.length ? (
                        <div className="verify-log" style={{ marginTop: 10 }}>
                          <div className="side-label side-label--strong">{t("finding.verify_records")}</div>
                          {patchDetail.data.verifications.map((record) => (
                            <div className="timeline-item done" key={record.id}>
                              <div className="timeline-msg">
                                {t("finding.verify_line", {
                                  name: record.test_name,
                                  base: record.base_result,
                                  patched: record.patched_result,
                                })}
                              </div>
                              <div className="timeline-time">
                                {formatDateTime(record.created_at, language)} · {record.tester}{" "}
                                {record.environment ? `· ${record.environment}` : ""}
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : null}

                      {patchDetail.data?.apply_check_log ? (
                        <div className="muted-2" style={{ fontSize: 12, marginTop: 8 }}>
                          {patchDetail.data.apply_check_log}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })
          )}
        </div>

        <div className="side-section">
          <div className="side-label side-label--strong">{t("finding.source_title")}</div>
          <div className="muted-2" style={{ fontSize: 12, lineHeight: 1.8 }}>
            {t("finding.found_at", {
              time: formatDateTime(finding.created_at, language),
              relative: relativeTime(finding.created_at),
            })}
            <br />
            {t("finding.scan_id")}
            <span className="mono">{shortId(finding.scan_id)}</span>
            <br />
            {t("finding.confidence_label")}
            {Math.round(finding.confidence * 100)}%
          </div>
        </div>
      </div>

      {showGenerate ? (
        <Modal
          title={t("finding.generate")}
          onClose={() => setShowGenerate(false)}
          footer={
            <>
              <button className="btn btn-ghost" onClick={() => setShowGenerate(false)}>
                {t("finding.cancel")}
              </button>
              <button
                className="btn btn-primary"
                disabled={generate.isPending}
                onClick={() => {
                  setError("");
                  generate.mutate();
                }}
              >
                {generate.isPending ? <span className="spinner" /> : null}
                {generate.isPending ? t("finding.generating") : t("finding.start_generate")}
              </button>
            </>
          }
        >
          <p className="muted" style={{ marginTop: 0 }}>
            {t("finding.generate_desc")}
          </p>
          <div className="field">
            <label className="field-label">{t("finding.instructions")}</label>
            <textarea
              className="textarea"
              placeholder={t("finding.instructions_placeholder")}
              value={patchInstructions}
              onChange={(event) => setPatchInstructions(event.target.value)}
            />
          </div>
          {generate.isPending ? (
            <div className="hint-box">
              <span className="spinner" /> {t("finding.generate_busy")}
            </div>
          ) : null}
          {error ? <div className="error-text">{error}</div> : null}
        </Modal>
      ) : null}

      {showVerify && activePatch ? (
        <Modal
          title={t("finding.verify_title", { version: activePatch.version_no })}
          onClose={() => setShowVerify(false)}
          footer={
            <>
              <button className="btn btn-ghost" onClick={() => setShowVerify(false)}>
                {t("finding.cancel")}
              </button>
              <button className="btn btn-primary" disabled={verify.isPending} onClick={() => verify.mutate()}>
                {verify.isPending ? <span className="spinner" /> : null}
                {t("finding.save_result")}
              </button>
            </>
          }
        >
          <div className="field">
            <label className="field-label">{t("finding.test_name")}</label>
            <input
              className="input"
              value={verifyForm.test_name}
              onChange={(event) => setVerifyForm({ ...verifyForm, test_name: event.target.value })}
            />
          </div>
          <div className="form-grid">
            <div className="field">
              <label className="field-label">{t("finding.base_result")}</label>
              <Select
                value={verifyForm.base_result}
                onChange={(next) => setVerifyForm({ ...verifyForm, base_result: next })}
                ariaLabel={t("finding.base_result")}
                options={[
                  { value: "fail", label: t("finding.base.fail") },
                  { value: "pass", label: t("finding.base.pass") },
                  { value: "unknown", label: t("finding.unknown") },
                ]}
              />
            </div>
            <div className="field">
              <label className="field-label">{t("finding.patched_result")}</label>
              <Select
                value={verifyForm.patched_result}
                onChange={(next) => setVerifyForm({ ...verifyForm, patched_result: next })}
                ariaLabel={t("finding.patched_result")}
                options={[
                  { value: "pass", label: t("finding.patched.pass") },
                  { value: "fail", label: t("finding.patched.fail") },
                  { value: "unknown", label: t("finding.unknown") },
                ]}
              />
            </div>
          </div>
          <div className="field">
            <label className="field-label">{t("finding.env")}</label>
            <input
              className="input"
              value={verifyForm.environment}
              onChange={(event) => setVerifyForm({ ...verifyForm, environment: event.target.value })}
            />
          </div>
          <div className="field">
            <label className="field-label">{t("finding.log_optional")}</label>
            <textarea
              className="textarea"
              value={verifyForm.log_excerpt}
              onChange={(event) => setVerifyForm({ ...verifyForm, log_excerpt: event.target.value })}
            />
          </div>
          {error ? <div className="error-text">{error}</div> : null}
        </Modal>
      ) : null}
      <PointsInsufficientDialog open={pointsOpen} onClose={() => setPointsOpen(false)} />
    </aside>
  );
}
