import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api/client";
import { PageHeader } from "../components/PageHeader";
import { FuseButton } from "../components/FuseButton";
import { Select } from "../components/ui";
import { AdminSection } from "../components/AdminPanels";
import { Collapse } from "../components/Collapse";
import { PipStage } from "../components/PetPip";
import { UserAvatar } from "../components/UserAvatar";
import { CountUp } from "../components/reactbits";
import { useAuth, useHealth, useToast } from "../lib/context";
import { useAccount } from "../lib/account";
import { usePet } from "../lib/petRuntime";
import {
  DEFAULT_EQUIPMENT,
  EQUIPMENT_OPTIONS,
  REWARD_ACTIONS,
  NICKNAME_MAX_LENGTH,
  levelInfo,
  nicknameLength,
  outfitThumbForValue,
  sanitizeNickname,
  type PetActionName,
  type PetEmote,
  type PetRewardAction,
} from "../lib/petRules";
import { useMediaQuery } from "../lib/useMediaQuery";
import { formatDateTime } from "../lib/format";
import type { PetEquipment, PetPreferences } from "../api/types";

type SectionKey = "general" | "appearance" | "model" | "tools" | "notifications" | "pet" | "account" | "admin";

interface ProviderPreset {
  label: string;
  base_url: string;
  model: string;
  models?: string[];
  hintKey?: string;
}

const PROVIDER_PRESETS: Record<string, ProviderPreset> = {
  openai: {
    label: "OpenAI",
    base_url: "https://api.openai.com/v1",
    model: "gpt-5.4-mini",
    models: ["gpt-5.4", "gpt-5.4-mini", "gpt-5.4-nano"],
  },
  deepseek: {
    label: "DeepSeek",
    base_url: "https://api.deepseek.com",
    model: "deepseek-v4-pro",
    models: ["deepseek-v4-pro", "deepseek-flash"],
  },
  glm: {
    label: "智谱 GLM",
    base_url: "https://open.bigmodel.cn/api/paas/v4",
    model: "glm-5.3",
    models: ["glm-5.3", "glm-4.7"],
  },
  kimi: {
    label: "Kimi（Moonshot）",
    base_url: "https://api.moonshot.cn/v1",
    model: "kimi-k3.1-pro",
    models: ["kimi-k3.1-pro", "kimi-k3.1-pro-highspeed", "kimi-k3"],
  },
  qwen: {
    label: "通义千问（Qwen）",
    base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen4-max",
    models: ["qwen4-max", "qwen3.8-max", "qwen3.8-flash", "qwen-plus"],
    hintKey: "settings.provider.hint_qwen",
  },
  gemini: {
    label: "Google Gemini",
    base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-3.8-flash",
    models: ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite"],
  },
  claude: {
    label: "Anthropic Claude",
    base_url: "https://api.anthropic.com/v1",
    model: "claude-sonnet-4-6",
    models: ["claude-opus-4-8", "claude-sonnet-4-6"],
    hintKey: "settings.provider.hint_claude",
  },
};

const DEFAULT_FORM = {
  provider: "openai",
  base_url: "https://api.openai.com/v1",
  model: "gpt-5.4-mini",
  api_key: "",
  temperature: 0.2,
  max_tokens: 4096,
  timeout_seconds: 120,
  enable_exploitation: true,
};

const SECTION_ICONS: Record<SectionKey, ReactNode> = {
  general: <path d="M4 7h10M18 7h2M4 17h2M10 17h10M8 5v4M14 15v4" />,
  appearance: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 4v16M12 8a4 4 0 0 1 0 8" />
    </>
  ),
  model: (
    <>
      <rect x="5" y="5" width="14" height="14" rx="3" />
      <path d="M9 9h6v6H9zM9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3" />
    </>
  ),
  tools: (
    <>
      <path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L4 17l3 3 5.3-5.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2-2 2.5-2.5z" />
    </>
  ),
  notifications: (
    <>
      <path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15z" />
      <path d="M10 20a2 2 0 0 0 4 0" />
    </>
  ),
  pet: (
    <>
      <path d="M4 12c2-4 6-5 8-1 2-4 6-3 8 1-1 4-4 6-8 6s-7-2-8-6z" />
      <circle cx="9" cy="12" r="1" />
      <circle cx="15" cy="12" r="1" />
    </>
  ),
  account: (
    <>
      <circle cx="12" cy="8.2" r="3.6" />
      <path d="M5 20c1.4-3.2 4-4.8 7-4.8s5.6 1.6 7 4.8" />
    </>
  ),
  admin: (
    <>
      <path d="M12 3l7 3v6c0 4.2-2.8 7.2-7 9-4.2-1.8-7-4.8-7-9V6z" />
      <path d="M9 12l2 2 4-4" />
    </>
  ),
};

const SECTION_ORDER: SectionKey[] = [
  "general",
  "appearance",
  "model",
  "tools",
  "notifications",
  "pet",
  "account",
  "admin",
];

function SettingsIcon({ name }: { name: SectionKey }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {SECTION_ICONS[name]}
    </svg>
  );
}

function SettingsSwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`settings-switch ${checked ? "on" : ""}`}
      onClick={() => onChange(!checked)}
    >
      <i />
    </button>
  );
}

export default function SettingsPage() {
  const toast = useToast();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const { health } = useHealth();
  const { user, logout } = useAuth();
  const {
    t,
    language,
    prefs,
    overview: accountOverview,
    setPreference,
    setLanguage,
    setThemePreference,
    switchModelSource,
    openMembership,
    refreshAccount,
  } = useAccount();
  const pet = usePet();
  const isNarrow = useMediaQuery("(max-width: 860px)");
  const isAdmin = Boolean(accountOverview?.is_admin);

  const provider = useQuery({ queryKey: ["provider"], queryFn: api.settings.provider });
  const tools = useQuery({ queryKey: ["tools"], queryFn: api.tools });

  const [form, setForm] = useState(DEFAULT_FORM);
  const [testResult, setTestResult] = useState<string>("");
  const [customModel, setCustomModel] = useState(false);
  const [editingProvider, setEditingProvider] = useState(false);
  const [section, setSection] = useState<SectionKey>("general");
  const [openMobileSections, setOpenMobileSections] = useState<Set<SectionKey>>(() => new Set());
  const [modelBusy, setModelBusy] = useState("");
  const [draftEquipment, setDraftEquipment] = useState<PetEquipment>(DEFAULT_EQUIPMENT);
  const [equipmentDirty, setEquipmentDirty] = useState(false);
  const [equipmentBusy, setEquipmentBusy] = useState(false);
  const [equipmentMessage, setEquipmentMessage] = useState("");
  const [draftNickname, setDraftNickname] = useState("");
  const [nicknameBusy, setNicknameBusy] = useState(false);
  const [nicknameMessage, setNicknameMessage] = useState("");
  const [petPrefBusy, setPetPrefBusy] = useState("");
  const [petPrefMessage, setPetPrefMessage] = useState("");
  const [previewAction, setPreviewAction] = useState<{ action: PetActionName; token: number }>({
    action: "breathe",
    token: 0,
  });
  const [previewEmote, setPreviewEmote] = useState<PetEmote | null>(null);
  const [previewDelta, setPreviewDelta] = useState<{
    id: number;
    delta: number;
    capped: boolean;
    newly: string[];
  } | null>(null);
  const previewTokenRef = useRef(0);
  const previewEmoteTimer = useRef<number | null>(null);
  const previewDeltaTimer = useRef<number | null>(null);
  const dressRef = useRef<HTMLDivElement | null>(null);
  const focusDress = searchParams.get("dress") === "1";

  const availableSections = useMemo(
    () => SECTION_ORDER.filter((key) => key !== "admin" || isAdmin),
    [isAdmin],
  );

  const requestedSection = searchParams.get("section");
  useEffect(() => {
    if (!requestedSection) return;
    if (availableSections.includes(requestedSection as SectionKey)) {
      setSection(requestedSection as SectionKey);
    }
  }, [requestedSection, availableSections]);

  // 手机端默认全部折叠；仅当显式携带 section/dress 深链时展开目标分类。
  useEffect(() => {
    if (!isNarrow) return;
    if (!requestedSection && !focusDress) return;
    const target = (requestedSection ?? "pet") as SectionKey;
    if (!availableSections.includes(target)) return;
    setOpenMobileSections((prev) => {
      if (prev.has(target)) return prev;
      const next = new Set(prev);
      next.add(target);
      return next;
    });
  }, [isNarrow, requestedSection, focusDress, availableSections]);

  const toggleMobileSection = (key: SectionKey) => {
    setOpenMobileSections((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // 进入设置页刷新宠物档案。
  useEffect(() => {
    void pet.refreshPet();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const petSnapshot = pet.snapshot;
  useEffect(() => {
    if (!petSnapshot) return;
    setDraftNickname(petSnapshot.nickname);
    if (!equipmentDirty) setDraftEquipment({ ...petSnapshot.equipment });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [petSnapshot?.revision, petSnapshot?.nickname]);

  useEffect(() => {
    if (!focusDress || section !== "pet") return;
    const timer = window.setTimeout(() => {
      dressRef.current?.scrollIntoView({ behavior: pet.reduced ? "auto" : "smooth", block: "start" });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [focusDress, section, pet.reduced]);

  useEffect(
    () => () => {
      if (previewEmoteTimer.current !== null) window.clearTimeout(previewEmoteTimer.current);
      if (previewDeltaTimer.current !== null) window.clearTimeout(previewDeltaTimer.current);
    },
    [],
  );

  const playPreview = (action: PetActionName, emote: PetEmote | null = null) => {
    previewTokenRef.current += 1;
    setPreviewAction({ action, token: previewTokenRef.current });
    if (emote) {
      setPreviewEmote(emote);
      if (previewEmoteTimer.current !== null) window.clearTimeout(previewEmoteTimer.current);
      previewEmoteTimer.current = window.setTimeout(() => setPreviewEmote(null), 1300);
    }
  };

  const runPreviewInteraction = async (action: PetRewardAction) => {
    if (!petSnapshot || pet.interactBusy) return;
    const spec = REWARD_ACTIONS[action];
    playPreview(spec.action);
    const outcome = await pet.interact(action, "preview");
    if (!outcome.ok) {
      playPreview("tilt", "question");
      return;
    }
    setPreviewDelta({
      id: Date.now(),
      delta: outcome.delta,
      capped: outcome.capped,
      newly: outcome.newly,
    });
    if (previewDeltaTimer.current !== null) window.clearTimeout(previewDeltaTimer.current);
    previewDeltaTimer.current = window.setTimeout(() => setPreviewDelta(null), 2400);
    if (outcome.newly.length) {
      setPreviewEmote("star");
      if (previewEmoteTimer.current !== null) window.clearTimeout(previewEmoteTimer.current);
      previewEmoteTimer.current = window.setTimeout(() => setPreviewEmote(null), 1600);
      window.setTimeout(() => playPreview("celebrate"), 850);
    }
  };

  const chooseDraftEquipment = (slot: keyof PetEquipment, value: string) => {
    if (!petSnapshot) return;
    const option = EQUIPMENT_OPTIONS.find((item) => item.slot === slot && item.value === value);
    if (option && option.minLevel > petSnapshot.level) return;
    setDraftEquipment((current) => ({ ...current, [slot]: value }));
    setEquipmentDirty(true);
    setEquipmentMessage("");
    playPreview(slot === "plumage" ? "hop" : slot === "effect" ? "tilt" : "spread");
  };

  const saveDraftEquipment = async () => {
    if (!petSnapshot || equipmentBusy) return;
    setEquipmentBusy(true);
    const result = await pet.saveEquipment(draftEquipment);
    setEquipmentBusy(false);
    if (result.ok) {
      setEquipmentDirty(false);
      setEquipmentMessage(t("pet.saved"));
      playPreview("celebrate");
    } else {
      setEquipmentMessage(result.error ?? t("pet.error.invalid"));
    }
  };

  const resetDraftEquipment = () => {
    if (!petSnapshot) return;
    setDraftEquipment({ ...petSnapshot.equipment });
    setEquipmentDirty(false);
    setEquipmentMessage("");
    playPreview("spread");
  };

  const saveNickname = async () => {
    if (!petSnapshot || nicknameBusy) return;
    const cleaned = sanitizeNickname(draftNickname);
    if (!cleaned) {
      setNicknameMessage(
        nicknameLength(draftNickname) > NICKNAME_MAX_LENGTH
          ? t("pet.error.nickname_too_long")
          : t("pet.error.nickname"),
      );
      return;
    }
    if (cleaned === petSnapshot.nickname) {
      setNicknameMessage("");
      return;
    }
    setNicknameBusy(true);
    const result = await pet.updateProfile({ nickname: cleaned });
    setNicknameBusy(false);
    if (result.ok) {
      setDraftNickname(cleaned);
      setNicknameMessage(t("pet.saved"));
      playPreview("shy", "heart");
    } else {
      setNicknameMessage(result.error ?? t("pet.error.invalid"));
    }
  };

  const updatePetPreference = async (patch: Partial<PetPreferences>) => {
    if (!petSnapshot || petPrefBusy) return;
    setPetPrefBusy(Object.keys(patch)[0] ?? "");
    const result = await pet.updateProfile({
      preferences: { ...petSnapshot.preferences, ...patch },
    });
    setPetPrefBusy("");
    if (result.ok) setPetPrefMessage("");
    else setPetPrefMessage(result.error ?? "");
  };

  const runResetPreferences = async () => {
    setPetPrefBusy("reset");
    const result = await pet.resetPreferences();
    setPetPrefBusy("");
    if (result.ok) setPetPrefMessage(t("pet.reset_done"));
    else setPetPrefMessage(result.error ?? "");
  };

  const togglePetVisible = async (next: boolean) => {
    await setPreference({ pet_visible: next });
    if (next) pet.showPet();
    else pet.recall();
  };

  const providerOptions = useMemo(() => {
    const list = Object.entries(PROVIDER_PRESETS).map(([value, item]) => ({
      value,
      label: item.label,
    }));
    if (form.provider && !(form.provider in PROVIDER_PRESETS)) {
      list.push({ value: form.provider, label: form.provider });
    }
    return list;
  }, [form.provider]);

  const currentPreset = PROVIDER_PRESETS[form.provider];
  const modelOptions = currentPreset?.models ?? [];
  const modelIsCustom =
    customModel || (modelOptions.length > 0 && !modelOptions.includes(form.model));
  const configured = Boolean(provider.data?.api_key_set);
  const showEditor = editingProvider || !configured;
  const compactProvider = !provider.isLoading && !showEditor;

  const changeProvider = (next: string) => {
    const preset = PROVIDER_PRESETS[next];
    setCustomModel(false);
    setForm((current) => ({
      ...current,
      provider: next,
      ...(preset ? { base_url: preset.base_url, model: preset.model } : {}),
    }));
  };

  const changeModel = (next: string) => {
    if (next === "__custom__") {
      setCustomModel(true);
      setForm((current) => ({ ...current, model: "" }));
      return;
    }
    setCustomModel(false);
    setForm((current) => ({ ...current, model: next }));
  };

  const backToPresetModel = () => {
    setCustomModel(false);
    setForm((current) => ({ ...current, model: modelOptions[0] ?? "" }));
  };

  useEffect(() => {
    if (provider.data) {
      setForm((current) => ({
        ...current,
        provider: provider.data.provider,
        base_url: provider.data.base_url,
        model: provider.data.model,
        temperature: provider.data.temperature,
        max_tokens: provider.data.max_tokens,
        timeout_seconds: provider.data.timeout_seconds,
        enable_exploitation: provider.data.enable_exploitation,
      }));
    }
  }, [provider.data]);

  const save = useMutation({
    mutationFn: () =>
      api.settings.updateProvider({
        ...form,
        api_key: form.api_key.trim() ? form.api_key.trim() : undefined,
      }),
    onSuccess: async () => {
      toast.push(t("settings.provider.saved"), "success");
      setForm((current) => ({ ...current, api_key: "" }));
      setEditingProvider(false);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["provider"] }),
        queryClient.invalidateQueries({ queryKey: ["overview"] }),
        queryClient.invalidateQueries({ queryKey: ["account"] }),
      ]);
      await refreshAccount();
    },
    onError: (err: Error) => toast.push(err.message, "error"),
  });

  const removeProvider = useMutation({
    mutationFn: api.settings.deleteProvider,
    onSuccess: async () => {
      toast.push(t("settings.provider.deleted_toast"), "success");
      setTestResult("");
      setCustomModel(false);
      setEditingProvider(false);
      setForm(DEFAULT_FORM);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["provider"] }),
        queryClient.invalidateQueries({ queryKey: ["overview"] }),
        queryClient.invalidateQueries({ queryKey: ["account"] }),
      ]);
      await refreshAccount();
    },
    onError: (err: Error) => toast.push(err.message, "error"),
  });

  const test = useMutation({
    mutationFn: api.settings.testProvider,
    onSuccess: (result) => {
      setTestResult(t("settings.provider.test_result", { model: result.model, latency: result.latency_ms }));
      toast.push(t("settings.provider.test_ok"), "success");
    },
    onError: (err: Error) => {
      setTestResult(err.message);
      toast.push(err.message, "error");
    },
  });

  const grouped = useMemo(() => {
    const map = new Map<string, typeof tools.data>();
    (tools.data ?? []).forEach((tool) => {
      const list = map.get(tool.category) ?? [];
      list.push(tool);
      map.set(tool.category, list);
    });
    return Array.from(map.entries());
  }, [tools.data]);

  const resetLayout = () => {
    ["vh.sidebarWidth", "vh.panelWidth", "vh.panelCollapsed", "vh.agentSplit", "vh.agentSplitY"].forEach((key) => {
      try {
        window.localStorage.removeItem(key);
      } catch {
        // 忽略本地存储不可用
      }
    });
    toast.push(t("settings.general.reset_done"), "success");
  };

  const handleLogout = () => {
    queryClient.clear();
    logout();
    navigate("/login", { replace: true });
  };

  const handleSelectModel = async (source: "builtin" | "personal", modelId?: string) => {
    if (modelBusy) return;
    if (source === "personal" && !accountOverview?.model.personal_configured) {
      document.getElementById("personal-provider-card")?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    setModelBusy(modelId || source);
    try {
      await switchModelSource(source, modelId);
      await refreshAccount();
      await queryClient.invalidateQueries({ queryKey: ["overview"] });
    } catch {
      // 已由账户上下文统一提示
    } finally {
      setModelBusy("");
    }
  };

  const renderModelSourceCard = () => {
    const models = accountOverview?.models ?? [];
    const activeSource = accountOverview?.model.effective_source;
    const activeBuiltin = accountOverview?.model.builtin_model_id;
    const personalReady = Boolean(accountOverview?.model.personal_configured);
    return (
      <div className="card settings-source-card">
        <div className="card-head">
          <div>
            <h3 className="card-title">{t("settings.model.source_title")}</h3>
            <p className="settings-card-desc">{t("settings.model.source_desc")}</p>
          </div>
          <button type="button" className="field-link" onClick={() => navigate("/profile")}>
            {t("settings.model.points_link")}
          </button>
        </div>

        <div className="settings-source-current">
          <span className="settings-source-label">{t("settings.model.current_label")}</span>
          <strong>{accountOverview?.model.label || t("menu.model_none")}</strong>
          <span className="settings-source-points">
            {t("menu.points")} · {accountOverview?.points.balance ?? 0}
          </span>
        </div>

        <div className="settings-source-list">
          {models.map((model) => {
            const selected = activeSource === "builtin" && activeBuiltin === model.id && !model.locked;
            return (
              <button
                key={model.id}
                type="button"
                className={`settings-source-option ${selected ? "selected" : ""} ${model.locked ? "locked" : ""}`}
                disabled={Boolean(modelBusy)}
                onClick={() => (model.locked ? openMembership() : void handleSelectModel("builtin", model.id))}
              >
                <span className={`settings-source-radio ${selected ? "checked" : ""}`} aria-hidden="true">
                  {selected ? "✓" : model.locked ? "" : ""}
                </span>
                <span className="settings-source-option-main">
                  <span className="settings-source-option-name">{model.display_name}</span>
                  <span className="settings-source-option-id">{model.model_id}</span>
                </span>
                <span className="settings-source-option-right">
                  {model.locked ? (
                    <span className="am-lock-tag">{t("menu.model_locked_tier", { tier: t(`tier.${model.min_tier}`) })}</span>
                  ) : modelBusy === model.id ? (
                    <span className="am-model-state">…</span>
                  ) : selected ? (
                    <span className="am-model-state">{t("menu.model_current")}</span>
                  ) : (
                    <span className={`am-tier am-tier--sm am-tier--plain`}>{t(`tier.${model.min_tier}`)}</span>
                  )}
                </span>
              </button>
            );
          })}
          <button
            type="button"
            className={`settings-source-option ${activeSource === "personal" ? "selected" : ""}`}
            disabled={Boolean(modelBusy)}
            onClick={() => void handleSelectModel("personal")}
          >
            <span className={`settings-source-radio ${activeSource === "personal" ? "checked" : ""}`} aria-hidden="true">
              {activeSource === "personal" ? "✓" : ""}
            </span>
            <span className="settings-source-option-main">
              <span className="settings-source-option-name">{t("menu.model_personal")}</span>
              <span className="settings-source-option-id">
                {personalReady
                  ? accountOverview?.model.personal_model || t("menu.model_personal_badge")
                  : t("settings.model.personal_not_ready")}
              </span>
            </span>
            <span className="settings-source-option-right">
              {modelBusy === "personal" ? (
                <span className="am-model-state">…</span>
              ) : activeSource === "personal" ? (
                <span className="am-model-state">{t("menu.model_current")}</span>
              ) : !personalReady ? (
                <span className="am-action-chip">{t("menu.model_configure_personal")}</span>
              ) : null}
            </span>
          </button>
        </div>
        {!models.length ? <p className="settings-source-empty">{t("menu.model_no_builtin")}</p> : null}
        <p className="settings-source-hint">{t("settings.model.switch_hint")}</p>
      </div>
    );
  };

  const renderProviderCard = () => (
    <div className="card" id="personal-provider-card">
      <div className="card-head">
        <h3 className="card-title">{t("settings.provider.title")}</h3>
        {provider.data?.api_key_set ? (
          <span className="chip chip-success">{t("settings.provider.key_set", { masked: provider.data.api_key_masked })}</span>
        ) : (
          <span className="chip chip-warn">{t("settings.provider.key_missing")}</span>
        )}
      </div>

      {provider.isLoading ? (
        <div className="muted" style={{ fontSize: 12 }}>
          {t("settings.provider.loading")}
        </div>
      ) : showEditor ? (
        <>
          <div className="form-grid">
            <div className="field">
              <label className="field-label">{t("settings.provider.protocol")}</label>
              <Select
                value={form.provider}
                onChange={changeProvider}
                ariaLabel={t("settings.provider.protocol_aria")}
                options={providerOptions}
              />
              <span className="field-hint">{t("settings.provider.protocol_hint")}</span>
            </div>
            <div className="field">
              <label className="field-label">{t("settings.provider.model_name")}</label>
              {modelOptions.length && !modelIsCustom ? (
                <Select
                  value={form.model}
                  onChange={changeModel}
                  ariaLabel={t("settings.provider.model_aria")}
                  options={[
                    ...modelOptions.map((item) => ({ value: item, label: item })),
                    { value: "__custom__", label: t("settings.provider.custom_model") },
                  ]}
                />
              ) : (
                <>
                  <input
                    className="input"
                    autoFocus
                    value={form.model}
                    onChange={(event) =>
                      setForm((current) => ({ ...current, model: event.target.value }))
                    }
                    placeholder={t("settings.provider.model_placeholder")}
                  />
                  {modelOptions.length ? (
                    <button type="button" className="field-link" onClick={backToPresetModel}>
                      {t("settings.provider.choose_recommended")}
                    </button>
                  ) : null}
                </>
              )}
            </div>
          </div>

          <div className="field">
            <label className="field-label">{t("settings.provider.base_url")}</label>
            <input
              className="input"
              value={form.base_url}
              onChange={(event) => setForm({ ...form, base_url: event.target.value })}
              placeholder={currentPreset?.base_url || t("settings.provider.base_url_placeholder")}
            />
            <span className="field-hint">
              {t("settings.provider.base_url_hint")}
              <span className="mono"> {t("settings.provider.base_url_hint2")}</span>
            </span>
            <span className="field-hint">
              {t("settings.provider.base_url_example")}
              <span className="mono">{currentPreset?.base_url || t("settings.provider.base_url_placeholder")}</span>
            </span>
            {currentPreset?.hintKey ? (
              <span className="field-hint" style={{ color: "var(--amber)" }}>
                {t(currentPreset.hintKey)}
              </span>
            ) : null}
          </div>

          <div className="field">
            <label className="field-label">{t("admin.models.api_key")}</label>
            <input
              className="input"
              type="password"
              value={form.api_key}
              onChange={(event) => setForm({ ...form, api_key: event.target.value })}
              placeholder={provider.data?.api_key_set ? t("settings.provider.api_key_keep") : "sk-..."}
            />
          </div>

          <div className="form-grid">
            <div className="field">
              <label className="field-label">
                {t("settings.provider.temperature", { value: form.temperature })}
              </label>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={form.temperature}
                onChange={(event) => setForm({ ...form, temperature: Number(event.target.value) })}
                style={{ width: "100%", accentColor: "var(--accent)" }}
              />
              <span className="field-hint">{t("settings.provider.temperature_hint")}</span>
            </div>
            <div className="field">
              <label className="field-label">{t("settings.provider.max_tokens")}</label>
              <input
                className="input"
                type="number"
                min={256}
                max={32000}
                value={form.max_tokens}
                onChange={(event) => setForm({ ...form, max_tokens: Number(event.target.value) })}
              />
            </div>
            <div className="field">
              <label className="field-label">{t("settings.provider.timeout")}</label>
              <input
                className="input"
                type="number"
                min={10}
                max={600}
                value={form.timeout_seconds}
                onChange={(event) => setForm({ ...form, timeout_seconds: Number(event.target.value) })}
              />
            </div>
            <div className="field">
              <label className="field-label">{t("settings.provider.exploitation")}</label>
              <Select
                value={form.enable_exploitation ? "on" : "off"}
                onChange={(next) => setForm({ ...form, enable_exploitation: next === "on" })}
                ariaLabel={t("settings.provider.exploitation_aria")}
                options={[
                  { value: "on", label: t("settings.provider.exploitation_on") },
                  { value: "off", label: t("settings.provider.exploitation_off") },
                ]}
              />
            </div>
          </div>

          <div className="row" style={{ marginTop: 6 }}>
            <button className="btn btn-primary" disabled={save.isPending} onClick={() => save.mutate()}>
              {save.isPending ? <span className="spinner dark" /> : null}
              {t("settings.provider.save")}
            </button>
            <button className="btn" disabled={test.isPending} onClick={() => test.mutate()}>
              {test.isPending ? <span className="spinner" /> : null}
              {t("settings.provider.test")}
            </button>
            {configured ? (
              <button className="btn" onClick={() => setEditingProvider(false)}>
                {t("common.cancel")}
              </button>
            ) : null}
            {testResult ? (
              <span className="muted" style={{ fontSize: 11.5 }}>
                {testResult}
              </span>
            ) : null}
          </div>

          <div className="divider" />
          <div className="muted" style={{ fontSize: 11.5, lineHeight: 1.8 }}>
            {t("settings.provider.scope_note")}
          </div>
          {provider.data?.updated_at ? (
            <div className="muted-2" style={{ fontSize: 10.5, marginTop: 6 }}>
              {t("settings.provider.updated_at", { time: formatDateTime(provider.data.updated_at, language) })}
            </div>
          ) : null}
        </>
      ) : (
        <div className="provider-summary">
          <div className="provider-summary-head">
            <span className="provider-mark" aria-hidden="true">
              {form.provider.slice(0, 2).toUpperCase()}
            </span>
            <div className="provider-summary-id">
              <div className="provider-summary-name">
                {currentPreset?.label ?? form.provider}
                <span className="provider-status">
                  <i />
                  {t("settings.provider.ready")}
                </span>
              </div>
              <div className="provider-summary-model mono">{form.model}</div>
            </div>
            <span className="provider-keychip mono" title={t("settings.provider.key_encrypted_title")}>
              <span className="provider-keychip-label">KEY</span>
              {provider.data?.api_key_masked}
            </span>
          </div>

          <div className="provider-endpoint">
            <span className="provider-endpoint-label">BASE URL</span>
            <span className="provider-endpoint-value mono" title={form.base_url}>
              {form.base_url}
            </span>
          </div>

          <div className="provider-summary-actions">
            <button className="btn btn-sm" onClick={() => setEditingProvider(true)}>
              {t("settings.provider.edit")}
            </button>
            <button className="btn btn-sm" disabled={test.isPending} onClick={() => test.mutate()}>
              {test.isPending ? <span className="spinner" /> : null}
              {t("settings.provider.test")}
            </button>
            <FuseButton
              label={t("settings.provider.delete")}
              undoLabel={t("settings.provider.undo")}
              doneLabel={t("settings.provider.deleted")}
              color="var(--red)"
              background="var(--panel-3)"
              fuseColor="var(--red)"
              radius={18}
              undoWindow={4000}
              fuseThickness={1.5}
              disabled={removeProvider.isPending}
              onFuseEnd={() => removeProvider.mutate()}
              onUndo={() => toast.push(t("settings.provider.delete_cancelled"), "info")}
            />
            {testResult ? <span className="provider-test-result">{testResult}</span> : null}
            {provider.data?.updated_at ? (
              <span className="provider-updated">
                {t("settings.provider.updated_short", { time: formatDateTime(provider.data.updated_at, language) })}
              </span>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );

  const renderModelSection = () => (
    <>
      {renderModelSourceCard()}
      <div className={`settings-grid ${compactProvider ? "compact" : ""}`}>
        {renderProviderCard()}
        <div>
          <div className="card" style={compactProvider ? { height: "100%" } : undefined}>
            <div className="card-head">
              <h3 className="card-title">{t("settings.env.title")}</h3>
            </div>
            <div className="stack" style={{ fontSize: 12 }}>
              <div className="row-between">
                <span className="muted">{t("settings.env.database")}</span>
                <span>{health?.database === "ok" ? t("settings.env.database_ok") : t("settings.env.database_error")}</span>
              </div>
              <div className="row-between">
                <span className="muted">{t("settings.env.sandbox_mode")}</span>
                <span>{health?.sandbox?.mode === "docker" ? t("settings.env.docker") : t("settings.env.local")}</span>
              </div>
              <div className="row-between">
                <span className="muted">{t("settings.env.image")}</span>
                <span className="mono" style={{ fontSize: 10.5 }}>
                  {health?.sandbox?.image || "-"}
                </span>
              </div>
              <div className="row-between">
                <span className="muted">{t("settings.env.image_status")}</span>
                <span>{health?.sandbox?.image_ready ? t("settings.env.ready") : t("settings.env.not_built")}</span>
              </div>
            </div>
            <div className="hint-box" style={{ marginTop: 12 }}>
              {t("settings.env.hint")}
            </div>
          </div>
        </div>
      </div>

    </>
  );

  const renderToolsSection = () => (
    <div className="settings-tools-block">
      {tools.isLoading ? (
        <div className="tools-loading">
          <span className="spinner" />
          {t("settings.tools.loading")}
        </div>
      ) : (
        grouped.map(([category, list]) => (
          <div className="card" key={category} style={{ marginBottom: 12 }}>
            <div className="card-head">
              <h3 className="card-title">{t(`settings.category.${category}`)}</h3>
              <span className="muted-2" style={{ fontSize: 10.5 }}>
                {t("settings.tools.count", { count: list?.length ?? 0 })}
              </span>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))", gap: 10 }}>
              {(list ?? []).map((tool) => (
                <div key={tool.name} className="evidence-item" style={{ marginBottom: 0 }}>
                  <div className="row-between">
                    <span style={{ fontSize: 12, fontWeight: 500 }}>{tool.display_name}</span>
                    <span className={`chip ${tool.available ? "chip-success" : "chip-warn"}`}>
                      {tool.available ? t("settings.tools.available") : t("settings.tools.unavailable")}
                    </span>
                  </div>
                  <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>
                    {tool.description}
                  </div>
                  <div className="muted-2 mono" style={{ fontSize: 10, marginTop: 5 }}>
                    {tool.name}
                    {tool.binary ? ` · ${tool.binary}` : ""} · {tool.risk}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))
      )}
    </div>
  );

  const renderToggleRow = (
    title: string,
    desc: string,
    checked: boolean,
    onChange: (next: boolean) => void,
  ) => (
    <div className="settings-row">
      <div className="settings-row-text">
        <strong>{title}</strong>
        <span>{desc}</span>
      </div>
      <SettingsSwitch checked={checked} onChange={onChange} label={title} />
    </div>
  );

  const renderSectionBody = (key: SectionKey): ReactNode => {
    switch (key) {
      case "general":
        return (
          <div className="card settings-rows-card">
            <div className="settings-row">
              <div className="settings-row-text">
                <strong>{t("settings.general.language")}</strong>
                <span>{t("settings.general.language_desc")}</span>
              </div>
              <div className="settings-choice-group" role="radiogroup" aria-label={t("settings.general.language")}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={language === "zh"}
                  className={`settings-choice ${language === "zh" ? "active" : ""}`}
                  onClick={() => setLanguage("zh")}
                >
                  {t("menu.language_zh")}
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={language === "en"}
                  className={`settings-choice ${language === "en" ? "active" : ""}`}
                  onClick={() => setLanguage("en")}
                >
                  {t("menu.language_en")}
                </button>
              </div>
            </div>
            {renderToggleRow(
              t("settings.general.restore"),
              t("settings.general.restore_desc"),
              prefs.restore_last_page,
              (next) => void setPreference({ restore_last_page: next }),
            )}
            <div className="settings-row">
              <div className="settings-row-text">
                <strong>{t("settings.general.reset_layout")}</strong>
                <span>{t("settings.general.reset_layout_desc")}</span>
              </div>
              <button type="button" className="btn btn-sm" onClick={resetLayout}>
                {t("settings.general.reset_layout")}
              </button>
            </div>
          </div>
        );

      case "appearance":
        return (
          <div className="card settings-appearance-card">
            <div className="settings-block-head">
              <strong>{t("settings.appearance.theme")}</strong>
              <span>{t("settings.appearance.theme_desc")}</span>
            </div>
            <div className="theme-choice-group" role="radiogroup" aria-label={t("settings.appearance.theme")}>
              {(["dark", "light"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  role="radio"
                  aria-checked={prefs.theme === mode}
                  className={`theme-choice theme-choice--${mode} ${prefs.theme === mode ? "active" : ""}`}
                  onClick={() => setThemePreference(mode)}
                >
                  <span className="theme-choice-preview" aria-hidden="true">
                    <span className="tcp-side" />
                    <span className="tcp-main">
                      <i />
                      <i />
                      <i />
                    </span>
                  </span>
                  <span className="theme-choice-label">
                    <span>{mode === "dark" ? t("menu.theme_dark") : t("menu.theme_light")}</span>
                    {prefs.theme === mode ? <em aria-hidden="true">✓</em> : null}
                  </span>
                </button>
              ))}
            </div>
            <div className="settings-rows-sep">
              {renderToggleRow(
                t("settings.appearance.reduce_motion"),
                t("settings.appearance.reduce_motion_desc"),
                prefs.reduce_motion,
                (next) => void setPreference({ reduce_motion: next }),
              )}
            </div>
          </div>
        );

      case "model":
        return <>{renderModelSection()}</>;

      case "tools":
        return <>{renderToolsSection()}</>;

      case "notifications":
        return (
          <div className="card settings-rows-card">
            {renderToggleRow(
              t("settings.notifications.system"),
              t("settings.notifications.system_desc"),
              prefs.notify_system,
              (next) => void setPreference({ notify_system: next }),
            )}
            {renderToggleRow(
              t("settings.notifications.feedback"),
              t("settings.notifications.feedback_desc"),
              prefs.notify_feedback,
              (next) => void setPreference({ notify_feedback: next }),
            )}
          </div>
        );

      case "pet": {
        if (!petSnapshot) {
          return (
            <div className="card">
              <div className="tools-loading">
                <span className="spinner" />
                {t("pet.loading")}
              </div>
            </div>
          );
        }
        const info = levelInfo(petSnapshot.affinity);
        const title = t(`pet.title.${petSnapshot.level}`);
        const nicknameValid = Boolean(sanitizeNickname(draftNickname));
        const nicknameChanged = sanitizeNickname(draftNickname) !== petSnapshot.nickname;
        const nicknameChars = nicknameLength(draftNickname);
        const nicknameTooLong = nicknameChars > NICKNAME_MAX_LENGTH;
        return (
          <div className="pet-settings">
            <div className="pet-settings-grid">
              <div className="card pet-preview-card">
                <div className="pet-preview-head">
                  <div>
                    <h3>{petSnapshot.nickname}</h3>
                    <span>Lv.{petSnapshot.level} · {title}</span>
                  </div>
                  <button type="button" className="btn btn-sm" onClick={() => playPreview("wave")}>
                    {t("pet.demo_action")}
                  </button>
                </div>
                <div className="pet-preview-frame">
                  <button
                    type="button"
                    className={`pet-preview-button ${pet.reduced ? "is-static" : ""}`}
                    aria-label={t("pet.preview_label", { name: petSnapshot.nickname })}
                    onClick={() => playPreview("hop")}
                  >
                    <PipStage
                      action={previewAction.action}
                      token={previewAction.token}
                      equipment={draftEquipment}
                      reduced={pet.reduced}
                      emote={previewEmote}
                    />
                  </button>
                  {previewDelta ? (
                    <div className="pet-preview-delta" role="status">
                      {previewDelta.delta > 0
                        ? `+${previewDelta.delta} ${t("pet.affinity_short")}`
                        : previewDelta.capped
                          ? t("pet.daily_capped")
                          : ""}
                    </div>
                  ) : null}
                </div>
                <div className="pet-preview-progress">
                  <div className="pip-progress" aria-hidden="true">
                    <i style={{ width: `${info.progress}%` }} />
                  </div>
                  <span>
                    {petSnapshot.next_threshold === null
                      ? `${t("pet.affinity")} ${petSnapshot.affinity} · ${t("pet.max_level")}`
                      : `${t("pet.affinity")} ${petSnapshot.affinity} / ${petSnapshot.next_threshold} · ${t("pet.to_next", { gap: Math.max(0, petSnapshot.next_threshold - petSnapshot.affinity) })}`}
                  </span>
                </div>
                <div className="pet-preview-actions" role="group" aria-label={t("pet.interactions")}>
                  {(
                    [
                      ["pet", "pet.action.pat", "✋"],
                      ["feed", "pet.action.feed", "🐟"],
                      ["play", "pet.action.play", "🪶"],
                    ] as const
                  ).map(([action, labelKey, icon]) => (
                    <button
                      key={action}
                      type="button"
                      className="btn btn-sm pet-preview-action"
                      disabled={pet.interactBusy === action}
                      onClick={() => void runPreviewInteraction(action)}
                    >
                      <span aria-hidden="true">{icon}</span>
                      {t(labelKey)}
                      <em>+{REWARD_ACTIONS[action].base}</em>
                    </button>
                  ))}
                </div>
                <p className="pet-preview-note">{t("pet.preview_note")}</p>
                {previewDelta?.newly.length ? (
                  <div className="pet-preview-unlock" role="status">
                    {t("pet.newly_unlocked", { count: previewDelta.newly.length })}
                  </div>
                ) : null}
                {equipmentDirty ? (
                  <div className="pet-preview-tryon">{t("pet.tryon_hint")}</div>
                ) : null}
              </div>

              <div className="pet-settings-col">
                <div className="card pet-settings-card">
                  <div className="pet-settings-card-head">
                    <h3>{t("pet.settings.profile")}</h3>
                  </div>
                  <div className="pet-nickname-row">
                    <div className="pet-nickname-text">
                      <strong>{t("pet.nickname")}</strong>
                      <span>{t("pet.nickname_desc")}</span>
                    </div>
                    <div className="pip-inline-input">
                      <input
                        className="input"
                        value={draftNickname}
                        aria-label={t("pet.nickname")}
                        aria-invalid={nicknameTooLong}
                        aria-describedby={nicknameTooLong ? "pet-nickname-meta" : undefined}
                        onChange={(event) => {
                          setDraftNickname(event.target.value);
                          setNicknameMessage("");
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                            event.preventDefault();
                            if (nicknameValid && nicknameChanged && !nicknameBusy) void saveNickname();
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={nicknameBusy || !nicknameValid || !nicknameChanged}
                        onClick={() => void saveNickname()}
                      >
                        {t("pet.save")}
                      </button>
                    </div>
                  </div>
                  {nicknameTooLong ? (
                    <div className="pip-nickname-meta" id="pet-nickname-meta">
                      <span className="pip-nickname-count is-over">
                        {nicknameChars}/{NICKNAME_MAX_LENGTH}
                      </span>
                      <span className="pip-nickname-error" role="alert">
                        {t("pet.error.nickname_too_long")}
                      </span>
                    </div>
                  ) : null}
                  {nicknameMessage ? <div className="pet-settings-message" role="status">{nicknameMessage}</div> : null}
                  <div className="pet-settings-divider" />
                  {renderToggleRow(
                    t("settings.pet.visible"),
                    t("settings.pet.visible_desc"),
                    prefs.pet_visible && !pet.sessionHidden,
                    (next) => void togglePetVisible(next),
                  )}
                  {renderToggleRow(
                    t("settings.pet.interactive"),
                    t("settings.pet.interactive_desc"),
                    prefs.pet_interactive,
                    (next) => void setPreference({ pet_interactive: next }),
                  )}
                  {renderToggleRow(
                    t("pet.pref.speech"),
                    t("pet.pref.speech_desc"),
                    petSnapshot.preferences.speech_enabled,
                    (next) => void updatePetPreference({ speech_enabled: next }),
                  )}
                  {renderToggleRow(
                    t("pet.pref.message"),
                    t("pet.pref.message_desc"),
                    petSnapshot.preferences.message_enabled,
                    (next) => void updatePetPreference({ message_enabled: next }),
                  )}
                  {renderToggleRow(
                    t("pet.pref.rest"),
                    t("pet.pref.rest_desc"),
                    petSnapshot.preferences.rest_enabled,
                    (next) => void updatePetPreference({ rest_enabled: next }),
                  )}
                  {renderToggleRow(
                    t("pet.pref.roam"),
                    t("pet.pref.roam_desc"),
                    petSnapshot.preferences.roam_enabled,
                    (next) => void updatePetPreference({ roam_enabled: next }),
                  )}
                  <div className="pet-settings-actions">
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={petPrefBusy === "reset"}
                      onClick={() => void runResetPreferences()}
                    >
                      {t("pet.reset_prefs")}
                    </button>
                  </div>
                  {petPrefMessage ? <div className="pet-settings-message" role="status">{petPrefMessage}</div> : null}
                </div>

                <div className={`card pet-settings-card ${focusDress ? "is-highlight" : ""}`} ref={dressRef}>
                  <div className="pet-settings-card-head">
                    <div>
                      <h3>{t("pet.equipment")}</h3>
                      <span>{t("pet.equipment_desc")}</span>
                    </div>
                    {equipmentDirty ? <span className="pet-dirty-tag">{t("pet.unsaved")}</span> : null}
                  </div>
                  <div className="pet-dress-grid">
                    {(Object.keys(DEFAULT_EQUIPMENT) as (keyof PetEquipment)[]).map((slot) => (
                      <div className="pet-dress-slot" key={slot}>
                        <div className="pet-dress-slot-label">{t(`pet.slot.${slot}`)}</div>
                        <div className="pet-dress-options">
                          {EQUIPMENT_OPTIONS.filter((item) => item.slot === slot).map((option) => {
                            const locked = option.minLevel > petSnapshot.level;
                            const active = draftEquipment[slot] === option.value;
                            const thumb = outfitThumbForValue(option.value);
                            return (
                              <button
                                key={option.value}
                                type="button"
                                className={`pet-dress-option ${active ? "active" : ""} ${locked ? "locked" : ""}`}
                                disabled={locked}
                                aria-pressed={active}
                                title={locked ? t("pet.need_level", { level: option.minLevel }) : t(`pet.equip.${option.value}`)}
                                onClick={() => chooseDraftEquipment(slot, option.value)}
                              >
                                {thumb ? <img className="pet-dress-thumb" src={thumb} alt="" width={24} height={24} /> : null}
                                <span>{t(`pet.equip.${option.value}`)}</span>
                                {locked ? <em>Lv.{option.minLevel}</em> : active ? <i aria-hidden="true">✓</i> : null}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="pet-settings-actions">
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={resetDraftEquipment}
                      disabled={equipmentBusy || !equipmentDirty}
                    >
                      {t("pet.discard")}
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => void saveDraftEquipment()}
                      disabled={equipmentBusy || !equipmentDirty}
                    >
                      {equipmentBusy ? t("pet.saving") : t("pet.save_equipment")}
                    </button>
                  </div>
                  {equipmentMessage ? <div className="pet-settings-message" role="status">{equipmentMessage}</div> : null}
                </div>
              </div>
            </div>
          </div>
        );
      }

      case "account":
        return (
          <div className="settings-account-stack">
            <div className="card settings-account-card">
              <UserAvatar user={user} size="lg" />
              <div className="settings-account-id">
                <strong>{user?.name || user?.email?.split("@")[0] || t("profile.default_name")}</strong>
                <span>{user?.email}</span>
              </div>
              <span className={`am-tier am-tier--${accountOverview?.tier ?? "free"}`}>
                {t(`tier.${accountOverview?.tier ?? "free"}`)}
              </span>
              <button type="button" className="btn btn-sm" onClick={openMembership}>
                {t("menu.upgrade")}
              </button>
            </div>
            <div className="card settings-rows-card">
              <div className="settings-row">
                <div className="settings-row-text">
                  <strong>{t("settings.account.profile")}</strong>
                  <span>{t("settings.account.profile_desc")}</span>
                </div>
                <button type="button" className="btn btn-sm" onClick={() => navigate("/profile")}>
                  {t("profile.page_title")}
                </button>
              </div>
              <div className="settings-row">
                <div className="settings-row-text">
                  <strong>{t("profile.points_title")}</strong>
                  <span>{t("profile.points_desc")}</span>
                </div>
                <span className="settings-account-points">
                  <CountUp to={accountOverview?.points.balance ?? 0} duration={0.7} /> {t("menu.points")}
                </span>
              </div>
              <div className="settings-row">
                <div className="settings-row-text">
                  <strong>{t("settings.account.logout")}</strong>
                  <span>{t("settings.account.logout_desc")}</span>
                </div>
                <button type="button" className="btn btn-danger btn-sm" onClick={handleLogout}>
                  {t("settings.account.logout")}
                </button>
              </div>
            </div>
          </div>
        );

      case "admin":
        return <AdminSection />;
      default:
        return null;
    }
  };

  const renderSection = (key: SectionKey, collapsible = false) => {
    const title =
      key === "tools"
        ? t("settings.tools.title", { count: tools.data?.length ?? 0 })
        : t(`settings.section.${key}`);
    const desc = t(`settings.${key}.desc`);
    const open = collapsible && openMobileSections.has(key);
    return (
      <section
        className={`settings-panel ${collapsible ? "settings-panel--collapsible" : ""}`.trim()}
        key={key}
        aria-labelledby={`settings-sec-${key}`}
      >
        {collapsible ? (
          <div className="settings-panel-head settings-panel-head--collapsible">
            <h2 id={`settings-sec-${key}`}>
              <button
                type="button"
                className={`settings-panel-toggle ${open ? "is-open" : ""}`.trim()}
                aria-expanded={open}
                aria-controls={`settings-body-${key}`}
                onClick={() => toggleMobileSection(key)}
              >
                <span className="settings-panel-title-line">
                  <span className="settings-panel-icon" aria-hidden="true">
                    <SettingsIcon name={key} />
                  </span>
                  <span className="settings-panel-toggle-title">{title}</span>
                  <svg className="settings-panel-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M6 9l6 6 6-6" />
                  </svg>
                </span>
                <span className="settings-panel-toggle-desc">{desc}</span>
              </button>
            </h2>
          </div>
        ) : (
          <div className="settings-panel-head">
            <div className="settings-panel-title-line">
              <span className="settings-panel-icon" aria-hidden="true">
                <SettingsIcon name={key} />
              </span>
              <h2 id={`settings-sec-${key}`}>{title}</h2>
            </div>
            <p>{desc}</p>
          </div>
        )}
        {collapsible ? (
          <Collapse open={open} className="settings-panel-collapse">
            <div id={`settings-body-${key}`} className="settings-panel-body">
              {renderSectionBody(key)}
            </div>
          </Collapse>
        ) : (
          renderSectionBody(key)
        )}
      </section>
    );
  };

  return (
    <div className="page settings-page settings-center">
      <PageHeader
        title={t("settings.title")}
        subtitle={t("settings.subtitle")}
        actions={
          <span className="chip chip-muted no-dot">
            {t("settings.sandbox_chip", {
              mode: health?.sandbox?.mode === "docker" ? "Docker" : t("settings.env.local"),
            })}
          </span>
        }
      />

      {isNarrow ? (
        <div className="settings-stack">
          {availableSections.map((key) => renderSection(key, true))}
        </div>
      ) : (
        <div className="settings-center-grid">
          <nav className="settings-nav card" aria-label={t("settings.sections")}>
            <div className="settings-nav-list">
              {availableSections.map((key) => (
                <button
                  key={key}
                  type="button"
                  className={`settings-nav-item ${section === key ? "active" : ""}`}
                  aria-current={section === key ? "page" : undefined}
                  onClick={() => setSection(key)}
                >
                  <SettingsIcon name={key} />
                  <span>{t(`settings.section.${key}`)}</span>
                </button>
              ))}
            </div>
            <div className="settings-nav-foot">
              <span className="settings-nav-foot-label">{t("menu.points")}</span>
              <strong>{accountOverview?.points.balance ?? 0}</strong>
              <span className={`am-tier am-tier--sm am-tier--${accountOverview?.tier ?? "free"}`}>
                {t(`tier.${accountOverview?.tier ?? "free"}`)}
              </span>
            </div>
          </nav>
          <div className="settings-panels">{renderSection(section)}</div>
        </div>
      )}
    </div>
  );
}
