import type {
  Language,
  PetEquipment,
  PetPreferences,
  PetSnapshot,
  PetToday,
} from "../api/types";

const PET_GUEST_KEY = "vh.pip.guest.v1";

export type PetRewardAction = "pet" | "feed" | "play";
export type PetActionName =
  | "breathe"
  | "blink"
  | "look"
  | "tilt"
  | "preen"
  | "spread"
  | "hop"
  | "walk"
  | "takeoff"
  | "fly"
  | "land"
  | "eat"
  | "pat"
  | "yawn"
  | "sleep"
  | "wake"
  | "celebrate"
  | "wave"
  | "shy"
  | "grumpy";

export const REWARD_ACTIONS: Record<PetRewardAction, { base: number; limit: number; action: PetActionName }> = {
  pet: { base: 1, limit: 3, action: "pat" },
  feed: { base: 2, limit: 2, action: "eat" },
  play: { base: 2, limit: 2, action: "hop" },
};

export const ACTION_DURATIONS: Record<PetActionName, number> = {
  breathe: 2400,
  blink: 180,
  look: 540,
  tilt: 450,
  preen: 1200,
  spread: 640,
  hop: 480,
  walk: 800,
  takeoff: 420,
  fly: 560,
  land: 420,
  eat: 1100,
  pat: 720,
  yawn: 1200,
  sleep: 3000,
  wake: 350,
  celebrate: 1000,
  wave: 600,
  shy: 720,
  grumpy: 700,
};

export type PetEmote = "question" | "heart" | "star" | "drop" | "moon" | "sun" | "sleep" | "envelope" | "coin" | "feather" | "exclaim" | "fish";

const LEVELS = [
  { level: 1, threshold: 0 },
  { level: 2, threshold: 20 },
  { level: 3, threshold: 50 },
  { level: 4, threshold: 100 },
  { level: 5, threshold: 180 },
  { level: 6, threshold: 300 },
  { level: 7, threshold: 500 },
] as const;

export const DEFAULT_EQUIPMENT: PetEquipment = {
  head: "none",
  neck: "none",
  plumage: "default",
  effect: "none",
};

const OUTFIT_IDS = ["red_scarf", "headphones", "goggles", "detective", "gold", "starry"] as const;

/**
 * 仅当只有一个非默认装扮且该装扮在参考设定图中有对应全身造型时，
 * 才切换到参考图原始造型（含全部动作的对应帧）。
 */
export function outfitForEquipment(equipment: PetEquipment): string | null {
  const active: string[] = [];
  if (equipment.head && equipment.head !== "none") active.push(equipment.head);
  if (equipment.neck && equipment.neck !== "none") active.push(equipment.neck);
  if (equipment.plumage && equipment.plumage !== "default") active.push(equipment.plumage);
  if (active.length === 1 && (OUTFIT_IDS as readonly string[]).includes(active[0])) {
    return active[0];
  }
  return null;
}

export function suppressedSlotForOutfit(outfitId: string | null): keyof PetEquipment | null {
  if (!outfitId) return null;
  if (["headphones", "goggles", "detective"].includes(outfitId)) return "head";
  if (outfitId === "red_scarf") return "neck";
  if (["gold", "starry"].includes(outfitId)) return "plumage";
  return null;
}

export function outfitThumbForValue(value: string): string | null {
  if (value === "default") return "/pet/outfits/default.png";
  if ((OUTFIT_IDS as readonly string[]).includes(value)) return `/pet/outfits/${value}.png`;
  return null;
}

export const DEFAULT_PREFERENCES: PetPreferences = {
  speech_enabled: true,
  message_enabled: true,
  rest_enabled: true,
  roam_enabled: true,
};

interface EquipmentOption {
  slot: keyof PetEquipment;
  value: string;
  minLevel: number;
  labelKey: string;
}

export const EQUIPMENT_OPTIONS: EquipmentOption[] = [
  { slot: "head", value: "none", minLevel: 1, labelKey: "pet.equip.none" },
  { slot: "head", value: "headphones", minLevel: 3, labelKey: "pet.equip.headphones" },
  { slot: "head", value: "goggles", minLevel: 4, labelKey: "pet.equip.goggles" },
  { slot: "head", value: "detective", minLevel: 5, labelKey: "pet.equip.detective" },
  { slot: "neck", value: "none", minLevel: 1, labelKey: "pet.equip.none" },
  { slot: "neck", value: "red_scarf", minLevel: 2, labelKey: "pet.equip.red_scarf" },
  { slot: "neck", value: "brand_bandana", minLevel: 3, labelKey: "pet.equip.brand_bandana" },
  { slot: "plumage", value: "default", minLevel: 1, labelKey: "pet.equip.default" },
  { slot: "plumage", value: "gold", minLevel: 6, labelKey: "pet.equip.gold" },
  { slot: "plumage", value: "starry", minLevel: 7, labelKey: "pet.equip.starry" },
  { slot: "effect", value: "none", minLevel: 1, labelKey: "pet.equip.none" },
  { slot: "effect", value: "feather", minLevel: 1, labelKey: "pet.equip.feather" },
  { slot: "effect", value: "gold_glint", minLevel: 6, labelKey: "pet.equip.gold_glint" },
  { slot: "effect", value: "star_trail", minLevel: 7, labelKey: "pet.equip.star_trail" },
];

export function optionMinLevel(slot: keyof PetEquipment, value: string): number {
  return EQUIPMENT_OPTIONS.find((item) => item.slot === slot && item.value === value)?.minLevel ?? 1;
}

export function levelInfo(affinity: number): {
  level: number;
  threshold: number;
  nextThreshold: number | null;
  progress: number;
} {
  let index = 0;
  for (let i = 0; i < LEVELS.length; i += 1) {
    if (affinity >= LEVELS[i].threshold) index = i;
  }
  const current = LEVELS[index];
  const next = LEVELS[index + 1] ?? null;
  let progress = 100;
  if (next) {
    const span = next.threshold - current.threshold;
    progress = span > 0 ? Math.min(100, Math.max(0, ((affinity - current.threshold) / span) * 100)) : 100;
  }
  return {
    level: current.level,
    threshold: current.threshold,
    nextThreshold: next ? next.threshold : null,
    progress,
  };
}

function unlockedForLevel(level: number): string[] {
  const unlocked: string[] = [];
  if (level >= 1) unlocked.push("default");
  for (const option of EQUIPMENT_OPTIONS) {
    if (option.value === "none" || option.value === "default") continue;
    if (option.minLevel <= level && !unlocked.includes(option.value)) unlocked.push(option.value);
  }
  for (const [id, minLevel] of [
    ["shy", 2],
    ["special_hop", 3],
    ["special_celebrate", 6],
  ] as const) {
    if (level >= minLevel) unlocked.push(id);
  }
  return unlocked;
}

export function equipmentUnlocked(equipment: PetEquipment, level: number): boolean {
  return (Object.keys(equipment) as (keyof PetEquipment)[]).every(
    (slot) => optionMinLevel(slot, equipment[slot]) <= level,
  );
}

export function beijingDay(date = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function beijingHour(date = new Date()): number {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Shanghai",
      hour: "2-digit",
      hour12: false,
    }).formatToParts(date);
    const hour = parts.find((item) => item.type === "hour")?.value;
    return Number(hour ?? date.getHours());
  } catch {
    return date.getHours();
  }
}

export const NICKNAME_MAX_LENGTH = 16;

/** 输入计数与保存校验共用同一套去除首尾空白、按码点统计的规则。 */
export function nicknameLength(value: string): number {
  return Array.from(value.trim()).length;
}

export function sanitizeNickname(value: string): string | null {
  const trimmed = value.trim();
  const length = nicknameLength(trimmed);
  if (length < 1 || length > NICKNAME_MAX_LENGTH) return null;
  if (/[\u0000-\u001f\u007f-\u009f]/.test(trimmed)) return null;
  return trimmed;
}

interface GuestToday extends PetToday {}

export interface GuestPetState {
  version: 1;
  nickname: string;
  preferences: PetPreferences;
  equipment: PetEquipment;
  affinity: number;
  today: GuestToday;
}

function todayDefault(day = beijingDay()): GuestToday {
  return {
    day,
    checked_in: false,
    first_interaction: false,
    used: { pet: 0, feed: 0, play: 0 },
    earned: 0,
  };
}

export function defaultGuestState(): GuestPetState {
  return {
    version: 1,
    nickname: "Pip",
    preferences: { ...DEFAULT_PREFERENCES },
    equipment: { ...DEFAULT_EQUIPMENT },
    affinity: 0,
    today: todayDefault(),
  };
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

export function loadGuestState(): GuestPetState {
  try {
    const raw = window.localStorage.getItem(PET_GUEST_KEY);
    if (!raw) return defaultGuestState();
    const parsed = JSON.parse(raw) as Partial<GuestPetState> | null;
    if (!parsed || typeof parsed !== "object") return defaultGuestState();
    const base = defaultGuestState();
    const todayRaw = (parsed.today ?? {}) as Partial<GuestToday>;
    const today = todayRaw.day === beijingDay() ? todayRaw : todayDefault();
    const usedRaw = (today.used ?? {}) as Record<string, unknown>;
    const equipmentRaw = (parsed.equipment ?? {}) as Partial<PetEquipment>;
    const preferencesRaw = (parsed.preferences ?? {}) as Partial<PetPreferences>;
    return {
      version: 1,
      nickname:
        typeof parsed.nickname === "string" && sanitizeNickname(parsed.nickname)
          ? sanitizeNickname(parsed.nickname) as string
          : base.nickname,
      preferences: {
        speech_enabled: asBool(preferencesRaw.speech_enabled, true),
        message_enabled: asBool(preferencesRaw.message_enabled, true),
        rest_enabled: asBool(preferencesRaw.rest_enabled, true),
        roam_enabled: asBool(preferencesRaw.roam_enabled, true),
      },
      equipment: {
        head: typeof equipmentRaw.head === "string" ? equipmentRaw.head : base.equipment.head,
        neck: typeof equipmentRaw.neck === "string" ? equipmentRaw.neck : base.equipment.neck,
        plumage: typeof equipmentRaw.plumage === "string" ? equipmentRaw.plumage : base.equipment.plumage,
        effect: typeof equipmentRaw.effect === "string" ? equipmentRaw.effect : base.equipment.effect,
      },
      affinity: Math.max(0, Number.isFinite(Number(parsed.affinity)) ? Math.floor(Number(parsed.affinity)) : 0),
      today: {
        day: today.day ?? beijingDay(),
        checked_in: false,
        first_interaction: Boolean(today.first_interaction),
        used: {
          pet: Math.max(0, Math.floor(Number(usedRaw.pet) || 0)),
          feed: Math.max(0, Math.floor(Number(usedRaw.feed) || 0)),
          play: Math.max(0, Math.floor(Number(usedRaw.play) || 0)),
        },
        earned: Math.max(0, Math.floor(Number(today.earned) || 0)),
      },
    };
  } catch {
    return defaultGuestState();
  }
}

export function saveGuestState(state: GuestPetState): boolean {
  try {
    window.localStorage.setItem(PET_GUEST_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function guestSnapshot(state: GuestPetState): PetSnapshot {
  const today = state.today.day === beijingDay() ? state.today : todayDefault();
  const info = levelInfo(state.affinity);
  return {
    nickname: state.nickname,
    revision: 1,
    affinity: state.affinity,
    level: info.level,
    next_threshold: info.nextThreshold,
    today: {
      ...today,
      checked_in: false,
      used: { ...today.used },
    },
    preferences: { ...state.preferences },
    equipment: { ...state.equipment },
    unlocked: unlockedForLevel(info.level),
  };
}

export function guestInteract(
  state: GuestPetState,
  action: PetRewardAction,
): { next: GuestPetState; delta: number; firstDelta: number; capped: boolean; newly: string[] } {
  const day = beijingDay();
  const today = state.today.day === day ? { ...state.today, used: { ...state.today.used } } : todayDefault(day);
  const spec = REWARD_ACTIONS[action];
  const used = Number(today.used[action] || 0);
  const base = used < spec.limit ? spec.base : 0;
  const first = base > 0 && !today.first_interaction ? 1 : 0;
  const delta = base + first;
  if (base > 0) today.used[action] = used + 1;
  if (first > 0) today.first_interaction = true;
  today.earned += delta;
  const beforeLevel = levelInfo(state.affinity).level;
  const affinity = state.affinity + delta;
  const afterLevel = levelInfo(affinity).level;
  const newly =
    afterLevel > beforeLevel
      ? unlockedForLevel(afterLevel).filter((item) => !unlockedForLevel(beforeLevel).includes(item))
      : [];
  return {
    next: { ...state, affinity, today },
    delta,
    firstDelta: first,
    capped: delta === 0,
    newly,
  };
}

interface DialogueLine {
  zh: string;
  en: string;
}

export type DialogueScene =
  | "first_meet"
  | "morning"
  | "night"
  | "pat"
  | "feed"
  | "play"
  | "checkin"
  | "message"
  | "soothe"
  | "work"
  | "sleep"
  | "unlock";

const DIALOGUES: Record<DialogueScene, DialogueLine[]> = {
  first_meet: [
    { zh: "你好呀，我是 {name}！", en: "Hi, I’m {name}!" },
    { zh: "这儿给我留了个位置？", en: "Is this my spot?" },
  ],
  morning: [
    { zh: "早！今天也一起吧。", en: "Morning! Ready for today?" },
    { zh: "我比太阳早醒一点。", en: "I beat the sun to it." },
  ],
  night: [
    { zh: "还没睡呀？", en: "Still awake?" },
    { zh: "我陪你再待一会儿。", en: "I’ll stay a little longer." },
  ],
  pat: [
    { zh: "再摸一下嘛。", en: "One more pat?" },
    { zh: "就是这儿！", en: "That’s the spot!" },
  ],
  feed: [
    { zh: "小鱼！我接住啦！", en: "A fish! Got it!" },
    { zh: "最后一口留给我。", en: "Save me the last bite." },
  ],
  play: [
    { zh: "看我飞得多高！", en: "Look how high I can fly!" },
    { zh: "那根羽毛归我啦。", en: "That feather is mine!" },
  ],
  checkin: [
    { zh: "今天的奖励到手啦！", en: "Today’s reward is in!" },
    { zh: "今天也见到你了。", en: "Good to see you again." },
  ],
  message: [
    { zh: "有新消息哦。", en: "You’ve got a message." },
    { zh: "有人捎了封信。", en: "A letter just arrived." },
  ],
  soothe: [
    { zh: "我的羽毛都乱啦。", en: "You ruffled my feathers!" },
    { zh: "让我理理羽毛。", en: "Let me tidy up." },
  ],
  work: [
    { zh: "要不要伸个懒腰？", en: "Time for a stretch?" },
    { zh: "一起歇一会儿？", en: "How about a little break?" },
  ],
  sleep: [
    { zh: "我先眯一会儿。", en: "Just a quick nap." },
    { zh: "翅膀收好，晚安。", en: "Wings tucked in. Good night." },
  ],
  unlock: [
    { zh: "送给我的？", en: "Is that for me?" },
    { zh: "快来看看合不合身！", en: "Let’s see if it fits!" },
  ],
};

export function dialogueText(
  scene: DialogueScene,
  language: Language,
  name: string,
  lastIndex: number,
): { text: string; index: number } | null {
  const lines = DIALOGUES[scene];
  if (!lines?.length) return null;
  const available = lines.map((_, index) => index).filter((index) => index !== lastIndex);
  const pool = available.length ? available : lines.map((_, index) => index);
  const index = pool[Math.floor(Math.random() * pool.length)];
  const raw = language === "en" ? lines[index].en : lines[index].zh;
  const text = raw.replace(/\{name\}/g, name);
  return text ? { text, index } : null;
}
