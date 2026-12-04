import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api, downloadWithAuth } from "../api/client";
import { DiffView } from "../components/DiffView";
import { EmptyState, PageHeader } from "../components/PageHeader";
import { Modal, PatchStatusChip, Select, VerificationChip } from "../components/ui";
import { useToast } from "../lib/context";
import { formatDateTime, shortId } from "../lib/format";
import type { PatchBrief } from "../api/types";

export default function PatchesPage() {
  const [status, setStatus] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<PatchBrief | null>(null);
  const toast = useToast();
  const queryClient = useQueryClient();

  const patches = useQuery({
    queryKey: ["patches", status],
    queryFn: () => api.patches.list(status || undefined),
  });

  const detail = useQuery({
    queryKey: ["patch", openId],
    queryFn: () => api.patches.get(openId as string),
    enabled: Boolean(openId),
  });

  const action = useMutation({
    mutationFn: (input: { id: string; kind: "accept" | "discard" }) =>
      input.kind === "accept" ? api.patches.accept(input.id) : api.patches.discard(input.id),
    onSuccess: (_, input) => {
      toast.push("补丁状态已更新", "success");
      if (input.kind === "accept") {
        setOpenId(null);
      }
      queryClient.invalidateQueries({ queryKey: ["patches"] });
      queryClient.invalidateQueries({ queryKey: ["patch"] });
      queryClient.invalidateQueries({ queryKey: ["findings"] });
    },
    onError: (err: Error) => toast.push(err.message, "error"),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.patches.remove(id),
    onSuccess: (_, id) => {
      toast.push("补丁已删除", "success");
      setDeleteTarget(null);
      setOpenId((current) => (current === id ? null : current));
      queryClient.invalidateQueries({ queryKey: ["patches"] });
      queryClient.invalidateQueries({ queryKey: ["patch"] });
      queryClient.invalidateQueries({ queryKey: ["findings"] });
      queryClient.invalidateQueries({ queryKey: ["overview"] });
    },
    onError: (err: Error) => toast.push(err.message, "error"),
  });

  return (
    <div className="page page-fill">
      <PageHeader
        title="补丁管理"
        subtitle="只展示当前账号项目下的候选补丁；每个版本保留独立差异、校验结果与下载文件。"
        actions={
          <Select
            value={status}
            onChange={setStatus}
            width={160}
            ariaLabel="补丁状态筛选"
            options={[
              { value: "", label: "全部状态" },
              { value: "draft", label: "待审阅" },
              { value: "accepted", label: "已接受" },
              { value: "discarded", label: "已放弃" },
              { value: "superseded", label: "已被替代" },
            ]}
          />
        }
      />

      <div className="card fill-card" style={{ padding: 0 }}>
        <table className="data-table">
          <thead>
            <tr>
              <th style={{ paddingLeft: 18 }}>问题 / 版本</th>
              <th>状态</th>
              <th>校验</th>
              <th>本地验证</th>
              <th>变更文件</th>
              <th>创建时间</th>
              <th style={{ textAlign: "right", paddingRight: 18 }}>操作</th>
            </tr>
          </thead>
          <tbody>
            {(patches.data ?? []).map((patch) => (
              <tr key={patch.id} className="row-clickable" onClick={() => setOpenId(patch.id)}>
                <td style={{ paddingLeft: 18 }}>
                  <Link
                    className="strong"
                    to={`/workspace?finding=${patch.finding_id}`}
                    onClick={(event) => event.stopPropagation()}
                  >
                    {patch.finding_title || `问题 ${shortId(patch.finding_id)}`}
                  </Link>
                  <div className="muted-2" style={{ fontSize: 10.5 }}>
                    v{patch.version_no} · {shortId(patch.id)}
                  </div>
                </td>
                <td>
                  <PatchStatusChip status={patch.status} />
                </td>
                <td>
                  <span className={`chip ${patch.apply_check === "passed" ? "chip-success" : "chip-danger"}`}>
                    {patch.apply_check === "passed" ? "可应用" : "未通过"}
                  </span>
                </td>
                <td>
                  <VerificationChip state={patch.verification_state} />
                  {patch.verification_count ? (
                    <div className="muted-2" style={{ fontSize: 10.5, marginTop: 3 }}>
                      {patch.verification_count} 条记录
                    </div>
                  ) : null}
                </td>
                <td className="mono wrap" style={{ fontSize: 11 }}>
                  {patch.files_changed.map((file) => file.path).join(", ") || "-"}
                </td>
                <td className="muted">{formatDateTime(patch.created_at)}</td>
                <td
                  style={{ textAlign: "right", paddingRight: 18, whiteSpace: "nowrap" }}
                  onClick={(event) => event.stopPropagation()}
                >
                  <button
                    className="btn btn-sm btn-ghost"
                    onClick={async () => {
                      try {
                        await downloadWithAuth(api.patches.downloadUrl(patch.id, "patch"), `patch-${shortId(patch.id)}.patch`);
                      } catch (err) {
                        toast.push((err as Error).message, "error");
                      }
                    }}
                  >
                    下载
                  </button>
                  <button
                    className="btn btn-sm btn-danger"
                    style={{ marginLeft: 6 }}
                    onClick={() => setDeleteTarget(patch)}
                  >
                    删除
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!patches.isLoading && !(patches.data ?? []).length ? (
          <EmptyState title="还没有候选补丁" hint="在工作台选中一个问题并关联源码后即可生成。" />
        ) : null}
      </div>

      {openId ? (
        <Modal
          title={`补丁详情 · ${detail.data?.finding_title || shortId(openId)}`}
          wide
          onClose={() => setOpenId(null)}
          footer={
            detail.data ? (
              <>
                <button
                  className="btn"
                  onClick={async () => {
                    try {
                      await downloadWithAuth(api.patches.downloadUrl(detail.data.id, "package"), `patch-v${detail.data.version_no}-fixed.zip`);
                    } catch (err) {
                      toast.push((err as Error).message, "error");
                    }
                  }}
                >
                  下载修复包
                </button>
                {detail.data.status === "draft" ? (
                  <>
                    <button
                      className="btn btn-danger"
                      onClick={() => action.mutate({ id: detail.data!.id, kind: "discard" })}
                    >
                      放弃
                    </button>
                    <button
                      className="btn btn-primary"
                      onClick={() => action.mutate({ id: detail.data!.id, kind: "accept" })}
                    >
                      接受此版本
                    </button>
                  </>
                ) : null}
              </>
            ) : null
          }
        >
          {detail.isLoading ? (
            <div className="row">
              <span className="spinner" /> <span className="muted">读取补丁…</span>
            </div>
          ) : detail.isError ? (
            <div className="hint-box">{(detail.error as Error)?.message}</div>
          ) : detail.data ? (
            <>
              <div className="row" style={{ flexWrap: "wrap", marginBottom: 10 }}>
                <PatchStatusChip status={detail.data.status} />
                <VerificationChip state={detail.data.verification_state} />
                <span className="chip chip-muted no-dot">v{detail.data.version_no}</span>
                <span className="muted-2" style={{ fontSize: 11 }}>
                  {formatDateTime(detail.data.created_at)} · 模型 {detail.data.model || "-"}
                </span>
              </div>
              <div className="side-text" style={{ marginBottom: 10 }}>{detail.data.summary}</div>
              {detail.data.reason ? <div className="hint-box" style={{ marginBottom: 10 }}>{detail.data.reason}</div> : null}
              <DiffView text={detail.data.diff_text} maxHeight={460} />
              <div className="muted-2" style={{ fontSize: 10.5, marginTop: 8 }}>
                {detail.data.apply_check_log}
              </div>
            </>
          ) : null}
        </Modal>
      ) : null}

      {deleteTarget ? (
        <Modal
          title="删除补丁"
          onClose={() => {
            if (!remove.isPending) setDeleteTarget(null);
          }}
          footer={
            <>
              <button className="btn btn-ghost" disabled={remove.isPending} onClick={() => setDeleteTarget(null)}>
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
            确定删除「{deleteTarget.finding_title || `问题 ${shortId(deleteTarget.finding_id)}`}」的补丁 v
            {deleteTarget.version_no}（{shortId(deleteTarget.id)}）吗？
          </p>
          <div className="hint-box">删除后该版本的差异文件、修复包与本地验证记录都会被移除，操作不可撤销。</div>
        </Modal>
      ) : null}
    </div>
  );
}
