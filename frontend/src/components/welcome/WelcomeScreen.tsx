import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties, MouseEvent } from "react";
import { VhLogo } from "../VhLogo";
import { useAccount } from "../../lib/account";
import s from "./WelcomeScreen.module.css";

interface WelcomeScreenProps {
  /** 点击「进入工作台」的第一时间触发（用于挂载下层工作台）。 */
  onEnterStart: () => void;
  /** 转场动画结束（或减少动态效果时即时）触发，只调用一次。 */
  onEntered: () => void;
}

interface Mote {
  left: string;
  top: string;
  size: number;
  delay: string;
  duration: string;
  drift: string;
}

// 悬浮微尘：低对比、缓慢漂移，为近黑画布增加纵深。
const MOTES: Mote[] = [
  { left: "7%", top: "64%", size: 2, delay: "-2.4s", duration: "17s", drift: "26px" },
  { left: "16%", top: "22%", size: 1.5, delay: "-8s", duration: "21s", drift: "-18px" },
  { left: "31%", top: "76%", size: 2, delay: "-5.5s", duration: "19s", drift: "20px" },
  { left: "38%", top: "14%", size: 1.5, delay: "-12s", duration: "24s", drift: "-14px" },
  { left: "49%", top: "88%", size: 2.5, delay: "-3s", duration: "18s", drift: "28px" },
  { left: "56%", top: "34%", size: 1.5, delay: "-9s", duration: "22s", drift: "-22px" },
  { left: "64%", top: "9%", size: 2, delay: "-6s", duration: "20s", drift: "18px" },
  { left: "73%", top: "58%", size: 2, delay: "-15s", duration: "25s", drift: "-16px" },
  { left: "82%", top: "18%", size: 2.5, delay: "-4s", duration: "16s", drift: "24px" },
  { left: "88%", top: "72%", size: 1.5, delay: "-11s", duration: "23s", drift: "-20px" },
  { left: "93%", top: "41%", size: 2, delay: "-7s", duration: "19s", drift: "16px" },
  { left: "22%", top: "44%", size: 1.5, delay: "-13s", duration: "26s", drift: "-12px" },
];

function ArrowIcon() {
  return (
    <svg
      className={s.arrow}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 12h15" />
      <path d="M13.5 6.5 19 12l-5.5 5.5" />
    </svg>
  );
}

/** 与 HTML 预加载器一致的 VH 标志。 */
export function BootLoader() {
  const { t } = useAccount();
  return (
    <div className={s.boot} role="status" aria-live="polite">
      <div className={s.bootInner}>
        <VhLogo className={s.bootMark} />
        <span className={s.bootText}>{t("welcome.boot")}</span>
      </div>
    </div>
  );
}

/** 欢迎页颈部装饰代码差异（真实 DOM，读屏顺序忽略）。 */
function NeckDiff() {
  return (
    <div className={s.diffWrap} aria-hidden="true">
      <div className={s.diff}>
        <span className={s.diffCaption}>PATCH PREVIEW / LINE 42</span>
        <div className={`${s.diffRow} ${s.diffDel}`}>
          <span className={s.diffLn}>42</span>
          <span className={s.diffSign}>−</span>
          <code className={s.diffCode}>log.info(user)</code>
        </div>
        <div className={`${s.diffRow} ${s.diffAdd}`}>
          <span className={s.diffLn}>42</span>
          <span className={s.diffSign}>+</span>
          <code className={s.diffCode}>log.info(user.id)</code>
        </div>
      </div>
    </div>
  );
}

export function WelcomeScreen({ onEnterStart, onEntered }: WelcomeScreenProps) {
  const { t } = useAccount();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const artInnerRef = useRef<HTMLDivElement | null>(null);
  const falconRef = useRef<HTMLImageElement | null>(null);
  const gazeGeomRef = useRef<{ sx: number; sy: number; max: number } | null>(null);
  const enteredRef = useRef(false);
  const mountedRef = useRef(true);
  const doneTimer = useRef<number | null>(null);
  const fallbackTimer = useRef<number | null>(null);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (doneTimer.current) window.clearTimeout(doneTimer.current);
      if (fallbackTimer.current) window.clearTimeout(fallbackTimer.current);
      doneTimer.current = null;
      fallbackTimer.current = null;
    };
  }, []);

  // 测量猎隼眼睛的位置与可移动幅度，供“眼球跟随鼠标”使用；素材切换或缩放时重新计算。
  useEffect(() => {
    const art = artInnerRef.current;
    const img = falconRef.current;
    if (!art || !img) return;

    const measure = () => {
      const nw = img.naturalWidth;
      const nh = img.naturalHeight;
      const boxW = img.offsetWidth;
      const boxH = img.offsetHeight;
      if (!nw || !nh || !boxW || !boxH) return;

      // 素材中虹膜圆心与半径（像素）：桌面 2560×1440，移动 1680×2240。
      const isMobile = img.currentSrc.includes("falcon-mobile") || nh > nw;
      const eyeX = isMobile ? 725 : 1295;
      const eyeY = isMobile ? 661 : 553;
      const eyeRadius = isMobile ? 64 : 60;

      const cs = window.getComputedStyle(img);
      let contentW = boxW;
      let contentH = boxH;
      let originX = img.offsetLeft;
      let originY = img.offsetTop;
      if (cs.objectFit === "cover" || cs.objectFit === "contain") {
        // 兼容窄屏 object-fit 裁切与 object-position 偏移。
        const scale =
          cs.objectFit === "cover"
            ? Math.max(boxW / nw, boxH / nh)
            : Math.min(boxW / nw, boxH / nh);
        contentW = nw * scale;
        contentH = nh * scale;
        const [px = "50%", py = "50%"] = cs.objectPosition.split(" ");
        const fx = parseFloat(px) / 100;
        const fy = parseFloat(py) / 100;
        originX += (boxW - contentW) * (Number.isFinite(fx) ? fx : 0.5);
        originY += (boxH - contentH) * (Number.isFinite(fy) ? fy : 0.5);
      }

      const localX = originX + (eyeX / nw) * contentW;
      const localY = originY + (eyeY / nh) * contentH;
      const irisRadius = (eyeRadius / nw) * contentW;

      art.style.setProperty("--eye-x", `${localX.toFixed(2)}px`);
      art.style.setProperty("--eye-y", `${localY.toFixed(2)}px`);
      art.style.setProperty("--eye-mask", `${(irisRadius * 1.9).toFixed(2)}px`);
      art.dataset.gazeReady = "true";

      const rect = art.getBoundingClientRect();
      const artW = art.offsetWidth || 1;
      const artH = art.offsetHeight || 1;
      gazeGeomRef.current = {
        sx: rect.left + localX * (rect.width / artW),
        sy: rect.top + localY * (rect.height / artH),
        max: irisRadius * 0.34,
      };
    };

    measure();
    const raf = window.requestAnimationFrame(measure);
    img.addEventListener("load", measure);
    window.addEventListener("resize", measure);
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    observer?.observe(art);
    return () => {
      window.cancelAnimationFrame(raf);
      img.removeEventListener("load", measure);
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, []);

  // 指针视差与眼球视线：只做低频位移，不触发 React 重渲染，精细指针设备与正常动效下启用。
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)");
    let frame = 0;

    const onPointerMove = (event: PointerEvent) => {
      if (reduceMotion.matches || !finePointer.matches) return;
      const nx = (event.clientX / window.innerWidth) * 2 - 1;
      const ny = (event.clientY / window.innerHeight) * 2 - 1;
      const pointerX = event.clientX;
      const pointerY = event.clientY;
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        root.style.setProperty("--px", nx.toFixed(3));
        root.style.setProperty("--py", ny.toFixed(3));

        const geom = gazeGeomRef.current;
        if (geom) {
          const dx = pointerX - geom.sx;
          const dy = pointerY - geom.sy;
          const dist = Math.hypot(dx, dy);
          const strength = Math.min(1, dist / 140);
          const gazeX = dist > 0.001 ? (dx / dist) * geom.max * strength : 0;
          const gazeY = dist > 0.001 ? (dy / dist) * geom.max * strength : 0;
          root.style.setProperty("--gaze-x", `${gazeX.toFixed(2)}px`);
          root.style.setProperty("--gaze-y", `${gazeY.toFixed(2)}px`);
        }
      });
    };
    const onPointerLeave = () => {
      window.cancelAnimationFrame(frame);
      root.style.setProperty("--px", "0");
      root.style.setProperty("--py", "0");
      root.style.setProperty("--gaze-x", "0px");
      root.style.setProperty("--gaze-y", "0px");
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("pointerleave", onPointerLeave);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerleave", onPointerLeave);
    };
  }, []);

  const finish = useCallback(() => {
    if (enteredRef.current) return;
    enteredRef.current = true;
    if (doneTimer.current) window.clearTimeout(doneTimer.current);
    if (fallbackTimer.current) window.clearTimeout(fallbackTimer.current);
    doneTimer.current = null;
    fallbackTimer.current = null;
    if (mountedRef.current) onEntered();
  }, [onEntered]);

  const handleEnter = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      event.preventDefault();
      if (leaving || enteredRef.current) return;
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      onEnterStart();
      if (reduce) {
        finish();
        return;
      }
      setLeaving(true);
      // 猎隼之眼收拢转场约 340ms 完成；420ms 作为动画被打断时的异常兜底。
      doneTimer.current = window.setTimeout(finish, 340);
      fallbackTimer.current = window.setTimeout(finish, 420);
    },
    [finish, leaving, onEnterStart],
  );

  return (
    <div
      ref={rootRef}
      className={s.welcome}
      data-leaving={leaving ? "true" : undefined}
    >
      <div className={s.backdrop} aria-hidden="true">
        <div className={s.aurora} />
        <div className={s.grid} />
        <div className={s.grain} />
        <div className={s.vignette} />
        <div className={s.particles}>
          {MOTES.map((mote, index) => (
            <span
              key={index}
              style={
                {
                  left: mote.left,
                  top: mote.top,
                  width: `${mote.size}px`,
                  height: `${mote.size}px`,
                  animationDelay: mote.delay,
                  animationDuration: mote.duration,
                  "--drift": mote.drift,
                } as CSSProperties
              }
            />
          ))}
        </div>
      </div>

      <div className={s.frame} aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
        <span className={s.frameCode}>VH / SECURE REVIEW — 01</span>
      </div>

      <header className={s.brand}>
        <VhLogo className={s.brandMark} />
        <span className={s.brandName}>VulnHunter AI</span>
        <span className={s.brandTag}>AI SECURITY</span>
      </header>

      <div className={s.eyeGlow} aria-hidden="true" />

      <div className={s.art} aria-hidden="true">
        <div className={s.artInner} ref={artInnerRef}>
          <picture>
            <source media="(max-width: 959px)" srcSet="/brand/falcon-mobile.jpg" />
            <img
              ref={falconRef}
              className={s.falcon}
              src="/brand/falcon-desktop.jpg"
              alt=""
              draggable={false}
              decoding="async"
              fetchPriority="high"
              onError={(event) => {
                // 素材加载失败时保持品牌、文案与入口可用，不留下破损图片占位。
                event.currentTarget.style.display = "none";
              }}
            />
          </picture>
          <div className={s.gaze} aria-hidden="true">
            <div className={s.gazeShift}>
              <picture>
                <source media="(max-width: 959px)" srcSet="/brand/falcon-mobile.jpg" />
                <img
                  className={s.falcon}
                  src="/brand/falcon-desktop.jpg"
                  alt=""
                  draggable={false}
                  aria-hidden="true"
                />
              </picture>
            </div>
          </div>
          <span className={s.scanBeam} />
          <span className={s.artVeil} />
        </div>
      </div>

      <div className={s.copy}>
        <p className={s.eyebrow}>
          <span className={s.eyebrowDot} />
          <span>AUTONOMOUS SECURITY REVIEW</span>
          <span className={s.eyebrowRule} />
        </p>
        <h1 className={s.title}>
          <span className={s.titleLine}>
            <span className={`${s.titleText} ${s.titleA}`}>{t("welcome.title_a")}</span>
          </span>
          <span className={s.titleLine}>
            <span className={`${s.titleText} ${s.titleB}`}>{t("welcome.title_b")}</span>
          </span>
        </h1>
        <p className={s.lede}>{t("welcome.lede")}</p>
        <div className={s.actions}>
          <button
            type="button"
            className={s.enter}
            onClick={handleEnter}
            aria-label={t("welcome.enter")}
          >
            <span>{t("welcome.enter")}</span>
            <ArrowIcon />
          </button>
          <span className={s.enterNote} aria-hidden="true">
            <i />
            {t("welcome.enter_note")}
          </span>
        </div>
        <ul className={s.pillars} aria-label={t("welcome.pillars_aria")}>
          <li>{t("welcome.pillar.sandbox")}</li>
          <li>{t("welcome.pillar.evidence")}</li>
          <li>{t("welcome.pillar.patch")}</li>
        </ul>
      </div>

      <NeckDiff />
      <div className={s.irisFlash} aria-hidden="true" />
    </div>
  );
}
