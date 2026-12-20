import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "../api/client";
import type { AnnouncementAdmin, FeedbackAdminItem, MemberTier, PlatformModelAdmin } from "../api/types";
import { useToast } from "../lib/context";
import { useAccount } from "../lib/account";
import { formatDateTime } from "../lib/format";
import { useMediaQuery } from "../lib/useMediaQuery";
import { DialogShell } from "./Modal";
import { FuseButton } from "./FuseButton";
import { Select } from "./ui";

type AdminTab = "models" | "announcements" | "feedback";

function AdminEmpty({ title, desc }: { title: string; desc: string }) {
  return (
    <div className="admin-empty">
      <span className="admin-empty-mark" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 7h16v12H4zM8 7V4h8v3M9 12h6M9 15h4" />
        </svg>
      </span>
      <strong>{title}</strong>
      <p>{desc}</p>
    </div>
  );
}

function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`settings-switch ${checked ? "on" : ""}`}
      onClick={() => onChange(!checked)}
    >
      <i />
    </button>
  );
}

/* ================================================================ 平台内置模型 */
function sanitizePointsRateInput(raw: string): string {
  const cleaned = raw.replace(/[^\d.]/g, "");
  const [integerPart = "", ...fractionParts] = cleaned.split(".");
  const integer = integerPart.slice(0, 4);
  if (!fractionParts.length) return integer;
  const fraction = fractionParts.join("").slice(0, 2);
  if (!integer) return `0.${fraction}`;
  return `${integer}.${fraction}`;
}

const EMPTY_MODEL_FORM = {
  display_name: "",
  model_id: "",
  base_url: "https://api.openai.com/v1",
  api_key: "",
  min_tier: "free" as MemberTier,
  enabled: true,
  points_per_1k: "1",
  description: "",
  sort_order: 0,
};

function PlatformModelsPanel() {
  const { t, refreshAccount } = useAccount();
  const { push } = useToast();
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ["admin", "models"], queryFn: api.admin.models.list });
  const [editing, setEditing] = useState<PlatformModelAdmin | "new" | null>(null);
  const [form, setForm] = useState(EMPTY_MODEL_FORM);
  const [formError, setFormError] = useState("");
  const [testingId, setTestingId] = useState("");

  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["admin", "models"] }),
      queryClient.invalidateQueries({ queryKey: ["account"] }),
    ]);
    await refreshAccount();
  };

  const save = useMutation({
    mutationFn: () => {
      const parsedRate = Number(form.points_per_1k.trim());
      const pointsPer1k =
        Number.isFinite(parsedRate) && parsedRate > 0
          ? Math.min(1000, Math.max(0.01, Math.round(parsedRate * 100) / 100))
          : 1;
      const payload = {
        display_name: form.display_name.trim(),
        model_id: form.model_id.trim(),
        base_url: form.base_url.trim(),
        ...(form.api_key.trim() ? { api_key: form.api_key.trim() } : {}),
        min_tier: form.min_tier,
        enabled: form.enabled,
        points_per_1k: pointsPer1k,
        description: form.description.trim(),
        sort_order: Number(form.sort_order) || 0,
      };
      if (editing && editing !== "new") {
        return api.admin.models.update(editing.id, { ...payload, api_key: form.api_key.trim() });
      }
      return api.admin.models.create(payload);
    },
    onSuccess: async () => {
      push(t("admin.models.saved"), "success");
      setEditing(null);
      await invalidate();
    },
    onError: (error: Error) => setFormError(error.message),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.admin.models.remove(id),
    onSuccess: async () => {
      push(t("admin.models.deleted"), "success");
      await invalidate();
    },
    onError: (error: Error) => push(error.message, "error"),
  });

  const test = useMutation({
    mutationFn: (id: string) => api.admin.models.test(id),
    onMutate: (id) => {
      setTestingId(id);
    },
    onSuccess: (result) => {
      push(t("admin.models.test_ok", { latency: result.latency_ms }), "success");
    },
    onError: (error) => {
      const detail = error instanceof ApiError ? error.message : t("common.unknown_error");
      push(t("admin.models.test_fail", { error: detail }), "error");
    },
    onSettled: () => setTestingId(""),
  });

  const openCreate = () => {
    setForm(EMPTY_MODEL_FORM);
    setFormError("");
    setEditing("new");
  };

  const openEdit = (model: PlatformModelAdmin) => {
    if (model.is_locked) return;
    setForm({
      display_name: model.display_name,
      model_id: model.model_id,
      base_url: model.base_url,
      api_key: "",
      min_tier: model.min_tier,
      enabled: model.enabled,
      points_per_1k: String(Number(model.points_per_1k ?? 1)),
      description: model.description,
      sort_order: model.sort_order,
    });
    setFormError("");
    setEditing(model);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!form.display_name.trim() || !form.model_id.trim()) {
      setFormError(t("common.required"));
      return;
    }
    if (!/^https?:\/\//.test(form.base_url.trim())) {
      setFormError(t("admin.models.base_url"));
      return;
    }
    const rate = Number(form.points_per_1k.trim());
    if (
      !form.points_per_1k.trim() ||
      !Number.isFinite(rate) ||
      rate < 0.01 ||
      rate > 1000
    ) {
      setFormError(t("admin.models.points_invalid"));
      return;
    }
    if (editing === "new" && !form.api_key.trim()) {
      setFormError(t("admin.models.api_key"));
      return;
    }
    setFormError("");
    save.mutate();
  };

  const rows = query.data ?? [];
  const editingModel = editing && editing !== "new" ? editing : null;

  return (
    <div className="admin-panel">
      <div className="admin-panel-head">
        <div>
          <h3>{t("admin.models.title")}</h3>
          <p>{t("admin.models.tier_hint")}</p>
        </div>
        <button type="button" className="btn btn-primary btn-sm" onClick={openCreate}>
          {t("admin.models.add")}
        </button>
      </div>

      {query.isLoading ? (
        <div className="admin-loading"><span className="spinner" /></div>
      ) : query.isError ? (
        <div className="admin-error">
          <span>{(query.error as Error)?.message || t("common.unknown_error")}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void query.refetch()}>
            {t("common.retry")}
          </button>
        </div>
      ) : rows.length ? (
        <div className="admin-model-list">
          {rows.map((model) => (
            <article key={model.id} className={`admin-model-card ${model.enabled ? "" : "is-disabled"}`}>
              <div className="admin-model-main">
                <div className="admin-model-title-row">
                  <strong>{model.display_name}</strong>
                  <span className={`am-tier am-tier--sm am-tier--${model.min_tier}`}>{t(`tier.${model.min_tier}`)}</span>
                  <span className={`status-pill ${model.enabled ? "status-pill--ok" : "status-pill--muted"}`}>
                    {model.enabled ? t("common.enabled") : t("common.disabled")}
                  </span>
                </div>
                <div className="admin-model-meta">
                  <code>{model.model_id}</code>
                  <span className="admin-model-rate">{t("admin.models.rate_badge", { rate: model.points_per_1k ?? 1 })}</span>
                  <span className="admin-model-url" title={model.base_url}>{model.base_url}</span>
                </div>
                {model.description ? <p className="admin-model-desc">{model.description}</p> : null}
                <div className="admin-model-key">
                  {model.api_key_set
                    ? t("admin.models.api_key_set", { masked: model.api_key_masked })
                    : t("admin.models.api_key_unset")}
                </div>
              </div>
              <div className="admin-model-actions">
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={testingId === model.id || !model.api_key_set || Boolean(model.is_locked)}
                  title={model.is_locked ? t("admin.models.locked_hint") : undefined}
                  onClick={() => test.mutate(model.id)}
                >
                  {testingId === model.id ? t("admin.models.testing") : t("admin.models.test")}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={Boolean(model.is_locked)}
                  title={model.is_locked ? t("admin.models.locked_hint") : undefined}
                  onClick={() => openEdit(model)}
                >
                  {t("admin.models.edit")}
                </button>
                {model.is_locked ? (
                  <button
                    type="button"
                    className="btn btn-sm admin-model-lock"
                    disabled
                    title={t("admin.models.locked_hint")}
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <rect x="5" y="11" width="14" height="9" rx="2" />
                      <path d="M8 11V8a4 4 0 018 0v3" />
                    </svg>
                    {t("admin.models.locked")}
                  </button>
                ) : (
                  <FuseButton
                    label={t("common.delete")}
                    undoLabel={t("settings.provider.undo")}
                    doneLabel={t("settings.provider.deleted")}
                    color="var(--red)"
                    background="var(--panel-3)"
                    fuseColor="var(--red)"
                    radius={16}
                    undoWindow={4000}
                    fuseThickness={1.5}
                    disabled={remove.isPending}
                    onFuseEnd={() => remove.mutate(model.id)}
                    onUndo={() => undefined}
                  />
                )}
              </div>
            </article>
          ))}
        </div>
      ) : (
        <AdminEmpty title={t("admin.models.no_models")} desc={t("admin.models.no_models_desc")} />
      )}

      <DialogShell
        open={editing !== null}
        onClose={() => setEditing(null)}
        className="admin-model-dialog"
        labelledBy="admin-model-dialog-title"
        initialFocusSelector="[data-autofocus]"
        dismissOnBackdrop={!save.isPending}
      >
        <div className="dialog-head">
          <div className="dialog-title-group">
            <span className="dialog-eyebrow">{t("settings.admin.models")}</span>
            <h2 id="admin-model-dialog-title">
              {editingModel ? t("admin.models.edit") : t("admin.models.add")}
            </h2>
          </div>
          <button type="button" className="dialog-close" onClick={() => setEditing(null)} aria-label={t("common.close")}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
              <path d="M5 5l14 14M19 5 5 19" />
            </svg>
          </button>
        </div>
        <form className="admin-dialog-form" onSubmit={submit}>
          <div className="form-grid">
            <label className="form-field">
              <span className="form-label">{t("admin.models.name")}<em>{t("common.required")}</em></span>
              <input
                className="input"
                value={form.display_name}
                onChange={(event) => setForm({ ...form, display_name: event.target.value })}
                data-autofocus
                maxLength={120}
              />
            </label>
            <label className="form-field">
              <span className="form-label">{t("admin.models.model_id")}<em>{t("common.required")}</em></span>
              <input
                className="input mono"
                value={form.model_id}
                onChange={(event) => setForm({ ...form, model_id: event.target.value })}
                maxLength={200}
              />
            </label>
          </div>
          <label className="form-field">
            <span className="form-label">{t("admin.models.base_url")}<em>{t("common.required")}</em></span>
            <input
              className="input mono"
              value={form.base_url}
              onChange={(event) => setForm({ ...form, base_url: event.target.value })}
              placeholder="https://api.openai.com/v1"
            />
          </label>
          <div className="form-grid">
            <label className="form-field">
              <span className="form-label">{t("admin.models.api_key")}</span>
              <input
                className="input mono"
                type="password"
                value={form.api_key}
                onChange={(event) => setForm({ ...form, api_key: event.target.value })}
                placeholder={editingModel?.api_key_set ? t("admin.models.api_key_keep") : "sk-..."}
                autoComplete="new-password"
              />
            </label>
            <div className="form-field">
              <span className="form-label">{t("admin.models.tier")}</span>
              <Select
                value={form.min_tier}
                ariaLabel={t("admin.models.tier")}
                onChange={(next) => setForm({ ...form, min_tier: next as MemberTier })}
                options={(["free", "plus", "pro"] as MemberTier[]).map((tier) => ({
                  value: tier,
                  label: t(`tier.${tier}`),
                }))}
              />
            </div>
          </div>
          <div className="form-grid">
            <label className="form-field">
              <span className="form-label">{t("admin.models.points_per_1k")}<em>{t("common.required")}</em></span>
              <input
                className="input"
                type="text"
                inputMode="decimal"
                value={form.points_per_1k}
                onChange={(event) =>
                  setForm({ ...form, points_per_1k: sanitizePointsRateInput(event.target.value) })
                }
              />
              <small className="field-hint">{t("admin.models.points_per_1k_hint")}</small>
            </label>
            <label className="form-field">
              <span className="form-label">{t("admin.models.sort")}</span>
              <input
                className="input"
                type="number"
                value={form.sort_order}
                onChange={(event) => setForm({ ...form, sort_order: Number(event.target.value) })}
              />
            </label>
          </div>
          <div className="form-field">
            <span className="form-label">{t("admin.models.enabled")}</span>
            <div className="admin-enable-line">
              <Toggle
                checked={form.enabled}
                onChange={(next) => setForm({ ...form, enabled: next })}
                label={t("admin.models.enabled")}
              />
              <span>{t("admin.models.enabled_desc")}</span>
            </div>
          </div>
          <label className="form-field">
            <span className="form-label">{t("admin.models.description")}<em>{t("common.optional")}</em></span>
            <textarea
              className="input admin-textarea"
              rows={2}
              value={form.description}
              onChange={(event) => setForm({ ...form, description: event.target.value })}
              maxLength={300}
            />
          </label>
          {formError ? <div className="feedback-form-error" role="alert">{formError}</div> : null}
          <div className="dialog-actions">
            <button type="button" className="btn btn-ghost" onClick={() => setEditing(null)} disabled={save.isPending}>
              {t("common.cancel")}
            </button>
            <button type="submit" className="btn btn-primary" disabled={save.isPending}>
              {save.isPending ? <span className="spinner dark" /> : null}
              {t("admin.models.save")}
            </button>
          </div>
        </form>
      </DialogShell>
    </div>
  );
}

/* ================================================================ 系统公告 */
function AnnouncementsPanel() {
  const { t, language, refreshAccount } = useAccount();
  const { push } = useToast();
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ["admin", "announcements"], queryFn: api.admin.announcements.list });
  const [editing, setEditing] = useState<AnnouncementAdmin | "new" | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [formError, setFormError] = useState("");

  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["admin", "announcements"] }),
      queryClient.invalidateQueries({ queryKey: ["account"] }),
      queryClient.invalidateQueries({ queryKey: ["notifications"] }),
    ]);
    await refreshAccount();
  };

  const save = useMutation({
    mutationFn: () => {
      const payload = { title: title.trim(), body: body.trim() };
      return editing && editing !== "new"
        ? api.admin.announcements.update(editing.id, payload)
        : api.admin.announcements.create(payload);
    },
    onSuccess: async () => {
      push(t("admin.announcements.saved"), "success");
      setEditing(null);
      await invalidate();
    },
    onError: (error: Error) => setFormError(error.message),
  });

  const publish = useMutation({
    mutationFn: (id: string) => api.admin.announcements.publish(id),
    onSuccess: async () => {
      push(t("admin.announcements.published_msg"), "success");
      await invalidate();
    },
    onError: (error: Error) => push(error.message, "error"),
  });

  const withdraw = useMutation({
    mutationFn: (id: string) => api.admin.announcements.withdraw(id),
    onSuccess: async () => {
      push(t("admin.announcements.withdrawn_msg"), "success");
      await invalidate();
    },
    onError: (error: Error) => push(error.message, "error"),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.admin.announcements.remove(id),
    onSuccess: async () => {
      push(t("admin.announcements.deleted"), "success");
      await invalidate();
    },
    onError: (error: Error) => push(error.message, "error"),
  });

  const openCreate = () => {
    setTitle("");
    setBody("");
    setFormError("");
    setEditing("new");
  };
  const openEdit = (item: AnnouncementAdmin) => {
    setTitle(item.title);
    setBody(item.body);
    setFormError("");
    setEditing(item);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim()) {
      setFormError(t("common.required"));
      return;
    }
    setFormError("");
    save.mutate();
  };

  const rows = query.data ?? [];

  return (
    <div className="admin-panel">
      <div className="admin-panel-head">
        <div>
          <h3>{t("admin.announcements.title")}</h3>
          <p>{t("admin.announcements.empty_desc")}</p>
        </div>
        <button type="button" className="btn btn-primary btn-sm" onClick={openCreate}>
          {t("admin.announcements.add")}
        </button>
      </div>

      {query.isLoading ? (
        <div className="admin-loading"><span className="spinner" /></div>
      ) : query.isError ? (
        <div className="admin-error">
          <span>{(query.error as Error)?.message || t("common.unknown_error")}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void query.refetch()}>
            {t("common.retry")}
          </button>
        </div>
      ) : rows.length ? (
        <div className="admin-announcement-list">
          {rows.map((item) => (
            <article key={item.id} className={`admin-announcement-card status-${item.status}`}>
              <div className="admin-announcement-main">
                <div className="admin-announcement-title-row">
                  <span className={`status-pill status-pill--ann-${item.status}`}>
                    {t(`admin.announcements.status.${item.status}`)}
                  </span>
                  <strong>{item.title}</strong>
                </div>
                {item.body ? <p>{item.body}</p> : null}
                <span className="admin-announcement-time">
                  {t("admin.announcements.updated_at", { time: formatDateTime(item.updated_at, language) })}
                  {item.published_at ? ` · ${formatDateTime(item.published_at, language)}` : ""}
                </span>
              </div>
              <div className="admin-model-actions">
                {item.status === "published" ? (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={withdraw.isPending}
                    onClick={() => withdraw.mutate(item.id)}
                  >
                    {t("admin.announcements.withdraw")}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={publish.isPending}
                    onClick={() => publish.mutate(item.id)}
                  >
                    {t("admin.announcements.publish")}
                  </button>
                )}
                <button type="button" className="btn btn-sm" onClick={() => openEdit(item)}>
                  {t("admin.announcements.edit")}
                </button>
                <FuseButton
                  label={t("common.delete")}
                  undoLabel={t("settings.provider.undo")}
                  doneLabel={t("settings.provider.deleted")}
                  color="var(--red)"
                  background="var(--panel-3)"
                  fuseColor="var(--red)"
                  radius={16}
                  undoWindow={4000}
                  fuseThickness={1.5}
                  disabled={remove.isPending}
                  onFuseEnd={() => remove.mutate(item.id)}
                  onUndo={() => undefined}
                />
              </div>
            </article>
          ))}
        </div>
      ) : (
        <AdminEmpty title={t("admin.announcements.empty")} desc={t("admin.announcements.empty_desc")} />
      )}

      <DialogShell
        open={editing !== null}
        onClose={() => setEditing(null)}
        className="admin-announcement-dialog"
        labelledBy="admin-announcement-dialog-title"
        initialFocusSelector="[data-autofocus]"
        dismissOnBackdrop={!save.isPending}
      >
        <div className="dialog-head">
          <div className="dialog-title-group">
            <span className="dialog-eyebrow">{t("settings.admin.announcements")}</span>
            <h2 id="admin-announcement-dialog-title">
              {editing === "new" ? t("admin.announcements.add") : t("admin.announcements.edit")}
            </h2>
          </div>
          <button type="button" className="dialog-close" onClick={() => setEditing(null)} aria-label={t("common.close")}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
              <path d="M5 5l14 14M19 5 5 19" />
            </svg>
          </button>
        </div>
        <form className="admin-dialog-form" onSubmit={submit}>
          <label className="form-field">
            <span className="form-label">{t("admin.announcements.form_title")}<em>{t("common.required")}</em></span>
            <input
              className="input"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={t("admin.announcements.placeholder_title")}
              maxLength={200}
              data-autofocus
            />
          </label>
          <label className="form-field">
            <span className="form-label">{t("admin.announcements.form_body")}<em>{t("common.optional")}</em></span>
            <textarea
              className="input admin-textarea admin-textarea--lg"
              rows={7}
              value={body}
              onChange={(event) => setBody(event.target.value)}
              placeholder={t("admin.announcements.placeholder_body")}
            />
          </label>
          {formError ? <div className="feedback-form-error" role="alert">{formError}</div> : null}
          <div className="dialog-actions">
            <button type="button" className="btn btn-ghost" onClick={() => setEditing(null)} disabled={save.isPending}>
              {t("common.cancel")}
            </button>
            <button type="submit" className="btn btn-primary" disabled={save.isPending}>
              {save.isPending ? <span className="spinner dark" /> : null}
              {t("common.save")}
            </button>
          </div>
        </form>
      </DialogShell>
    </div>
  );
}

/* ================================================================ 反馈处理 */
type FeedbackFilter = "all" | "pending" | "in_progress" | "resolved";

function FeedbackPanel() {
  const { t, language, refreshAccount } = useAccount();
  const { push } = useToast();
  const queryClient = useQueryClient();
  const isNarrow = useMediaQuery("(max-width: 1080px)");
  const query = useQuery({ queryKey: ["admin", "feedback"], queryFn: () => api.admin.feedback.list() });
  const [filter, setFilter] = useState<FeedbackFilter>("all");
  const [selectedId, setSelectedId] = useState("");
  const [replyDraft, setReplyDraft] = useState("");
  const [mobileDetail, setMobileDetail] = useState(false);

  const rows = useMemo(() => query.data ?? [], [query.data]);
  const counts = useMemo(() => {
    const base: Record<FeedbackFilter, number> = { all: rows.length, pending: 0, in_progress: 0, resolved: 0 };
    rows.forEach((item) => {
      base[item.status] += 1;
    });
    return base;
  }, [rows]);
  const filtered = useMemo(
    () => (filter === "all" ? rows : rows.filter((item) => item.status === filter)),
    [rows, filter],
  );

  useEffect(() => {
    setMobileDetail(false);
  }, [filter]);

  useEffect(() => {
    if (!filtered.length) {
      setSelectedId("");
      return;
    }
    if (!filtered.some((item) => item.id === selectedId)) {
      setSelectedId(filtered[0].id);
    }
  }, [filtered, selectedId]);

  const selected: FeedbackAdminItem | null = filtered.find((item) => item.id === selectedId) ?? null;

  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["admin", "feedback"] }),
      queryClient.invalidateQueries({ queryKey: ["account"] }),
    ]);
    await refreshAccount();
  };

  const updateStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) =>
      api.admin.feedback.setStatus(id, status),
    onSuccess: async () => {
      push(t("admin.feedback.updated"), "success");
      await invalidate();
    },
    onError: (error: Error) => push(error.message, "error"),
  });

  const reply = useMutation({
    mutationFn: ({ id, body }: { id: string; body: string }) =>
      api.admin.feedback.reply(id, body),
    onSuccess: async () => {
      setReplyDraft("");
      push(t("admin.feedback.replied"), "success");
      await invalidate();
    },
    onError: (error: Error) => push(error.message, "error"),
  });

  const filterKeys: FeedbackFilter[] = ["all", "pending", "in_progress", "resolved"];
  const filterLabel = (key: FeedbackFilter) =>
    key === "all" ? t("admin.feedback.filter.all") : t(`notifications.status.${key}`);

  const nextStatus = (status: string): { next: string; label: string } | null => {
    if (status === "pending") return { next: "in_progress", label: t("admin.feedback.start_processing") };
    if (status === "in_progress") return { next: "resolved", label: t("admin.feedback.mark_resolved") };
    return null;
  };

  const renderList = () => (
    <div className="admin-fb-list">
      {filtered.map((item) => (
        <button
          key={item.id}
          type="button"
          className={`admin-fb-card ${selected?.id === item.id ? "active" : ""}`}
          onClick={() => {
            setSelectedId(item.id);
            setReplyDraft("");
            setMobileDetail(true);
          }}
        >
          <div className="admin-fb-card-top">
            <span className="admin-fb-owner">{item.owner_name || item.owner_email}</span>
            <span className={`msg-status msg-status--${item.status}`}>
              {t(`notifications.status.${item.status}`)}
            </span>
          </div>
          <strong>{item.title}</strong>
          <p>{item.body}</p>
          <span className="admin-fb-meta">
            {t(`notifications.kind.${item.kind}`)} · {formatDateTime(item.updated_at, language)}
            {item.replies.length ? ` · ${item.replies.length} ${t("notifications.reply_label")}` : ""}
          </span>
        </button>
      ))}
    </div>
  );

  const renderDetail = () => {
    if (!selected) {
      return (
        <div className="admin-fb-detail admin-fb-detail--empty">
          {t("admin.feedback.empty")}
        </div>
      );
    }
    const next = nextStatus(selected.status);
    return (
      <div className="admin-fb-detail">
        {isNarrow ? (
          <button type="button" className="msg-back" onClick={() => setMobileDetail(false)}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M15 5l-7 7 7 7" />
            </svg>
            {t("notifications.detail_back")}
          </button>
        ) : null}
        <div className="admin-fb-detail-head">
          <div className="admin-fb-detail-tags">
            <span className={`msg-status msg-status--${selected.status}`}>
              {t(`notifications.status.${selected.status}`)}
            </span>
            <span className="admin-fb-kind">{t(`notifications.kind.${selected.kind}`)}</span>
          </div>
          <h4>{selected.title}</h4>
          <div className="admin-fb-owner-line">
            <span>{t("admin.feedback.owner")}：{selected.owner_name || selected.owner_email}</span>
            <span className="mono">{selected.owner_email}</span>
          </div>
          <span className="admin-fb-meta">
            {t("admin.feedback.flow")} · {formatDateTime(selected.updated_at, language)}
          </span>
        </div>
        <div className="msg-detail-page">
          <span>{t("admin.feedback.page")}</span>
          <code>{selected.page_path || "/"}</code>
        </div>
        <div className="admin-fb-body">
          <span className="form-label">{t("admin.feedback.body")}</span>
          <p>{selected.body}</p>
        </div>

        <div className="admin-fb-replies">
          <span className="form-label">{t("admin.feedback.replies")}</span>
          {selected.replies.length ? (
            <ol className="msg-thread-list">
              {selected.replies.map((item) => (
                <li key={item.id} className="msg-reply">
                  <div className="msg-reply-head">
                    <span className="msg-reply-author">{t("notifications.reply_label")}</span>
                    <span className="msg-reply-time">{formatDateTime(item.created_at, language)}</span>
                  </div>
                  <p>{item.body}</p>
                </li>
              ))}
            </ol>
          ) : (
            <p className="msg-no-replies">{t("admin.feedback.no_replies")}</p>
          )}
        </div>

        <form
          className="admin-fb-reply-form"
          onSubmit={(event) => {
            event.preventDefault();
            const body = replyDraft.trim();
            if (!body) return;
            reply.mutate({ id: selected.id, body });
          }}
        >
          <label className="form-field">
            <span className="form-label">{t("admin.feedback.reply")}</span>
            <textarea
              className="input admin-textarea"
              rows={3}
              value={replyDraft}
              onChange={(event) => setReplyDraft(event.target.value)}
              placeholder={t("admin.feedback.reply_placeholder")}
              maxLength={4000}
            />
          </label>
          <div className="admin-fb-detail-actions">
            {next ? (
              <button
                type="button"
                className="btn btn-sm"
                disabled={updateStatus.isPending}
                onClick={() => updateStatus.mutate({ id: selected.id, status: next.next })}
              >
                {next.label}
              </button>
            ) : null}
            <button type="submit" className="btn btn-primary btn-sm" disabled={reply.isPending || !replyDraft.trim()}>
              {reply.isPending ? <span className="spinner dark" /> : null}
              {t("admin.feedback.send")}
            </button>
          </div>
        </form>
      </div>
    );
  };

  return (
    <div className="admin-panel">
      <div className="admin-panel-head">
        <div>
          <h3>{t("admin.feedback.title")}</h3>
          <p>{t("admin.feedback.flow")}</p>
        </div>
      </div>

      <div className="admin-fb-filters" role="tablist" aria-label={t("admin.feedback.title")}>
        {filterKeys.map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={filter === key}
            className={`admin-fb-filter ${filter === key ? "active" : ""}`}
            onClick={() => setFilter(key)}
          >
            {filterLabel(key)}
            <span>{counts[key]}</span>
          </button>
        ))}
      </div>

      {query.isLoading ? (
        <div className="admin-loading"><span className="spinner" /></div>
      ) : query.isError ? (
        <div className="admin-error">
          <span>{(query.error as Error)?.message || t("common.unknown_error")}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void query.refetch()}>
            {t("common.retry")}
          </button>
        </div>
      ) : !rows.length ? (
        <AdminEmpty title={t("admin.feedback.empty")} desc={t("admin.feedback.empty_desc")} />
      ) : isNarrow && mobileDetail && selected ? (
        renderDetail()
      ) : (
        <div className="admin-fb-layout">
          <div className="admin-fb-col">
            {filtered.length ? renderList() : <div className="admin-fb-detail admin-fb-detail--empty">{t("admin.feedback.empty")}</div>}
          </div>
          <div className="admin-fb-col admin-fb-col--detail">{renderDetail()}</div>
        </div>
      )}
    </div>
  );
}

export function AdminSection() {
  const { t } = useAccount();
  const [tab, setTab] = useState<AdminTab>("models");
  const tabs: { key: AdminTab; label: string }[] = [
    { key: "models", label: t("settings.admin.models") },
    { key: "announcements", label: t("settings.admin.announcements") },
    { key: "feedback", label: t("settings.admin.feedback") },
  ];
  return (
    <div className="admin-section">
      <div className="admin-subtabs" role="tablist" aria-label={t("settings.section.admin")}>
        {tabs.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            className={`admin-subtab ${tab === item.key ? "active" : ""}`}
            onClick={() => setTab(item.key)}
          >
            {item.label}
          </button>
        ))}
      </div>
      {tab === "models" ? <PlatformModelsPanel /> : null}
      {tab === "announcements" ? <AnnouncementsPanel /> : null}
      {tab === "feedback" ? <FeedbackPanel /> : null}
    </div>
  );
}
