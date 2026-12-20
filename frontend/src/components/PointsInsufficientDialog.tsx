import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ApiError } from "../api/client";
import { useAccount } from "../lib/account";
import { DialogShell } from "./Modal";

interface PointsInsufficientDialogProps {
  open: boolean;
  onClose: () => void;
  onResolved?: () => void;
}

/** 积分不足提示：仅提供签到与切换个人 API 入口，不自动切换模型来源。 */
export function PointsInsufficientDialog({ open, onClose, onResolved }: PointsInsufficientDialogProps) {
  const navigate = useNavigate();
  const { t, overview, checkIn, switchModelSource, refreshAccount } = useAccount();
  const [busy, setBusy] = useState<"checkin" | "switch" | "">("");
  const [error, setError] = useState("");

  const balance = overview?.points.balance ?? 0;
  const checkedIn = Boolean(overview?.points.checked_in_today);
  const personalConfigured = Boolean(overview?.model.personal_configured);

  const handleCheckin = async () => {
    if (busy) return;
    setError("");
    setBusy("checkin");
    try {
      await checkIn();
      onClose();
      onResolved?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("menu.checkin_failed"));
    } finally {
      setBusy("");
    }
  };

  const handleSwitch = async () => {
    if (busy) return;
    setError("");
    setBusy("switch");
    try {
      if (personalConfigured) {
        await switchModelSource("personal");
        onClose();
        onResolved?.();
        return;
      }
      onClose();
      navigate("/settings?section=model");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("menu.model_switch_failed"));
      await refreshAccount();
    } finally {
      setBusy("");
    }
  };

  return (
    <DialogShell
      open={open}
      onClose={onClose}
      className="dialog-points"
      labelledBy="points-insufficient-title"
      initialFocusSelector="[data-autofocus]"
    >
      <div className="dialog-card points-dialog">
        <div className="points-dialog-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="8.5" />
            <path d="M12 7.5v5.5M12 16.2v.3" />
          </svg>
        </div>
        <h2 id="points-insufficient-title" className="dialog-title">
          {t("points.insufficient_title")}
        </h2>
        <p className="dialog-desc">{t("points.insufficient_desc")}</p>
        <div className="points-dialog-meta">
          <span>{t("points.remain_balance", { balance })}</span>
          <span className={`chip ${checkedIn ? "chip-success" : "chip-warn"} no-dot`}>
            {checkedIn ? t("profile.checked_in") : t("menu.checkin_ready")}
          </span>
        </div>
        {error ? <div className="points-dialog-error" role="alert">{error}</div> : null}
        <div className="dialog-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={Boolean(busy)}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void handleSwitch()}
            disabled={Boolean(busy)}
          >
            {personalConfigured ? t("points.switch_personal") : t("points.configure_personal")}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-autofocus
            onClick={() => void handleCheckin()}
            disabled={Boolean(busy) || checkedIn}
          >
            {checkedIn ? t("profile.checked_in") : t("points.go_checkin")}
          </button>
        </div>
      </div>
    </DialogShell>
  );
}
