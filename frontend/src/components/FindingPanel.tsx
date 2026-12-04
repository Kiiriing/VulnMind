import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import type { FindingDetail, PatchBrief, PatchDetail } from "../api/types";
import { api, downloadWithAuth } from "../api/client";
import { useToast } from "../lib/context";
import { formatDateTime, relativeTime, shortId } from "../lib/format";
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
  onChanged?: () => void;
  onCollapse?: () => void;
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

export function FindingPanel({ findingId, onClose, onChanged, onCollapse }: FindingPanelProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [openPatchId, setOpenPatchId] = useState<string | null>(null);
  const [showDiff, setShowDiff] = useState(true);
  const [showGenerate, setShowGenerate] = useState(false);
  const [showVerify, setShowVerify] = useState(false);
  const [patchInstructions, setPatchInstructions] = useState("");
  const [associateVersion, setAssociateVersion] = useState("");
  const [error, setError] = useState("");
  const [locateError, setLocateError] = useState("");
  const [generatingSince, setGeneratingSince] = useState<number | null>(() => readPatchGen(findingId));
  const genSettled = useRef(false);
  const [verifyForm, setVerifyForm] = useState({
    test_name: "",
    base_result: "fail",
    patched_result: "pass",
    environment: "本地环境",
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
        test_name: current.test_name || `回归测试：${finding.title}`,
      }));
    }
  }, [finding]);

  function refresh() {
    queryClient.invalidateQueries({ queryKey: ["finding", findingId] });
    queryClient.invalidateQueries({ queryKey: ["findings"] });
    queryClient.invalidateQueries({ queryKey: ["overview"] });
    queryClient.invalidateQueries({ queryKey: ["patches"] });
    onChanged?.();
  }

  const associate = useMutation({
    mutationFn: (payload: { source_version_id?: string } = {}) =>
      api.findings.associate(findingId, payload),
    onSuccess: (matches) => {
      const first = matches[0];
      toast.push(
        first ? `已定位到 ${first.path}:${first.line_start}` : "已关联源码版本，生成补丁时会自动定位文件",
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
      toast.push(`已生成候选补丁 v${patch.version_no}`, "success");
      setShowGenerate(false);
      setPatchInstructions("");
      setOpenPatchId(patch.id);
      refresh();
    },
    onError: (err: Error) => {
      genSettled.current = true;
      markPatchGen(findingId, null);
      setGeneratingSince(null);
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
          toast.push(`已生成候选补丁 v${fresh.version_no}`, "success");
          refresh();
          return;
        }
        if (Date.now() - generatingSince > PATCH_GEN_TTL) {
          genSettled.current = true;
          markPatchGen(findingId, null);
          setGeneratingSince(null);
          toast.push("候选补丁生成超时，请重试", "error");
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
      toast.push("问题状态已更新", "success");
      refresh();
    },
    onError: (err: Error) => toast.push(err.message, "error"),
  });

  const patchAction = useMutation({
    mutationFn: async (input: { id: string; action: "accept" | "discard" }) =>
      input.action === "accept" ? api.patches.accept(input.id) : api.patches.discard(input.id),
    onSuccess: (patch) => {
      toast.push(patch.status === "accepted" ? "已接受该补丁版本" : "已放弃该补丁版本", "success");
      refresh();
    },
    onError: (err: Error) => toast.push(err.message, "error"),
  });

  const verify = useMutation({
    mutationFn: () => api.verifications.create(openPatchId as string, verifyForm),
    onSuccess: () => {
      toast.push("验证结果已登记", "success");
      setShowVerify(false);
      queryClient.invalidateQueries({ queryKey: ["patch", openPatchId] });
      refresh();
    },
    onError: (err: Error) => setError(err.message),
  });

  if (detail.isLoading) {
    return (
      <aside className="side-panel">
        <div className="side-body">
          <div className="row">
            <span className="spinner" />
            <span className="muted">正在载入问题详情…</span>
          </div>
        </div>
      </aside>
    );
  }

  if (detail.isError || !finding) {
    return (
      <aside className="side-panel">
        <div className="side-body">
          <div className="hint-box">无法载入问题详情：{(detail.error as Error)?.message}</div>
        </div>
      </aside>
    );
  }

  const patches = finding.patches ?? [];
  const activePatch: PatchBrief | undefined =
    patches.find((item) => item.id === openPatchId) ?? patches[0];
  const diffText = patchDetail.data?.diff_text ?? "";

  return (
    <aside className="side-panel">
      <div className="side-head">
        <div style={{ minWidth: 0 }}>
          <h2 className="side-head-title">{finding.title}</h2>
          <div className="side-head-meta">
            <SeverityChip severity={finding.severity} />
            <FindingStatusChip status={finding.status} />
            {finding.verified ? (
              <span className="chip chip-success">证据已核验</span>
            ) : (
              <span className="chip chip-warn">证据待确认</span>
            )}
            {finding.category ? <span className="chip chip-muted no-dot">{finding.category}</span> : null}
          </div>
        </div>
        <div className="side-head-actions">
          {onCollapse ? (
            <button className="side-icon-btn" onClick={onCollapse} title="收起详情栏" aria-label="收起详情栏">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M9 6l6 6-6 6" />
              </svg>
            </button>
          ) : null}
          {onClose ? (
            <button className="side-close" onClick={onClose} aria-label="关闭">
              ×
            </button>
          ) : null}
        </div>
      </div>

      <div className="side-body">
        <div className="side-section">
          <div className="action-row">
            <button
              className="btn btn-primary btn-sm"
              disabled={!finding.source_matched || Boolean(generatingSince)}
              title={
                !finding.source_matched
                  ? "请先在下方完成源码定位"
                  : generatingSince
                    ? "补丁仍在生成，可切换页面，完成后会自动更新"
                    : undefined
              }
              onClick={() => {
                setError("");
                setShowGenerate(true);
              }}
            >
              {generatingSince ? (
                <>
                  <span className="spinner dark" /> 补丁生成中…
                </>
              ) : (
                "生成候选补丁"
              )}
            </button>
            {finding.status === "deferred" ? (
              <button className="btn btn-sm" onClick={() => decide.mutate("reopen")}>
                重新打开
              </button>
            ) : (
              <button className="btn btn-sm" onClick={() => decide.mutate("defer")}>
                暂不修复
              </button>
            )}
            <Link className="btn btn-sm btn-ghost" to={`/scans/${finding.scan_id}`}>
              查看审查记录
            </Link>
          </div>
        </div>

        <div className="side-section">
          <div className="side-label">观察事实</div>
          <div className="side-text">{finding.summary || "（模型未补充说明）"}</div>
          {finding.impact ? (
            <>
              <div className="side-label" style={{ marginTop: 14 }}>
                潜在影响
              </div>
              <div className="side-text">{finding.impact}</div>
            </>
          ) : null}
          {finding.conditions?.length ? (
            <>
              <div className="side-label" style={{ marginTop: 14 }}>
                待确认条件
              </div>
              <div className="side-text">
                {finding.conditions.map((item) => `· ${item}`).join("\n")}
              </div>
            </>
          ) : null}
          {finding.remediation ? (
            <>
              <div className="side-label" style={{ marginTop: 14 }}>
                修复建议
              </div>
              <div className="side-text">{finding.remediation}</div>
            </>
          ) : null}
        </div>

        <div className="side-section">
          <div className="row-between" style={{ marginBottom: 8 }}>
            <div className="side-label" style={{ marginBottom: 0 }}>
              证据（{finding.evidence.length}）
            </div>
            <span className="muted-2" style={{ fontSize: 10.5 }}>
              位置：{finding.location || "-"}
            </span>
          </div>
          {finding.evidence.map((item, index) => {
            const location = item.path
              ? `${item.path}${item.line_start ? `:${item.line_start}` : ""}`
              : item.url || "";
            return (
              <div className="evidence-item" key={index}>
                <div className="evidence-head">
                  {item.verified ? (
                    <span className="chip chip-success">已核验</span>
                  ) : (
                    <span className="chip chip-warn">待确认</span>
                  )}
                  <span className="evidence-loc">{location || item.kind}</span>
                  {item.header ? <span className="chip chip-muted no-dot">{item.header}</span> : null}
                </div>
                {item.snippet ? <pre className="evidence-snippet">{item.snippet}</pre> : null}
                {item.note ? <div className="evidence-note">{item.note}</div> : null}
                {item.candidates?.length ? (
                  <div className="muted-2" style={{ fontSize: 11, marginTop: 4 }}>
                    可能位置：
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

        <div className="side-section">
          <div className="side-label">源码定位</div>
          {finding.source_matches.length ? (
            finding.source_matches.map((match) => (
              <div className="evidence-item" key={match.id}>
                <div className="evidence-head">
                  <span className="chip chip-success">{match.method === "auto" ? "自动匹配" : "手动关联"}</span>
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
                    打开源码
                  </Link>
                  <span className="muted-2" style={{ fontSize: 10.5 }}>
                    置信度 {Math.round(match.confidence * 100)}%
                  </span>
                </div>
              </div>
            ))
          ) : finding.source_version_id ? (
            <div className="hint-box">
              已关联源码版本「{linkedSource?.filename ?? shortId(finding.source_version_id)}」。
              <div className="muted-2" style={{ marginTop: 6 }}>
                生成候选补丁时，模型会扫描整份源码定位问题所在文件，再给出修改。
              </div>
              {manySources ? (
                <div className="field" style={{ marginTop: 10 }}>
                  <label className="field-label">选择源码版本</label>
                  <Select
                    value={associateVersion}
                    onChange={setAssociateVersion}
                    placeholder="选择要关联的源码版本"
                    ariaLabel="源码版本"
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
                  {manySources ? "关联所选版本" : "关联最新源码版本"}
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
              这个问题来自网页证据，还没有对应源码。
              {manySources ? (
                <div className="field" style={{ marginTop: 10 }}>
                  <label className="field-label">选择源码版本</label>
                  <Select
                    value={associateVersion}
                    onChange={setAssociateVersion}
                    placeholder="选择要关联的源码版本"
                    ariaLabel="源码版本"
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
                  {manySources ? "关联所选源码" : "自动关联最新源码"}
                </button>
              </div>
              {locateError ? (
                <div className="error-text" style={{ marginTop: 8 }}>
                  {locateError}
                </div>
              ) : null}
              {!sources.data?.length ? (
                <div className="field-hint" style={{ marginTop: 8 }}>
                  还没有可用的源码版本，请先到「源码库」上传 ZIP。
                </div>
              ) : null}
            </div>
          )}
        </div>

        <div className="side-section">
          <div className="row-between" style={{ marginBottom: 10 }}>
            <div className="side-label" style={{ marginBottom: 0 }}>
              补丁更改记录（{patches.length}）
            </div>
            <span className="muted-2" style={{ fontSize: 10.5 }}>
              基线：{patchDetail.data ? shortId(patchDetail.data.source_version_id) : "未关联"}
            </span>
          </div>

          {generatingSince ? (
            <div className="patch-generating">
              <span className="spinner" />
              <span>正在生成候选补丁，切换页面不会中断，完成后会自动刷新。</span>
            </div>
          ) : null}

          {patches.length === 0 ? (
            generatingSince ? null : (
              <div className="hint-box">
                还没有候选补丁。
                {finding.source_matched
                  ? " 点击上方「生成候选补丁」，模型会扫描源码定位相关文件并给出最小改动。"
                  : " 先关联源码版本，之后可以生成可审阅的代码差异。"}
              </div>
            )
          ) : (
            patches.map((patch) => {
              const isOpen = patch.id === openPatchId;
              return (
                <div className={`patch-card ${isOpen ? "active" : ""}`} key={patch.id}>
                  <div
                    className="patch-head"
                    onClick={() => setOpenPatchId(isOpen ? null : patch.id)}
                  >
                    <span className="patch-version">v{patch.version_no}</span>
                    <PatchStatusChip status={patch.status} />
                    <VerificationChip state={patch.verification_state} />
                    <span className="patch-time">{formatDateTime(patch.created_at)}</span>
                  </div>
                  {isOpen ? (
                    <div className="patch-body">
                      <div className="side-text">{patch.summary || "（未填写摘要）"}</div>
                      {patch.reason ? (
                        <div className="hint-box" style={{ marginTop: 8 }}>
                          {patch.reason}
                        </div>
                      ) : null}

                      <div style={{ marginTop: 10 }}>
                        {patch.files_changed.map((file) => (
                          <div className="patch-file" key={file.path}>
                            <span>{file.path}</span>
                            <span className="stat-add">+{file.added ?? 0}</span>
                            <span className="stat-del">-{file.removed ?? 0}</span>
                          </div>
                        ))}
                      </div>

                      <div className="row" style={{ marginTop: 8, flexWrap: "wrap" }}>
                        <span
                          className={`chip ${
                            patch.apply_check === "passed" ? "chip-success" : "chip-danger"
                          }`}
                        >
                          {patch.apply_check === "passed" ? "补丁可应用" : "应用检查未通过"}
                        </span>
                        {patch.accepted_at ? (
                          <span className="muted-2" style={{ fontSize: 10.5 }}>
                            接受于 {formatDateTime(patch.accepted_at)}
                          </span>
                        ) : null}
                      </div>

                      <div className="patch-actions">
                        {patch.status === "draft" ? (
                          <>
                            <button
                              className="btn btn-sm btn-primary"
                              disabled={patchAction.isPending}
                              onClick={() => {
                                if (window.confirm(`接受 v${patch.version_no} 作为该问题的修复方案？`)) {
                                  patchAction.mutate({ id: patch.id, action: "accept" });
                                }
                              }}
                            >
                              接受此版本
                            </button>
                            <button
                              className="btn btn-sm"
                              disabled={patchAction.isPending}
                              onClick={() => patchAction.mutate({ id: patch.id, action: "discard" })}
                            >
                              放弃
                            </button>
                          </>
                        ) : null}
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
                          下载 .patch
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
                          下载修复包
                        </button>
                        <button
                          className="btn btn-sm btn-ghost"
                          onClick={() => {
                            setVerifyForm((current) => ({
                              ...current,
                              test_name: current.test_name || `回归测试：${finding.title}`,
                            }));
                            setShowVerify(true);
                          }}
                        >
                          登记验证
                        </button>
                        <button className="btn btn-sm btn-ghost" onClick={() => setShowDiff((value) => !value)}>
                          {showDiff ? "收起差异" : "查看差异"}
                        </button>
                      </div>

                      <Collapse open={showDiff}>
                        {patchDetail.isLoading ? (
                          <div className="row" style={{ marginTop: 10 }}>
                            <span className="spinner" />
                            <span className="muted">读取差异…</span>
                          </div>
                        ) : (
                          <DiffView text={diffText} maxHeight={360} />
                        )}
                      </Collapse>

                      {patchDetail.data?.verifications?.length ? (
                        <div className="verify-log" style={{ marginTop: 10 }}>
                          <div className="side-label">验证记录</div>
                          {patchDetail.data.verifications.map((record) => (
                            <div className="timeline-item done" key={record.id}>
                              <div className="timeline-msg">
                                {record.test_name} · 原版 {record.base_result} / 修复版{" "}
                                {record.patched_result}
                              </div>
                              <div className="timeline-time">
                                {formatDateTime(record.created_at)} · {record.tester}{" "}
                                {record.environment ? `· ${record.environment}` : ""}
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : null}

                      {patchDetail.data?.apply_check_log ? (
                        <div className="muted-2" style={{ fontSize: 10.5, marginTop: 8 }}>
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
          <div className="side-label">审查来源</div>
          <div className="muted-2" style={{ fontSize: 11.5, lineHeight: 1.8 }}>
            发现时间：{formatDateTime(finding.created_at)}（{relativeTime(finding.created_at)}）
            <br />
            审查编号：<span className="mono">{shortId(finding.scan_id)}</span>
            <br />
            置信度：{Math.round(finding.confidence * 100)}%
          </div>
        </div>
      </div>

      {showGenerate ? (
        <Modal
          title="生成候选补丁"
          onClose={() => setShowGenerate(false)}
          footer={
            <>
              <button className="btn btn-ghost" onClick={() => setShowGenerate(false)}>
                取消
              </button>
              <button
                className="btn btn-primary"
                disabled={generate.isPending}
                onClick={() => {
                  setError("");
                  generate.mutate();
                }}
              >
                {generate.isPending ? <span className="spinner dark" /> : null}
                {generate.isPending ? "生成中…" : "开始生成"}
              </button>
            </>
          }
        >
          <p className="muted" style={{ marginTop: 0 }}>
            模型会先扫描整份源码定位问题所在文件，再给出最小改动。生成后会在独立副本上校验补丁是否可应用，
            并同时产出 .patch 与完整修复包。补丁不会自动修改你的原始文件。
          </p>
          <div className="field">
            <label className="field-label">补充修复要求（可选）</label>
            <textarea
              className="textarea"
              placeholder="例如：保持现有函数签名；不要引入新依赖；同时覆盖 upload 与 download 两条路径。"
              value={patchInstructions}
              onChange={(event) => setPatchInstructions(event.target.value)}
            />
          </div>
          {generate.isPending ? (
            <div className="hint-box">
              <span className="spinner" /> 正在调用模型分析源码，通常需要几十秒；可以切换到其他页面，完成后会自动更新。
            </div>
          ) : null}
          {error ? <div className="error-text">{error}</div> : null}
        </Modal>
      ) : null}

      {showVerify && activePatch ? (
        <Modal
          title={`登记本地验证 · v${activePatch.version_no}`}
          onClose={() => setShowVerify(false)}
          footer={
            <>
              <button className="btn btn-ghost" onClick={() => setShowVerify(false)}>
                取消
              </button>
              <button className="btn btn-primary" disabled={verify.isPending} onClick={() => verify.mutate()}>
                {verify.isPending ? <span className="spinner dark" /> : null}
                保存结果
              </button>
            </>
          }
        >
          <div className="field">
            <label className="field-label">测试项</label>
            <input
              className="input"
              value={verifyForm.test_name}
              onChange={(event) => setVerifyForm({ ...verifyForm, test_name: event.target.value })}
            />
          </div>
          <div className="form-grid">
            <div className="field">
              <label className="field-label">原版结果</label>
              <Select
                value={verifyForm.base_result}
                onChange={(next) => setVerifyForm({ ...verifyForm, base_result: next })}
                ariaLabel="原版结果"
                options={[
                  { value: "fail", label: "问题可复现" },
                  { value: "pass", label: "问题未复现" },
                  { value: "unknown", label: "未记录" },
                ]}
              />
            </div>
            <div className="field">
              <label className="field-label">修复版结果</label>
              <Select
                value={verifyForm.patched_result}
                onChange={(next) => setVerifyForm({ ...verifyForm, patched_result: next })}
                ariaLabel="修复版结果"
                options={[
                  { value: "pass", label: "通过" },
                  { value: "fail", label: "仍失败" },
                  { value: "unknown", label: "未记录" },
                ]}
              />
            </div>
          </div>
          <div className="field">
            <label className="field-label">环境标识</label>
            <input
              className="input"
              value={verifyForm.environment}
              onChange={(event) => setVerifyForm({ ...verifyForm, environment: event.target.value })}
            />
          </div>
          <div className="field">
            <label className="field-label">日志或说明（可选）</label>
            <textarea
              className="textarea"
              value={verifyForm.log_excerpt}
              onChange={(event) => setVerifyForm({ ...verifyForm, log_excerpt: event.target.value })}
            />
          </div>
          {error ? <div className="error-text">{error}</div> : null}
        </Modal>
      ) : null}
    </aside>
  );
}

export type { FindingDetail };
