import { useState } from "react";
import type { FormEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { useAuth } from "../lib/context";
import { useAccount } from "../lib/account";
import { landingTarget, markReachedAgent, readResume } from "../lib/resume";
import { ThemeToggle } from "../lib/theme";
import { VhLogo } from "./VhLogo";
import s from "./AgentLogin.module.css";

const DEFAULT_ADMIN_EMAIL = "admin@vulnhunter.local";

function ShieldIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3.2 19 6v5.5c0 4.4-2.9 7.7-7 9.3-4.1-1.6-7-4.9-7-9.3V6l7-2.8Z" />
      <path d="m8.8 12 2.2 2.2 4.2-4.4" />
    </svg>
  );
}

function EvidenceIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 4.5h9.5L19 9v10.5H5z" />
      <path d="M14 4.5V9h5" />
      <path d="M8.2 13h7.6M8.2 16.2h5.2" />
    </svg>
  );
}

function PatchIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 7h16M4 17h16" />
      <path d="M9 4v6M15 14v6" />
      <path d="m7 8 2 2 2-2M13 16l2-2 2 2" />
    </svg>
  );
}

/**
 * 登录 / 注册视图（/login）：
 * 左侧产品说明 + 右侧账号表单，沿用当前设计配色。
 * 登录后按有效回跳地址、账号上次业务页、/agent 的顺序落地。
 */
export function AgentLogin() {
  const { login } = useAuth();
  const { t } = useAccount();
  const navigate = useNavigate();
  const location = useLocation();
  const initialMode =
    (location.state as { mode?: string } | null)?.mode === "register" ? "register" : "login";
  const [mode, setMode] = useState<"login" | "register">(initialMode);
  const [email, setEmail] = useState(DEFAULT_ADMIN_EMAIL);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  function switchMode(next: "login" | "register") {
    if (next === mode) return;
    setError("");
    setPassword("");
    if (next === "register" && email === DEFAULT_ADMIN_EMAIL) setEmail("");
    if (next === "login" && !email.trim()) setEmail(DEFAULT_ADMIN_EMAIL);
    setMode(next);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (!email.trim() || !password) {
      setError(t("login.error_missing"));
      return;
    }
    setBusy(true);
    try {
      if (mode === "register") {
        await api.register(email.trim(), name.trim(), password);
      }
      const me = await login(email.trim(), password);
      // 首次在登录页完成的账号直接标记已进入，避免登录后又重播欢迎页。
      if (!readResume(me.id)?.reachedAgent) markReachedAgent(me.id);
      const rawFrom = (location.state as { from?: string } | null)?.from ?? null;
      navigate(landingTarget(me.id, rawFrom), { replace: true });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={s.page}>
      <div className={s.backdrop} aria-hidden="true">
        <div className={s.backdropGrid} />
        <div className={s.backdropGlow} />
        <VhLogo className={s.backdropGhost} />
      </div>
      <aside className={s.hero} aria-label={t("login.hero_aria")}>
        <div className={s.heroContent}>
          <div className={s.heroBrand}>
            <VhLogo className={s.heroLogo} />
            <span>VulnHunter AI</span>
            <em>AI SECURITY</em>
          </div>

          <div className={s.heroCopy}>
            <p className={s.eyebrow}>
              <i />
              AUTONOMOUS SECURITY REVIEW
            </p>
            <p className={s.heroTitle}>
              {t("login.hero_title_a")}
              <br />
              <span>{t("login.hero_title_b")}</span>
            </p>
            <p className={s.heroText}>{t("login.hero_text")}</p>
            <ul className={s.features}>
              <li>
                <span className={s.featureIcon}>
                  <ShieldIcon />
                </span>
                <div>
                  <strong>{t("login.feature.sandbox_title")}</strong>
                  <span>{t("login.feature.sandbox_desc")}</span>
                </div>
              </li>
              <li>
                <span className={s.featureIcon}>
                  <EvidenceIcon />
                </span>
                <div>
                  <strong>{t("login.feature.evidence_title")}</strong>
                  <span>{t("login.feature.evidence_desc")}</span>
                </div>
              </li>
              <li>
                <span className={s.featureIcon}>
                  <PatchIcon />
                </span>
                <div>
                  <strong>{t("login.feature.patch_title")}</strong>
                  <span>{t("login.feature.patch_desc")}</span>
                </div>
              </li>
            </ul>
          </div>

          <div className={s.heroFoot}>
            <span className={s.heroStatus}>
              <i />
              {t("login.hero_status")}
            </span>
            <span>{t("login.hero_legal")}</span>
          </div>
        </div>
      </aside>

      <main className={s.panel}>
        <div className={s.formWrap}>
          <form className={s.card} onSubmit={submit} noValidate>
            <div className={s.cardTop}>
              <div className={s.cardBrand}>
                <VhLogo className={s.cardLogo} />
                <span>VulnHunter AI</span>
              </div>
              <ThemeToggle />
            </div>

            <div className={s.modeTabs} role="group" aria-label={t("login.tabs_aria")}>
              <button
                type="button"
                className={mode === "login" ? s.modeActive : undefined}
                aria-pressed={mode === "login"}
                onClick={() => switchMode("login")}
              >
                {t("login.tab.login")}
              </button>
              <button
                type="button"
                className={mode === "register" ? s.modeActive : undefined}
                aria-pressed={mode === "register"}
                onClick={() => switchMode("register")}
              >
                {t("login.tab.register")}
              </button>
            </div>

            <h1 className={s.title}>{t(mode === "login" ? "login.title.login" : "login.title.register")}</h1>
            <p className={s.subtitle}>
              {t(mode === "login" ? "login.subtitle.login" : "login.subtitle.register")}
            </p>

            <div className={s.fields}>
              <label className={s.field}>
                <span className={s.label}>{t("login.email")}</span>
                <input
                  className={`${s.input} ${error ? s.inputError : ""}`}
                  type="email"
                  autoComplete="email"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  aria-invalid={error ? true : undefined}
                  required
                />
              </label>
              {mode === "register" ? (
                <label className={s.field}>
                  <span className={s.label}>{t("login.name")}</span>
                  <input
                    className={s.input}
                    type="text"
                    autoComplete="name"
                    placeholder={t("login.name_placeholder")}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
              ) : null}
              <label className={s.field}>
                <span className={s.label}>{t("login.password")}</span>
                <input
                  className={`${s.input} ${error ? s.inputError : ""}`}
                  type="password"
                  autoComplete={mode === "login" ? "current-password" : "new-password"}
                  placeholder={t(
                    mode === "login"
                      ? "login.password_placeholder.login"
                      : "login.password_placeholder.register",
                  )}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  aria-invalid={error ? true : undefined}
                  required
                />
              </label>
            </div>

            {error ? (
              <div className={s.error} role="alert">
                {error}
              </div>
            ) : null}

            <div className={s.actions}>
              <button className={`btn btn-primary btn-block ${s.submit}`} type="submit" disabled={busy}>
                {busy
                  ? t("login.busy")
                  : t(mode === "login" ? "login.submit.login" : "login.submit.register")}
              </button>
            </div>

            {mode === "login" ? (
              <div className={s.hint}>
                <span className={s.hintLabel}>{t("login.admin_title")}</span>
                <span className={s.hintCreds}>
                  <code>{DEFAULT_ADMIN_EMAIL}</code>
                  <span>/</span>
                  <code>admin12345</code>
                </span>
              </div>
            ) : (
              <div className={s.hint}>
                <span>{t("login.admin_hint")}</span>
              </div>
            )}
          </form>
        </div>

        <footer className={s.panelFoot}>
          <span>{t("login.footer_product")}</span>
          <span>{t("login.footer_scope")}</span>
        </footer>
      </main>
    </div>
  );
}
