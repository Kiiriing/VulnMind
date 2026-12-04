import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api/client";
import type { Scan } from "../api/types";
import { NewScanDialog } from "../components/NewScanDialog";
import { EmptyState, PageHeader } from "../components/PageHeader";
import { Modal, ScanStatusChip } from "../components/ui";
import { useToast } from "../lib/context";
import { SCAN_STATUS_LABEL, formatDateTime, shortId, truncate } from "../lib/format";

export default function ScansPage() {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Scan | null>(null);
  const navigate = useNavigate();
  const toast = useToast();
  const queryClient = useQueryClient();

  const overview = useQuery({ queryKey: ["overview"], queryFn: api.overview });
  const scans = useQuery({
    queryKey: ["scans", "all"],
    queryFn: () => api.scans.list({ limit: 100 }),
    refetchInterval: (query) => {
      const data = query.state.data;
      return data?.some((item) => item.status === "running" || item.status === "queued") ? 3000 : false;
    },
  });

  const action = useMutation({
    mutationFn: async (input: { id: string; kind: "cancel" | "retry" }) =>
      input.kind === "cancel" ? api.scans.cancel(input.id) : api.scans.retry(input.id),
    onSuccess: () => {
      toast.push("任务状态已更新", "success");
      queryClient.invalidateQueries({ queryKey: ["scans"] });
    },
    onError: (err: Error) => toast.push(err.message, "error"),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.scans.remove(id),
    onSuccess: () => {
      toast.push("审查任务已删除", "success");
      setDeleteTarget(null);
      queryClient.invalidateQueries({ queryKey: ["scans"] });
      queryClient.invalidateQueries({ queryKey: ["overview"] });
      queryClient.invalidateQueries({ queryKey: ["findings"] });
      queryClient.invalidateQueries({ queryKey: ["patches"] });
    },
    onError: (err: Error) => toast.push(err.message, "error"),
  });

  const data = overview.data;

  return (
    <div className="page page-fill">
      <PageHeader
        title="审查任务"
        subtitle="每次审查绑定一个网页快照或源码快照；刷新页面不会丢失进度。"
        actions={
          <button className="btn btn-primary" onClick={() => setDialogOpen(true)}>
            + 新建审查
          </button>
        }
      />

      <div className="stat-grid">
        <div className="stat">
          <div className="stat-value">{data?.scans ?? "-"}</div>
          <div className="stat-label">审查任务</div>
        </div>
        <div className="stat">
          <div className="stat-value">{data?.findings_open ?? "-"}</div>
          <div className="stat-label">待处理问题</div>
        </div>
        <div className="stat">
          <div className="stat-value">{data?.critical_high ?? "-"}</div>
          <div className="stat-label">严重 / 高危</div>
        </div>
        <div className="stat">
          <div className="stat-value">{data?.patches_pending ?? "-"}</div>
          <div className="stat-label">待审阅补丁</div>
        </div>
        <div className="stat">
          <div className="stat-value">{data?.sources ?? "-"}</div>
          <div className="stat-label">源码版本</div>
        </div>
      </div>

      <div className="card fill-card" style={{ padding: 0 }}>
        <table className="data-table">
          <thead>
            <tr>
              <th style={{ paddingLeft: 18 }}>任务 / 目标</th>
              <th>模式</th>
              <th>状态</th>
              <th style={{ width: 140 }}>进度</th>
              <th>问题</th>
              <th>模型</th>
              <th>创建时间</th>
              <th style={{ textAlign: "right", paddingRight: 18 }}>操作</th>
            </tr>
          </thead>
          <tbody>
            {(scans.data ?? []).map((scan) => (
              <tr
                key={scan.id}
                className="row-clickable"
                onClick={() => navigate(`/scans/${scan.id}`)}
              >
                <td style={{ paddingLeft: 18 }}>
                  <Link to={`/scans/${scan.id}`} className="strong cell-clip" style={{ maxWidth: 360 }}>
                    {scan.mode === "web" ? scan.target_url : `源码版本 ${shortId(scan.source_version_id ?? "")}`}
                  </Link>
                  <div className="muted-2 mono wrap" style={{ fontSize: 10.5 }}>
                    {shortId(scan.id)} · {truncate(scan.objective || "默认检查", 60)}
                  </div>
                </td>
                <td>{scan.mode === "web" ? "网址" : "源码"}</td>
                <td>
                  <ScanStatusChip status={scan.status} />
                  {scan.stage && scan.stage !== SCAN_STATUS_LABEL[scan.status] ? (
                    <div className="muted-2" style={{ fontSize: 10.5, marginTop: 3 }}>
                      {scan.stage}
                    </div>
                  ) : null}
                </td>
                <td>
                  <div className="progress">
                    <span style={{ width: `${Math.max(2, scan.progress)}%` }} />
                  </div>
                  <div className="muted-2" style={{ fontSize: 10.5, marginTop: 4 }}>
                    {scan.progress}% · {scan.steps_used} 次工具
                  </div>
                </td>
                <td>{scan.finding_count}</td>
                <td className="muted">{scan.model || "未使用模型"}</td>
                <td className="muted">{formatDateTime(scan.created_at)}</td>
                <td
                  style={{ textAlign: "right", paddingRight: 18, whiteSpace: "nowrap" }}
                  onClick={(event) => event.stopPropagation()}
                >
                  {scan.status === "running" || scan.status === "queued" ? (
                    <button
                      className="btn btn-sm btn-danger"
                      onClick={() => action.mutate({ id: scan.id, kind: "cancel" })}
                    >
                      取消
                    </button>
                  ) : (
                    <button
                      className="btn btn-sm btn-ghost"
                      onClick={() => action.mutate({ id: scan.id, kind: "retry" })}
                    >
                      重跑
                    </button>
                  )}
                  <button
                    className="btn btn-sm btn-danger"
                    style={{ marginLeft: 6 }}
                    disabled={scan.status === "running" || scan.status === "queued"}
                    title={
                      scan.status === "running" || scan.status === "queued"
                        ? "运行中的任务请先取消再删除"
                        : "删除任务"
                    }
                    onClick={() => setDeleteTarget(scan)}
                  >
                    删除
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!scans.isLoading && !(scans.data ?? []).length ? (
          <EmptyState title="还没有审查任务" hint="从一个网址或源码 ZIP 开始，Agent 会在沙箱中完成检查。" />
        ) : null}
      </div>

      {deleteTarget ? (
        <Modal
          title="删除审查任务"
          onClose={() => {
            if (!remove.isPending) setDeleteTarget(null);
          }}
          footer={
            <>
              <button
                className="btn btn-ghost"
                disabled={remove.isPending}
                onClick={() => setDeleteTarget(null)}
              >
                取消
              </button>
              <button
                className="btn btn-danger"
                disabled={remove.isPending}
                onClick={() => remove.mutate(deleteTarget.id)}
              >
                {remove.isPending ? <span className="spinner" /> : null}
                确认删除
              </button>
            </>
          }
        >
          <p style={{ marginTop: 0 }}>
            确定删除任务 {shortId(deleteTarget.id)}（
            {deleteTarget.mode === "web"
              ? deleteTarget.target_url
              : `源码版本 ${shortId(deleteTarget.source_version_id ?? "")}`}
            ）吗？
          </p>
          {deleteTarget.finding_count > 0 ? (
            <div className="hint-box">
              该任务产生的 {deleteTarget.finding_count} 个问题，以及相关问题下的补丁、验证记录都会一并删除，操作不可撤销。
            </div>
          ) : (
            <div className="hint-box">任务的执行步骤与事件记录会被一并删除，操作不可撤销。</div>
          )}
        </Modal>
      ) : null}

      <NewScanDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        onCreated={() => {
          queryClient.invalidateQueries({ queryKey: ["scans"] });
          queryClient.invalidateQueries({ queryKey: ["overview"] });
        }}
      />
    </div>
  );
}
