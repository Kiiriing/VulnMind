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
import type {
  AccountBundle,
  AccountOverview,
  AccountPreferences,
  CheckinResult,
  Language,
  NotificationSummary,
} from "../api/types";
import { DICTIONARY } from "./i18n-dictionary";
import { setRuntimeLanguage } from "./i18n";
import { useAuth, useToast } from "./context";
import { useTheme } from "./theme";

const GUEST_LANG_KEY = "vh-guest-language";
const GUEST_PET_KEY = "vh-guest-pet-visible";
const GUEST_MOTION_KEY = "vh-guest-reduce-motion";
const ACCOUNT_KEY = "account";
const NOTIFY_KEY = "notification-summary";

const EMPTY_SUMMARY: NotificationSummary = {
  system_unread: 0,
  feedback_unread: 0,
  unread_total: 0,
  admin_pending_feedback: 0,
};

const GUEST_DEFAULTS: AccountPreferences = {
  language: "zh",
  theme: "",
  pet_visible: true,
  pet_interactive: true,
  reduce_motion: false,
  restore_last_page: true,
  notify_system: true,
  notify_feedback: true,
};

function readGuestLanguage(): Language {
  try {
    return window.localStorage.getItem(GUEST_LANG_KEY) === "en" ? "en" : "zh";
  } catch {
    return "zh";
  }
}

function readGuestBool(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === "1") return true;
    if (raw === "0") return false;
    return fallback;
  } catch {
    return fallback;
  }
}

function readGuestPrefs(): AccountPreferences {
  return {
    ...GUEST_DEFAULTS,
    language: readGuestLanguage(),
    pet_visible: readGuestBool(GUEST_PET_KEY, true),
    reduce_motion: readGuestBool(GUEST_MOTION_KEY, false),
  };
}

function format(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in vars ? String(vars[name]) : match,
  );
}

export type MessageTab = "system" | "feedback";
type PetEventType = "checkin" | "message" | "click";

interface AccountContextValue {
  bundle: AccountBundle | null;
  overview: AccountOverview | null;
  summary: NotificationSummary;
  unread: { system: number; feedback: number; total: number };
  loading: boolean;
  prefs: AccountPreferences;
  language: Language;
  t: (key: string, vars?: Record<string, string | number>) => string;
  setPreference: (patch: Partial<AccountPreferences>) => Promise<void>;
  setLanguage: (language: Language) => void;
  setThemePreference: (theme: "dark" | "light") => void;
  togglePet: () => void;
  checkIn: () => Promise<CheckinResult>;
  switchModelSource: (
    source: "builtin" | "personal",
    builtinModelId?: string,
  ) => Promise<AccountOverview>;
  refreshAccount: () => Promise<void>;
  membershipOpen: boolean;
  openMembership: () => void;
  closeMembership: () => void;
  messagesOpen: boolean;
  messageTab: MessageTab;
  openMessages: (tab?: MessageTab) => void;
  closeMessages: () => void;
  feedbackOpen: boolean;
  openFeedback: () => void;
  closeFeedback: () => void;
  petEvent: { id: number; type: PetEventType } | null;
  triggerPet: (type: PetEventType) => void;
}

const AccountContext = createContext<AccountContextValue | null>(null);

export function AccountProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const { theme, setTheme } = useTheme();
  const { push } = useToast();
  const queryClient = useQueryClient();
  const [guestPrefs, setGuestPrefs] = useState<AccountPreferences>(readGuestPrefs);
  const [membershipOpen, setMembershipOpen] = useState(false);
  const [messagesOpen, setMessagesOpen] = useState(false);
  const [messageTab, setMessageTab] = useState<MessageTab>("system");
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [petEvent, setPetEvent] = useState<{ id: number; type: PetEventType } | null>(null);
  const eventSeq = useRef(0);
  const prevUnread = useRef<number | null>(null);
  // 每个页面会话使用固定随机错峰，避免大量客户端在同一秒刷新账户与通知。
  const refreshStaggerRef = useRef(Math.floor(Math.random() * 6_000));

  const accountQuery = useQuery<AccountOverview>({
    queryKey: [ACCOUNT_KEY, user?.id ?? "guest"],
    queryFn: () => api.account.overview(),
    enabled: Boolean(user),
    staleTime: 30_000,
    refetchInterval: user ? () => 120_000 + refreshStaggerRef.current : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: 1,
  });
  const notificationQuery = useQuery<NotificationSummary>({
    queryKey: [NOTIFY_KEY, user?.id ?? "guest"],
    queryFn: () => api.notifications.summary(),
    enabled: Boolean(user),
    staleTime: 12_000,
    refetchInterval: user ? () => 30_000 + refreshStaggerRef.current : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: 1,
  });

  const overview = user ? accountQuery.data ?? null : null;
  const summary = user ? notificationQuery.data ?? EMPTY_SUMMARY : EMPTY_SUMMARY;
  const bundle = useMemo<AccountBundle | null>(
    () => (user && overview ? { overview, summary } : null),
    [user, overview, summary],
  );

  const prefs: AccountPreferences = useMemo(() => {
    if (user && overview) {
      return {
        ...overview.preferences,
        theme: (overview.preferences.theme || theme) as AccountPreferences["theme"],
      };
    }
    return { ...guestPrefs, theme };
  }, [user, overview, guestPrefs, theme]);

  const language = prefs.language;
  setRuntimeLanguage(language);
  const t = useCallback(
    (key: string, vars?: Record<string, string | number>) => {
      const table = DICTIONARY[language] ?? DICTIONARY.zh;
      const template = table[key] ?? DICTIONARY.zh[key] ?? key;
      return format(template, vars);
    },
    [language],
  );

  // 还原服务端保存的语言、主题与动态偏好；访客则使用本机偏好。
  useEffect(() => {
    document.documentElement.lang = language === "en" ? "en" : "zh-CN";
  }, [language]);

  useEffect(() => {
    document.documentElement.dataset.reduceMotion = prefs.reduce_motion ? "true" : "false";
  }, [prefs.reduce_motion]);

  const serverTheme = overview?.preferences.theme;
  useEffect(() => {
    if (!user || !overview) return;
    if (serverTheme === "dark" || serverTheme === "light") {
      if (serverTheme !== theme) setTheme(serverTheme);
    }
    // 仅在账户数据抵达或服务端主题变化时同步，保留本地已有选择。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, serverTheme]);

  // 切换账户/退出登录时收起悬浮层，避免残留上一个账户的界面状态。
  const userId = user?.id ?? "";
  useEffect(() => {
    setMembershipOpen(false);
    setMessagesOpen(false);
    setFeedbackOpen(false);
    prevUnread.current = null;
  }, [userId]);

  const triggerPet = useCallback((type: PetEventType) => {
    eventSeq.current += 1;
    setPetEvent({ id: eventSeq.current, type });
  }, []);

  // 通知偏好关闭时，对应角标不显示。
  const unread = useMemo(() => {
    const system = prefs.notify_system ? summary.system_unread : 0;
    const feedback = prefs.notify_feedback ? summary.feedback_unread : 0;
    return { system, feedback, total: system + feedback };
  }, [summary, prefs.notify_system, prefs.notify_feedback]);

  // 可见未读数增加时触发小隼轻挥翅膀一次，不持续打扰。
  const visibleUnread = unread.total;
  useEffect(() => {
    if (!user) {
      prevUnread.current = null;
      return;
    }
    if (prevUnread.current !== null && visibleUnread > prevUnread.current) triggerPet("message");
    prevUnread.current = visibleUnread;
  }, [visibleUnread, user?.id, triggerPet]);

  const setPreference = useCallback(
    async (patch: Partial<AccountPreferences>) => {
      if (!user) {
        setGuestPrefs((current) => {
          const next = { ...current, ...patch };
          try {
            if (patch.language) window.localStorage.setItem(GUEST_LANG_KEY, patch.language);
            if (patch.pet_visible !== undefined)
              window.localStorage.setItem(GUEST_PET_KEY, patch.pet_visible ? "1" : "0");
            if (patch.reduce_motion !== undefined)
              window.localStorage.setItem(GUEST_MOTION_KEY, patch.reduce_motion ? "1" : "0");
          } catch {
            // ignore storage failures
          }
          return next;
        });
        if (patch.theme === "dark" || patch.theme === "light") setTheme(patch.theme);
        return;
      }
      if (patch.theme === "dark" || patch.theme === "light") setTheme(patch.theme);
      queryClient.setQueryData<AccountOverview>([ACCOUNT_KEY, user.id], (old) =>
        old ? { ...old, preferences: { ...old.preferences, ...patch } } : old,
      );
      try {
        await api.account.updatePreferences(patch);
      } catch (error) {
        const message = error instanceof ApiError ? error.message : t("common.unknown_error");
        push(message, "error");
        await queryClient.invalidateQueries({ queryKey: [ACCOUNT_KEY, user.id] });
      }
    },
    [user, queryClient, setTheme, push, t],
  );

  const setLanguage = useCallback(
    (next: Language) => {
      void setPreference({ language: next });
    },
    [setPreference],
  );

  const setThemePreference = useCallback(
    (next: "dark" | "light") => {
      void setPreference({ theme: next });
    },
    [setPreference],
  );

  const togglePet = useCallback(() => {
    void setPreference({ pet_visible: !prefs.pet_visible });
  }, [prefs.pet_visible, setPreference]);

  const refreshAccount = useCallback(async () => {
    if (user) {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: [ACCOUNT_KEY, user.id] }),
        queryClient.invalidateQueries({ queryKey: [NOTIFY_KEY, user.id] }),
      ]);
    }
  }, [user, queryClient]);

  const checkIn = useCallback(async () => {
    if (!user) throw new ApiError(401, "请先登录");
    const result = await api.points.checkin();
    queryClient.setQueryData<AccountOverview>([ACCOUNT_KEY, user.id], (old) => {
      if (!old) return old;
      return {
        ...old,
        points: {
          ...old.points,
          balance: result.balance,
          checked_in_today: result.checked_in_today,
          reward: result.reward,
          today: result.today,
        },
      };
    });
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: [ACCOUNT_KEY, user.id] }),
      queryClient.invalidateQueries({ queryKey: ["points"] }),
    ]);
    if (!result.already_checked_in) {
      triggerPet("checkin");
      push(t("menu.checkin_success", { reward: result.reward }), "success");
    } else {
      push(t("menu.checkin_already"), "info");
    }
    return result;
  }, [user, queryClient, triggerPet, push, t]);

  const switchModelSource = useCallback(
    async (source: "builtin" | "personal", builtinModelId?: string) => {
      if (!user) throw new ApiError(401, "请先登录");
      try {
        const updated = await api.account.updateModelSource({
          source,
          builtin_model_id: builtinModelId,
        });
        queryClient.setQueryData<AccountOverview>([ACCOUNT_KEY, user.id], updated);
        await queryClient.invalidateQueries({ queryKey: [ACCOUNT_KEY, user.id] });
        push(t("menu.model_switch_success"), "success");
        return updated;
      } catch (error) {
        const message = error instanceof ApiError ? error.message : t("common.unknown_error");
        push(message, "error");
        throw error;
      }
    },
    [user, queryClient, push, t],
  );

  const openMembership = useCallback(() => {
    setFeedbackOpen(false);
    setMessagesOpen(false);
    setMembershipOpen(true);
  }, []);
  const closeMembership = useCallback(() => setMembershipOpen(false), []);
  const openMessages = useCallback(
    (tab: MessageTab = "system") => {
      setMembershipOpen(false);
      setFeedbackOpen(false);
      setMessageTab(tab);
      setMessagesOpen(true);
      if (user) {
        void queryClient.invalidateQueries({ queryKey: [NOTIFY_KEY, user.id] });
      }
    },
    [user, queryClient],
  );
  const closeMessages = useCallback(() => setMessagesOpen(false), []);
  const openFeedback = useCallback(() => {
    setMembershipOpen(false);
    setMessagesOpen(false);
    setFeedbackOpen(true);
  }, []);
  const closeFeedback = useCallback(() => setFeedbackOpen(false), []);

  const value = useMemo<AccountContextValue>(
    () => ({
      bundle,
      overview,
      summary,
      unread,
      loading: Boolean(user) && accountQuery.isLoading,
      prefs,
      language,
      t,
      setPreference,
      setLanguage,
      setThemePreference,
      togglePet,
      checkIn,
      switchModelSource,
      refreshAccount,
      membershipOpen,
      openMembership,
      closeMembership,
      messagesOpen,
      messageTab,
      openMessages,
      closeMessages,
      feedbackOpen,
      openFeedback,
      closeFeedback,
      petEvent,
      triggerPet,
    }),
    [
      bundle,
      overview,
      summary,
      unread,
      user,
      accountQuery.isLoading,
      prefs,
      language,
      t,
      setPreference,
      setLanguage,
      setThemePreference,
      togglePet,
      checkIn,
      switchModelSource,
      refreshAccount,
      membershipOpen,
      openMembership,
      closeMembership,
      messagesOpen,
      messageTab,
      openMessages,
      closeMessages,
      feedbackOpen,
      openFeedback,
      closeFeedback,
      petEvent,
      triggerPet,
    ],
  );

  return <AccountContext.Provider value={value}>{children}</AccountContext.Provider>;
}

export function useAccount(): AccountContextValue {
  const ctx = useContext(AccountContext);
  if (!ctx) throw new Error("useAccount must be used within AccountProvider");
  return ctx;
}

/** 兼容无障碍与旧样式：是否应当减少动效（用户设置或系统偏好）。 */
export function prefersReducedMotion(prefs: AccountPreferences): boolean {
  if (prefs.reduce_motion) return true;
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}
