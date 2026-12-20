import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, api } from "../api/client";
import type { PetEquipment, PetPreferences, PetSnapshot } from "../api/types";
import { useAuth, useToast } from "./context";
import { prefersReducedMotion, useAccount } from "./account";
import {
  ACTION_DURATIONS,
  DEFAULT_PREFERENCES,
  REWARD_ACTIONS,
  beijingDay,
  beijingHour,
  defaultGuestState,
  dialogueText,
  equipmentUnlocked,
  guestInteract,
  guestSnapshot,
  loadGuestState,
  optionMinLevel,
  sanitizeNickname,
  saveGuestState,
  type DialogueScene,
  type GuestPetState,
  type PetActionName,
  type PetEmote,
  type PetRewardAction,
} from "./petRules";

interface ActionCommand {
  id: number;
  action: PetActionName;
  loop: boolean;
}

interface PetOutcome {
  ok: boolean;
  delta: number;
  firstDelta: number;
  capped: boolean;
  newly: string[];
  error?: string;
  code?: string;
}

interface PetOpResult {
  ok: boolean;
  error?: string;
  code?: string;
}

interface FloatPos {
  x: number;
  y: number;
}

interface PetContextValue {
  snapshot: PetSnapshot | null;
  loading: boolean;
  isGuest: boolean;
  accountKey: string;
  reduced: boolean;
  sessionHidden: boolean;
  hideTemporarily: () => void;
  showPet: () => void;
  floating: boolean;
  floatingPos: FloatPos;
  moving: boolean;
  petDragging: boolean;
  setPetDragging: (dragging: boolean) => void;
  launchFloating: (origin?: FloatPos) => void;
  beginFloatingAt: (pos: FloatPos) => void;
  endFloatingAt: (pos: FloatPos) => void;
  recall: () => void;
  setFloatingPos: (pos: FloatPos) => void;
  dockFloating: (x: number, y: number) => FloatPos;
  actionCommand: ActionCommand | null;
  requestAction: (
    action: PetActionName,
    opts?: { priority?: number; loop?: boolean; force?: boolean },
  ) => void;
  interactBusy: PetRewardAction | null;
  interact: (action: PetRewardAction, from?: "main" | "preview") => Promise<PetOutcome>;
  deltaPopup: { id: number; delta: number; firstDelta: number; capped: boolean; newly: string[] } | null;
  bubble: { id: number; text: string } | null;
  emote: { id: number; kind: PetEmote } | null;
  flashEmote: (kind: PetEmote) => void;
  updateProfile: (patch: {
    nickname?: string;
    preferences?: Partial<PetPreferences>;
  }) => Promise<PetOpResult>;
  saveEquipment: (equipment: PetEquipment) => Promise<PetOpResult>;
  resetPreferences: () => Promise<PetOpResult>;
  refreshPet: () => Promise<void>;
  speakScene: (scene: DialogueScene, opts?: { interaction?: boolean }) => void;
}

const PetContext = createContext<PetContextValue | null>(null);

const PET_QUERY_KEY = "pet";
const BUBBLE_MS = 3000;
const COOLDOWN_MS = 120_000;

interface SessionSpeech {
  firstUsed: boolean;
  cooldownUntil: number;
  last: Record<string, number>;
}

function sessionKey(accountKey: string) {
  return `vh.pip.session.${accountKey}`;
}

function readSession(accountKey: string): SessionSpeech {
  try {
    const raw = window.sessionStorage.getItem(sessionKey(accountKey));
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SessionSpeech>;
      return {
        firstUsed: Boolean(parsed.firstUsed),
        cooldownUntil: Number(parsed.cooldownUntil) || 0,
        last: parsed.last && typeof parsed.last === "object" ? (parsed.last as Record<string, number>) : {},
      };
    }
  } catch {
    // sessionStorage 不可用时退回内存
  }
  return { firstUsed: false, cooldownUntil: 0, last: {} };
}

function writeSession(accountKey: string, value: SessionSpeech) {
  try {
    window.sessionStorage.setItem(sessionKey(accountKey), JSON.stringify(value));
  } catch {
    // ignore storage failure
  }
}

function hiddenKey(accountKey: string) {
  return `vh.pip.hidden.${accountKey}`;
}

function readHidden(accountKey: string): boolean {
  try {
    return window.sessionStorage.getItem(hiddenKey(accountKey)) === "1";
  } catch {
    return false;
  }
}

function writeHidden(accountKey: string, value: boolean) {
  try {
    if (value) window.sessionStorage.setItem(hiddenKey(accountKey), "1");
    else window.sessionStorage.removeItem(hiddenKey(accountKey));
  } catch {
    // ignore
  }
}

function makeEventId(): string {
  try {
    if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
      return crypto.randomUUID();
    }
  } catch {
    // fallthrough
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const random = (Math.random() * 16) | 0;
    const value = char === "x" ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  });
}

function timeValue(value?: string | null): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isBlockedTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest("[data-pip-root]")) return false;
  if (target.closest("input, textarea, select, [contenteditable='true']")) return true;
  return false;
}

function clampFloating(pos: FloatPos, size = 64): FloatPos {
  if (typeof window === "undefined") return pos;
  const margin = 8;
  return {
    x: Math.min(Math.max(margin, pos.x), Math.max(margin, window.innerWidth - size - margin)),
    y: Math.min(Math.max(margin, pos.y), Math.max(margin, window.innerHeight - size - margin)),
  };
}

function randomFloatingPos(origin: FloatPos, size = 64): FloatPos {
  if (typeof window === "undefined") return origin;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const margin = 8;
  const maxX = Math.max(margin, vw - size - margin);
  const maxY = Math.max(margin, vh - size - margin);
  const blockers: DOMRect[] = [];
  document
    .querySelectorAll<HTMLElement>(
      "button, a[href], input, textarea, select, [contenteditable='true'], [role='dialog']",
    )
    .forEach((node) => {
      if (node.closest("[data-pip-root]")) return;
      const style = window.getComputedStyle(node);
      if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") return;
      const rect = node.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) return;
      if (rect.bottom < 0 || rect.right < 0 || rect.top > vh || rect.left > vw) return;
      blockers.push(rect);
    });
  const safe = (pos: FloatPos) => {
    if (pos.x < margin || pos.y < margin) return false;
    if (pos.x + size > vw - margin || pos.y + size > vh - margin) return false;
    return !blockers.some(
      (rect) =>
        pos.x < rect.right + 6 &&
        pos.x + size > rect.left - 6 &&
        pos.y < rect.bottom + 6 &&
        pos.y + size > rect.top - 6,
    );
  };
  const randomPos = (): FloatPos => ({
    x: margin + Math.random() * (maxX - margin),
    y: margin + Math.random() * (maxY - margin),
  });
  for (let i = 0; i < 48; i += 1) {
    const pos = randomPos();
    const dx = pos.x + size / 2 - origin.x;
    const dy = pos.y + size / 2 - origin.y;
    if (Math.hypot(dx, dy) < 120) continue;
    if (!safe(pos)) continue;
    return pos;
  }
  return clampFloating(randomPos(), size);
}

function findSafeDock(prefer: FloatPos, size = 64): FloatPos {
  if (typeof window === "undefined") return prefer;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const margin = 8;
  const scroll = 10;
  const clamp = (pos: FloatPos): FloatPos => ({
    x: Math.min(Math.max(margin, pos.x), Math.max(margin, vw - size - margin)),
    y: Math.min(Math.max(margin, pos.y), Math.max(margin, vh - size - margin)),
  });
  const blockers: DOMRect[] = [];
  document
    .querySelectorAll<HTMLElement>(
      "button, a[href], input, textarea, select, [contenteditable='true'], [role='dialog']",
    )
    .forEach((node) => {
      if (node.closest("[data-pip-root]")) return;
      const style = window.getComputedStyle(node);
      if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") return;
      const rect = node.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) return;
      if (rect.bottom < 0 || rect.right < 0 || rect.top > vh || rect.left > vw) return;
      blockers.push(rect);
    });
  const safe = (pos: FloatPos) => {
    if (pos.x < margin || pos.y < margin) return false;
    if (pos.x + size > vw - margin || pos.y + size > vh - margin) return false;
    return !blockers.some(
      (rect) =>
        pos.x < rect.right + 6 &&
        pos.x + size > rect.left - 6 &&
        pos.y < rect.bottom + 6 &&
        pos.y + size > rect.top - 6,
    );
  };
  const candidates: FloatPos[] = [];
  const step = 26;
  for (let y = margin; y <= vh - size - margin; y += step) {
    candidates.push({ x: vw - size - scroll, y });
    candidates.push({ x: margin, y });
  }
  for (let x = margin; x <= vw - size - margin; x += step) {
    candidates.push({ x, y: margin });
    candidates.push({ x, y: vh - size - margin });
  }
  const preferredCenter = { x: prefer.x, y: prefer.y };
  const scored = candidates
    .filter(safe)
    .map((pos) => ({
      pos,
      score: Math.abs(pos.x + size / 2 - preferredCenter.x) + Math.abs(pos.y + size / 2 - preferredCenter.y),
    }))
    .sort((a, b) => a.score - b.score);
  if (scored.length) return scored[0].pos;
  return clamp(prefer);
}

export function PetProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const { push } = useToast();
  const queryClient = useQueryClient();
  const { prefs, language, t, petEvent, setPreference, summary, overview } = useAccount();
  const accountKey = user?.id ?? "guest";

  const query = useQuery({
    queryKey: [PET_QUERY_KEY, user?.id ?? "guest"],
    queryFn: api.pet.snapshot,
    enabled: Boolean(user),
    staleTime: 15_000,
    refetchOnWindowFocus: false,
    retry: 1,
  });

  const [guest, setGuest] = useState<GuestPetState>(loadGuestState);
  const guestRef = useRef(guest);
  guestRef.current = guest;

  const guestSnap = useMemo(() => guestSnapshot(guest), [guest]);
  const snapshot: PetSnapshot | null = user ? query.data ?? null : guestSnap;
  const snapshotRef = useRef<PetSnapshot | null>(snapshot);
  snapshotRef.current = snapshot;

  const [systemReduced, setSystemReduced] = useState(false);
  useEffect(() => {
    try {
      const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
      setSystemReduced(mq.matches);
      const listener = (event: MediaQueryListEvent) => setSystemReduced(event.matches);
      mq.addEventListener("change", listener);
      return () => mq.removeEventListener("change", listener);
    } catch {
      return undefined;
    }
  }, []);
  const reduced = prefersReducedMotion(prefs) || systemReduced;

  const [sessionHidden, setSessionHidden] = useState(false);
  useEffect(() => {
    setSessionHidden(readHidden(accountKey));
  }, [accountKey]);

  const hideTemporarily = useCallback(() => {
    setSessionHidden(true);
    writeHidden(accountKey, true);
  }, [accountKey]);

  const showPet = useCallback(() => {
    setSessionHidden(false);
    writeHidden(accountKey, false);
  }, [accountKey]);

  const [actionCommand, setActionCommand] = useState<ActionCommand | null>(null);
  const actionSeq = useRef(0);
  const priorityRef = useRef({ priority: 0, until: 0 });

  const requestAction = useCallback<PetContextValue["requestAction"]>((action, opts = {}) => {
    const now = Date.now();
    const priority = opts.priority ?? 3;
    const active = now < priorityRef.current.until;
    if (!opts.force && active && priority < priorityRef.current.priority) return;
    const loop = opts.loop ?? (action === "sleep" || action === "walk" || action === "fly");
    const duration = ACTION_DURATIONS[action] ?? 800;
    priorityRef.current = {
      priority,
      until: loop
        ? now + (action === "sleep" ? 24 * 3600 * 1000 : Math.max(duration, 5000))
        : now + duration + 80,
    };
    actionSeq.current += 1;
    setActionCommand({ id: actionSeq.current, action, loop });
  }, []);

  const [bubble, setBubble] = useState<{ id: number; text: string } | null>(null);
  const bubbleSeq = useRef(0);
  const bubbleTimer = useRef<number | null>(null);
  const clearBubble = useCallback(() => {
    if (bubbleTimer.current !== null) {
      window.clearTimeout(bubbleTimer.current);
      bubbleTimer.current = null;
    }
    setBubble(null);
  }, []);

  const [emote, setEmote] = useState<{ id: number; kind: PetEmote } | null>(null);
  const emoteSeq = useRef(0);
  const emoteTimer = useRef<number | null>(null);
  const flashEmote = useCallback((kind: PetEmote) => {
    if (emoteTimer.current !== null) window.clearTimeout(emoteTimer.current);
    emoteSeq.current += 1;
    setEmote({ id: emoteSeq.current, kind });
    emoteTimer.current = window.setTimeout(() => {
      setEmote(null);
      emoteTimer.current = null;
    }, 1400);
  }, []);

  const [deltaPopup, setDeltaPopup] = useState<{
    id: number;
    delta: number;
    firstDelta: number;
    capped: boolean;
    newly: string[];
  } | null>(null);
  const deltaSeq = useRef(0);
  const deltaTimer = useRef<number | null>(null);
  const showDelta = useCallback((delta: number, firstDelta: number, capped: boolean, newly: string[]) => {
    if (deltaTimer.current !== null) window.clearTimeout(deltaTimer.current);
    deltaSeq.current += 1;
    setDeltaPopup({ id: deltaSeq.current, delta, firstDelta, capped, newly });
    deltaTimer.current = window.setTimeout(() => {
      setDeltaPopup(null);
      deltaTimer.current = null;
    }, 2200);
  }, []);

  const speakScene = useCallback<PetContextValue["speakScene"]>(
    (scene, opts = {}) => {
      const current = snapshotRef.current;
      if (!current) return;
      if (document.visibilityState !== "visible") return;
      const session = readSession(accountKey);
      const now = Date.now();
      let allow = false;
      if (opts.interaction && !session.firstUsed) {
        session.firstUsed = true;
        allow = current.preferences.speech_enabled;
      } else {
        if (!session.firstUsed) return;
        if (!current.preferences.speech_enabled) return;
        if (now < session.cooldownUntil) return;
        allow = true;
      }
      if (!allow) {
        writeSession(accountKey, session);
        return;
      }
      const targetScene: DialogueScene = opts.interaction && !session.cooldownUntil ? "first_meet" : scene;
      const picked = dialogueText(
        opts.interaction && scene === "first_meet" ? "first_meet" : targetScene,
        language,
        current.nickname,
        session.last[scene] ?? -1,
      );
      if (!picked) {
        writeSession(accountKey, session);
        return;
      }
      session.last[scene] = picked.index;
      session.cooldownUntil = now + COOLDOWN_MS;
      writeSession(accountKey, session);
      if (bubbleTimer.current !== null) window.clearTimeout(bubbleTimer.current);
      bubbleSeq.current += 1;
      setBubble({ id: bubbleSeq.current, text: picked.text });
      bubbleTimer.current = window.setTimeout(() => {
        setBubble(null);
        bubbleTimer.current = null;
      }, BUBBLE_MS);
    },
    [accountKey, language],
  );

  // 语言切换、关闭气泡或宠物隐藏时立即清理当前气泡。
  useEffect(() => {
    clearBubble();
  }, [language, clearBubble]);
  useEffect(() => {
    if (snapshot && !snapshot.preferences.speech_enabled) clearBubble();
  }, [snapshot, clearBubble]);

  const recallRef = useRef<() => void>(() => undefined);
  const [interactBusy, setInteractBusy] = useState<PetRewardAction | null>(null);
  const busyRef = useRef<Record<string, boolean>>({});
  const lastActivity = useRef(Date.now());
  const sleepingRef = useRef(false);
  const yawnedRef = useRef(false);

  const touchActivity = useCallback(() => {
    lastActivity.current = Date.now();
    yawnedRef.current = false;
    if (sleepingRef.current) {
      sleepingRef.current = false;
      requestAction("wake", { priority: 4, force: true });
    }
  }, [requestAction]);

  const mapError = useCallback(
    (error: unknown, fallback: "interact" | "profile" | "equipment"): PetOpResult => {
      if (error instanceof ApiError) {
        if (error.code === "REVISION_CONFLICT") {
          return { ok: false, code: error.code, error: t("pet.error.revision_conflict") };
        }
        if (error.code === "EQUIPMENT_LOCKED") {
          return { ok: false, code: error.code, error: t("pet.error.equipment_locked") };
        }
        if (error.code === "DAY_CHANGED") {
          return { ok: false, code: error.code, error: t("pet.error.day_changed") };
        }
        if (error.code === "EVENT_CONFLICT") {
          return { ok: false, code: error.code, error: t("pet.error.event_conflict") };
        }
        if (error.code === "INVALID_INPUT") {
          return {
            ok: false,
            code: error.code,
            error: fallback === "profile" ? t("pet.error.nickname") : error.message || t("pet.error.invalid"),
          };
        }
        if (error.status >= 500) {
          return {
            ok: false,
            code: "TEMPORARILY_UNAVAILABLE",
            error: fallback === "interact" ? t("pet.offline_not_counted") : t("pet.error.temporarily_unavailable"),
          };
        }
        return { ok: false, error: error.message || t("common.unknown_error") };
      }
      return {
        ok: false,
        code: "TEMPORARILY_UNAVAILABLE",
        error: fallback === "interact" ? t("pet.offline_not_counted") : t("pet.error.temporarily_unavailable"),
      };
    },
    [t],
  );

  const commitGuest = useCallback(
    (next: GuestPetState) => {
      guestRef.current = next;
      setGuest(next);
      const saved = saveGuestState(next);
      if (!saved) push(t("pet.guest_storage_failed"), "info");
    },
    [push, t],
  );

  const refreshPet = useCallback(async () => {
    if (user) {
      await queryClient.invalidateQueries({ queryKey: [PET_QUERY_KEY, user.id] });
    } else {
      const current = guestRef.current;
      if (current.today.day !== beijingDay()) {
        commitGuest({ ...current, today: { ...defaultGuestState().today } });
      }
    }
  }, [user, queryClient, commitGuest]);

  const interact = useCallback<PetContextValue["interact"]>(
    async (action, from = "main") => {
      const current = snapshotRef.current;
      if (!current) {
        return { ok: false, delta: 0, firstDelta: 0, capped: false, newly: [], error: t("pet.loading") };
      }
      if (busyRef.current[action]) {
        return { ok: false, delta: 0, firstDelta: 0, capped: false, newly: [] };
      }
      const spec = REWARD_ACTIONS[action];
      if (from === "main") {
        touchActivity();
        requestAction(spec.action, { priority: 5, force: true });
        speakScene(action === "pet" ? "pat" : action === "feed" ? "feed" : "play", { interaction: true });
      }
      // 已确认当日额度用尽时只播放本地动作，不再重复请求后端；跨日或数据失效时交由后端核对。
      const today = current.today;
      if (today.day === beijingDay() && Number(today.used?.[action] || 0) >= spec.limit) {
        if (from === "main") showDelta(0, 0, true, []);
        return { ok: true, delta: 0, firstDelta: 0, capped: true, newly: [] };
      }

      busyRef.current[action] = true;
      setInteractBusy(action);
      try {
        if (!user) {
          const result = guestInteract(guestRef.current, action);
          commitGuest(result.next);
          if (from === "main") {
            showDelta(result.delta, result.firstDelta, result.capped, result.newly);
          }
          if (result.newly.length) {
            flashEmote("star");
            if (from === "main") {
              window.setTimeout(() => requestAction("celebrate", { priority: 4, force: true }), 900);
            }
          }
          return {
            ok: true,
            delta: result.delta,
            firstDelta: result.firstDelta,
            capped: result.capped,
            newly: result.newly,
          };
        }
        const result = await api.pet.interact({
          event_id: makeEventId(),
          action,
          expected_day: current.today.day,
        });
        queryClient.setQueryData<PetSnapshot>([PET_QUERY_KEY, user.id], result.snapshot);
        snapshotRef.current = result.snapshot;
        if (from === "main" && !result.replayed) {
          showDelta(result.delta, result.first_delta, result.capped, result.newly_unlocked);
        }
        if (result.newly_unlocked.length) {
          flashEmote("star");
          if (from === "main") {
            window.setTimeout(() => requestAction("celebrate", { priority: 4, force: true }), 900);
          }
        }
        return {
          ok: true,
          delta: result.delta,
          firstDelta: result.first_delta,
          capped: result.capped,
          newly: result.newly_unlocked,
        };
      } catch (error) {
        if (error instanceof ApiError && (error.code === "DAY_CHANGED" || error.code === "EVENT_CONFLICT")) {
          void queryClient.invalidateQueries({ queryKey: [PET_QUERY_KEY, user?.id ?? "guest"] });
        }
        const mapped = mapError(error, "interact");
        if (mapped.error) push(mapped.error, "error");
        flashEmote("question");
        return {
          ok: false,
          delta: 0,
          firstDelta: 0,
          capped: false,
          newly: [],
          error: mapped.error,
          code: mapped.code,
        };
      } finally {
        busyRef.current[action] = false;
        setInteractBusy((prev) => (prev === action ? null : prev));
      }
    },
    [
      commitGuest,
      flashEmote,
      mapError,
      push,
      queryClient,
      requestAction,
      showDelta,
      speakScene,
      t,
      touchActivity,
      user,
    ],
  );

  const updateProfile = useCallback<PetContextValue["updateProfile"]>(
    async (patch) => {
      const current = snapshotRef.current;
      if (!current) return { ok: false, error: t("pet.loading") };
      let nextPatch = patch;
      if (patch.nickname !== undefined) {
        const cleaned = sanitizeNickname(patch.nickname);
        if (!cleaned) return { ok: false, code: "INVALID_INPUT", error: t("pet.error.nickname") };
        nextPatch = { ...patch, nickname: cleaned };
      }
      if (!user) {
        const base = guestRef.current;
        commitGuest({
          ...base,
          nickname: nextPatch.nickname ?? base.nickname,
          preferences: nextPatch.preferences
            ? { ...base.preferences, ...nextPatch.preferences }
            : base.preferences,
        });
        return { ok: true };
      }
      try {
        const updated = await api.pet.patch({
          revision: current.revision,
          ...(nextPatch.nickname !== undefined ? { nickname: nextPatch.nickname } : {}),
          ...(nextPatch.preferences ? { preferences: nextPatch.preferences } : {}),
        });
        queryClient.setQueryData<PetSnapshot>([PET_QUERY_KEY, user.id], updated);
        return { ok: true };
      } catch (error) {
        if (error instanceof ApiError && error.code === "REVISION_CONFLICT") {
          void refreshPet();
        }
        return mapError(error, "profile");
      }
    },
    [commitGuest, mapError, queryClient, refreshPet, t, user],
  );

  const saveEquipment = useCallback<PetContextValue["saveEquipment"]>(
    async (equipment) => {
      const current = snapshotRef.current;
      if (!current) return { ok: false, error: t("pet.loading") };
      for (const [slot, value] of Object.entries(equipment) as [keyof PetEquipment, string][]) {
        const minLevel = optionMinLevel(slot, value);
        if (minLevel > current.level) {
          return {
            ok: false,
            code: "EQUIPMENT_LOCKED",
            error: t("pet.error.equipment_locked_level", { level: minLevel }),
          };
        }
      }
      if (!equipmentUnlocked(equipment, current.level)) {
        return { ok: false, code: "EQUIPMENT_LOCKED", error: t("pet.error.equipment_locked") };
      }
      if (!user) {
        const base = guestRef.current;
        commitGuest({ ...base, equipment: { ...equipment } });
        return { ok: true };
      }
      try {
        const updated = await api.pet.updateEquipment({
          revision: current.revision,
          equipment,
        });
        queryClient.setQueryData<PetSnapshot>([PET_QUERY_KEY, user.id], updated);
        return { ok: true };
      } catch (error) {
        if (error instanceof ApiError && error.code === "REVISION_CONFLICT") {
          void refreshPet();
        }
        return mapError(error, "equipment");
      }
    },
    [commitGuest, mapError, queryClient, refreshPet, t, user],
  );

  const resetPreferences = useCallback<PetContextValue["resetPreferences"]>(
    async () => {
      const result = await updateProfile({ preferences: { ...DEFAULT_PREFERENCES } });
      await setPreference({ pet_visible: true, pet_interactive: true });
      showPet();
      recallRef.current();
      return result;
    },
    [setPreference, showPet, updateProfile],
  );

  // ---------------- 放飞与停靠 ----------------
  const [floating, setFloating] = useState(false);
  const [floatingPos, setFloatingPosState] = useState<FloatPos>({ x: 0, y: 0 });
  const floatingPosRef = useRef(floatingPos);
  floatingPosRef.current = floatingPos;
  const [moving, setMoving] = useState(false);
  const [petDragging, setPetDraggingState] = useState(false);
  const setPetDragging = useCallback((dragging: boolean) => {
    setPetDraggingState(dragging);
  }, []);
  const moveTimers = useRef<number[]>([]);
  const recallTimerRef = useRef<number | null>(null);
  const clearRecallTimer = useCallback(() => {
    if (recallTimerRef.current !== null) {
      window.clearTimeout(recallTimerRef.current);
      recallTimerRef.current = null;
    }
  }, []);
  const clearMoveTimers = useCallback(() => {
    moveTimers.current.forEach((timer) => window.clearTimeout(timer));
    moveTimers.current = [];
  }, []);
  const scheduleMove = useCallback((fn: () => void, delay: number) => {
    const timer = window.setTimeout(fn, delay);
    moveTimers.current.push(timer);
  }, []);

  const setFloatingPos = useCallback((pos: FloatPos) => {
    setFloatingPosState(clampFloating(pos));
  }, []);

  const dockFloating = useCallback((x: number, y: number) => {
    const docked = findSafeDock({ x, y });
    setFloatingPosState(docked);
    return docked;
  }, []);

  const beginFloatingAt = useCallback(
    (pos: FloatPos) => {
      clearMoveTimers();
      clearRecallTimer();
      setFloatingPosState(clampFloating(pos));
      setFloating(true);
      setMoving(false);
      requestAction("spread", { priority: 6, force: true });
    },
    [clearMoveTimers, clearRecallTimer, requestAction],
  );

  const endFloatingAt = useCallback(
    (pos: FloatPos) => {
      clearMoveTimers();
      clearRecallTimer();
      setFloatingPosState(clampFloating(pos));
      setFloating(true);
      setMoving(false);
      requestAction("land", { priority: 5, force: true });
    },
    [clearMoveTimers, clearRecallTimer, requestAction],
  );

  const launchFloating = useCallback(
    (origin?: FloatPos) => {
      if (typeof window === "undefined") return;
      clearMoveTimers();
      clearRecallTimer();
      const from = origin ?? {
        x: window.innerWidth / 2,
        y: window.innerHeight / 2,
      };
      const target = randomFloatingPos(from);
      setFloatingPosState(target);
      setFloating(true);
      setMoving(true);
      requestAction("takeoff", { priority: 6, force: true });
      scheduleMove(() => requestAction("fly", { priority: 6, force: true, loop: true }), 240);
      scheduleMove(() => {
        setMoving(false);
        requestAction("land", { priority: 5, force: true });
      }, 760);
    },
    [clearMoveTimers, clearRecallTimer, requestAction, scheduleMove],
  );

  const recall = useCallback(() => {
    if (!floating) return;
    clearMoveTimers();
    clearRecallTimer();
    setFloating(false);
    if (reduced) {
      setMoving(false);
      requestAction("land", { priority: 5, force: true });
      return;
    }
    setMoving(true);
    requestAction("fly", { priority: 6, force: true, loop: true });
    recallTimerRef.current = window.setTimeout(() => {
      recallTimerRef.current = null;
      setMoving(false);
      requestAction("land", { priority: 5, force: true });
    }, 560);
  }, [clearMoveTimers, clearRecallTimer, floating, reduced, requestAction]);

  recallRef.current = recall;

  // 切换账号时清空临时飞行状态。
  useEffect(() => {
    clearMoveTimers();
    clearRecallTimer();
    setFloating(false);
    setMoving(false);
    setPetDraggingState(false);
    sleepingRef.current = false;
    yawnedRef.current = false;
    priorityRef.current = { priority: 0, until: 0 };
    clearBubble();
    setEmote(null);
    setDeltaPopup(null);
  }, [accountKey, clearBubble, clearMoveTimers, clearRecallTimer]);

  // ---------------- 全局事件 ----------------
  useEffect(() => {
    const onPointer = (event: PointerEvent) => {
      if (isBlockedTarget(event.target)) return;
      touchActivity();
    };
    const onKey = () => touchActivity();
    const onScroll = () => touchActivity();
    window.addEventListener("pointerdown", onPointer, { passive: true });
    window.addEventListener("keydown", onKey, { passive: true });
    window.addEventListener("touchstart", onKey, { passive: true });
    window.addEventListener("scroll", onScroll, { passive: true, capture: true });
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("touchstart", onKey);
      window.removeEventListener("scroll", onScroll, { capture: true });
    };
  }, [touchActivity]);

  // 账户签到与错误事件。
  useEffect(() => {
    if (!petEvent) return;
    if (petEvent.type === "checkin") {
      if (user) void queryClient.invalidateQueries({ queryKey: [PET_QUERY_KEY, user.id] });
      requestAction("celebrate", { priority: 4, force: true });
      flashEmote("coin");
      speakScene("checkin");
    }
  }, [petEvent, user, queryClient, requestAction, flashEmote, speakScene]);

  const lastErrorAt = useRef(0);
  useEffect(() => {
    const onError = () => {
      const now = Date.now();
      if (now - lastErrorAt.current < 1200) return;
      lastErrorAt.current = now;
      if (!snapshotRef.current) return;
      requestAction("tilt", { priority: 3, force: true });
      flashEmote("question");
    };
    window.addEventListener("vh:pet-error", onError);
    return () => window.removeEventListener("vh:pet-error", onError);
  }, [requestAction, flashEmote]);

  // 主题切换回应（初次同步静默）。
  const theme = prefs.theme;
  const lastThemeRef = useRef<string | null>(null);
  useEffect(() => {
    if (!theme) return;
    if (lastThemeRef.current === null) {
      lastThemeRef.current = theme;
      return;
    }
    if (lastThemeRef.current === theme) return;
    lastThemeRef.current = theme;
    if (!snapshotRef.current) return;
    if (theme === "light") {
      requestAction("hop", { priority: 3 });
      flashEmote("sun");
    } else {
      requestAction("yawn", { priority: 3 });
      flashEmote("moon");
    }
  }, [theme, requestAction, flashEmote]);

  // 通知元数据判新（含首次基线、不做正文传递）。
  const notifyBaseline = useRef<{
    ready: boolean;
    annTime: number;
    annId: string;
    replyTime: number;
    replyId: string;
  } | null>(null);
  useEffect(() => {
    const currentUser = overview?.user;
    if (!currentUser) {
      notifyBaseline.current = null;
      return;
    }
    const data = summary;
    const ann = data.latest_announcement ?? null;
    const reply = data.latest_owner_reply ?? null;
    if (!notifyBaseline.current || !notifyBaseline.current.ready) {
      notifyBaseline.current = {
        ready: true,
        annTime: timeValue(ann?.occurred_at),
        annId: ann?.id ?? "",
        replyTime: timeValue(reply?.occurred_at),
        replyId: reply?.id ?? "",
      };
      return;
    }
    const base = notifyBaseline.current;
    let trigger = false;
    if (ann) {
      const tVal = timeValue(ann.occurred_at);
      const isNew = tVal > base.annTime || (tVal === base.annTime && ann.id !== base.annId && tVal > 0);
      if (isNew) {
        if (ann.unread && prefs.notify_system) trigger = true;
        if (tVal >= base.annTime) {
          base.annTime = tVal;
          base.annId = ann.id;
        }
      }
    }
    if (reply) {
      const tVal = timeValue(reply.occurred_at);
      const isNew = tVal > base.replyTime || (tVal === base.replyTime && reply.id !== base.replyId && tVal > 0);
      if (isNew) {
        if (reply.unread && prefs.notify_feedback) trigger = true;
        if (tVal >= base.replyTime) {
          base.replyTime = tVal;
          base.replyId = reply.id;
        }
      }
    }
    if (!trigger) return;
    if (!snapshotRef.current?.preferences.message_enabled) return;
    requestAction("wave", { priority: 3, force: true });
    flashEmote("envelope");
    speakScene("message");
  }, [
    overview?.user?.id,
    prefs.notify_system,
    prefs.notify_feedback,
    summary,
    requestAction,
    flashEmote,
    speakScene,
  ]);

  // 每日首次问候（按账户、北京时间日期记录）。
  useEffect(() => {
    if (!snapshot || !prefs.pet_visible) return;
    if (sessionHidden || document.visibilityState !== "visible") return;
    const key = `vh.pip.greet.v1.${accountKey}.${beijingDay()}`;
    try {
      if (window.localStorage.getItem(key) === "1") return;
      window.localStorage.setItem(key, "1");
    } catch {
      // 存储不可用时仅本次会话问候一次
    }
    requestAction(reduced ? "tilt" : "wave", { priority: 2 });
    const hour = beijingHour();
    if (hour >= 5 && hour < 11) speakScene("morning");
    else if (hour >= 22 || hour < 5) speakScene("night");
  }, [
    snapshot,
    accountKey,
    prefs.pet_visible,
    sessionHidden,
    reduced,
    requestAction,
    speakScene,
  ]);

  // 自动休息：3 分钟打哈欠，8 分钟入睡；恢复活动后惊醒。
  useEffect(() => {
    if (!snapshot || !prefs.pet_interactive) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      if (!prefs.pet_visible || sessionHidden || !snapshotRef.current) return;
      const current = snapshotRef.current;
      const idle = Date.now() - lastActivity.current;
      if (!current.preferences.rest_enabled) {
        if (sleepingRef.current) {
          sleepingRef.current = false;
          requestAction("wake", { priority: 4 });
        }
        return;
      }
      if (reduced) return;
      if (idle >= 8 * 60 * 1000 && !sleepingRef.current) {
        sleepingRef.current = true;
        yawnedRef.current = true;
        requestAction("sleep", { priority: 2, loop: true });
        speakScene("sleep");
      } else if (idle >= 3 * 60 * 1000 && !yawnedRef.current) {
        yawnedRef.current = true;
        requestAction("yawn", { priority: 2 });
        speakScene("work");
      }
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [
    snapshot?.preferences.rest_enabled,
    prefs.pet_interactive,
    prefs.pet_visible,
    sessionHidden,
    reduced,
    requestAction,
    speakScene,
    snapshot,
  ]);

  // 页面可见性、重新聚焦、网络恢复与跨日刷新。
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        clearBubble();
        lastActivity.current = Date.now();
      } else if (user) {
        lastActivity.current = Date.now();
        void queryClient.invalidateQueries({ queryKey: [PET_QUERY_KEY, user.id] });
      }
    };
    const onFocus = () => {
      if (user && document.visibilityState === "visible") {
        void queryClient.invalidateQueries({ queryKey: [PET_QUERY_KEY, user.id] });
      }
    };
    const onOnline = () => {
      if (user) void queryClient.invalidateQueries({ queryKey: [PET_QUERY_KEY, user.id] });
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onOnline);
    const dayTimer = window.setInterval(() => {
      const current = snapshotRef.current;
      if (current && current.today.day && current.today.day !== beijingDay()) {
        void refreshPet();
      }
    }, 60_000);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onOnline);
      window.clearInterval(dayTimer);
    };
  }, [user, queryClient, clearBubble, refreshPet]);

  // 放飞后的自主活动：20–45 秒随机散步或短飞，输入期间暂停。
  useEffect(() => {
    if (!floating || reduced || !snapshot?.preferences.roam_enabled || !prefs.pet_interactive) return;
    if (sessionHidden || !prefs.pet_visible) return;
    let cancelled = false;
    let timer = 0;
    let composing = false;
    const onComp = () => {
      composing = true;
    };
    const onCompEnd = () => {
      composing = false;
    };
    window.addEventListener("compositionstart", onComp);
    window.addEventListener("compositionend", onCompEnd);
    const canRoam = () => {
      if (cancelled || document.visibilityState !== "visible" || composing) return false;
      const active = document.activeElement;
      if (active && isBlockedTarget(active)) return false;
      if (document.querySelector("[role='dialog'][aria-modal='true']")) return false;
      return true;
    };
    const schedule = () => {
      timer = window.setTimeout(() => {
        if (!cancelled && canRoam()) run();
        schedule();
      }, 20_000 + Math.random() * 25_000);
    };
    const run = () => {
      const roll = Math.random();
      if (roll < 0.3) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const size = 64;
      const current = floatingPosRef.current;
      const edges: FloatPos[] = [
        { x: vw - size - 10, y: 40 + Math.random() * Math.max(40, vh - size - 80) },
        { x: 40 + Math.random() * Math.max(40, vw - size - 80), y: vh - size - 8 },
        { x: 40 + Math.random() * Math.max(40, vw - size - 80), y: 8 },
      ];
      const target = findSafeDock(edges[Math.floor(Math.random() * edges.length)], size);
      const distance = Math.abs(target.x - current.x) + Math.abs(target.y - current.y);
      if (distance < 70) return;
      const fly = roll > 0.62 || distance > 320;
      const travel = fly ? 620 : 900;
      clearMoveTimers();
      setMoving(true);
      setFloatingPosState(target);
      if (fly) {
        requestAction("takeoff", { priority: 2, force: true });
        scheduleMove(() => {
          if (!cancelled) requestAction("fly", { priority: 2, force: true, loop: true });
        }, 200);
      } else {
        requestAction("walk", { priority: 2, force: true, loop: true });
      }
      scheduleMove(() => {
        if (cancelled) return;
        setMoving(false);
        requestAction(fly ? "land" : "tilt", { priority: 2, force: true });
      }, travel);
    };
    schedule();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.removeEventListener("compositionstart", onComp);
      window.removeEventListener("compositionend", onCompEnd);
      clearMoveTimers();
    };
  }, [
    floating,
    reduced,
    snapshot?.preferences.roam_enabled,
    prefs.pet_interactive,
    prefs.pet_visible,
    sessionHidden,
    requestAction,
    clearMoveTimers,
    scheduleMove,
  ]);

  const value = useMemo<PetContextValue>(
    () => ({
      snapshot,
      loading: Boolean(user) && query.isLoading && !query.data,
      isGuest: !user,
      accountKey,
      reduced,
      sessionHidden,
      hideTemporarily,
      showPet,
      floating,
      floatingPos,
      moving,
      petDragging,
      setPetDragging,
      launchFloating,
      beginFloatingAt,
      endFloatingAt,
      recall,
      setFloatingPos,
      dockFloating,
      actionCommand,
      requestAction,
      interactBusy,
      interact,
      deltaPopup,
      bubble,
      emote,
      flashEmote,
      updateProfile,
      saveEquipment,
      resetPreferences,
      refreshPet,
      speakScene,
    }),
    [
      snapshot,
      user,
      query.isLoading,
      query.data,
      accountKey,
      reduced,
      sessionHidden,
      hideTemporarily,
      showPet,
      floating,
      floatingPos,
      moving,
      petDragging,
      setPetDragging,
      launchFloating,
      beginFloatingAt,
      endFloatingAt,
      recall,
      setFloatingPos,
      dockFloating,
      actionCommand,
      requestAction,
      interactBusy,
      interact,
      deltaPopup,
      bubble,
      emote,
      flashEmote,
      updateProfile,
      saveEquipment,
      resetPreferences,
      refreshPet,
      speakScene,
    ],
  );

  return <PetContext.Provider value={value}>{children}</PetContext.Provider>;
}

export function usePet(): PetContextValue {
  const ctx = useContext(PetContext);
  if (!ctx) throw new Error("usePet must be used within PetProvider");
  return ctx;
}
