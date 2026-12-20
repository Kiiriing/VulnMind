import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api, downloadWithAuth } from "../api/client";
import { DiffView } from "../components/DiffView";
import { EmptyState, PageHeader } from "../components/PageHeader";
import { Modal, PatchStatusChip, Select, VerificationChip } from "../components/ui";
import { useToast } from "../lib/context";
import { useAccount } from "../lib/account";
import { formatDateTime, shortId } from "../lib/format";
import type { PatchBrief } from "../api/types";

export default function PatchesPage() {
  const { t, language } = useAccount();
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
      toast.push(t("patches.toast_updated"), "success");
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
      toast.push(t("patches.toast_deleted"), "success");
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
        title={t("patches.title")}
        subtitle={t("patches.subtitle")}
        actions={
          <Select
            value={status}
            onChange={setStatus}
            width={160}
            ariaLabel={t("patches.filter_aria")}
            options={[
              { value: "", label: t("patches.filter.all") },
              { value: "draft", label: t("patch.status.draft") },
              { value: "accepted", label: t("patch.status.accepted") },
              { value: "discarded", label: t("patch.status.discarded") },
              { value: "superseded", label: t("patches.filter.superseded") },
            ]}
          />
        }
      />

      <div className="card fill-card" style={{ padding: 0 }}>
        <table className="data-table">
          <thead>
            <tr>
              <th style={{ paddingLeft: 18 }}>{t("patches.th.finding")}</th>
              <th>{t("patches.th.status")}</th>
              <th>{t("patches.th.check")}</th>
              <th>{t("patches.th.verify")}</th>
              <th>{t("patches.th.files")}</th>
              <th>{t("patches.th.created")}</th>
              <th style={{ textAlign: "right", paddingRight: 18 }}>{t("patches.th.actions")}</th>
            </tr>
          </thead>
          <tbody>
            {(patches.data ?? []).map((patch) => (
              <tr key={patch.id} className="row-clickable" onClick={() => setOpenId(patch.id)}>
                <td style={{ paddingLeft: 18 }} data-label={t("patches.th.finding")}>
                  <Link
                    className="strong"
                    to={`/workspace?finding=${patch.finding_id}`}
                    onClick={(event) => event.stopPropagation()}
                  >
                    {patch.finding_title || t("patches.finding_fallback", { id: shortId(patch.finding_id) })}
                  </Link>
                  <div className="muted-2" style={{ fontSize: 10.5 }}>
                    v{patch.version_no} · {shortId(patch.id)}
                  </div>
                </td>
                <td data-label={t("patches.th.status")}>
                  <PatchStatusChip status={patch.status} />
                </td>
                <td data-label={t("patches.th.check")}>
                  <span className={`chip ${patch.apply_check === "passed" ? "chip-success" : "chip-danger"}`}>
                    {t(patch.apply_check === "passed" ? "patches.apply_passed" : "patches.apply_failed")}
                  </span>
                </td>
                <td data-label={t("patches.th.verify")}>
                  <VerificationChip state={patch.verification_state} />
                  {patch.verification_count ? (
                    <div className="muted-2" style={{ fontSize: 10.5, marginTop: 3 }}>
                      {t("patches.verify_records", { count: patch.verification_count })}
                    </div>
                  ) : null}
                </td>
                <td className="mono wrap" style={{ fontSize: 11 }} data-label={t("patches.th.files")}>
                  {patch.files_changed.map((file) => file.path).join(", ") || "-"}
                </td>
                <td className="muted" data-label={t("patches.th.created")}>{formatDateTime(patch.created_at, language)}</td>
                <td
                  style={{ textAlign: "right", paddingRight: 18, whiteSpace: "nowrap" }}
                  data-label={t("patches.th.actions")}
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
                    {t("patches.download")}
                  </button>
                  <button
                    className="btn btn-sm btn-danger"
                    style={{ marginLeft: 6 }}
                    onClick={() => setDeleteTarget(patch)}
                  >
                    {t("patches.delete")}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!patches.isLoading && !(patches.data ?? []).length ? (
          <EmptyState title={t("patches.empty_title")} hint={t("patches.empty_hint")} />
        ) : null}
      </div>

      {openId ? (
        <Modal
          title={t("patches.detail_title", {
            title: detail.data?.finding_title || shortId(openId),
          })}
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
                  {t("patches.download_package")}
                </button>
                {detail.data.status === "draft" ? (
                  <>
                    <button
                      className="btn btn-danger"
                      onClick={() => action.mutate({ id: detail.data!.id, kind: "discard" })}
                    >
                      {t("patches.discard")}
                    </button>
                    <button
                      className="btn btn-primary"
                      onClick={() => action.mutate({ id: detail.data!.id, kind: "accept" })}
                    >
                      {t("patches.accept")}
                    </button>
                  </>
                ) : null}
              </>
            ) : null
          }
        >
          {detail.isLoading ? (
            <div className="row">
              <span className="spinner" /> <span className="muted">{t("patches.loading")}</span>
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
                  {t("patches.created_model", {
                    time: formatDateTime(detail.data.created_at, language),
                    model: detail.data.model || "-",
                  })}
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
          title={t("patches.delete_title")}
          onClose={() => {
            if (!remove.isPending) setDeleteTarget(null);
          }}
          footer={
            <>
              <button className="btn btn-ghost" disabled={remove.isPending} onClick={() => setDeleteTarget(null)}>
                {t("common.cancel")}
              </button>
              <button
                className="btn btn-danger"
                disabled={remove.isPending}
                onClick={() => remove.mutate(deleteTarget.id)}
              >
                {remove.isPending ? <span className="spinner" /> : null}
                {t("common.confirm_delete")}
              </button>
            </>
          }
        >
          <p style={{ marginTop: 0 }}>
            {t("patches.delete_question", {
              title:
                deleteTarget.finding_title ||
                t("patches.finding_fallback", { id: shortId(deleteTarget.finding_id) }),
              version: deleteTarget.version_no,
              id: shortId(deleteTarget.id),
            })}
          </p>
          <div className="hint-box">{t("patches.delete_hint")}</div>
        </Modal>
      ) : null}
    </div>
  );
}
