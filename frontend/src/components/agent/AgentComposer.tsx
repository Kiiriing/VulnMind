import { useEffect, useRef, useState } from "react";
import type { ChangeEvent, RefObject } from "react";
import { useNavigate } from "react-router-dom";
import type { ScanDetail } from "../../api/types";
import { useAccount } from "../../lib/account";
import type { AgentMode, Attachment } from "../../lib/agent/session";
import type { AgentProfile } from "../../lib/agent/model";
import { ContextIndicator } from "./ContextIndicator";
import { formatPointsMultiplier } from "../../lib/format";

const STEP_OPTIONS = [6, 12, 20, 30];
const MAX_UPLOAD_MB = 50;

interface AgentComposerProps {
  mode: "start" | "dock";
  input: string;
  onInputChange: (value: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onSubmit: () => void;
  onStop: () => void;
  running: boolean;
  stopping: boolean;
  submitting: boolean;
  uploadPending: boolean;
  attachment: Attachment | null;
  onSelectFile: (file: File) => void;
  onRemoveAttachment: () => void;
  agentMode: AgentMode;
  profiles: AgentProfile[];
  activeKey: string;
  activeName: string;
  activeDesc: string;
  selectedToolCount: number;
  maxSteps: number;
  cats: string[];
  categoryItems: { key: string; label: string; count: number }[];
  onApplyProfile: (key: string) => void;
  onApplyCustom: () => void;
  onToggleCategory: (cat: string) => void;
  onChangeSteps: (steps: number) => void;
  openPanel: string | null;
  setOpenPanel: (panel: "strategy" | "model" | "context" | null) => void;
  scan: ScanDetail | undefined;
  showQuickActions: boolean;
  onQuickAction: (action: "structure" | "explain" | "changes") => void;
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

function StrategyIcon() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 7h8M4 12h6M4 17h10" />
      <circle cx="16" cy="7" r="2" />
      <circle cx="13" cy="12" r="2" />
      <circle cx="18" cy="17" r="2" />
    </svg>
  );
}

function ModelIcon() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3.5 20 8v8l-8 4.5L4 16V8z" />
      <path d="M12 12v8.5M4 8l8 4 8-4" />
    </svg>
  );
}

function CaretIcon() {
  return (
    <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 13l4 4 10-10" />
    </svg>
  );
}

function SendIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 19V5M6 11l6-6 6 6" />
    </svg>
  );
}

function StopSquareIcon() {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true">
      <rect x="6" y="6" width="12" height="12" rx="2.5" />
    </svg>
  );
}

function FileChipIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 7h10l6 6v8H4zM14 7v6h6" />
    </svg>
  );
}

function QuickStructureIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 6h7v5H4zM13 13h7v5h-7zM4 15h5M17 6v4M17 10h-4" />
    </svg>
  );
}

function QuickExplainIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m9 9-4 3 4 3M15 9l4 3-4 3M13 6l-2 12" />
    </svg>
  );
}

function QuickChangesIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="M8 9h8M8 13h8M8 17h5" />
    </svg>
  );
}

export function AgentComposer({
  mode,
  input,
  onInputChange,
  textareaRef,
  onSubmit,
  onStop,
  running,
  stopping,
  submitting,
  uploadPending,
  attachment,
  onSelectFile,
  onRemoveAttachment,
  agentMode,
  profiles,
  activeKey,
  activeName,
  activeDesc,
  selectedToolCount,
  maxSteps,
  cats,
  categoryItems,
  onApplyProfile,
  onApplyCustom,
  onToggleCategory,
  onChangeSteps,
  openPanel,
  setOpenPanel,
  scan,
  showQuickActions,
  onQuickAction,
}: AgentComposerProps) {
  const { t, overview, switchModelSource } = useAccount();
  const navigate = useNavigate();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const strategyBtnRef = useRef<HTMLButtonElement | null>(null);
  const modelBtnRef = useRef<HTMLButtonElement | null>(null);
  const [modelBusy, setModelBusy] = useState("");

  const strategyOpen = openPanel === "strategy";
  const modelOpen = openPanel === "model";
  const configLocked = running || submitting || stopping;
  const model = overview?.model;
  const models = overview?.models ?? [];
  const modelLabel =
    model?.effective_source === "builtin"
      ? t("menu.model_builtin")
      : model?.effective_source === "personal"
        ? t("menu.model_personal")
        : t("agent.model.none");

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const maxHeight = Math.max(140, Math.round(window.innerHeight / 3));
    const next = Math.min(el.scrollHeight, maxHeight);
    el.style.height = `${Math.max(next, 24)}px`;
    el.style.overflowY = el.scrollHeight > maxHeight ? "auto" : "hidden";
  }, [input, textareaRef, mode]);

  useEffect(() => {
    if (!strategyOpen && !modelOpen) return;
    const active = strategyOpen ? "strategy" : "model";
    const trigger = active === "strategy" ? strategyBtnRef.current : modelBtnRef.current;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (popoverRef.current?.contains(target)) return;
      if (strategyBtnRef.current?.contains(target) || modelBtnRef.current?.contains(target)) return;
      setOpenPanel(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpenPanel(null);
      window.requestAnimationFrame(() => trigger?.focus());
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [strategyOpen, modelOpen, setOpenPanel]);

  const handleFile = (event: ChangeEvent<HTMLInputElement>) => {
    const picked = event.target.files?.[0];
    event.target.value = "";
    if (picked) onSelectFile(picked);
  };

  const toggleStrategy = () => setOpenPanel(strategyOpen ? null : "strategy");
  const toggleModel = () => {
    if (configLocked) return;
    setOpenPanel(modelOpen ? null : "model");
  };

  const handleBuiltin = async (modelId: string) => {
    if (modelBusy || configLocked) return;
    if (model?.effective_source === "builtin" && model.builtin_model_id === modelId) return;
    setModelBusy(modelId);
    try {
      await switchModelSource("builtin", modelId);
    } catch {
      // 账户上下文已提示失败并保留原值。
    } finally {
      setModelBusy("");
    }
  };

  const handlePersonal = async () => {
    if (modelBusy || configLocked) return;
    if (!model?.personal_configured) {
      setOpenPanel(null);
      navigate("/settings?section=model");
      return;
    }
    if (model.effective_source === "personal") return;
    setModelBusy("personal");
    try {
      await switchModelSource("personal");
    } catch {
      // 账户上下文已提示失败并保留原值。
    } finally {
      setModelBusy("");
    }
  };

  const categoryLabel = (cat: string) => {
    const found = categoryItems.find((item) => item.key === cat);
    if (found) return found.label;
    const label = t(`agent.category.${cat}`);
    return label === `agent.category.${cat}` ? cat : label;
  };

  const canSend = (Boolean(input.trim()) || Boolean(attachment)) && !uploadPending && !submitting && !running;
  const placeholder = running
    ? t("agent.placeholder.running")
    : mode === "start"
      ? t("agent.placeholder.start")
      : t("agent.placeholder.reply");

  return (
    <div className={`aw-composer-root aw-composer-root--${mode}`}>
      <div className={`aw-composer aw-composer--${mode}`}>
        {uploadPending || attachment ? (
          <div className="aw-attach-chip">
            <FileChipIcon />
            <span className="aw-attach-name">
              {uploadPending ? t("agent.uploading_source") : attachment?.filename}
            </span>
            {attachment && !uploadPending ? (
              <>
                <span className="aw-attach-meta">{t("agent.file_count", { count: attachment.file_count })}</span>
                <button
                  type="button"
                  className="aw-attach-remove"
                  aria-label={t("agent.remove_source")}
                  onClick={onRemoveAttachment}
                >
                  ×
                </button>
              </>
            ) : null}
          </div>
        ) : null}

        <textarea
          ref={textareaRef}
          className="aw-input"
          rows={1}
          placeholder={placeholder}
          value={input}
          disabled={running}
          aria-label={placeholder}
          onChange={(event) => onInputChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (canSend) onSubmit();
            }
          }}
        />

        <div className="aw-toolbar">
          <div className="aw-toolbar-left">
            <input
              ref={fileInputRef}
              type="file"
              accept=".zip,application/zip"
              hidden
              onChange={handleFile}
            />
            <button
              type="button"
              className="aw-tool-btn aw-attach-btn"
              disabled={uploadPending || running}
              title={
                running
                  ? t("agent.upload.title_running")
                  : t("agent.upload.title", { mb: MAX_UPLOAD_MB })
              }
              aria-label={t("agent.upload.aria")}
              onClick={() => fileInputRef.current?.click()}
            >
              <PlusIcon />
            </button>

            <span className="aw-toolbar-sep" aria-hidden="true" />

            <div className="aw-pop-anchor">
              <button
                type="button"
                ref={strategyBtnRef}
                className={`aw-tool-btn aw-tool-select${strategyOpen ? " is-open" : ""}`}
                disabled={configLocked}
                aria-haspopup="dialog"
                aria-expanded={strategyOpen}
                title={t("agent.strategy.title")}
                onClick={toggleStrategy}
              >
                <StrategyIcon />
                <span className="aw-tool-label">{activeName}</span>
                <CaretIcon />
              </button>
              {strategyOpen ? (
                <div
                  ref={popoverRef}
                  className="aw-pop aw-strategy-pop"
                  role="dialog"
                  aria-label={t("agent.strategy.title")}
                >
                  <div className="aw-strategy-list">
                    <div className="aw-pop-label">{t("agent.strategy.title")}</div>
                    {profiles.map((item) => (
                      <button
                        key={item.key}
                        type="button"
                        className={`aw-preset${activeKey === item.key ? " is-active" : ""}`}
                        onClick={() => onApplyProfile(item.key)}
                      >
                        <span className="aw-preset-main">
                          <span className="aw-preset-name">
                            {item.name}
                            {item.tag ? <em>{item.tag}</em> : null}
                          </span>
                          <span className="aw-preset-sub">{item.vendor}</span>
                        </span>
                        {activeKey === item.key ? <CheckIcon /> : null}
                      </button>
                    ))}
                    <button
                      type="button"
                      className={`aw-preset aw-preset--custom${activeKey === "custom" ? " is-active" : ""}`}
                      onClick={onApplyCustom}
                    >
                      <span className="aw-preset-main">
                        <span className="aw-preset-name">{t("agent.custom_name")}</span>
                        <span className="aw-preset-sub">{t("agent.custom_sub")}</span>
                      </span>
                      {activeKey === "custom" ? <CheckIcon /> : null}
                    </button>
                  </div>

                  <div className="aw-strategy-detail">
                    <div className="aw-detail-head">
                      <strong>{activeName}</strong>
                      <span>{t("agent.tools_steps", { tools: selectedToolCount, steps: maxSteps })}</span>
                    </div>
                    <p className="aw-detail-desc">{activeDesc}</p>

                    <div className="aw-detail-rows">
                      <div>
                        <span>{t("agent.tool_scope")}</span>
                        <b>{cats.map(categoryLabel).join(" / ")}</b>
                      </div>
                      <div>
                        <span>{t("agent.max_steps")}</span>
                        <b>{maxSteps}</b>
                      </div>
                      {agentMode === "web" ? (
                        <div>
                          <span>{t("agent.exploit_toggle")}</span>
                          <b className={cats.includes("exploit") ? "on" : ""}>
                            {t(cats.includes("exploit") ? "agent.enabled" : "agent.disabled")}
                          </b>
                        </div>
                      ) : null}
                    </div>

                    <div className="aw-detail-block">
                      <div className="aw-detail-label">
                        {t("agent.step_hint")}
                        <span>{t("agent.step_hint_desc")}</span>
                      </div>
                      <div className="aw-seg">
                        {STEP_OPTIONS.map((step) => (
                          <button
                            key={step}
                            type="button"
                            className={maxSteps === step ? "active" : ""}
                            onClick={() => onChangeSteps(step)}
                          >
                            {t("agent.steps_option", { step })}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="aw-detail-block">
                      <div className="aw-detail-label">{t("agent.tool_cats")}</div>
                      <div className="aw-cats">
                        {categoryItems.map((item) => (
                          <button
                            key={item.key}
                            type="button"
                            className={`aw-cat${cats.includes(item.key) ? " on" : ""}`}
                            onClick={() => onToggleCategory(item.key)}
                          >
                            {item.label}
                            <i>{item.count}</i>
                          </button>
                        ))}
                      </div>
                    </div>

                    <p className="aw-detail-foot">{t("agent.tool_foot")}</p>
                  </div>
                </div>
              ) : null}
            </div>

            <div className="aw-pop-anchor">
              <button
                type="button"
                ref={modelBtnRef}
                className={`aw-tool-btn aw-tool-select${modelOpen ? " is-open" : ""}`}
                disabled={configLocked}
                aria-haspopup="dialog"
                aria-expanded={modelOpen}
                title={configLocked ? t("agent.model.locked") : t("agent.model.aria")}
                onClick={toggleModel}
              >
                <ModelIcon />
                <span className="aw-tool-label">{modelLabel}</span>
                <CaretIcon />
              </button>
              {modelOpen ? (
                <div
                  ref={popoverRef}
                  className="aw-pop aw-model-pop"
                  role="dialog"
                  aria-label={t("agent.model.title")}
                >
                  <div className="aw-model-head">
                    <span className="aw-pop-label">{t("agent.model.title")}</span>
                    <span className="aw-model-note">{t("agent.model.sync_note")}</span>
                  </div>
                  <div className="aw-model-section">
                    <div className="aw-model-section-label">{t("menu.model_builtin")}</div>
                    {models.length ? (
                      models.map((item) => {
                        const selected = model?.effective_source === "builtin" && model.builtin_model_id === item.id;
                        const busy = modelBusy === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            className={`aw-model-row${selected ? " is-selected" : ""}${item.locked ? " is-locked" : ""}`}
                            disabled={Boolean(modelBusy) || item.locked || configLocked}
                            onClick={() => void handleBuiltin(item.id)}
                          >
                            <span className={`aw-radio${selected ? " is-checked" : ""}`} aria-hidden="true">
                              {selected ? <CheckIcon /> : null}
                            </span>
                            <span className="aw-model-info">
                              <span className="aw-model-name">{item.display_name}</span>
                              <span className="aw-model-id">
                                {t("menu.model_points_rate", { rate: formatPointsMultiplier(item.points_per_1k) })}
                              </span>
                            </span>
                            <span className="aw-model-right">
                              {item.locked ? (
                                <span className="aw-model-lock">
                                  {t("menu.model_locked_tier", { tier: t(`tier.${item.min_tier}`) })}
                                </span>
                              ) : busy ? (
                                <span className="spinner" />
                              ) : selected ? (
                                <span className="aw-model-current">{t("menu.model_current")}</span>
                              ) : null}
                            </span>
                          </button>
                        );
                      })
                    ) : (
                      <p className="aw-model-empty">{t("menu.model_no_builtin")}</p>
                    )}
                  </div>
                  <div className="aw-model-section">
                    <div className="aw-model-section-label">{t("menu.model_personal")}</div>
                    <button
                      type="button"
                      className={`aw-model-row${model?.effective_source === "personal" ? " is-selected" : ""}`}
                      disabled={Boolean(modelBusy) || configLocked}
                      onClick={() => void handlePersonal()}
                    >
                      <span
                        className={`aw-radio${model?.effective_source === "personal" ? " is-checked" : ""}`}
                        aria-hidden="true"
                      >
                        {model?.effective_source === "personal" ? <CheckIcon /> : null}
                      </span>
                      <span className="aw-model-info">
                        <span className="aw-model-name">{t("menu.model_personal")}</span>
                        <span className="aw-model-id">
                          {model?.personal_configured
                            ? model.personal_model || t("menu.model_personal_badge")
                            : t("menu.model_personal_unconfigured")}
                        </span>
                      </span>
                      <span className="aw-model-right">
                        {modelBusy === "personal" ? (
                          <span className="spinner" />
                        ) : !model?.personal_configured ? (
                          <span className="aw-model-action">{t("menu.model_configure_personal")}</span>
                        ) : model.effective_source === "personal" ? (
                          <span className="aw-model-current">{t("menu.model_current")}</span>
                        ) : null}
                      </span>
                    </button>
                  </div>
                  <div className="aw-model-foot">
                    {t("menu.model_balance_hint", { balance: overview?.points.balance ?? 0 })}
                  </div>
                </div>
              ) : null}
            </div>
          </div>

          <div className="aw-toolbar-right">
            <ContextIndicator
              scan={scan}
              open={openPanel === "context"}
              onToggle={() => setOpenPanel(openPanel === "context" ? null : "context")}
              onClose={(refocus) => {
                setOpenPanel(null);
                if (refocus) {
                  window.requestAnimationFrame(() => {
                    document
                      .querySelector<HTMLButtonElement>(".aw-context-btn")
                      ?.focus();
                  });
                }
              }}
            />
            {running ? (
              <button
                type="button"
                className={`aw-send-btn aw-send-btn--stop${stopping ? " is-stopping" : ""}`}
                disabled={stopping}
                onClick={onStop}
                title={stopping ? t("agent.stop.stopping") : t("agent.stop.title")}
                aria-label={stopping ? t("agent.stop.stopping") : t("agent.stop.aria")}
              >
                {stopping ? <span className="spinner" /> : <StopSquareIcon />}
              </button>
            ) : (
              <button
                type="button"
                className="aw-send-btn"
                disabled={!canSend}
                onClick={onSubmit}
                title={t("agent.send.title")}
                aria-label={t("agent.send.aria")}
              >
                <SendIcon />
              </button>
            )}
          </div>
        </div>
      </div>

      {mode === "start" ? (
        <div
          className={`aw-quick-collapse${showQuickActions ? " is-open" : ""}`}
          aria-hidden={!showQuickActions}
        >
          <div className="aw-quick-collapse-inner">
            <div className="aw-quick">
              <button
                type="button"
                className="aw-quick-btn"
                tabIndex={showQuickActions ? 0 : -1}
                onClick={() => onQuickAction("structure")}
              >
                <QuickStructureIcon />
                <span>{t("agent.quick.structure")}</span>
              </button>
              <button
                type="button"
                className="aw-quick-btn"
                tabIndex={showQuickActions ? 0 : -1}
                onClick={() => onQuickAction("explain")}
              >
                <QuickExplainIcon />
                <span>{t("agent.quick.explain")}</span>
              </button>
              <button
                type="button"
                className="aw-quick-btn"
                tabIndex={showQuickActions ? 0 : -1}
                onClick={() => onQuickAction("changes")}
              >
                <QuickChangesIcon />
                <span>{t("agent.quick.changes")}</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
