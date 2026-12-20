import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import { Collapse } from "../components/Collapse";
import { EmptyState, PageHeader } from "../components/PageHeader";
import { Select, VerificationChip } from "../components/ui";
import { useToast } from "../lib/context";
import { useAccount } from "../lib/account";
import { formatDateTime, shortId } from "../lib/format";

export default function VerificationPage() {
  const { t, language } = useAccount();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [patchId, setPatchId] = useState("");
  const [form, setForm] = useState({
    test_name: "",
    base_result: "fail",
    patched_result: "pass",
    environment: "Local",
    tester: "",
    log_excerpt: "",
  });

  const patches = useQuery({ queryKey: ["patches", ""], queryFn: () => api.patches.list() });
  const records = useQuery({ queryKey: ["verifications"], queryFn: () => api.verifications.list({}) });

  const create = useMutation({
    mutationFn: () => api.verifications.create(patchId, form),
    onSuccess: () => {
      toast.push(t("verification.toast_saved"), "success");
      queryClient.invalidateQueries({ queryKey: ["verifications"] });
      setShowForm(false);
      setForm({ ...form, test_name: "", log_excerpt: "" });
    },
    onError: (err: Error) => toast.push(err.message, "error"),
  });

  return (
    <div className="page page-fill">
      <PageHeader
        title={t("verification.title")}
        subtitle={t("verification.subtitle")}
        actions={
          <button className="btn btn-primary" onClick={() => setShowForm((value) => !value)}>
            {showForm ? t("verification.collapse") : t("verification.register")}
          </button>
        }
      />

      <Collapse open={showForm}>
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="form-grid">
            <div className="field">
              <label className="field-label">{t("verification.patch")}</label>
              <Select
                value={patchId}
                onChange={setPatchId}
                placeholder={t("verification.patch_placeholder")}
                ariaLabel={t("verification.patch")}
                options={(patches.data ?? []).map((patch) => ({
                  value: patch.id,
                  label: `${patch.finding_title || shortId(patch.finding_id)} · v${patch.version_no}`,
                }))}
              />
            </div>
            <div className="field">
              <label className="field-label">{t("verification.test_name")}</label>
              <input
                className="input"
                placeholder={t("verification.test_placeholder")}
                value={form.test_name}
                onChange={(event) => setForm({ ...form, test_name: event.target.value })}
              />
            </div>
            <div className="field">
              <label className="field-label">{t("verification.base_result")}</label>
              <Select
                value={form.base_result}
                onChange={(next) => setForm({ ...form, base_result: next })}
                ariaLabel={t("verification.base_result")}
                options={[
                  { value: "fail", label: t("verification.reproducible") },
                  { value: "pass", label: t("verification.not_reproducible") },
                  { value: "unknown", label: t("verification.unknown") },
                ]}
              />
            </div>
            <div className="field">
              <label className="field-label">{t("verification.patched_result")}</label>
              <Select
                value={form.patched_result}
                onChange={(next) => setForm({ ...form, patched_result: next })}
                ariaLabel={t("verification.patched_result")}
                options={[
                  { value: "pass", label: t("verification.pass") },
                  { value: "fail", label: t("verification.still_fail") },
                  { value: "unknown", label: t("verification.unknown") },
                ]}
              />
            </div>
            <div className="field">
              <label className="field-label">{t("verification.environment")}</label>
              <input
                className="input"
                value={form.environment}
                onChange={(event) => setForm({ ...form, environment: event.target.value })}
              />
            </div>
            <div className="field">
              <label className="field-label">{t("verification.tester")}</label>
              <input
                className="input"
                value={form.tester}
                onChange={(event) => setForm({ ...form, tester: event.target.value })}
              />
            </div>
          </div>
          <div className="field">
            <label className="field-label">{t("verification.log")}</label>
            <textarea
              className="textarea"
              placeholder={t("verification.log_placeholder")}
              value={form.log_excerpt}
              onChange={(event) => setForm({ ...form, log_excerpt: event.target.value })}
            />
          </div>
          <button
            className="btn btn-primary"
            disabled={!patchId || !form.test_name.trim() || create.isPending}
            onClick={() => create.mutate()}
          >
            {create.isPending ? <span className="spinner dark" /> : null}
            {t("verification.save")}
          </button>
        </div>
      </Collapse>

      <div className="card fill-card" style={{ padding: 0 }}>
        <table className="data-table">
          <thead>
            <tr>
              <th style={{ paddingLeft: 18 }}>{t("verification.th.test")}</th>
              <th>{t("verification.th.patch")}</th>
              <th>{t("verification.th.base")}</th>
              <th>{t("verification.th.patched")}</th>
              <th>{t("verification.th.env")}</th>
              <th>{t("verification.th.tester")}</th>
              <th>{t("verification.th.time")}</th>
              <th>{t("verification.th.status")}</th>
            </tr>
          </thead>
          <tbody>
            {(records.data ?? []).map((record) => {
              const state =
                record.patched_result === "pass"
                  ? "verified"
                  : record.patched_result === "fail"
                    ? "failed"
                    : "pending";
              return (
                <tr key={record.id}>
                  <td style={{ paddingLeft: 18 }} className="strong" data-label={t("verification.th.test")}>
                    {record.test_name}
                  </td>
                  <td data-label={t("verification.th.patch")}>
                    <Link className="mono" style={{ fontSize: 11 }} to={`/workspace?finding=${record.finding_id}`}>
                      {shortId(record.patch_id)}
                    </Link>
                  </td>
                  <td className="muted" data-label={t("verification.th.base")}>{record.base_result}</td>
                  <td className="muted" data-label={t("verification.th.patched")}>{record.patched_result}</td>
                  <td className="muted" data-label={t("verification.th.env")}>{record.environment}</td>
                  <td className="muted" data-label={t("verification.th.tester")}>{record.tester || "-"}</td>
                  <td className="muted" data-label={t("verification.th.time")}>{formatDateTime(record.created_at, language)}</td>
                  <td data-label={t("verification.th.status")}>
                    <VerificationChip state={state} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!records.isLoading && !(records.data ?? []).length ? (
          <EmptyState title={t("verification.empty_title")} hint={t("verification.empty_hint")} />
        ) : null}
      </div>
    </div>
  );
}
