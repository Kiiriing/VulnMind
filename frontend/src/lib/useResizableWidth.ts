import { useCallback, useRef, useState } from "react";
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
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

export function useResizableWidth({ initial, min, max, storageKey, invert = false, axis = "x" }: Options) {
  const [width, setWidth] = useState(() => {
    const stored = Number(window.localStorage.getItem(storageKey));
    return Number.isFinite(stored) && stored > 0 ? clamp(stored, min, max) : initial;
  });
  const [dragging, setDragging] = useState(false);
  const latest = useRef(width);
  latest.current = width;

  const persist = (value: number) => window.localStorage.setItem(storageKey, String(Math.round(value)));

  const reset = useCallback(() => {
    setWidth(initial);
    persist(initial);
  }, [initial, storageKey]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      event.preventDefault();
      const startPos = axis === "y" ? event.clientY : event.clientX;
      const startWidth = latest.current;
      const bodyClass = axis === "y" ? "row-resizing" : "col-resizing";
      setDragging(true);
      document.body.classList.add(bodyClass);

      const onMove = (moveEvent: PointerEvent) => {
        const pos = axis === "y" ? moveEvent.clientY : moveEvent.clientX;
        const delta = pos - startPos;
        setWidth(clamp(invert ? startWidth - delta : startWidth + delta, min, max));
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
    [axis, invert, max, min],
  );

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      const decreaseKey = axis === "y" ? "ArrowUp" : "ArrowLeft";
      const increaseKey = axis === "y" ? "ArrowDown" : "ArrowRight";
      if (event.key !== decreaseKey && event.key !== increaseKey) return;
      event.preventDefault();
      const step = event.key === increaseKey ? 16 : -16;
      const next = clamp(invert ? latest.current - step : latest.current + step, min, max);
      setWidth(next);
      persist(next);
    },
    [axis, invert, max, min],
  );

  return { width, dragging, onPointerDown, onKeyDown, reset };
}
