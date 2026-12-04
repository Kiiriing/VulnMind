import { useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { useAuth } from "../lib/context";
import { ThemeToggle } from "../lib/theme";

export default function LoginPage() {
  const { user, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("admin@vulnhunter.local");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  if (user) return <Navigate to="/agent" replace />;

  const target = (location.state as { from?: string } | null)?.from || "/agent";

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      if (mode === "register") {
        await api.register(email, name, password);
        await login(email, password);
        navigate(target, { replace: true });
      } else {
        await login(email, password);
        navigate(target, { replace: true });
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-wrap">
      <form className="login-card" onSubmit={submit}>
        <div className="login-brand">
          <div className="brand-mark">VH</div>
          <div className="brand-text">
            <strong>VulnHunter AI</strong>
            <span>自主安全审查与补丁工作台</span>
          </div>
          <ThemeToggle className="login-theme-toggle" />
        </div>
        <h1 className="login-title">{mode === "login" ? "登录工作台" : "创建账号"}</h1>
        <p className="login-sub">
          {mode === "login"
            ? "使用邮箱登录，继续你的审查与修复记录。"
            : "注册后会创建独立的工作空间与模型配置。"}
        </p>

        <div className="field">
          <label className="field-label">邮箱</label>
          <input
            className="input"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoComplete="username"
            required
          />
        </div>
        {mode === "register" ? (
          <div className="field">
            <label className="field-label">显示名称</label>
            <input className="input" value={name} onChange={(event) => setName(event.target.value)} />
          </div>
        ) : null}
        <div className="field">
          <label className="field-label">密码</label>
          <input
            className="input"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete={mode === "login" ? "current-password" : "new-password"}
            minLength={mode === "register" ? 8 : undefined}
            required
          />
        </div>

        {error ? <div className="error-text">{error}</div> : null}

        <button className="btn btn-primary btn-block" type="submit" disabled={busy} style={{ marginTop: 8 }}>
          {busy ? <span className="spinner dark" /> : null}
          {mode === "login" ? "登录" : "注册并进入"}
        </button>

        <button
          type="button"
          className="btn btn-ghost btn-block"
          style={{ marginTop: 6 }}
          onClick={() => {
            setMode(mode === "login" ? "register" : "login");
            setError("");
          }}
        >
          {mode === "login" ? "没有账号？创建" : "已有账号，返回登录"}
        </button>

        <div className="login-hint">
          首次部署会自动创建管理员：<span className="mono">admin@vulnhunter.local</span> /{" "}
          <span className="mono">admin12345</span>。登录后请先在「模型设置」中配置 API。
        </div>
      </form>
    </div>
  );
}
