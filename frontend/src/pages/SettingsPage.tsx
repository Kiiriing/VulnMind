import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client";
import { PageHeader } from "../components/PageHeader";
import { FuseButton } from "../components/FuseButton";
import { Select } from "../components/ui";
import { useHealth, useToast } from "../lib/context";
import { formatDateTime } from "../lib/format";

const CATEGORY_LABEL: Record<string, string> = {
  recon: "信息收集",
  web: "Web 检查",
  exploit: "漏洞验证",
  source: "源码分析",
  builtin: "内置能力",
};

interface ProviderPreset {
  label: string;
  base_url: string;
  model: string;
  models?: string[];
  hint?: string;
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
    hint:
      "阿里云百炼新版推荐使用业务空间专属地址：https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1，旧版地址仍可用。",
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
    hint:
      "Anthropic 官方提供 OpenAI SDK 兼容层，response_format 会被忽略，JSON 输出依赖提示词约束。",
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

export default function SettingsPage() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const { health } = useHealth();
  const provider = useQuery({ queryKey: ["provider"], queryFn: api.settings.provider });
  const tools = useQuery({ queryKey: ["tools"], queryFn: api.tools });

  const [form, setForm] = useState(DEFAULT_FORM);
  const [testResult, setTestResult] = useState<string>("");
  const [customModel, setCustomModel] = useState(false);
  const [editingProvider, setEditingProvider] = useState(false);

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
    onSuccess: () => {
      toast.push("模型配置已保存", "success");
      setForm((current) => ({ ...current, api_key: "" }));
      setEditingProvider(false);
      queryClient.invalidateQueries({ queryKey: ["provider"] });
      queryClient.invalidateQueries({ queryKey: ["overview"] });
    },
    onError: (err: Error) => toast.push(err.message, "error"),
  });

  const removeProvider = useMutation({
    mutationFn: api.settings.deleteProvider,
    onSuccess: () => {
      toast.push("模型配置已删除", "success");
      setTestResult("");
      setCustomModel(false);
      setEditingProvider(false);
      setForm(DEFAULT_FORM);
      queryClient.invalidateQueries({ queryKey: ["provider"] });
      queryClient.invalidateQueries({ queryKey: ["overview"] });
    },
    onError: (err: Error) => toast.push(err.message, "error"),
  });

  const test = useMutation({
    mutationFn: api.settings.testProvider,
    onSuccess: (result) => {
      setTestResult(`连接成功 · ${result.model} · ${result.latency_ms} ms`);
      toast.push("模型连接正常", "success");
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

  return (
    <div className="page settings-page">
      <PageHeader
        title="模型设置"
        subtitle="支持 OpenAI 兼容协议的服务商：OpenAI、DeepSeek、智谱 GLM、Kimi、通义千问、Gemini，以及 Anthropic 官方兼容层。API Key 由服务端加密保存，日志不会写入密钥或完整源码。"
        actions={
          <span className="chip chip-muted no-dot">
            沙箱：{health?.sandbox?.mode === "docker" ? "Docker" : "本地工具"}
          </span>
        }
      />

      <div className={`settings-grid ${compactProvider ? "compact" : ""}`}>
        <div className="card">
          <div className="card-head">
            <h3 className="card-title">模型服务</h3>
            {provider.data?.api_key_set ? (
              <span className="chip chip-success">已配置密钥 {provider.data.api_key_masked}</span>
            ) : (
              <span className="chip chip-warn">未配置密钥</span>
            )}
          </div>

          {provider.isLoading ? (
            <div className="muted" style={{ fontSize: 12 }}>
              正在载入模型配置…
            </div>
          ) : showEditor ? (
            <>
          <div className="form-grid">
            <div className="field">
              <label className="field-label">协议</label>
              <Select
                value={form.provider}
                onChange={changeProvider}
                ariaLabel="模型协议"
                options={providerOptions}
              />
              <span className="field-hint">切换服务商会自动填入兼容地址与常用模型，可再手动修改。</span>
            </div>
            <div className="field">
              <label className="field-label">模型名</label>
              {modelOptions.length && !modelIsCustom ? (
                <Select
                  value={form.model}
                  onChange={changeModel}
                  ariaLabel="模型名"
                  options={[
                    ...modelOptions.map((item) => ({ value: item, label: item })),
                    { value: "__custom__", label: "自定义模型（手动输入）" },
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
                    placeholder="输入模型名，例如 gpt-5.4-mini"
                  />
                  {modelOptions.length ? (
                    <button type="button" className="field-link" onClick={backToPresetModel}>
                      从推荐列表选择
                    </button>
                  ) : null}
                </>
              )}
            </div>
          </div>

          <div className="field">
            <label className="field-label">接口地址（Base URL）</label>
            <input
              className="input"
              value={form.base_url}
              onChange={(event) => setForm({ ...form, base_url: event.target.value })}
              placeholder={currentPreset?.base_url || "https://你的兼容网关地址/v1"}
            />
            <span className="field-hint">
              填写所选服务商 API 的根地址，必须以 http:// 或 https:// 开头。系统会自动在其后拼接
              <span className="mono"> /chat/completions</span>，也可以直接粘贴完整接口地址。
            </span>
            <span className="field-hint">
              当前服务商示例：
              <span className="mono">{currentPreset?.base_url || "https://你的兼容网关地址/v1"}</span>
            </span>
            {currentPreset?.hint ? (
              <span className="field-hint" style={{ color: "var(--amber)" }}>
                {currentPreset.hint}
              </span>
            ) : null}
          </div>

          <div className="field">
            <label className="field-label">API Key</label>
            <input
              className="input"
              type="password"
              value={form.api_key}
              onChange={(event) => setForm({ ...form, api_key: event.target.value })}
              placeholder={provider.data?.api_key_set ? "留空表示保持现有密钥" : "sk-..."}
            />
          </div>

          <div className="form-grid">
            <div className="field">
              <label className="field-label">温度（随机性）：{form.temperature}</label>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={form.temperature}
                onChange={(event) => setForm({ ...form, temperature: Number(event.target.value) })}
                style={{ width: "100%", accentColor: "var(--accent)" }}
              />
              <span className="field-hint">
                控制模型输出的随机程度：0 最稳定、1 最发散。安全分析建议 0.1–0.3，保证结论可复现。
              </span>
            </div>
            <div className="field">
              <label className="field-label">最大输出 tokens</label>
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
              <label className="field-label">请求超时（秒）</label>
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
              <label className="field-label">渗透工具</label>
              <Select
                value={form.enable_exploitation ? "on" : "off"}
                onChange={(next) => setForm({ ...form, enable_exploitation: next === "on" })}
                ariaLabel="渗透工具开关"
                options={[
                  { value: "on", label: "允许（授权目标）" },
                  { value: "off", label: "关闭，仅被动检查" },
                ]}
              />
            </div>
          </div>

          <div className="row" style={{ marginTop: 6 }}>
            <button className="btn btn-primary" disabled={save.isPending} onClick={() => save.mutate()}>
              {save.isPending ? <span className="spinner dark" /> : null}
              保存配置
            </button>
            <button className="btn" disabled={test.isPending} onClick={() => test.mutate()}>
              {test.isPending ? <span className="spinner" /> : null}
              测试连接
            </button>
            {configured ? (
              <button className="btn" onClick={() => setEditingProvider(false)}>
                取消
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
            发送范围：模型只会收到当前任务的目标地址、必要的响应片段或源码上下文；页面文字与注释按“待分析数据”处理。
            服务端保存加密后的密钥，接口返回只显示掩码。生产环境建议使用独立的模型网关与出网代理。
          </div>
          {provider.data?.updated_at ? (
            <div className="muted-2" style={{ fontSize: 10.5, marginTop: 6 }}>
              最近更新：{formatDateTime(provider.data.updated_at)}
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
                      已就绪
                    </span>
                  </div>
                  <div className="provider-summary-model mono">{form.model}</div>
                </div>
                <span className="provider-keychip mono" title="密钥已加密保存">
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
                  修改配置
                </button>
                <button className="btn btn-sm" disabled={test.isPending} onClick={() => test.mutate()}>
                  {test.isPending ? <span className="spinner" /> : null}
                  测试连接
                </button>
                <FuseButton
                  label="删除配置"
                  undoLabel="撤销"
                  doneLabel="已删除"
                  color="var(--red)"
                  background="var(--panel-3)"
                  fuseColor="var(--red)"
                  size="sm"
                  radius={18}
                  undoWindow={4000}
                  fuse="outline"
                  fuseThickness={1.5}
                  commitOn="fuseEnd"
                  settle="reset"
                  disabled={removeProvider.isPending}
                  onFuseEnd={() => removeProvider.mutate()}
                  onUndo={() => toast.push("已取消删除", "info")}
                />
                {testResult ? <span className="provider-test-result">{testResult}</span> : null}
                {provider.data?.updated_at ? (
                  <span className="provider-updated">
                    更新于 {formatDateTime(provider.data.updated_at)}
                  </span>
                ) : null}
              </div>
            </div>
          )}
        </div>

        <div>
          <div className="card" style={compactProvider ? { height: "100%" } : undefined}>
            <div className="card-head">
              <h3 className="card-title">运行环境</h3>
            </div>
            <div className="stack" style={{ fontSize: 12 }}>
              <div className="row-between">
                <span className="muted">数据库</span>
                <span>{health?.database === "ok" ? "PostgreSQL / SQLite 正常" : "异常"}</span>
              </div>
              <div className="row-between">
                <span className="muted">沙箱模式</span>
                <span>{health?.sandbox?.mode === "docker" ? "Docker 隔离" : "本地工具"}</span>
              </div>
              <div className="row-between">
                <span className="muted">沙箱镜像</span>
                <span className="mono" style={{ fontSize: 10.5 }}>
                  {health?.sandbox?.image || "-"}
                </span>
              </div>
              <div className="row-between">
                <span className="muted">镜像状态</span>
                <span>{health?.sandbox?.image_ready ? "已就绪" : "未构建"}</span>
              </div>
            </div>
            <div className="hint-box" style={{ marginTop: 12 }}>
              未检测到 Docker 时，工具会退回本机二进制；缺失的工具会明确标记为“不可用”，
              Agent 不会编造工具输出。正式环境请使用 docker compose 启动沙箱镜像。
            </div>
          </div>
        </div>
      </div>

      {tools.isLoading ? (
        <div className="tools-loading">
          <span className="spinner" />
          工具正在加载中...
        </div>
      ) : (
        <>
          <div className="section-title">可用工具（{tools.data?.length ?? 0}）</div>
          {grouped.map(([category, list]) => (
        <div className="card" key={category} style={{ marginBottom: 12 }}>
          <div className="card-head">
            <h3 className="card-title">{CATEGORY_LABEL[category] ?? category}</h3>
            <span className="muted-2" style={{ fontSize: 10.5 }}>
              {list?.length ?? 0} 个
            </span>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 10 }}>
            {(list ?? []).map((tool) => (
              <div key={tool.name} className="evidence-item" style={{ marginBottom: 0 }}>
                <div className="row-between">
                  <span style={{ fontSize: 12, fontWeight: 500 }}>{tool.display_name}</span>
                  <span className={`chip ${tool.available ? "chip-success" : "chip-warn"}`}>
                    {tool.available ? "可用" : "不可用"}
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
      ))}
        </>
      )}
    </div>
  );
}
