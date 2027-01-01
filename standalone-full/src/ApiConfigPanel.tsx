// 「API 配置」tab (standalone only): third tab right of 团队总览/任务看板.
// Art direction mirrors the copied panels exactly: liquid-glass-dark
// cards, 3px member-color bar, p-[17px], haze-input fields, font-display
// heading, fold-default-one with in-area scroll when expanded.
// Keys are stored only on this device (localStorage), never uploaded.
import { useState } from "react";
import {
  API_PRESETS, MEMBER_KEYS, loadApiConfigs, saveApiConfigs, testMemberApi,
  type ApiConfig, type MemberKey,
} from "./runtime";

const MEMBER_COLORS: Record<MemberKey, string> = {
  sun: "#3b82f6",
  "ms-deepseek": "#eab308",
  "groq-qwen": "#a855f7",
  "groq-oss": "#22c55e",
  gemma: "#ef4444",
  glm: "#f97316",
};

const inputCls =
  "haze-input w-full rounded-[11px] px-[17px] py-3 text-sm outline-none placeholder:text-white/45";

export function ApiConfigPanel() {
  const [configs, setConfigs] = useState<Record<MemberKey, ApiConfig>>(loadApiConfigs);
  const [expanded, setExpanded] = useState(false);
  const [savedNote, setSavedNote] = useState("");
  const [testState, setTestState] = useState<Partial<Record<MemberKey, string>>>({});

  const update = (key: MemberKey, field: keyof ApiConfig, value: string) => {
    setConfigs((prev) => ({ ...prev, [key]: { ...prev[key], [field]: value } }));
    setSavedNote("");
  };

  const save = () => {
    saveApiConfigs(configs);
    setSavedNote("已保存到本机");
  };

  const test = async (key: MemberKey) => {
    saveApiConfigs(configs);
    setTestState((s) => ({ ...s, [key]: "测试中…" }));
    const r = await testMemberApi(key);
    setTestState((s) => ({ ...s, [key]: r }));
  };

  const visible = expanded ? MEMBER_KEYS : MEMBER_KEYS.slice(0, 1);

  return (
    <section aria-label="API 配置" className="pt-6">
      <h2 className="font-display text-xl font-semibold">API 配置</h2>
      <p className="mt-2 text-xs leading-5 text-[var(--dim)]">
        六人逐个填 OpenAI 兼容接口地址 / 模型 / Key，只存本机，派活时 App 内直调。
        只填长期免费 API；独立版没有 Muse 通道，$un 那格自填免费模型顶替。
        数据存本机，与空间版不实时互通。
      </p>

      <div
        className={`mt-3 grid grid-cols-1 gap-3 ${expanded ? "max-h-[720px] overflow-y-auto pr-1" : ""}`}
        aria-label="六人 API 配置，展开时区域内滑动查看其余"
      >
        {visible.map((key) => {
          const preset = API_PRESETS[key];
          const cfg = configs[key];
          const configured = Boolean(cfg.baseUrl && cfg.model && cfg.apiKey);
          return (
            <article
              key={key}
              className="liquid-glass-dark relative overflow-hidden rounded-[11px]"
              aria-label={`${preset.label} API 配置`}
            >
              <span
                aria-hidden="true"
                className="relative block h-[3px]"
                style={{ background: MEMBER_COLORS[key] }}
              />
              <div className="relative p-[17px]">
                <div className="flex items-center gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold leading-5">
                      {preset.label}
                    </span>
                    <span className="block text-xs leading-4 text-[var(--dim)]">
                      {preset.hint}
                    </span>
                  </span>
                  <span
                    className={`shrink-0 rounded-full px-2 py-px text-[11px] font-semibold leading-4 ${
                      configured ? "bg-emerald-400/20 text-emerald-200" : "liquid-glass-dark text-amber-100/90"
                    }`}
                  >
                    {configured ? "已配置" : "未配置"}
                  </span>
                </div>

                <label className="mt-3 block">
                  <span className="mb-1 block text-[11px] leading-4 text-[var(--dim)]">接口地址</span>
                  <input
                    className={inputCls}
                    value={cfg.baseUrl}
                    onChange={(e) => update(key, "baseUrl", e.target.value)}
                    placeholder="https://…/v1"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    aria-label={`${preset.label} 接口地址`}
                  />
                </label>
                <label className="mt-3 block">
                  <span className="mb-1 block text-[11px] leading-4 text-[var(--dim)]">模型</span>
                  <input
                    className={inputCls}
                    value={cfg.model}
                    onChange={(e) => update(key, "model", e.target.value)}
                    placeholder="模型名"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    aria-label={`${preset.label} 模型`}
                  />
                </label>
                <label className="mt-3 block">
                  <span className="mb-1 block text-[11px] leading-4 text-[var(--dim)]">API Key（只存本机）</span>
                  <input
                    className={inputCls}
                    type="password"
                    value={cfg.apiKey}
                    onChange={(e) => update(key, "apiKey", e.target.value)}
                    placeholder="免费 API Key"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    aria-label={`${preset.label} API Key`}
                  />
                </label>

                <div className="mt-3 flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => void test(key)}
                    className="liquid-glass-dark rounded-full px-4 py-2 text-sm font-semibold leading-5"
                    aria-label={`测试 ${preset.label} 接口`}
                  >
                    测试连接
                  </button>
                  {testState[key] && (
                    <span className="min-w-0 flex-1 truncate text-xs leading-4 text-[var(--dim)]">
                      {testState[key]}
                    </span>
                  )}
                </div>
              </div>
            </article>
          );
        })}
      </div>

      <div className="mt-3 flex items-center gap-3">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="liquid-glass-dark rounded-full px-4 py-2 text-sm font-semibold leading-5"
          aria-expanded={expanded}
        >
          {expanded ? "收起" : "展开其余五人"}
        </button>
        <button
          type="button"
          onClick={save}
          className="rounded-full bg-[rgb(28,52,148)] px-4 py-2 text-sm font-semibold leading-5 text-white"
        >
          保存到本机
        </button>
        {savedNote && (
          <span className="text-xs leading-4 text-emerald-200">{savedNote}</span>
        )}
      </div>
    </section>
  );
}
