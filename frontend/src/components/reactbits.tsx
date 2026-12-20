/**
 * 轻量 React Bits 组件适配层：
 * - CountUp（数字滚动）
 * - AnimatedList（交错入场列表）
 * - SpotlightCard（指针跟随的细描边高光）
 * - ClickSpark（签到点击时的短暂火花）
 * 原组件思路来自 DavidHDev/react-bits，这里改为无额外运行时依赖、适配本项目主题与减少动态效果设置的实现。
 */
import {
  useCallback,
  useEffect,
  useRef,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";

function motionReduced(): boolean {
  try {
    return (
      document.documentElement.dataset.reduceMotion === "true" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  } catch {
    return false;
  }
}

function formatNumber(value: number, decimals: number, separator: string): string {
  const fixed = value.toFixed(decimals);
  const [intPart, fracPart] = fixed.split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, separator);
  return fracPart ? `${grouped}.${fracPart}` : grouped;
}

export function CountUp({
  to,
  from = 0,
  duration = 0.9,
  delay = 0,
  decimals = 0,
  separator = ",",
  className = "",
  ariaLabel,
}: {
  to: number;
  from?: number;
  duration?: number;
  delay?: number;
  decimals?: number;
  separator?: string;
  className?: string;
  ariaLabel?: string;
}) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const previous = useRef<number>(from);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const start = previous.current;
    const target = Number.isFinite(to) ? to : 0;
    if (motionReduced()) {
      el.textContent = formatNumber(target, decimals, separator);
      previous.current = target;
      return;
    }
    const state = { value: start };
    el.textContent = formatNumber(start, decimals, separator);
    const tween = gsap.to(state, {
      value: target,
      duration,
      delay,
      ease: "power3.out",
      onUpdate: () => {
        el.textContent = formatNumber(state.value, decimals, separator);
      },
      onComplete: () => {
        el.textContent = formatNumber(target, decimals, separator);
      },
    });
    previous.current = target;
    return () => {
      tween.kill();
    };
  }, [to, duration, delay, decimals, separator]);

  return (
    <span ref={ref} className={className} aria-label={ariaLabel} role={ariaLabel ? "img" : undefined}>
      {formatNumber(to, decimals, separator)}
    </span>
  );
}

export function AnimatedList<T>({
  items,
  renderItem,
  getKey,
  className = "",
  stagger = 0.04,
  empty,
}: {
  items: T[];
  renderItem: (item: T, index: number) => ReactNode;
  getKey: (item: T, index: number) => string;
  className?: string;
  stagger?: number;
  empty?: ReactNode;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const keys = items.map((item, index) => getKey(item, index)).join("|");
  const { contextSafe } = useGSAP({ scope: listRef });

  useEffect(() => {
    if (!listRef.current || motionReduced()) return;
    const children = Array.from(listRef.current.children) as HTMLElement[];
    if (!children.length) return;
    contextSafe(() => {
      gsap.fromTo(
        children,
        { autoAlpha: 0, y: 10 },
        {
          autoAlpha: 1,
          y: 0,
          duration: 0.34,
          stagger: Math.min(0.07, stagger),
          ease: "power2.out",
          clearProps: "transform,opacity,visibility",
        },
      );
    })();
  }, [keys, contextSafe]);

  if (!items.length) return <>{empty ?? null}</>;
  return (
    <div ref={listRef} className={`rb-list ${className}`.trim()}>
      {items.map((item, index) => (
        <div key={getKey(item, index)} className="rb-list-item">
          {renderItem(item, index)}
        </div>
      ))}
    </div>
  );
}

export function SpotlightCard({
  children,
  className = "",
  as: Tag = "div",
  style,
}: {
  children: ReactNode;
  className?: string;
  as?: "div" | "section" | "article";
  style?: CSSProperties;
}) {
  const ref = useRef<HTMLElement | null>(null);
  const handleMove = useCallback((event: MouseEvent<HTMLElement>) => {
    const node = ref.current;
    if (!node) return;
    const rect = node.getBoundingClientRect();
    node.style.setProperty("--spot-x", `${event.clientX - rect.left}px`);
    node.style.setProperty("--spot-y", `${event.clientY - rect.top}px`);
  }, []);
  return (
    <Tag
      ref={ref as never}
      className={`rb-spotlight ${className}`.trim()}
      style={style}
      onMouseMove={handleMove}
    >
      {children}
    </Tag>
  );
}

export function ClickSpark({
  children,
  className = "",
  color = "#e8a33d",
  count = 8,
}: {
  children: ReactNode;
  className?: string;
  color?: string;
  count?: number;
}) {
  const rootRef = useRef<HTMLSpanElement | null>(null);
  const seq = useRef(0);

  const burst = (event: MouseEvent<HTMLSpanElement>) => {
    const root = rootRef.current;
    if (!root || motionReduced()) return;
    const rect = root.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const id = ++seq.current;
    for (let i = 0; i < count; i += 1) {
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.35;
      const distance = 16 + Math.random() * 16;
      const dot = document.createElement("i");
      dot.className = "rb-spark-dot";
      dot.dataset.burst = String(id);
      dot.style.left = `${x}px`;
      dot.style.top = `${y}px`;
      dot.style.background = color;
      root.appendChild(dot);
      const animation = dot.animate(
        [
          { transform: "translate(-50%, -50%) scale(1)", opacity: 1 },
          {
            transform: `translate(calc(-50% + ${Math.cos(angle) * distance}px), calc(-50% + ${Math.sin(angle) * distance}px)) scale(0.2)`,
            opacity: 0,
          },
        ],
        { duration: 420 + Math.random() * 160, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
      animation.onfinish = () => dot.remove();
    }
  };

  return (
    <span ref={rootRef} className={`rb-clickspark ${className}`.trim()} onClick={burst}>
      {children}
    </span>
  );
}
