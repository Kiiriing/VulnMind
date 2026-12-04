import { useEffect, useMemo, useState } from "react";
import type { ChangeEvent, ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  FileCodeIcon,
  FileZipIcon,
  Folder01Icon,
  Folder02Icon,
} from "@hugeicons/core-free-icons";
import { api, downloadWithAuth } from "../api/client";
import type { SourceFile } from "../api/types";
import { CodeView } from "../components/CodeView";
import { Collapse } from "../components/Collapse";
import { EmptyState, PageHeader } from "../components/PageHeader";
import { Modal, Select } from "../components/ui";
import { useToast } from "../lib/context";
import { formatBytes, formatDateTime, shortId } from "../lib/format";

const MAX_UPLOAD_MB = 100;
const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;

type TreeNode =
  | { kind: "folder"; name: string; path: string; children: TreeNode[] }
  | { kind: "file"; name: string; path: string; size: number; language: string };

type TreeFolder = Extract<TreeNode, { kind: "folder" }>;

function sortNodes(nodes: TreeNode[]): TreeNode[] {
  nodes.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
    return a.name.localeCompare(b.name, "zh-Hans-CN");
  });
  for (const node of nodes) {
    if (node.kind === "folder") sortNodes(node.children);
  }
  return nodes;
}

function buildTree(files: SourceFile[]): TreeNode[] {
  const root: TreeFolder = { kind: "folder", name: "", path: "", children: [] };
  for (const file of files) {
    const parts = file.path.split("/").filter(Boolean);
    let current = root;
    for (let index = 0; index < parts.length - 1; index += 1) {
      const name = parts[index];
      const path = parts.slice(0, index + 1).join("/");
      let next = current.children.find(
        (item): item is TreeFolder => item.kind === "folder" && item.name === name,
      );
      if (!next) {
        next = { kind: "folder", name, path, children: [] };
        current.children.push(next);
      }
      current = next;
    }
    current.children.push({
      kind: "file",
      name: parts[parts.length - 1] ?? file.path,
      path: file.path,
      size: file.size,
      language: file.language,
    });
  }
  return sortNodes(root.children);
}


export default function SourcesPage() {
  const [params, setParams] = useSearchParams();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState("");
  const [uploading, setUploading] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState(false);

  const sources = useQuery({ queryKey: ["sources"], queryFn: () => api.sources.list() });
  const activeId = params.get("source") || sources.data?.[0]?.id || "";
  const activePath = params.get("path") || "";
  const line = Number(params.get("line") || 0);

  const detail = useQuery({
    queryKey: ["source", activeId],
    queryFn: () => api.sources.detail(activeId),
    enabled: Boolean(activeId),
  });

  const file = useQuery({
    queryKey: ["source-file", activeId, activePath, line],
    queryFn: () => {
      const start = line > 0 ? Math.max(1, line - 20) : 1;
      return api.sources.file(activeId, activePath, start, start + 59);
    },
    enabled: Boolean(activeId && activePath),
  });

  const upload = useMutation({
    mutationFn: (uploadFile: File) => api.sources.upload(uploadFile),
    onSuccess: (data) => {
      toast.push(`已上传 ${data.filename}，索引 ${data.file_count} 个文件`, "success");
      queryClient.invalidateQueries({ queryKey: ["sources"] });
      queryClient.invalidateQueries({ queryKey: ["overview"] });
      setParams({ source: data.id });
    },
    onError: (err: Error) => toast.push(err.message, "error"),
    onSettled: () => setUploading(false),
  });

  const pickZip = (event: ChangeEvent<HTMLInputElement>) => {
    const picked = event.target.files?.[0];
    if (picked) {
      if (picked.size > MAX_UPLOAD_BYTES) {
        toast.push(`压缩包不能超过 ${MAX_UPLOAD_MB} MB`, "error");
      } else {
        setUploading(true);
        upload.mutate(picked);
      }
    }
    event.target.value = "";
  };

  const remove = useMutation({
    mutationFn: (id: string) => api.sources.remove(id),
    onSuccess: (_data, id) => {
      setConfirmDelete(false);
      toast.push("已删除该源码压缩包", "success");
      queryClient.removeQueries({ queryKey: ["source", id] });
      queryClient.removeQueries({ queryKey: ["source-file", id] });
      queryClient.invalidateQueries({ queryKey: ["sources"] });
      queryClient.invalidateQueries({ queryKey: ["overview"] });
      setParams({});
    },
    onError: (err: Error) => toast.push(err.message, "error"),
  });

  const files = useMemo(() => {
    const list = detail.data?.files ?? [];
    if (!filter.trim()) return list;
    const needle = filter.trim().toLowerCase();
    return list.filter((item) => item.path.toLowerCase().includes(needle));
  }, [detail.data, filter]);

  const tree = useMemo(() => buildTree(files), [files]);

  useEffect(() => {
    setExpanded(new Set());
  }, [detail.data?.id]);

  const toggleFolder = (path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const languages = detail.data?.languages ?? {};
  const filterActive = Boolean(filter.trim());

  const renderTree = (nodes: TreeNode[], depth: number): ReactNode =>
    nodes.map((node) => {
      if (node.kind === "folder") {
        const open = filterActive || expanded.has(node.path);
        return (
          <div key={`d:${node.path}`}>
            <div
              className="source-tree__row source-tree__row--folder"
              style={{ paddingLeft: 12 + depth * 14 }}
              title={node.path}
              onClick={() => toggleFolder(node.path)}
            >
              <span className="source-tree__chevron">
                <HugeiconsIcon
                  icon={open ? ArrowDown01Icon : ArrowRight01Icon}
                  size={12}
                  strokeWidth={2}
                />
              </span>
              <span className="source-tree__icon">
                <HugeiconsIcon
                  icon={open ? Folder01Icon : Folder02Icon}
                  size={14}
                  strokeWidth={1.6}
                />
              </span>
              <span className="source-tree__name">{node.name}</span>
            </div>
            <Collapse open={open} className={filterActive ? "no-animate" : ""}>
              {renderTree(node.children, depth + 1)}
            </Collapse>
          </div>
        );
      }
      const selected = node.path === activePath;
      return (
        <div
          key={`f:${node.path}`}
          className={`source-tree__row${selected ? " is-active" : ""}`}
          style={{ paddingLeft: 12 + depth * 14 + 18 }}
          title={node.path}
          onClick={() => setParams({ source: activeId, path: node.path })}
        >
          <span className="source-tree__icon source-tree__icon--file">
            <HugeiconsIcon icon={FileCodeIcon} size={14} strokeWidth={1.6} />
          </span>
          <span className="source-tree__name">{node.name}</span>
          <span className="source-tree__meta">{formatBytes(node.size)}</span>
        </div>
      );
    });

  return (
    <div className="page" style={{ display: "flex", flexDirection: "column" }}>
      <PageHeader
        title="源码库"
        subtitle="上传 ZIP（单个不超过 100 MB）后会建立文件索引；审查与补丁都基于只读副本，不执行上传项目中的脚本。"
        actions={
          <label className="btn btn-primary" style={{ cursor: uploading ? "wait" : "pointer" }}>
            {uploading ? <span className="spinner dark" /> : null}
            {uploading ? "上传中…" : "上传源码 ZIP"}
            <input
              type="file"
              accept=".zip"
              style={{ display: "none" }}
              disabled={uploading}
              onChange={pickZip}
            />
          </label>
        }
      />

      {!sources.data?.length ? (
        <div className="card">
          <label
            className="source-dropzone"
            style={{ cursor: uploading ? "wait" : "pointer" }}
          >
            <input
              type="file"
              accept=".zip"
              style={{ display: "none" }}
              disabled={uploading}
              onChange={pickZip}
            />
            <span className="source-dropzone__icon">
              {uploading ? (
                <span className="spinner" />
              ) : (
                <HugeiconsIcon icon={FileZipIcon} size={42} strokeWidth={1.4} />
              )}
            </span>
            <strong>{uploading ? "正在上传源码…" : "还没有上传源码"}</strong>
            <span className="source-dropzone__hint">
              {uploading
                ? "正在解析 ZIP 并建立文件索引，请稍候。"
                : "上传一个 ZIP 后，可以把网页问题关联到具体模板或处理函数，并生成可下载的补丁。单个 ZIP 不超过 100 MB。"}
            </span>
            {!uploading ? <span className="source-dropzone__action">点击选择源码 ZIP</span> : null}
          </label>
        </div>
      ) : (
        <div className="sources-layout">
          <div
            className="card sources-tree-card"
            style={{
              padding: 0,
              display: "flex",
              flexDirection: "column",
              minHeight: 0,
            }}
          >
            <div style={{ padding: "12px 14px", borderBottom: "1px solid var(--border-soft)" }}>
              <Select
                value={activeId}
                onChange={(next) => setParams({ source: next })}
                ariaLabel="选择源码版本"
                options={(sources.data ?? []).map((item) => ({
                  value: item.id,
                  label: item.filename,
                }))}
              />
              <input
                className="input"
                style={{ marginTop: 8 }}
                placeholder="过滤文件路径"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              />
            </div>
            <div className="source-tree" style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
              {tree.length ? renderTree(tree, 0) : <div className="table-empty">没有匹配的文件</div>}
            </div>
          </div>

          <div
            className="sources-detail"
            style={{
              display: "flex",
              flexDirection: "column",
              minHeight: 0,
            }}
          >
            <div
              className="sources-detail-main"
              style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflowY: "auto" }}
            >
            {detail.data ? (
              <div className="card" style={{ marginBottom: 14, flexShrink: 0 }}>
                <div className="row-between" style={{ flexWrap: "wrap" }}>
                  <div>
                    <div className="card-title">{detail.data.filename}</div>
                    <div className="muted-2" style={{ fontSize: 11, marginTop: 4 }}>
                      SHA-256 <span className="mono">{detail.data.sha256.slice(0, 24)}…</span> ·{" "}
                      {formatBytes(detail.data.size_bytes)} · {detail.data.file_count} 个可读文件 ·{" "}
                      {formatDateTime(detail.data.created_at)}
                    </div>
                  </div>
                  <div className="row" style={{ gap: 5, flexWrap: "wrap" }}>
                    {Object.entries(languages)
                      .sort((a, b) => b[1] - a[1])
                      .slice(0, 5)
                      .map(([name, count]) => (
                        <span className="chip chip-muted no-dot" key={name}>
                          {name} {count}
                        </span>
                      ))}
                    {detail.data.skipped.length ? (
                      <span className="chip chip-warn no-dot">
                        跳过 {detail.data.skipped.length} 项
                      </span>
                    ) : null}
                    <button
                      className="btn btn-sm"
                      onClick={async () => {
                        try {
                          await downloadWithAuth(`/api/sources/${detail.data!.id}/download`, detail.data!.filename);
                        } catch (err) {
                          toast.push((err as Error).message, "error");
                        }
                      }}
                    >
                      下载原包
                    </button>
                    <button
                      className="btn btn-sm btn-danger"
                      disabled={remove.isPending}
                      onClick={() => setConfirmDelete(true)}
                    >
                      删除压缩包
                    </button>
                  </div>
                </div>
              </div>
            ) : null}

            {activePath ? (
              <div
                className="card sources-code-card"
                style={{
                  padding: 0,
                  flex: "1 1 0",
                  display: "flex",
                  flexDirection: "column",
                }}
              >
                <div className="row-between" style={{ padding: "12px 16px", borderBottom: "1px solid var(--border-soft)" }}>
                  <div className="mono" style={{ fontSize: 12 }}>
                    {activePath}
                  </div>
                  <div className="muted-2" style={{ fontSize: 10.5 }}>
                    {file.data ? `${file.data.line_count} 行` : "载入中"} · {file.data?.language ?? ""}
                  </div>
                </div>
                <div style={{ padding: 12, flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
                  {file.isLoading ? (
                    <div className="row">
                      <span className="spinner" /> <span className="muted">读取文件…</span>
                    </div>
                  ) : file.isError ? (
                    <div className="hint-box">无法读取文件：{(file.error as Error)?.message}</div>
                  ) : (
                    <>
                      <div style={{ flex: 1, minHeight: 0 }}>
                        <CodeView
                          value={file.data?.content ?? ""}
                          height="100%"
                          highlightLine={line ? Math.max(1, line - (file.data?.line_start ?? 1) + 1) : null}
                        />
                      </div>
                      <div className="muted-2" style={{ fontSize: 10.5, marginTop: 8 }}>
                        显示第 {file.data?.line_start ?? 1}–{file.data?.line_end ?? 0} 行，共{" "}
                        {file.data?.line_count ?? 0} 行
                        {file.data?.truncated ? "（仅显示部分，可从问题证据跳转到目标行）" : ""} · 只读
                      </div>
                    </>
                  )}
                </div>
              </div>
            ) : (
              <div
                className="card"
                style={{
                  flex: 1,
                  minHeight: 0,
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "center",
                  marginTop: 0,
                }}
              >
                <EmptyState title="选择左侧文件查看内容" hint="从问题证据里的源码链接可以直接跳转到对应行。" />
              </div>
            )}

            </div>

            <div style={{ paddingTop: 14 }}>
              {detail.data?.skipped?.length ? (
                <div className="card">
                  <div className="card-head">
                    <h3 className="card-title">未参与索引的文件</h3>
                  </div>
                  <div className="muted" style={{ fontSize: 11.5, lineHeight: 1.8, maxHeight: 63, overflowY: "auto" }}>
                    {detail.data.skipped.map((item, index) => (
                      <div key={index} className="mono">
                        {item.path} — {item.reason}
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="muted-2" style={{ fontSize: 10.5, marginTop: 10 }}>
                版本 {shortId(activeId)} · 原包保存于服务端持久卷，审查与补丁都不修改原文件。
              </div>
            </div>
          </div>
        </div>
      )}

      {confirmDelete && detail.data ? (
        <Modal
          title="删除源码压缩包"
          onClose={() => !remove.isPending && setConfirmDelete(false)}
          footer={(close) => (
            <>
              <button className="btn" disabled={remove.isPending} onClick={close}>
                取消
              </button>
              <button
                className="btn btn-danger"
                disabled={remove.isPending}
                onClick={() => remove.mutate(detail.data!.id)}
              >
                {remove.isPending ? "删除中…" : "确认删除"}
              </button>
            </>
          )}
        >
          <p style={{ margin: 0, lineHeight: 1.7 }}>
            确定要删除 <strong className="mono">{detail.data.filename}</strong> 吗？
          </p>
          <p className="muted-2" style={{ margin: "10px 0 0", fontSize: 11.5, lineHeight: 1.7 }}>
            删除后会同时移除服务端保存的原始压缩包与该版本的解压副本，已发现的问题记录会保留。此操作无法撤销。
          </p>
        </Modal>
      ) : null}
    </div>
  );
}
