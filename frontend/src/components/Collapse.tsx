import { useEffect, useState } from "react";
import type { ReactNode } from "react";

type CollapseProps = {
  open: boolean;
  children: ReactNode;
  className?: string;
  duration?: number;
};

/**
 * 高度自适应的展开/收起过渡容器。
 * 收起动画结束后才卸载内容，避免内容瞬间消失导致生硬。
 */
export function Collapse({ open, children, className = "", duration = 240 }: CollapseProps) {
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    if (open) {
      setMounted(true);
      // 下一帧再切到展开态，确保挂载后能触发过渡动画。
      const frame = window.requestAnimationFrame(() => setShown(true));
      return () => window.cancelAnimationFrame(frame);
    }
    setShown(false);
    const timer = window.setTimeout(() => setMounted(false), duration);
    return () => window.clearTimeout(timer);
  }, [open, duration]);

  if (!mounted) return null;
  return (
    <div className={`collapse ${shown ? "open" : ""} ${className}`.trim()}>
      <div className="collapse-inner">{children}</div>
    </div>
  );
}
