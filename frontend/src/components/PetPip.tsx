import { useCallback, useEffect, useRef, useState } from "react";
import type { PetEquipment } from "../api/types";
import { useAccount } from "../lib/account";
import { usePet } from "../lib/petRuntime";
import {
  DEFAULT_EQUIPMENT,
  outfitForEquipment,
  suppressedSlotForOutfit,
  type PetActionName,
  type PetEmote,
} from "../lib/petRules";
import { PetQuickMenu } from "./PetQuickMenu";

interface ManifestAction {
  frames: number[][];
  duration_ms: number;
  loop: boolean;
  anchor?: number[];
  mounts?: Record<string, number[]>;
}

interface PetManifest {
  version: number;
  frame_size: number;
  sheet: string;
  actions: Record<string, ManifestAction>;
}

interface PipAssets {
  manifest: PetManifest;
  image: HTMLImageElement;
}

const EXPECTED_FRAME_COUNTS: Record<PetActionName, number> = {
  breathe: 4,
  blink: 3,
  look: 6,
  tilt: 5,
  preen: 8,
  spread: 8,
  hop: 6,
  walk: 8,
  takeoff: 6,
  fly: 8,
  land: 6,
  eat: 10,
  pat: 6,
  yawn: 8,
  sleep: 6,
  wake: 5,
  celebrate: 10,
  wave: 6,
  shy: 6,
  grumpy: 6,
};

let assetsPromise: Promise<PipAssets | null> | null = null;

function loadPipAssets(): Promise<PipAssets | null> {
  if (assetsPromise) return assetsPromise;
  const request = (async () => {
    try {
      const response = await fetch("/pet/manifest.json");
      if (!response.ok) return null;
      const manifest = (await response.json()) as PetManifest;
      if (!manifest || typeof manifest !== "object" || !manifest.actions) return null;
      if (!manifest.sheet || !manifest.frame_size) return null;
      const image = new Image();
      image.decoding = "async";
      const loaded = await new Promise<boolean>((resolve) => {
        image.onload = () => resolve(true);
        image.onerror = () => resolve(false);
        image.src = manifest.sheet;
      });
      if (!loaded) return null;
      const fw = manifest.frame_size;
      for (const [name, spec] of Object.entries(manifest.actions)) {
        if (!spec || !Array.isArray(spec.frames) || !spec.frames.length) {
          delete manifest.actions[name];
          continue;
        }
        const expected = EXPECTED_FRAME_COUNTS[name as PetActionName];
        if (expected && spec.frames.length !== expected) {
          delete manifest.actions[name];
          continue;
        }
        const valid = spec.frames.every(
          (frame) =>
            Array.isArray(frame) &&
            frame.length === 4 &&
            frame[2] > 0 &&
            frame[3] > 0 &&
            frame[0] >= 0 &&
            frame[1] >= 0 &&
            frame[0] + frame[2] <= image.naturalWidth &&
            frame[1] + frame[3] <= image.naturalHeight,
        );
        if (!valid || !(spec.duration_ms > 0) || typeof spec.loop !== "boolean") {
          delete manifest.actions[name];
          continue;
        }
        if (!spec.frames.length) delete manifest.actions[name];
      }
      // 缺帧动作降级到呼吸；整套都缺失时返回 null 使用静态兜底。
      for (const name of Object.keys(EXPECTED_FRAME_COUNTS) as PetActionName[]) {
        if (!manifest.actions[name]) delete manifest.actions[name];
      }
      if (!Object.keys(manifest.actions).length) return null;
      void fw;
      return { manifest, image };
    } catch {
      return null;
    }
  })();
  assetsPromise = request;
  void request.then((result) => {
    if (!result && assetsPromise === request) assetsPromise = null;
  });
  return request;
}

export function PipStage({
  action,
  token,
  equipment,
  reduced = false,
  staticMode = false,
  emote = null,
  className = "",
  defer = false,
}: {
  action: PetActionName;
  token: number;
  equipment: PetEquipment;
  reduced?: boolean;
  staticMode?: boolean;
  emote?: PetEmote | null;
  className?: string;
  defer?: boolean;
}) {
  const { t } = useAccount();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [assets, setAssets] = useState<PipAssets | null>(null);
  const [failed, setFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  // 完整动作图集只在首次交互、键盘聚焦或实际装备时加载，避免空闲自动拉取大资源。
  const shouldLoad = !defer;
  const internalRef = useRef<{ action: PetActionName; token: number }>({ action, token });
  const startRef = useRef(0);
  const lastFrameRef = useRef(-1);

  useEffect(() => {
    if (!shouldLoad) return;
    let alive = true;
    setFailed(false);
    loadPipAssets().then((result) => {
      if (!alive) return;
      if (result) {
        setAssets(result);
        setFailed(false);
      } else {
        setFailed(true);
      }
    });
    return () => {
      alive = false;
    };
  }, [loadAttempt, shouldLoad]);

  const retryLoad = useCallback(() => {
    setAssets(null);
    setFailed(false);
    setLoadAttempt((value) => value + 1);
  }, []);

  useEffect(() => {
    internalRef.current = { action, token };
    startRef.current = performance.now();
    lastFrameRef.current = -1;
  }, [action, token]);

  const outfitId = outfitForEquipment(equipment);
  const suppressSlot = suppressedSlotForOutfit(outfitId);

  const drawFrame = useCallback(
    (currentAction: PetActionName, elapsed: number) => {
      if (!assets || !canvasRef.current) return;
      const ctx = canvasRef.current.getContext("2d");
      if (!ctx) return;
      const manifest = assets.manifest;
      const variantKey = outfitId ? `${currentAction}__${outfitId}` : null;
      const key =
        variantKey && manifest.actions[variantKey]
          ? variantKey
          : manifest.actions[currentAction]
            ? currentAction
            : "breathe";
      const spec = manifest.actions[key] ?? manifest.actions.breathe;
      if (!spec) return;
      const len = spec.frames.length;
      let index = 0;
      if (spec.loop) {
        const progress = (elapsed % spec.duration_ms) / spec.duration_ms;
        index = Math.min(len - 1, Math.max(0, Math.floor(progress * len)));
      } else {
        const progress = Math.min(1, elapsed / spec.duration_ms);
        index = Math.min(len - 1, Math.max(0, Math.floor(progress * len)));
      }
      const frame = spec.frames[index];
      if (!frame) return;
      const [sx, sy, sw, sh] = frame;
      const size = manifest.frame_size || 64;
      ctx.clearRect(0, 0, size, size);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(assets.image, sx, sy, sw, sh, 0, 0, size, size);
      lastFrameRef.current = index;
    },
    [assets, outfitId],
  );

  // 静态或减少动态时只绘制当前动作首帧。
  useEffect(() => {
    if (!assets) return;
    if (reduced || staticMode) {
      const current = internalRef.current.action;
      drawFrame(current, 0);
      return;
    }
    startRef.current = performance.now();
    lastFrameRef.current = -1;
    let raf = 0;
    let lastTime = performance.now();
    const loop = (now: number) => {
      const current = internalRef.current;
      if (document.visibilityState === "visible") {
        const variantKey = outfitId ? `${current.action}__${outfitId}` : null;
        const key =
          variantKey && assets.manifest.actions[variantKey] ? variantKey : current.action;
        const spec =
          assets.manifest.actions[key] ??
          assets.manifest.actions[current.action] ??
          assets.manifest.actions.breathe;
        if (spec) {
          const elapsed = now - startRef.current;
          drawFrame(current.action, elapsed);
          if (!spec.loop && elapsed >= spec.duration_ms) {
            if (current.action !== "breathe" && current.action !== "sleep") {
              const next = { action: "breathe" as PetActionName, token: current.token + 1 };
              internalRef.current = next;
              startRef.current = now;
              lastFrameRef.current = -1;
            }
          }
        }
      } else {
        // 页面隐藏时暂停计时，恢复后从当前动作重新计时。
        startRef.current += now - lastTime;
      }
      lastTime = now;
      raf = window.requestAnimationFrame(loop);
    };
    raf = window.requestAnimationFrame(loop);
    return () => window.cancelAnimationFrame(raf);
  }, [assets, reduced, staticMode, drawFrame, action, token, outfitId]);

  useEffect(() => {
    if (!assets) return;
    drawFrame(internalRef.current.action, 0);
  }, [assets, drawFrame]);

  const frameSize = assets?.manifest.frame_size || 64;
  return (
    <div className={`pip-stage ${className}`.trim()}>
      {assets ? (
        <canvas
          ref={canvasRef}
          className="pip-canvas"
          width={frameSize}
          height={frameSize}
          aria-hidden="true"
        />
      ) : !shouldLoad ? (
        <div className="pip-fallback-wrap">
          <StaticPipFallback />
        </div>
      ) : failed ? (
        <div className="pip-fallback-wrap">
          <StaticPipFallback />
          <span
            className="pip-retry-btn"
            role="button"
            tabIndex={0}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              retryLoad();
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                event.stopPropagation();
                retryLoad();
              }
            }}
          >
            {t("common.retry")}
          </span>
        </div>
      ) : (
        <span className="pip-loading" aria-hidden="true" />
      )}
      <PipAccessories
        equipment={equipment}
        reduced={reduced || staticMode}
        suppressSlot={suppressSlot}
      />
      {emote ? <PipEmoteMark kind={emote} /> : null}
    </div>
  );
}

function StaticPipFallback() {
  return (
    <img
      className="pip-fallback-svg"
      src="/pet/outfits/default.png"
      alt=""
      aria-hidden="true"
    />
  );
}

function PipAccessories({
  equipment,
  reduced,
  suppressSlot,
}: {
  equipment: PetEquipment;
  reduced: boolean;
  suppressSlot: keyof PetEquipment | null;
}) {
  const { effect } = equipment;
  const head = suppressSlot === "head" ? "none" : equipment.head;
  const neck = suppressSlot === "neck" ? "none" : equipment.neck;
  const plumage = suppressSlot === "plumage" ? "default" : equipment.plumage;
  return (
    <div className={`pip-accessories ${reduced ? "is-static" : ""}`} aria-hidden="true">
      <svg viewBox="0 0 32 32" className="pip-accessory-svg">
        {plumage === "starry" ? (
          <>
            <ellipse cx="16" cy="18" rx="11" ry="10" fill="url(#pipStarryWash)" opacity="0.34" />
            <defs>
              <radialGradient id="pipStarryWash" cx="0.5" cy="0.5" r="0.55">
                <stop offset="0" stopColor="#8c76ce" />
                <stop offset="1" stopColor="#3a2f78" stopOpacity="0" />
              </radialGradient>
            </defs>
            <g fill="#e6f7ff">
              <circle cx="9" cy="17" r="0.9" />
              <circle cx="22" cy="15" r="0.8" />
              <circle cx="13" cy="8" r="0.7" />
              <circle cx="20" cy="23" r="0.8" />
            </g>
            <g stroke="#8d7be0" strokeWidth="0.9" fill="none" opacity="0.8">
              <path d="M9 20 C7 22 5 24 4 27" />
              <path d="M22 19 C24 21 25 23 26 25" />
            </g>
          </>
        ) : null}
        {plumage === "gold" ? (
          <>
            <g fill="#f0b24a">
              <path d="M11 13 L13 6 L14.4 12 Z" />
              <path d="M15 12 L17 5 L18 12 Z" opacity="0.9" />
              <path d="M8 22 C10 20 12 20 13 21 L11 24 Z" opacity="0.8" />
              <path d="M19 25 L21 23 L22 25 L20 27 Z" opacity="0.8" />
            </g>
            <path d="M15 20 L16 23 L17 20" stroke="#ffd98b" strokeWidth="0.9" fill="none" />
          </>
        ) : null}

        {neck === "red_scarf" ? (
          <>
            <path d="M9 17.5 Q16 20.8 23 17.5 L23 20 Q16 23.2 9 20 Z" fill="#b93a3c" stroke="#3a1a1d" strokeWidth="0.7" />
            <path d="M11 19.3 Q16 21.6 21 19.3" stroke="#f27b7f" strokeWidth="0.8" fill="none" />
            <path d="M19.5 19.6 L23 19.2 L22.4 25.4 L19.4 24.4 Z" fill="#c94648" stroke="#3a1a1d" strokeWidth="0.7" />
            <path d="M20.6 21.6 L22 21.4 M20.8 23.2 L22.2 23" stroke="#ffb0b3" strokeWidth="0.6" />
          </>
        ) : null}
        {neck === "brand_bandana" ? (
          <>
            <path d="M9 17.6 Q16 20.4 23 17.6 L16 23.6 Z" fill="#1f232c" stroke="#e8a33d" strokeWidth="0.8" />
            <path d="M11.5 18.8 Q16 20.8 20.5 18.8" stroke="#e8a33d" strokeWidth="1" fill="none" />
            <circle cx="16" cy="20.8" r="1" fill="#f4eee2" />
          </>
        ) : null}

        {head === "headphones" ? (
          <>
            <path d="M6.5 12 C7.5 3.2 24.5 3.2 25.5 12" fill="none" stroke="#10131b" strokeWidth="2.2" strokeLinecap="round" />
            <path d="M8 10 C10 5.4 22 5.4 24 10" fill="none" stroke="#5a6b90" strokeWidth="0.9" strokeLinecap="round" />
            <rect x="4.6" y="10" width="3.6" height="6.4" rx="1.3" fill="#151a24" stroke="#4ee0f5" strokeWidth="0.6" />
            <rect x="23.8" y="10" width="3.6" height="6.4" rx="1.3" fill="#151a24" stroke="#4ee0f5" strokeWidth="0.6" />
            <path d="M6.4 11.6 V14.8 M25.6 11.6 V14.8" stroke="#4ee0f5" strokeWidth="0.8" />
          </>
        ) : null}
        {head === "goggles" ? (
          <>
            <rect x="6" y="8.2" width="20" height="2.4" rx="1" fill="#b98236" stroke="#4a3116" strokeWidth="0.6" />
            <circle cx="12.4" cy="9.4" r="2.7" fill="#1a1d25" stroke="#e0aa5a" strokeWidth="0.9" />
            <circle cx="19.6" cy="9.4" r="2.7" fill="#1a1d25" stroke="#e0aa5a" strokeWidth="0.9" />
            <circle cx="12.4" cy="9.4" r="1.4" fill="#4ee0f5" opacity="0.85" />
            <circle cx="19.6" cy="9.4" r="1.4" fill="#4ee0f5" opacity="0.85" />
            <path d="M14.8 9.4 H17.2" stroke="#e0aa5a" strokeWidth="1" />
          </>
        ) : null}
        {head === "detective" ? (
          <>
            <path d="M8 9.6 C9.4 3.6 22.6 3.6 24 9.6 Z" fill="#b58f62" stroke="#3c2a18" strokeWidth="0.8" />
            <path d="M6.2 9.4 H25.8 V11.2 H6.2 Z" fill="#caa575" stroke="#3c2a18" strokeWidth="0.8" />
            <path d="M8.2 9.4 H23.8" stroke="#7a4d22" strokeWidth="1.2" />
            <path d="M10.2 6.8 C12.6 4.4 19.4 4.4 21.8 6.8" fill="none" stroke="#e3c79e" strokeWidth="0.7" />
            <circle cx="26.4" cy="20.4" r="2.3" fill="#e8f6ff" fillOpacity="0.35" stroke="#f0b24a" strokeWidth="1.1" />
            <path d="M24.8 22 L22.6 24.8" stroke="#f0b24a" strokeWidth="1.2" strokeLinecap="round" />
          </>
        ) : null}
      </svg>

      {effect === "feather" ? <span className="pip-fx pip-fx--feather">🪶</span> : null}
      {effect === "gold_glint" ? (
        <span className="pip-fx pip-fx--glint">
          <i>✦</i><i>✧</i><i>✦</i>
        </span>
      ) : null}
      {effect === "star_trail" ? (
        <span className="pip-fx pip-fx--trail">
          <i /><i /><i /><i />
        </span>
      ) : null}
    </div>
  );
}

const EMOTE_GLYPH: Record<PetEmote, string> = {
  question: "?",
  heart: "♥",
  star: "✦",
  drop: "💧",
  moon: "☾",
  sun: "☀",
  sleep: "Zzz",
  envelope: "✉",
  coin: "●",
  feather: "❧",
  exclaim: "!",
  fish: "><>",
};

function PipEmoteMark({ kind }: { kind: PetEmote }) {
  return <span className={`pip-emote pip-emote--${kind}`} aria-hidden="true">{EMOTE_GLYPH[kind]}</span>;
}

type PetVariant = "perch" | "rail" | "menu" | "sheet" | "floating";

interface GestureState {
  pointerId: number;
  pointerType: string;
  startX: number;
  startY: number;
  startTime: number;
  startedOnHead: boolean;
  mode: "idle" | "petting" | "dragging" | "menu" | "wake" | "done" | "cancelled";
  wasFloating: boolean;
  dragOffsetX: number;
  dragOffsetY: number;
  dragStartX: number;
  dragStartY: number;
  lastX: number;
  lastY: number;
}

export function PetPip({ variant = "perch" }: { variant?: PetVariant }) {
  const { t, prefs } = useAccount();
  const {
    snapshot,
    sessionHidden,
    reduced,
    actionCommand,
    bubble,
    emote,
    deltaPopup,
    interact,
    floating,
    floatingPos,
    beginFloatingAt,
    endFloatingAt,
    setFloatingPos,
    setPetDragging,
    recall,
    requestAction,
    flashEmote,
  } = usePet();
  const interactive = prefs.pet_interactive && !reduced;

  const [localAction, setLocalAction] = useState<{ action: PetActionName; token: number }>({
    action: "breathe",
    token: 0,
  });
  const [dragging, setDragging] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [stageActivated, setStageActivated] = useState(false);
  const [bubblePlace, setBubblePlace] = useState<{
    below: boolean;
    align: "center" | "start" | "end";
  }>({ below: false, align: "center" });

  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const gestureRef = useRef<GestureState | null>(null);
  const touchTimerRef = useRef<number | null>(null);
  const singleTimerRef = useRef<number | null>(null);
  const tempTimersRef = useRef<number[]>([]);
  const tapRef = useRef({
    count: 0,
    firstAt: 0,
    lastAt: 0,
    lastX: 0,
    lastY: 0,
    pendingSingle: false,
  });
  const grumpyUntilRef = useRef(0);
  const sleepingRef = useRef(false);
  const hoverCapableRef = useRef(false);

  useEffect(() => {
    try {
      hoverCapableRef.current = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    } catch {
      hoverCapableRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (!actionCommand) return;
    setStageActivated(true);
    setLocalAction({ action: actionCommand.action, token: actionCommand.id });
    sleepingRef.current = actionCommand.action === "sleep";
  }, [actionCommand?.id, actionCommand?.action]);

  useEffect(() => {
    const node = rootRef.current;
    if (!node) return;
    const updateBubble = () => {
      const rect = node.getBoundingClientRect();
      setBubblePlace({
        below: rect.top < 96,
        align:
          rect.left < 90
            ? "start"
            : rect.right > window.innerWidth - 90
              ? "end"
              : "center",
      });
    };
    if (bubble) updateBubble();
    window.addEventListener("resize", updateBubble);
    return () => window.removeEventListener("resize", updateBubble);
  }, [bubble?.id]);

  const clearTouchTimer = () => {
    if (touchTimerRef.current !== null) {
      window.clearTimeout(touchTimerRef.current);
      touchTimerRef.current = null;
    }
  };
  const clearSingleTimer = () => {
    if (singleTimerRef.current !== null) {
      window.clearTimeout(singleTimerRef.current);
      singleTimerRef.current = null;
      tapRef.current.pendingSingle = false;
    }
  };
  const scheduleTemp = (fn: () => void, delay: number) => {
    const timer = window.setTimeout(() => {
      tempTimersRef.current = tempTimersRef.current.filter((item) => item !== timer);
      fn();
    }, delay);
    tempTimersRef.current.push(timer);
  };
  const clearAllTimers = () => {
    clearTouchTimer();
    clearSingleTimer();
    tempTimersRef.current.forEach((timer) => window.clearTimeout(timer));
    tempTimersRef.current = [];
  };
  useEffect(() => () => clearAllTimers(), []);

  useEffect(() => {
    setPetDragging(dragging);
    if (dragging) document.body.classList.add("pip-dragging");
    else document.body.classList.remove("pip-dragging");
    return () => {
      document.body.classList.remove("pip-dragging");
      setPetDragging(false);
    };
  }, [dragging, setPetDragging]);

  // 路由变化时关闭快捷菜单。
  useEffect(() => {
    if (!menuOpen) return;
    const close = () => setMenuOpen(false);
    window.addEventListener("hashchange", close);
    window.addEventListener("popstate", close);
    return () => {
      window.removeEventListener("hashchange", close);
      window.removeEventListener("popstate", close);
    };
  }, [menuOpen]);

  const openQuickMenu = useCallback(() => {
    if (!snapshot) return;
    setMenuOpen(true);
  }, [snapshot]);

  const closeQuickMenu = useCallback(() => {
    setMenuOpen(false);
  }, []);

  const scheduleSingle = useCallback(() => {
    clearSingleTimer();
    tapRef.current.pendingSingle = true;
    singleTimerRef.current = window.setTimeout(() => {
      singleTimerRef.current = null;
      tapRef.current.pendingSingle = false;
      if (reduced) return;
      requestAction("spread", { priority: 2, force: true });
      scheduleTemp(() => requestAction("hop", { priority: 2, force: true }), 180);
    }, 260);
  }, [reduced, requestAction]);

  const triggerDouble = useCallback(() => {
    clearSingleTimer();
    requestAction("spread", { priority: 2, force: true });
    flashEmote("heart");
    scheduleTemp(() => requestAction("hop", { priority: 2, force: true }), 160);
  }, [flashEmote, requestAction]);

  const triggerGrumpy = useCallback(() => {
    clearSingleTimer();
    grumpyUntilRef.current = Date.now() + 2000;
    requestAction("grumpy", { priority: 5, force: true });
    flashEmote("drop");
  }, [flashEmote, requestAction]);

  const registerTap = useCallback(
    (clientX: number, clientY: number) => {
      const now = Date.now();
      if (now < grumpyUntilRef.current) return;
      if (!interactive) return;
      const tap = tapRef.current;
      if (tap.count === 0 || now - tap.firstAt > 1200) {
        tap.count = 0;
        tap.firstAt = now;
      }
      const distance = Math.hypot(clientX - tap.lastX, clientY - tap.lastY);
      const deltaTime = now - tap.lastAt;
      tap.count += 1;
      if (tap.count >= 4) {
        tap.count = 0;
        triggerGrumpy();
        tap.lastAt = now;
        tap.lastX = clientX;
        tap.lastY = clientY;
        return;
      }
      if (
        tap.count === 2 &&
        tap.pendingSingle &&
        deltaTime <= 260 &&
        distance <= 12
      ) {
        triggerDouble();
      } else {
        scheduleSingle();
      }
      tap.lastAt = now;
      tap.lastX = clientX;
      tap.lastY = clientY;
    },
    [interactive, scheduleSingle, triggerDouble, triggerGrumpy],
  );

  const cancelGesture = useCallback(
    (cancelDrag = true) => {
      clearTouchTimer();
      const gesture = gestureRef.current;
      if (gesture && cancelDrag && gesture.mode === "dragging") {
        setDragging(false);
        if (gesture.wasFloating) {
          setFloatingPos({ x: gesture.dragStartX, y: gesture.dragStartY });
        } else {
          recall();
        }
      }
      if (gesture) gesture.mode = "cancelled";
      gestureRef.current = null;
    },
    [recall, setFloatingPos],
  );

  const startDrag = (event: React.PointerEvent<HTMLButtonElement>, gesture: GestureState) => {
    gesture.mode = "dragging";
    clearTouchTimer();
    setDragging(true);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // ignore
    }
    beginFloatingAt({ x: gesture.dragStartX, y: gesture.dragStartY });
    setFloatingPos({
      x: event.clientX - gesture.dragOffsetX,
      y: event.clientY - gesture.dragOffsetY,
    });
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (!snapshot) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (gestureRef.current) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const localY = event.clientY - rect.top;
    const startedOnHead = localY <= rect.height * 0.48;
    const visualScale = 64 / Math.max(1, rect.width);
    const gesture: GestureState = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      startX: event.clientX,
      startY: event.clientY,
      startTime: Date.now(),
      startedOnHead,
      mode: "idle",
      wasFloating: floating,
      dragOffsetX: Math.min(64, Math.max(0, (event.clientX - rect.left) * visualScale)),
      dragOffsetY: Math.min(64, Math.max(0, (event.clientY - rect.top) * visualScale)),
      dragStartX: floating ? floatingPos.x : rect.left,
      dragStartY: floating ? floatingPos.y : rect.top,
      lastX: event.clientX,
      lastY: event.clientY,
    };
    gestureRef.current = gesture;
    if (sleepingRef.current) {
      gesture.mode = "wake";
      return;
    }
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // ignore
    }
    if (gesture.pointerType === "touch") {
      touchTimerRef.current = window.setTimeout(() => {
        touchTimerRef.current = null;
        const current = gestureRef.current;
        if (!current || current.mode !== "idle") return;
        const moved = Math.hypot(current.lastX - current.startX, current.lastY - current.startY);
        if (moved >= 8) return;
        current.mode = "menu";
        openQuickMenu();
      }, 600);
    }
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    gesture.lastX = event.clientX;
    gesture.lastY = event.clientY;
    if (gesture.mode === "dragging") {
      setFloatingPos({
        x: event.clientX - gesture.dragOffsetX,
        y: event.clientY - gesture.dragOffsetY,
      });
      return;
    }
    const dist = Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY);
    if (gesture.mode === "petting") {
      if (dist > 36) startDrag(event, gesture);
      return;
    }
    if (gesture.mode !== "idle") return;
    const elapsed = Date.now() - gesture.startTime;
    if (gesture.pointerType === "touch" && dist >= 8) clearTouchTimer();
    if (dist >= 8) {
      if (gesture.startedOnHead && dist <= 36 && elapsed <= 500 && interactive) {
        gesture.mode = "petting";
        return;
      }
      startDrag(event, gesture);
    }
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLButtonElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    clearTouchTimer();
    gestureRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // ignore
    }
    if (gesture.mode === "wake" || gesture.mode === "menu" || gesture.mode === "cancelled") {
      return;
    }
    if (gesture.mode === "petting") {
      void interact("pet", "main");
      return;
    }
    if (gesture.mode === "dragging") {
      setDragging(false);
      endFloatingAt({
        x: event.clientX - gesture.dragOffsetX,
        y: event.clientY - gesture.dragOffsetY,
      });
      return;
    }
    const elapsed = Date.now() - gesture.startTime;
    const dist = Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY);
    if (elapsed < 450 && dist < 8) {
      registerTap(event.clientX, event.clientY);
    }
  };

  const handlePointerCancel = (event: React.PointerEvent<HTMLButtonElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    cancelGesture(true);
  };

  const handlePointerEnter = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (!interactive || !hoverCapableRef.current || !snapshot) return;
    if (menuOpen || dragging || gestureRef.current) return;
    if (document.activeElement && document.activeElement.tagName === "INPUT") return;
    const rect = event.currentTarget.getBoundingClientRect();
    const side = event.clientX < rect.left + rect.width / 2;
    requestAction(side ? "look" : "tilt", { priority: 1 });
  };

  const handlePointerLeave = () => {
    if (!interactive || !hoverCapableRef.current || !snapshot) return;
    if (menuOpen || dragging || gestureRef.current) return;
    requestAction("breathe", { priority: 1, loop: true });
  };

  const toggleMenu = () => {
    if (menuOpen) {
      setMenuOpen(false);
      return;
    }
    openQuickMenu();
  };

  if (!snapshot) {
    return (
      <div
        className={`pet-pip-root pet-pip pet-pip--${variant} is-loading`}
        data-pip-root
        data-pip-main
        aria-hidden="true"
      >
        <span className="pet-pip-skeleton" />
      </div>
    );
  }

  const visible = prefs.pet_visible && !sessionHidden;
  if (!visible) return null;

  const label = t("pet.label_named", { name: snapshot.nickname });
  const hint = interactive ? t("pet.hint") : t("pet.label");

  const deltaContent = deltaPopup
    ? deltaPopup.delta > 0
      ? `+${deltaPopup.delta} ${t("pet.affinity_short")}`
      : deltaPopup.capped
        ? t("pet.daily_capped")
        : null
    : null;

  const hasCustomEquipment = snapshot
    ? Object.entries(DEFAULT_EQUIPMENT).some(([key, value]) => {
        const current = (snapshot.equipment as unknown as Record<string, string>)[key];
        return Boolean(current) && current !== value;
      })
    : false;

  return (
    <div
      ref={rootRef}
      className={`pet-pip-root pet-pip pet-pip--${variant} ${dragging ? "is-dragging" : ""} ${reduced ? "is-static" : ""} ${menuOpen ? "has-menu" : ""}`}
      data-pip-root
      data-pip-main
      onPointerEnter={() => setStageActivated(true)}
      onPointerDown={() => setStageActivated(true)}
      onFocus={() => setStageActivated(true)}
    >
      {bubble ? (
        <div
          className={`pip-bubble pip-bubble--${bubblePlace.align} ${bubblePlace.below ? "is-below" : ""}`}
          role="status"
          aria-live="polite"
        >
          {bubble.text}
        </div>
      ) : null}
      {deltaContent ? (
        <div key={deltaPopup?.id} className="pip-delta-popup" role="status">
          {deltaContent}
        </div>
      ) : null}
      <button
        ref={buttonRef}
        type="button"
        className="pet-pip-sprite"
        aria-label={`${label} · ${hint}`}
        title={hint}
        onClick={(event) => {
          // 已由指针手势处理；过滤键盘合成点击。
          if (event.detail === 0) {
            if (menuOpen) {
              setMenuOpen(false);
              return;
            }
            if (sleepingRef.current) {
              requestAction("wake", { priority: 4, force: true });
              return;
            }
            if (interactive) {
              requestAction("hop", { priority: 2, force: true });
            }
          }
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={() => {
          const gesture = gestureRef.current;
          if (gesture && !["done", "cancelled", "wake", "menu"].includes(gesture.mode)) {
            cancelGesture(true);
          }
        }}
        onPointerEnter={handlePointerEnter}
        onPointerLeave={handlePointerLeave}
        onContextMenu={(event) => event.preventDefault()}
      >
        <PipStage
          action={localAction.action}
          token={localAction.token}
          equipment={snapshot.equipment}
          reduced={reduced || !prefs.pet_interactive}
          emote={emote?.kind ?? null}
          defer={!stageActivated && !hasCustomEquipment}
        />
      </button>
      <button
        ref={moreRef}
        type="button"
        className="pip-more-btn"
        aria-label={t("pet.more_actions")}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={(event) => {
          event.stopPropagation();
          toggleMenu();
        }}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <span aria-hidden="true">•••</span>
      </button>
      <PetQuickMenu
        open={menuOpen}
        onClose={closeQuickMenu}
        triggerRef={moreRef}
      />
    </div>
  );
}

