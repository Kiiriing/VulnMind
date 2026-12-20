import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api/client";
import type { Scan } from "../api/types";
import { EmptyState, PageHeader } from "../components/PageHeader";
import { Modal, ScanStatusChip } from "../components/ui";
import { useToast } from "../lib/context";
import { useAccount } from "../lib/account";
import { removeSessionsForScan } from "../lib/agent/session";
import { formatDateTime, scanStatusLabel, shortId, truncate } from "../lib/format";

export default function ScansPage() {
  const { t, language } = useAccount();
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
      toast.push(t("scans.toast_updated"), "success");
      queryClient.invalidateQueries({ queryKey: ["scans"] });
    },
    onError: (err: Error) => toast.push(err.message, "error"),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.scans.remove(id),
    onSuccess: (_data, id) => {
      removeSessionsForScan(id);
      toast.push(t("scans.toast_deleted"), "success");
      setDeleteTarget(null);
      queryClient.invalidateQueries({ queryKey: ["scans"] });
      queryClient.invalidateQueries({ queryKey: ["scan", id] });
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
        title={t("scans.title")}
        subtitle={t("scans.subtitle")}
        actions={
          <Link className="btn btn-primary" to="/agent?new=1">
            {t("scans.new")}
          </Link>
        }
      />

      <div className="stat-grid">
        <div className="stat">
          <div className="stat-value">{data?.scans ?? "-"}</div>
          <div className="stat-label">{t("scans.stat.scans")}</div>
        </div>
        <div className="stat">
          <div className="stat-value">{data?.findings_open ?? "-"}</div>
          <div className="stat-label">{t("scans.stat.open")}</div>
        </div>
        <div className="stat">
          <div className="stat-value">{data?.critical_high ?? "-"}</div>
          <div className="stat-label">{t("scans.stat.critical_high")}</div>
        </div>
        <div className="stat">
          <div className="stat-value">{data?.patches_pending ?? "-"}</div>
          <div className="stat-label">{t("scans.stat.patches_pending")}</div>
        </div>
        <div className="stat">
          <div className="stat-value">{data?.sources ?? "-"}</div>
          <div className="stat-label">{t("scans.stat.sources")}</div>
        </div>
      </div>

      <div className="card fill-card" style={{ padding: 0 }}>
        <table className="data-table">
          <thead>
            <tr>
              <th style={{ paddingLeft: 18 }}>{t("scans.th.task")}</th>
              <th>{t("scans.th.mode")}</th>
              <th>{t("scans.th.status")}</th>
              <th style={{ width: 140 }}>{t("scans.th.progress")}</th>
              <th>{t("scans.th.findings")}</th>
              <th>{t("scans.th.model")}</th>
              <th>{t("scans.th.created")}</th>
              <th style={{ textAlign: "right", paddingRight: 18 }}>{t("scans.th.actions")}</th>
            </tr>
          </thead>
          <tbody>
            {(scans.data ?? []).map((scan) => (
              <tr
                key={scan.id}
                className="row-clickable"
                onClick={() => navigate(`/scans/${scan.id}`)}
              >
                <td style={{ paddingLeft: 18 }} data-label={t("scans.th.task")}>
                  <Link to={`/scans/${scan.id}`} className="strong cell-clip" style={{ maxWidth: 360 }}>
                    {scan.mode === "web"
                      ? scan.target_url
                      : t("scans.source_version", { id: shortId(scan.source_version_id ?? "") })}
                  </Link>
                  <div className="muted-2 mono wrap" style={{ fontSize: 10.5 }}>
                    {shortId(scan.id)} · {truncate(scan.objective || t("scans.default_objective"), 60)}
                  </div>
                </td>
                <td data-label={t("scans.th.mode")}>{t(scan.mode === "web" ? "scans.mode.web" : "scans.mode.source")}</td>
                <td data-label={t("scans.th.status")}>
                  <ScanStatusChip status={scan.status} />
                  {scan.stage && scan.stage !== scanStatusLabel(scan.status) ? (
                    <div className="muted-2" style={{ fontSize: 10.5, marginTop: 3 }}>
                      {scan.stage}
                    </div>
                  ) : null}
                </td>
                <td data-label={t("scans.th.progress")}>
                  <div className="progress">
                    <span style={{ width: `${Math.max(2, scan.progress)}%` }} />
                  </div>
                  <div className="muted-2" style={{ fontSize: 10.5, marginTop: 4 }}>
                    {t("scans.progress_detail", { progress: scan.progress, steps: scan.steps_used })}
                  </div>
                </td>
                <td data-label={t("scans.th.findings")}>{scan.finding_count}</td>
                <td className="muted" data-label={t("scans.th.model")}>{scan.model || t("scans.no_model")}</td>
                <td className="muted" data-label={t("scans.th.created")}>{formatDateTime(scan.created_at, language)}</td>
                <td
                  style={{ textAlign: "right", paddingRight: 18, whiteSpace: "nowrap" }}
                  data-label={t("scans.th.actions")}
                  onClick={(event) => event.stopPropagation()}
                >
                  {scan.status === "running" || scan.status === "queued" ? (
                    <button
                      className="btn btn-sm btn-danger"
                      onClick={() => action.mutate({ id: scan.id, kind: "cancel" })}
                    >
                      {t("scans.cancel")}
                    </button>
                  ) : (
                    <button
                      className="btn btn-sm btn-ghost"
                      onClick={() => action.mutate({ id: scan.id, kind: "retry" })}
                    >
                      {t("scans.retry")}
                    </button>
                  )}
                  <button
                    className="btn btn-sm btn-danger"
                    style={{ marginLeft: 6 }}
                    disabled={scan.status === "running" || scan.status === "queued"}
                    title={
                      scan.status === "running" || scan.status === "queued"
                        ? t("scans.delete_blocked_running")
                        : t("scans.delete_title")
                    }
                    onClick={() => setDeleteTarget(scan)}
                  >
                    {t("scans.delete")}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!scans.isLoading && !(scans.data ?? []).length ? (
          <EmptyState title={t("scans.empty_title")} hint={t("scans.empty_hint")} />
        ) : null}
      </div>

      {deleteTarget ? (
        <Modal
          title={t("scans.delete_modal_title")}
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
                {t("common.cancel")}
              </button>
              <button
                className="btn btn-danger"
                disabled={remove.isPending}
                onClick={() => remove.mutate(deleteTarget.id)}
              >
                {remove.isPending ? <span className="spinner" /> : null}
                {t("scans.confirm_delete")}
              </button>
            </>
          }
        >
          <p style={{ marginTop: 0 }}>
            {t("scans.delete_question", {
              id: shortId(deleteTarget.id),
              target:
                deleteTarget.mode === "web"
                  ? deleteTarget.target_url ?? "-"
                  : t("scans.source_version", { id: shortId(deleteTarget.source_version_id ?? "") }),
            })}
          </p>
          {deleteTarget.finding_count > 0 ? (
            <div className="hint-box">
              {t("scans.delete_hint_findings", { count: deleteTarget.finding_count })}
            </div>
          ) : (
            <div className="hint-box">{t("scans.delete_hint_steps")}</div>
          )}
        </Modal>
      ) : null}
    </div>
  );
}
