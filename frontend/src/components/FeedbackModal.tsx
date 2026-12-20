import { useEffect, useState, type FormEvent } from "react";
import { useLocation } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ApiError, api } from "../api/client";
import type { FeedbackItem, FeedbackKind } from "../api/types";
import { useAuth } from "../lib/context";
import { useAccount } from "../lib/account";
import { DialogShell } from "./Modal";

const KINDS: FeedbackKind[] = ["bug", "suggestion", "other"];

export function FeedbackModal() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const location = useLocation();
  const { feedbackOpen, closeFeedback, openMessages, t, refreshAccount } = useAccount();

  const [kind, setKind] = useState<FeedbackKind>("bug");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [errors, setErrors] = useState<{ title?: string; body?: string; form?: string }>({});
  const [receipt, setReceipt] = useState<FeedbackItem | null>(null);

  // 只附带当前页面路径，排除查询参数和锚点，也不收集源码、密钥或对话内容。
  const pagePath = location.pathname || "/";

  useEffect(() => {
    if (!feedbackOpen) return;
    setKind("bug");
    setTitle("");
    setBody("");
    setErrors({});
    setReceipt(null);
  }, [feedbackOpen]);

  const mutation = useMutation({
    mutationFn: (payload: { kind: string; title: string; body: string; page_path: string }) =>
      api.feedback.create(payload),
    onSuccess: async (data) => {
      setReceipt(data);
      const userId = user?.id ?? "";
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["feedback-mine", userId] }),
        refreshAccount(),
      ]);
    },
    onError: (error) => {
      setErrors({
        form: error instanceof ApiError ? error.message : t("common.unknown_error"),
      });
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const nextErrors: { title?: string; body?: string; form?: string } = {};
    if (!title.trim()) nextErrors.title = t("feedback.required");
    if (!body.trim()) nextErrors.body = t("feedback.required");
    setErrors(nextErrors);
    if (nextErrors.title || nextErrors.body) return;
    mutation.mutate({
      kind,
      title: title.trim(),
      body: body.trim(),
      page_path: pagePath,
    });
  };

  const handleClose = () => closeFeedback();

  const handleViewMine = () => {
    closeFeedback();
    window.setTimeout(() => openMessages("feedback"), 0);
  };

  return (
    <DialogShell
      open={feedbackOpen}
      onClose={handleClose}
      className="feedback-dialog"
      labelledBy="feedback-title"
      initialFocusSelector="[data-autofocus]"
      dismissOnBackdrop={!mutation.isPending}
    >
      <div className="dialog-head">
        <div className="dialog-title-group">
          <span className="dialog-eyebrow">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 4h14a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9l-4 4z" />
              <path d="M12 8v4M12 14.5v.2" />
            </svg>
            {t("app.feedback_cta")}
          </span>
          <h2 id="feedback-title">{receipt ? t("feedback.success_title") : t("feedback.title")}</h2>
          <p className="dialog-subtitle">{receipt ? t("feedback.receipt") : t("feedback.subtitle")}</p>
        </div>
        <button type="button" className="dialog-close" onClick={handleClose} aria-label={t("common.close")}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
            <path d="M5 5l14 14M19 5 5 19" />
          </svg>
        </button>
      </div>

      {receipt ? (
        <div className="feedback-receipt">
          <span className="feedback-receipt-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M5 12.5l4.2 4.2L19 6.8" />
            </svg>
          </span>
          <p className="feedback-receipt-text">
            {t("feedback.success_body", { id: receipt.id.slice(0, 8).toUpperCase() })}
          </p>
          <div className="feedback-receipt-meta">
            <span className="status-pill status-pill--info">{t(`notifications.kind.${receipt.kind}`)}</span>
            <span className="status-pill">{t(`notifications.status.${receipt.status}`)}</span>
          </div>
          <div className="dialog-actions feedback-receipt-actions">
            <button type="button" className="btn btn-primary" onClick={handleViewMine} data-autofocus>
              {t("feedback.view_mine")}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setReceipt(null);
                setTitle("");
                setBody("");
                setKind("bug");
                setErrors({});
              }}
            >
              {t("feedback.continue")}
            </button>
          </div>
        </div>
      ) : (
        <form className="feedback-form" onSubmit={submit} noValidate>
          <div className="feedback-kind-row" role="radiogroup" aria-label={t("feedback.kind")}>
            {KINDS.map((item) => (
              <button
                key={item}
                type="button"
                role="radio"
                aria-checked={kind === item}
                className={`feedback-kind ${kind === item ? "selected" : ""}`}
                onClick={() => setKind(item)}
              >
                {t(`feedback.type.${item}`)}
              </button>
            ))}
          </div>

          <label className="form-field">
            <span className="form-label">
              {t("feedback.title_label")}
              <em>{t("common.required")}</em>
            </span>
            <input
              className={`agent-input ${errors.title ? "has-error" : ""}`}
              value={title}
              onChange={(event) => {
                setTitle(event.target.value);
                if (errors.title) setErrors((prev) => ({ ...prev, title: undefined }));
              }}
              placeholder={t("feedback.title_placeholder")}
              maxLength={200}
              data-autofocus
              aria-invalid={Boolean(errors.title)}
            />
            {errors.title ? <span className="field-error">{errors.title}</span> : null}
          </label>

          <label className="form-field">
            <span className="form-label">
              {t("feedback.body_label")}
              <em>{t("common.required")}</em>
            </span>
            <textarea
              className={`agent-input feedback-textarea ${errors.body ? "has-error" : ""}`}
              value={body}
              onChange={(event) => {
                setBody(event.target.value);
                if (errors.body) setErrors((prev) => ({ ...prev, body: undefined }));
              }}
              placeholder={t("feedback.body_placeholder")}
              rows={5}
              maxLength={4000}
              aria-invalid={Boolean(errors.body)}
            />
            <span className="feedback-counter">{body.length} / 4000</span>
            {errors.body ? <span className="field-error">{errors.body}</span> : null}
          </label>

          <div className="feedback-page-box">
            <div className="feedback-page-head">
              <span>{t("feedback.page_auto_label")}</span>
              <span className="feedback-page-auto">{t("feedback.page_auto")}</span>
            </div>
            <code>{pagePath}</code>
          </div>

          {errors.form ? <div className="feedback-form-error" role="alert">{errors.form}</div> : null}

          <div className="dialog-actions">
            <button type="button" className="btn btn-ghost" onClick={handleClose} disabled={mutation.isPending}>
              {t("feedback.cancel")}
            </button>
            <button type="submit" className="btn btn-primary" disabled={mutation.isPending}>
              {mutation.isPending ? t("feedback.submitting") : t("feedback.submit")}
            </button>
          </div>
        </form>
      )}
    </DialogShell>
  );
}
