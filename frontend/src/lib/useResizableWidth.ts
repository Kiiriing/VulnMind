import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";

interface Options {
  initial: number;
  min: number;
  max: number;
  storageKey: string;
  /** 为 true 时向左拖拽会增大宽度，用于右侧面板 */
  invert?: boolean;
  /** 拖拽方向，默认横向；纵向上用于上下分栏 */
  axis?: "x" | "y";
  /** 无用户偏好时，按视口宽度给出默认尺寸 */
  responsiveInitial?: (viewport: number) => number;
  /** 按视口宽度计算当前可用上限（不写入偏好） */
  maxForViewport?: (viewport: number) => number;
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

export function useResizableWidth({
  initial,
  min,
  max,
  storageKey,
  invert = false,
  axis = "x",
  responsiveInitial,
  maxForViewport,
}: Options) {
  const [viewport, setViewport] = useState(() =>
    axis === "y" ? window.innerHeight : window.innerWidth,
  );
  // null 表示没有用户偏好，使用当前断点的默认值。
  const [preferred, setPreferred] = useState<number | null>(() => {
    try {
      const stored = Number(window.localStorage.getItem(storageKey));
      return Number.isFinite(stored) && stored > 0 ? stored : null;
    } catch {
      return null;
    }
  });
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const onResize = () =>
      setViewport(axis === "y" ? window.innerHeight : window.innerWidth);
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
    };
  }, [axis]);

  const effectiveMax = Math.max(
    min,
    Math.min(max, maxForViewport ? maxForViewport(viewport) : max),
  );
  const fallback = responsiveInitial ? responsiveInitial(viewport) : initial;
  const width = clamp(preferred ?? fallback, min, effectiveMax);
  const latest = useRef(width);
  latest.current = width;

  const persist = (value: number | null) => {
    try {
      if (value == null) window.localStorage.removeItem(storageKey);
      else window.localStorage.setItem(storageKey, String(Math.round(value)));
    } catch {
      // 存储不可用时仍可继续拖拽与操作
    }
  };

  const reset = useCallback(() => {
    setPreferred(null);
    persist(null);
  }, [storageKey]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      event.preventDefault();
      const startPos = axis === "y" ? event.clientY : event.clientX;
      const startWidth = latest.current;
      const bodyClass = axis === "y" ? "row-resizing" : "col-resizing";
      setDragging(true);
      document.body.classList.add(bodyClass);

      const currentMax = Math.max(
        min,
        Math.min(max, maxForViewport ? maxForViewport(window.innerWidth) : max),
      );

      const onMove = (moveEvent: PointerEvent) => {
        const pos = axis === "y" ? moveEvent.clientY : moveEvent.clientX;
        const delta = pos - startPos;
        setPreferred(clamp(invert ? startWidth - delta : startWidth + delta, min, currentMax));
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        document.body.classList.remove(bodyClass);
        setDragging(false);
        persist(latest.current);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [axis, invert, max, maxForViewport, min],
  );

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      const decreaseKey = axis === "y" ? "ArrowUp" : "ArrowLeft";
      const increaseKey = axis === "y" ? "ArrowDown" : "ArrowRight";
      if (event.key !== decreaseKey && event.key !== increaseKey) return;
      event.preventDefault();
      const step = event.key === increaseKey ? 16 : -16;
      const next = clamp(invert ? latest.current - step : latest.current + step, min, effectiveMax);
      setPreferred(next);
      persist(next);
    },
    [axis, effectiveMax, invert, min],
  );

  return { width, dragging, onPointerDown, onKeyDown, reset };
}
