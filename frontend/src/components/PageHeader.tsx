import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useAccount } from "../lib/account";

export function PageHeader({
  title,
  subtitle,
  actions,
  back,
}: {
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  back?: string;
}) {
  const { t } = useAccount();
  const navigate = useNavigate();
  return (
    <div className="page-header">
      <div>
        {back ? (
          <button className="btn btn-ghost btn-sm" style={{ marginBottom: 8 }} onClick={() => navigate(back)}>
            {t("common.back_arrow")}
          </button>
        ) : null}
        <h1 className="page-title">{title}</h1>
        {subtitle ? <p className="page-subtitle">{subtitle}</p> : null}
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </div>
  );
}

export function EmptyState({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="empty-state">
      <span className="empty-state-icon" aria-hidden="true">
        <svg
          viewBox="0 0 24 24"
          width="20"
          height="20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M4 7.5A1.5 1.5 0 0 1 5.5 6h13A1.5 1.5 0 0 1 20 7.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 16.5z" />
          <path d="M4 13h4l1.5 2h5L16 13h4" />
        </svg>
      </span>
      <strong>{title}</strong>
      {hint ? <span className="empty-state-hint">{hint}</span> : null}
    </div>
  );
}
