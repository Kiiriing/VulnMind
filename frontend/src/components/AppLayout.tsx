import type { CSSProperties, ReactNode } from "react";
import { NavLink } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import { useAuth, useHealth } from "../lib/context";
import { ThemeToggle } from "../lib/theme";
import { useResizableWidth } from "../lib/useResizableWidth";
import { useTableLabels } from "../lib/useTableLabels";

const ICONS: Record<string, ReactNode> = {
  agent: (
    <>
      <path d="M4 5h16v11H9l-5 4z" />
      <path d="M8 9h8M8 12h5" />
    </>
  ),
  workspace: (
    <path d="M3 3h7v7H3zM14 3h7v4h-7zM14 10h7v7h-7zM3 13h7v4H3z" />
  ),
  scans: <path d="M3 4h18v4H3zM3 11h18v4H3zM3 18h12v3H3z" />,
  sources: <path d="M4 3h10l6 6v12H4zM14 3v6h6" />,
  patches: <path d="M12 3v6m0 0 3-3m-3 3L9 6M5 14h14v7H5z" />,
  verification: <path d="M4 5h16v14H4zM8 13l3 3 5-6" />,
  usage: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M8.5 9.5h7M12 9.5V16" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1" />
    </>
  ),
};

function Icon({ name }: { name: string }) {
  return (
    <svg
      className="nav-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {ICONS[name]}
    </svg>
  );
}

interface NavEntry {
  to: string;
  label: string;
  icon: string;
  badge?: number;
}

export function AppLayout({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  useTableLabels();
  const { health } = useHealth();
  const overview = useQuery({
    queryKey: ["overview"],
    queryFn: api.overview,
    // 概览只是导航角标，没必要高频刷新；降低频率可减少每个在线页面带来的数据库查询。
    refetchInterval: 20000,
    refetchIntervalInBackground: false,
    staleTime: 15000,
  });

  const data = overview.data;
  const workspaceNav: NavEntry[] = [
    { to: "/agent", label: "AI 挖掘", icon: "agent" },
    { to: "/workspace", label: "问题工作台", icon: "workspace", badge: data?.findings_open },
  ];
  const auditNav: NavEntry[] = [
    { to: "/scans", label: "审查任务", icon: "scans", badge: data?.scans },
    { to: "/sources", label: "源码库", icon: "sources", badge: data?.sources },
  ];
  const fixNav: NavEntry[] = [
    { to: "/patches", label: "补丁管理", icon: "patches", badge: data?.patches_pending },
    { to: "/verification", label: "本地验证", icon: "verification" },
  ];
  const systemNav: NavEntry[] = [
    { to: "/usage", label: "Token 用量", icon: "usage" },
    { to: "/settings", label: "模型设置", icon: "settings" },
  ];

  const sandbox = health?.sandbox;
  const sandboxLabel = sandbox
    ? sandbox.mode === "docker"
      ? "Docker 沙箱就绪"
      : "本地工具模式"
    : "状态检测中";

  const sidebar = useResizableWidth({
    initial: 236,
    min: 190,
    max: 360,
    storageKey: "vh.sidebarWidth",
  });

  return (
    <div
      className="app-shell"
      style={{ "--sidebar-width": `${sidebar.width}px` } as CSSProperties}
    >
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">VH</div>
          <div className="brand-text">
            <strong>VulnHunter AI</strong>
            <span>自主安全审查</span>
          </div>
        </div>

        <div className="nav-scroll">
          <NavGroup label="工作台" items={workspaceNav} />
          <NavGroup label="审查" items={auditNav} />
          <NavGroup label="修复" items={fixNav} />
          <NavGroup label="系统" items={systemNav} />
        </div>

        <div className="sidebar-footer">
          <span
            className={`status-dot ${sandbox?.mode === "docker" ? "" : "warn"}`}
            title={sandboxLabel}
          />
          <span className="sidebar-status-label" title={sandbox?.image}>
            {sandboxLabel}
          </span>
          <ThemeToggle />
          <button className="sidebar-user" onClick={logout} title={`${user?.email ?? ""} · 退出登录`}>
            <span className="sidebar-user-text">退出</span>
            <svg
              className="sidebar-user-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M15 4h4v16h-4M10 8l-4 4 4 4M6 12h9" />
            </svg>
          </button>
        </div>

        <div
          className={`sidebar-resizer ${sidebar.dragging ? "dragging" : ""}`}
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整侧边栏宽度"
          title="拖动调整宽度，双击恢复默认"
          tabIndex={0}
          onPointerDown={sidebar.onPointerDown}
          onKeyDown={sidebar.onKeyDown}
          onDoubleClick={sidebar.reset}
        />
      </aside>
      <div className="main">{children}</div>
    </div>
  );
}

function NavGroup({ label, items }: { label: string; items: NavEntry[] }) {
  return (
    <div className="nav-group">
      <div className="nav-label">{label}</div>
      {items.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          className={({ isActive }) => `nav-item ${isActive ? "active" : ""}`}
          end={item.to === "/workspace"}
          title={item.label}
        >
          <Icon name={item.icon} />
          <span className="nav-text">{item.label}</span>
          {item.badge ? <span className="nav-badge">{item.badge}</span> : null}
        </NavLink>
      ))}
    </div>
  );
}
