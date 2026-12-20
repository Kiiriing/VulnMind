import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { usePet } from "../lib/petRuntime";
import { useAccount } from "../lib/account";
import { useMediaQuery } from "../lib/useMediaQuery";
import {
  DEFAULT_EQUIPMENT,
  EQUIPMENT_OPTIONS,
  NICKNAME_MAX_LENGTH,
  levelInfo,
  nicknameLength,
  sanitizeNickname,
  type PetActionName,
  type PetEmote,
  type PetRewardAction,
} from "../lib/petRules";

const EXPRESSION_BY_EMOTE: Partial<Record<PetEmote, string>> = {
  question: "curious",
  heart: "love",
  drop: "grumpy",
  moon: "sleepy",
  sleep: "sleepy",
  sun: "excited",
  envelope: "surprised",
  coin: "excited",
  star: "excited",
  exclaim: "surprised",
};

const EXPRESSION_BY_ACTION: Record<PetActionName, string> = {
  breathe: "content",
  blink: "content",
  look: "curious",
  tilt: "curious",
  preen: "content",
  spread: "excited",
  hop: "excited",
  walk: "content",
  takeoff: "excited",
  fly: "excited",
  land: "content",
  eat: "content",
  pat: "love",
  yawn: "sleepy",
  sleep: "sleepy",
  wake: "surprised",
  celebrate: "excited",
  wave: "excited",
  shy: "shy",
  grumpy: "grumpy",
};
import type { PetEquipment, PetPreferences } from "../api/types";

interface PetQuickMenuProps {
  open: boolean;
  onClose: () => void;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
}

export function PetQuickMenu({ open, onClose, triggerRef }: PetQuickMenuProps) {
  const navigate = useNavigate();
  const { t } = useAccount();
  const pet = usePet();
  const isCompact = useMediaQuery("(max-width: 959px)");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const firstFocusRef = useRef<HTMLButtonElement | null>(null);
  const [guestSettings, setGuestSettings] = useState(false);
  const [nicknameDraft, setNicknameDraft] = useState("");
  const [message, setMessage] = useState("");
  const [pos, setPos] = useState<{ left: number; top: number; placement: "above" | "below" }>({
    left: 0,
    top: 0,
    placement: "above",
  });

  const snapshot = pet.snapshot;
  const info = useMemo(() => levelInfo(snapshot?.affinity ?? 0), [snapshot?.affinity]);
  const expressionName =
    (pet.emote ? EXPRESSION_BY_EMOTE[pet.emote.kind] : null) ??
    (pet.actionCommand ? EXPRESSION_BY_ACTION[pet.actionCommand.action] : null) ??
    "content";

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger || !document.contains(trigger)) {
      onClose();
      return;
    }
    const anchorEl = trigger.closest<HTMLElement>("[data-pip-root]") ?? trigger;
    const anchor = anchorEl.getBoundingClientRect();
    const menuEl = rootRef.current;
    const viewport = window.visualViewport;
    const viewportWidth = viewport?.width ?? window.innerWidth;
    const viewportHeight = viewport?.height ?? window.innerHeight;
    const margin = 8;
    const gap = 12;
    const width = Math.min(292, viewportWidth - 16);
    const maxHeight = Math.max(0, viewportHeight - margin * 2);
    const fallbackHeight = guestSettings ? 470 : 330;
    const measuredHeight = menuEl ? menuEl.offsetHeight : fallbackHeight;
    const height = Math.min(measuredHeight || fallbackHeight, maxHeight);
    const center = anchor.left + anchor.width / 2;
    const left = Math.min(
      Math.max(margin, center - width / 2),
      Math.max(margin, viewportWidth - width - margin),
    );
    const spaceAbove = anchor.top - gap - margin;
    const spaceBelow = viewportHeight - anchor.bottom - gap - margin;
    const placement: "above" | "below" =
      spaceAbove >= height || spaceAbove >= spaceBelow ? "above" : "below";
    const preferredTop = placement === "above" ? anchor.top - gap - height : anchor.bottom + gap;
    const top = Math.min(
      Math.max(margin, preferredTop),
      Math.max(margin, viewportHeight - height - margin),
    );
    setPos((current) =>
      current.left === left && current.top === top && current.placement === placement
        ? current
        : { left, top, placement },
    );
  }, [guestSettings, onClose, triggerRef]);

  useEffect(() => {
    if (!open) {
      setGuestSettings(false);
      setMessage("");
      return;
    }
    setNicknameDraft(snapshot?.nickname ?? "Pip");
    // 将焦点放到首个可用操作
    const timer = window.requestAnimationFrame(() => {
      const root = rootRef.current;
      if (!root) return;
      const items = Array.from(root.querySelectorAll<HTMLElement>("[data-pet-menu-item]")).filter(
        (el) => !el.hasAttribute("disabled") && el.offsetParent !== null,
      );
      (items[0] ?? root).focus();
    });
    return () => window.cancelAnimationFrame(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    let frame: number | null = null;
    const schedule = () => {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        updatePosition();
      });
    };
    updatePosition();
    schedule();
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", schedule);
    viewport?.addEventListener("scroll", schedule);
    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      viewport?.removeEventListener("resize", schedule);
      viewport?.removeEventListener("scroll", schedule);
    };
  }, [open, updatePosition]);

  const closeAndRestore = useCallback(() => {
    onClose();
    window.requestAnimationFrame(() => {
      const node = triggerRef.current;
      if (node && document.contains(node)) node.focus();
    });
  }, [onClose, triggerRef]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest("[data-pip-root]")) return;
      closeAndRestore();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeAndRestore();
        return;
      }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      const root = rootRef.current;
      if (!root) return;
      const items = Array.from(root.querySelectorAll<HTMLElement>("[data-pet-menu-item]")).filter(
        (el) => !el.hasAttribute("disabled") && el.offsetParent !== null,
      );
      if (!items.length) return;
      event.preventDefault();
      const current = items.indexOf(document.activeElement as HTMLElement);
      let next = current;
      if (event.key === "Home") next = 0;
      else if (event.key === "End") next = items.length - 1;
      else if (event.key === "ArrowDown") next = (current + 1) % items.length;
      else next = current <= 0 ? items.length - 1 : current - 1;
      items[next]?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, closeAndRestore, triggerRef]);

  if (!open || !snapshot) return null;

  const title = t(`pet.title.${snapshot.level}`);
  const next = snapshot.next_threshold;
  const gap = next === null ? 0 : Math.max(0, next - snapshot.affinity);
  const nicknameChars = nicknameLength(nicknameDraft);
  const nicknameTooLong = nicknameChars > NICKNAME_MAX_LENGTH;
  const nicknameCleaned = sanitizeNickname(nicknameDraft);
  const nicknameInvalid = !nicknameCleaned;
  const interacting = Boolean(pet.interactBusy);

  const doInteract = async (action: PetRewardAction) => {
    if (pet.interactBusy) return;
    await pet.interact(action, "main");
  };

  const launch = () => {
    const rect = document.querySelector("[data-pip-main]")?.getBoundingClientRect();
    pet.launchFloating({
      x: rect ? rect.left + rect.width / 2 : window.innerWidth - 96,
      y: rect ? rect.top + rect.height / 2 : window.innerHeight / 2,
    });
    closeAndRestore();
  };

  const goSettings = (dress = false) => {
    if (pet.isGuest) {
      setGuestSettings(true);
      setMessage("");
      return;
    }
    closeAndRestore();
    navigate(dress ? "/settings?section=pet&dress=1" : "/settings?section=pet");
  };

  const updatePref = async (patch: Partial<PetPreferences>) => {
    const result = await pet.updateProfile({ preferences: { ...snapshot.preferences, ...patch } });
    if (!result.ok) setMessage(result.error ?? "");
    else setMessage("");
  };

  const saveNickname = async () => {
    const cleaned = sanitizeNickname(nicknameDraft);
    if (!cleaned) {
      setMessage(nicknameTooLong ? t("pet.error.nickname_too_long") : t("pet.error.nickname"));
      return;
    }
    const result = await pet.updateProfile({ nickname: cleaned });
    if (!result.ok) setMessage(result.error ?? "");
    else {
      setNicknameDraft(cleaned);
      setMessage(t("pet.saved"));
    }
  };

  const pickEquipment = async (slot: keyof PetEquipment, value: string) => {
    const nextEquipment: PetEquipment = { ...snapshot.equipment, [slot]: value };
    const result = await pet.saveEquipment(nextEquipment);
    if (!result.ok) setMessage(result.error ?? "");
    else setMessage(t("pet.saved"));
  };

  const doReset = async () => {
    const result = await pet.resetPreferences();
    if (!result.ok) setMessage(result.error ?? "");
    else {
      setNicknameDraft(snapshot.nickname);
      setMessage(t("pet.reset_done"));
    }
  };

  const renderGuestSettings = () => (
    <div className="pip-menu-guest">
      <div className="pip-field">
        <label className="pip-label" htmlFor="pip-guest-nickname">{t("pet.nickname")}</label>
        <div className="pip-inline-input">
          <input
            id="pip-guest-nickname"
            className="input"
            value={nicknameDraft}
            aria-invalid={nicknameTooLong}
            aria-describedby="pip-guest-nickname-meta"
            onChange={(event) => setNicknameDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                if (!nicknameInvalid) void saveNickname();
              }
            }}
          />
          <button
            type="button"
            className="btn btn-sm"
            disabled={nicknameInvalid}
            onClick={() => void saveNickname()}
          >
            {t("pet.save")}
          </button>
        </div>
        <div className="pip-nickname-meta" id="pip-guest-nickname-meta">
          <span className={nicknameTooLong ? "pip-nickname-count is-over" : "pip-nickname-count"}>
            {nicknameChars}/{NICKNAME_MAX_LENGTH}
          </span>
          {nicknameTooLong ? (
            <span className="pip-nickname-error" role="alert">
              {t("pet.error.nickname_too_long")}
            </span>
          ) : null}
        </div>
      </div>
      <div className="pip-toggle-list">
        {(
          [
            ["speech_enabled", "pet.pref.speech"],
            ["message_enabled", "pet.pref.message"],
            ["rest_enabled", "pet.pref.rest"],
            ["roam_enabled", "pet.pref.roam"],
          ] as const
        ).map(([key, labelKey]) => (
          <button
            key={key}
            type="button"
            className="pip-toggle-row"
            aria-pressed={snapshot.preferences[key]}
            onClick={() => void updatePref({ [key]: !snapshot.preferences[key] })}
          >
            <span>{t(labelKey)}</span>
            <span className={`am-switch ${snapshot.preferences[key] ? "on" : ""}`} aria-hidden="true"><i /></span>
          </button>
        ))}
      </div>
      <div className="pip-dress-compact">
        <div className="pip-label">{t("pet.equipment")}</div>
        {(Object.keys(DEFAULT_EQUIPMENT) as (keyof PetEquipment)[]).map((slot) => (
          <div className="pip-dress-row" key={slot}>
            <span>{t(`pet.slot.${slot}`)}</span>
            <div className="pip-dress-options">
              {EQUIPMENT_OPTIONS.filter((item) => item.slot === slot).map((option) => {
                const locked = option.minLevel > snapshot.level;
                const active = snapshot.equipment[slot] === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    className={`pip-chip ${active ? "active" : ""} ${locked ? "locked" : ""}`}
                    disabled={locked}
                    title={locked ? t("pet.need_level", { level: option.minLevel }) : t(`pet.equip.${option.value}`)}
                    onClick={() => void pickEquipment(slot, option.value)}
                  >
                    {t(`pet.equip.${option.value}`)}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <div className="pip-menu-row-actions">
        <button type="button" className="btn btn-sm" onClick={() => setGuestSettings(false)}>
          {t("common.back")}
        </button>
        <button type="button" className="btn btn-sm" onClick={() => void doReset()}>
          {t("pet.reset_prefs")}
        </button>
      </div>
      {message ? <div className="pip-menu-message" role="status">{message}</div> : null}
    </div>
  );

  const menu = (
    <div
      ref={rootRef}
      className={`pip-quick-menu pip-quick-menu--${pos.placement}`}
      style={{ left: pos.left, top: pos.top }}
      role="menu"
      aria-label={t("pet.quick_menu")}
      tabIndex={-1}
    >
      <div className="pip-menu-head">
        <div className="pip-menu-head-top">
          <img
            className="pip-menu-avatar"
            src={`/pet/expressions/${expressionName}.png`}
            alt=""
            width={36}
            height={36}
          />
          <div className="pip-menu-head-info">
            <div className="pip-menu-title-line">
              <strong>{snapshot.nickname}</strong>
              <span className="am-tier am-tier--sm am-tier--plus">Lv.{snapshot.level}</span>
              <span className="pip-menu-title">{title}</span>
            </div>
            <span className="pip-menu-progress-text">
              {next === null
                ? `${t("pet.affinity")} ${snapshot.affinity} · ${t("pet.max_level")}`
                : `${t("pet.affinity")} ${snapshot.affinity} / ${next} · ${t("pet.to_next", { gap })}`}
            </span>
          </div>
        </div>
        <div className="pip-progress" aria-hidden="true">
          <i style={{ width: `${info.progress}%` }} />
        </div>
      </div>

      {guestSettings ? (
        renderGuestSettings()
      ) : (
        <>
          <div className="pip-menu-actions" role="group" aria-label={t("pet.interactions")}>
            <button
              ref={firstFocusRef}
              type="button"
              role="menuitem"
              data-pet-menu-item
              className="pip-action-btn"
              disabled={interacting}
              aria-busy={pet.interactBusy === "pet"}
              onClick={() => void doInteract("pet")}
            >
              <span aria-hidden="true">✋</span>
              {pet.interactBusy === "pet" ? t("pet.action.pat_busy") : t("pet.action.pat")}
              <em>+1</em>
            </button>
            <button
              type="button"
              role="menuitem"
              data-pet-menu-item
              className="pip-action-btn"
              disabled={interacting}
              aria-busy={pet.interactBusy === "feed"}
              onClick={() => void doInteract("feed")}
            >
              <span aria-hidden="true">🐟</span>
              {pet.interactBusy === "feed" ? t("pet.action.feed_busy") : t("pet.action.feed")}
              <em>+2</em>
            </button>
            <button
              type="button"
              role="menuitem"
              data-pet-menu-item
              className="pip-action-btn"
              disabled={interacting}
              aria-busy={pet.interactBusy === "play"}
              onClick={() => void doInteract("play")}
            >
              <span aria-hidden="true">🪶</span>
              {pet.interactBusy === "play" ? t("pet.action.play_busy") : t("pet.action.play")}
              <em>+2</em>
            </button>
          </div>

          <div className="pip-menu-list">
            {!isCompact ? (
              pet.floating ? (
                <button
                  type="button"
                  role="menuitem"
                  data-pet-menu-item
                  className="pip-menu-item"
                  onClick={() => {
                    pet.recall();
                    closeAndRestore();
                  }}
                >
                  {t("pet.action.recall")}
                </button>
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  data-pet-menu-item
                  className="pip-menu-item"
                  onClick={launch}
                >
                  {t("pet.action.fly")}
                </button>
              )
            ) : null}
            <button type="button" role="menuitem" data-pet-menu-item className="pip-menu-item" onClick={() => goSettings(true)}>
              {t("pet.action.dress")}
            </button>
            <button type="button" role="menuitem" data-pet-menu-item className="pip-menu-item" onClick={() => goSettings(false)}>
              {t("pet.action.settings")}
            </button>
            <button
              type="button"
              role="menuitem"
              data-pet-menu-item
              className="pip-menu-item"
              onClick={() => {
                pet.hideTemporarily();
                closeAndRestore();
              }}
            >
              {t("pet.action.hide")}
            </button>
          </div>
        </>
      )}
    </div>
  );

  return createPortal(menu, document.body);
}
