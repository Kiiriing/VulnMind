import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import type { Scan } from "../api/types";
import { Modal, Select } from "./ui";
import { useToast } from "../lib/context";
import { formatBytes, formatDateTime } from "../lib/format";

interface NewScanDialogProps {
  open: boolean;
  onClose: () => void;
  onCreated?: (scan: Scan) => void;
}

export function NewScanDialog({ open, onClose, onCreated }: NewScanDialogProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<"web" | "source">("web");
  const [targetUrl, setTargetUrl] = useState("");
  const [objective, setObjective] = useState("");
  const [projectName, setProjectName] = useState("");
  const [sourceId, setSourceId] = useState("");
  const [authorization, setAuthorization] = useState(false);
  const [exploitation, setExploitation] = useState(true);
  const [maxSteps, setMaxSteps] = useState(12);
  const [error, setError] = useState("");

  const sources = useQuery({
    queryKey: ["sources"],
    queryFn: () => api.sources.list(),
    enabled: open,
  });

  const options = useMemo(() => sources.data ?? [], [sources.data]);
  // 同一次创建流程复用同一个幂等键：响应丢失后重试不会重复入队，成功后才重置。
  const requestKey = useRef("");

  const createScan = useMutation({
    mutationFn: async () => {
      const payload: Record<string, unknown> = {
        mode,
        objective,
        authorization_confirmed: authorization,
        project_name: projectName,
        options: { enable_exploitation: exploitation, max_steps: maxSteps },
      };
      if (mode === "web") payload.target_url = targetUrl;
      else payload.source_version_id = sourceId;
      if (!requestKey.current) {
        requestKey.current =
          typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : String(Date.now()) + Math.random();
      }
      return api.scans.create(payload, requestKey.current);
    },
    onSuccess: (scan) => {
      requestKey.current = "";
      toast.push("审查任务已创建，正在沙箱中执行", "success");
      queryClient.invalidateQueries({ queryKey: ["scans"] });
      queryClient.invalidateQueries({ queryKey: ["overview"] });
      onCreated?.(scan);
      reset();
      onClose();
    },
    onError: (err: Error) => setError(err.message),
  });

  function reset() {
    setError("");
    setTargetUrl("");
    setObjective("");
    setAuthorization(false);
  }

  if (!open) return null;

  const canSubmit =
    authorization &&
    !createScan.isPending &&
    (mode === "web" ? targetUrl.trim().length > 3 : Boolean(sourceId));

  return (
    <Modal
      title="新建审查"
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            取消
          </button>
          <button
            className="btn btn-primary"
            disabled={!canSubmit}
            onClick={() => {
              setError("");
              createScan.mutate();
            }}
          >
            {createScan.isPending ? <span className="spinner dark" /> : null}
            {createScan.isPending ? "提交中…" : "开始审查"}
          </button>
        </>
      }
    >
      <div className="pill-toggle" style={{ marginBottom: 18 }}>
        <button className={mode === "web" ? "active" : ""} onClick={() => setMode("web")}>
          网址检查
        </button>
        <button className={mode === "source" ? "active" : ""} onClick={() => setMode("source")}>
          源码审查
        </button>
      </div>

      {mode === "web" ? (
        <>
          <div className="field">
            <label className="field-label">目标网址</label>
            <input
              className="input"
              placeholder="https://example.com/login"
              value={targetUrl}
              onChange={(event) => setTargetUrl(event.target.value)}
              autoFocus
            />
            <span className="field-hint">
              只接受 http / https 公网地址；每次跳转都会重新校验目标，内网地址默认拒绝。
            </span>
          </div>
          <div className="field">
            <label className="field-label">任务目标（用简单语言描述）</label>
            <textarea
              className="textarea"
              placeholder="例如：检查这个站点是否存在可被利用的注入、敏感文件暴露和 Cookie 配置问题，重点看登录与上传接口。"
              value={objective}
              onChange={(event) => setObjective(event.target.value)}
            />
          </div>
          <div className="form-grid">
            <div className="field">
              <label className="field-label">项目名称（可选）</label>
              <input
                className="input"
                placeholder="自动使用域名"
                value={projectName}
                onChange={(event) => setProjectName(event.target.value)}
              />
            </div>
            <div className="field">
              <label className="field-label">最大工具步骤</label>
              <input
                className="input"
                type="number"
                min={3}
                max={30}
                value={maxSteps}
                onChange={(event) => setMaxSteps(Number(event.target.value) || 12)}
              />
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="field">
            <label className="field-label">选择源码版本</label>
            <Select
              value={sourceId}
              onChange={setSourceId}
              placeholder="请选择一个已上传的 ZIP"
              ariaLabel="选择源码版本"
              options={options.map((item) => ({
                value: item.id,
                label: `${item.filename} · ${item.file_count} 文件 · ${formatDateTime(item.created_at)}`,
              }))}
            />
            <span className="field-hint">
              还没有源码？<Link to="/sources" onClick={onClose} style={{ color: "var(--blue)" }}>去源码库上传</Link>
            </span>
          </div>
          <div className="field">
            <label className="field-label">审查重点</label>
            <textarea
              className="textarea"
              placeholder="例如：重点检查命令执行、SQL 拼接、上传路径穿越与硬编码密钥。"
              value={objective}
              onChange={(event) => setObjective(event.target.value)}
            />
          </div>
          <div className="field">
            <label className="field-label">最大工具步骤</label>
            <input
              className="input"
              type="number"
              min={3}
              max={30}
              value={maxSteps}
              onChange={(event) => setMaxSteps(Number(event.target.value) || 12)}
            />
          </div>
        </>
      )}

      <div className="stack" style={{ marginTop: 6 }}>
        <label className="checkbox-row" style={{ cursor: "pointer" }}>
          <input
            type="checkbox"
            checked={exploitation}
            onChange={(event) => setExploitation(event.target.checked)}
          />
          <span>
            允许在隔离沙箱中运行渗透工具（nmap、nuclei、sqlmap、Metasploit 辅助扫描等）。
            关闭后只做被动检查与源码静态分析。
          </span>
        </label>
        <label className="checkbox-row" style={{ cursor: "pointer" }}>
          <input
            type="checkbox"
            checked={authorization}
            onChange={(event) => setAuthorization(event.target.checked)}
          />
          <span>
            我确认对该目标拥有合法测试授权，并理解扫描流量会来自本机或沙箱网络。
            未授权测试可能违法。
          </span>
        </label>
      </div>

      {error ? <div className="error-text">{error}</div> : null}

      {mode === "source" && options.length ? (
        <div className="hint-box" style={{ marginTop: 12 }}>
          源码审查不会执行上传项目中的任何脚本；索引与静态分析均在只读副本上完成。
          {options[0] ? ` 最新版本：${options[0].filename}（${formatBytes(options[0].size_bytes)}）` : ""}
        </div>
      ) : null}
    </Modal>
  );
}
