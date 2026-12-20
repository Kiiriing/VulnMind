import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, SyntheticEvent } from "react";
import { useAccount } from "../lib/account";

const STAGE = 260;
const OUTPUT_SIZE = 256;
const MIN_ZOOM = 1;
const MAX_ZOOM = 3;

interface NaturalSize {
  w: number;
  h: number;
}

interface Offset {
  x: number;
  y: number;
}

interface AvatarCropperDialogProps {
  file: File;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: (dataUrl: string) => void | Promise<void>;
}

function clampOffset(offset: Offset, natural: NaturalSize, zoom: number): Offset {
  const baseScale = STAGE / Math.min(natural.w, natural.h);
  const scale = baseScale * zoom;
  const maxX = Math.max(0, (natural.w * scale - STAGE) / 2);
  const maxY = Math.max(0, (natural.h * scale - STAGE) / 2);
  return {
    x: Math.min(maxX, Math.max(-maxX, offset.x)),
    y: Math.min(maxY, Math.max(-maxY, offset.y)),
  };
}

/** 圆形头像裁剪弹层：拖动 / 缩放选区，确认后输出 256×256 的图片 data URL。 */
export function AvatarCropperDialog({ file, busy = false, onCancel, onConfirm }: AvatarCropperDialogProps) {
  const { t } = useAccount();
  const [url, setUrl] = useState("");
  const [natural, setNatural] = useState<NaturalSize | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [zoom, setZoom] = useState(MIN_ZOOM);
  const [offset, setOffset] = useState<Offset>({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origin: Offset;
  } | null>(null);

  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    setNatural(null);
    setLoadError(false);
    setZoom(MIN_ZOOM);
    setOffset({ x: 0, y: 0 });
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onCancel();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [busy, onCancel]);

  function handleLoad(event: SyntheticEvent<HTMLImageElement>) {
    const image = event.currentTarget;
    if (!image.naturalWidth || !image.naturalHeight) {
      setLoadError(true);
      return;
    }
    setNatural({ w: image.naturalWidth, h: image.naturalHeight });
    setOffset({ x: 0, y: 0 });
  }

  function updateZoom(next: number) {
    const value = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(next * 100) / 100));
    setZoom(value);
    setOffset((prev) => (natural ? clampOffset(prev, natural, value) : prev));
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (!natural || busy) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: offset,
    };
    setDragging(true);
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId || !natural) return;
    setOffset(
      clampOffset(
        {
          x: drag.origin.x + (event.clientX - drag.startX),
          y: drag.origin.y + (event.clientY - drag.startY),
        },
        natural,
        zoom,
      ),
    );
  }

  function handlePointerEnd(event: ReactPointerEvent<HTMLDivElement>) {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
  }

  async function handleConfirm() {
    const image = imageRef.current;
    if (!image || !natural || busy) return;
    const baseScale = STAGE / Math.min(natural.w, natural.h);
    const scale = baseScale * zoom;
    const cropSide = STAGE / scale;
    const centerX = natural.w / 2 - offset.x / scale;
    const centerY = natural.h / 2 - offset.y / scale;
    const sx = Math.min(Math.max(centerX - cropSide / 2, 0), Math.max(0, natural.w - cropSide));
    const sy = Math.min(Math.max(centerY - cropSide / 2, 0), Math.max(0, natural.h - cropSide));
    const canvas = document.createElement("canvas");
    canvas.width = OUTPUT_SIZE;
    canvas.height = OUTPUT_SIZE;
    const context = canvas.getContext("2d");
    if (!context) return;
    context.drawImage(image, sx, sy, cropSide, cropSide, 0, 0, OUTPUT_SIZE, OUTPUT_SIZE);
    const dataUrl = canvas.toDataURL("image/webp", 0.9);
    await onConfirm(dataUrl);
  }

  const baseScale = natural ? STAGE / Math.min(natural.w, natural.h) : 1;
  const scale = baseScale * zoom;
  const displayWidth = natural ? natural.w * scale : 0;
  const displayHeight = natural ? natural.h * scale : 0;

  return (
    <div
      className="avatar-crop-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
    >
      <div
        className="avatar-crop-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="avatar-crop-title"
      >
        <div className="avatar-crop-head">
          <h2 className="avatar-crop-title" id="avatar-crop-title">
            {t("crop.title")}
          </h2>
          <button
            type="button"
            className="avatar-crop-close"
            onClick={onCancel}
            disabled={busy}
            aria-label={t("crop.close")}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
            >
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
        </div>

        <div className="avatar-crop-body">
          <div
            className={`avatar-crop-stage${dragging ? " is-dragging" : ""}`}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerEnd}
            onPointerCancel={handlePointerEnd}
          >
            {url ? (
              <img
                ref={imageRef}
                src={url}
                alt=""
                draggable={false}
                onLoad={handleLoad}
                onError={() => setLoadError(true)}
                style={
                  natural
                    ? {
                        width: `${displayWidth}px`,
                        height: `${displayHeight}px`,
                        transform: `translate(calc(-50% + ${offset.x}px), calc(-50% + ${offset.y}px))`,
                      }
                    : { visibility: "hidden" }
                }
              />
            ) : null}
            <span className="avatar-crop-ring" aria-hidden="true" />
            {!natural && !loadError ? (
              <span className="avatar-crop-loading">
                <span className="spinner" />
              </span>
            ) : null}
            {loadError ? <span className="avatar-crop-error">{t("crop.error")}</span> : null}
          </div>

          <div className="avatar-crop-zoom">
            <button
              type="button"
              className="avatar-crop-zoom-btn"
              onClick={() => updateZoom(zoom - 0.15)}
              disabled={!natural || busy || zoom <= MIN_ZOOM}
              aria-label={t("crop.zoom_out")}
            >
              −
            </button>
            <input
              type="range"
              min={MIN_ZOOM}
              max={MAX_ZOOM}
              step={0.01}
              value={zoom}
              onChange={(event) => updateZoom(Number(event.target.value))}
              disabled={!natural || busy}
              aria-label={t("crop.zoom_ratio")}
            />
            <button
              type="button"
              className="avatar-crop-zoom-btn"
              onClick={() => updateZoom(zoom + 0.15)}
              disabled={!natural || busy || zoom >= MAX_ZOOM}
              aria-label={t("crop.zoom_in")}
            >
              +
            </button>
          </div>

          <p className="avatar-crop-hint">{t("crop.hint")}</p>
        </div>

        <div className="avatar-crop-foot">
          <button type="button" className="btn" onClick={onCancel} disabled={busy}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void handleConfirm()}
            disabled={!natural || loadError || busy}
          >
            {busy ? t("profile.saving") : t("crop.save")}
          </button>
        </div>
      </div>
    </div>
  );
}
