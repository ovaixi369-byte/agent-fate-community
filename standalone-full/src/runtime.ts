// Standalone runtime: wires the verbatim-copied server actions
// (../server/actions.ts) to the local data layer, and replaces the
// platform's agent spawn (ctx.agent.spawnTask) with an in-app executor
// that really calls the member APIs the user configured in the
// 「API 配置」tab. Keys live only in this device's localStorage.
import { Actions } from "../server/actions";
import { createDb, ensureLoaded, readTable } from "./shims/local-db";
import type { Ctx } from "./shims/space-sdk";

export const MEMBER_KEYS = [
  "sun", "ms-deepseek", "groq-qwen", "groq-oss", "gemma", "glm",
] as const;
export type MemberKey = (typeof MEMBER_KEYS)[number];

export interface ApiConfig {
  baseUrl: string;
  model: string;
  apiKey: string;
}

// Free-channel presets (no keys shipped; user fills their own free key).
export const API_PRESETS: Record<MemberKey, { label: string; hint: string; config: ApiConfig }> = {
  sun: {
    label: "$un · 项目经理",
    hint: "独立版没有 Muse 通道，$un 那格自填一个免费模型顶替",
    config: { baseUrl: "", model: "", apiKey: "" },
  },
  "ms-deepseek": {
    label: "DeepSeek · 算法工程师",
    hint: "魔搭 ModelScope 免费魔粒",
    config: { baseUrl: "https://api-inference.modelscope.cn/v1", model: "deepseek-ai/DeepSeek-V3.1", apiKey: "" },
  },
  "groq-qwen": {
    label: "Qwen · 开发/技术文档",
    hint: "Groq 免费层",
    config: { baseUrl: "https://api.groq.com/openai/v1", model: "qwen/qwen3-32b", apiKey: "" },
  },
  "groq-oss": {
    label: "GPT · 测试/语音识别",
    hint: "Groq 免费层 GPT-OSS",
    config: { baseUrl: "https://api.groq.com/openai/v1", model: "openai/gpt-oss-120b", apiKey: "" },
  },
  gemma: {
    label: "Gemma · 数据分析师",
    hint: "Cloudflare Workers AI 免费层（地址里填你的 Account ID）",
    config: { baseUrl: "https://api.cloudflare.com/client/v4/accounts/<AccountID>/ai/v1", model: "@cf/google/gemma-3-12b-it", apiKey: "" },
  },
  glm: {
    label: "GLM · 视觉设计师",
    hint: "智谱 GLM-4.6V-Flash 免费视觉模型",
    config: { baseUrl: "https://open.bigmodel.cn/api/paas/v4", model: "glm-4.6v-flash", apiKey: "" },
  },
};

const CONFIG_KEY = "agent-fate-api-config-v1";

export function loadApiConfigs(): Record<MemberKey, ApiConfig> {
  const out = {} as Record<MemberKey, ApiConfig>;
  let saved: Partial<Record<MemberKey, ApiConfig>> = {};
  try { saved = JSON.parse(localStorage.getItem(CONFIG_KEY) ?? "{}"); } catch { saved = {}; }
  for (const k of MEMBER_KEYS) {
    out[k] = { ...API_PRESETS[k].config, ...(saved[k] ?? {}) };
  }
  return out;
}

export function saveApiConfigs(configs: Record<MemberKey, ApiConfig>) {
  localStorage.setItem(CONFIG_KEY, JSON.stringify(configs));
}

// ---- action invocation -------------------------------------------------

let invalidate: () => void = () => undefined;
export function setInvalidate(fn: () => void) { invalidate = fn; }

// User actions act as the owner; executor callbacks act as the bridge
// agent (same viewer shapes the platform used, so actor labels and
// authorization in actions.ts behave identically).
function makeCtx(kind: "owner" | "agent"): Ctx {
  return {
    db: () => createDb(),
    viewer: kind === "owner"
      ? { isOwner: true, source: "local" }
      : { isOwner: false, source: "local", delegate: "agent" },
    invalidateQueries: () => invalidate(),
    agent: { spawnTask },
  };
}

let officeCache: { key: string; value: unknown } | null = null;

export async function callAction(
  name: string,
  args: unknown,
  kind: "owner" | "agent" = "owner",
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any> {
  await ensureLoaded();
  const def = (Actions as Record<string, {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    request: any; handler: (ctx: Ctx, a: any) => Promise<any>;
  }>)[name];
  if (!def) throw new Error(`未知动作 ${name}`);
  const parsed = def.request.parse(args ?? {});
  const result = await def.handler(makeCtx(kind), parsed);
  // Perf (standalone): the 3s office poll returns a fresh snapshot each
  // time; when nothing but serverTime changed, hand back the previous
  // object identity so React Query/React skip the full-page re-render
  // on the phone. Poll cadence and status mapping are unchanged; any
  // real change produces a new object and renders immediately.
  if (name === "getOffice" && result && typeof result === "object") {
    const { serverTime: _ignored, ...rest } = result as Record<string, unknown>;
    const key = JSON.stringify(rest);
    if (officeCache && officeCache.key === key) return officeCache.value;
    officeCache = { key, value: result };
  }
  return result;
}

// Typed proxy used by the copied App.tsx (same shape as the space RPC).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const api: any = new Proxy({}, {
  get: (_t, prop: string) => (args?: unknown) => callAction(prop, args ?? {}),
});

// ---- member API calling ------------------------------------------------

interface CallResult {
  text: string;
  tokenCount: number | null;
  model: string;
  startedAt: string;
  endedAt: string;
  durationMs: number;
}

class CallError extends Error {
  constructor(message: string, public errorCode: string) { super(message); }
}

async function callMember(
  memberKey: MemberKey,
  system: string,
  user: string,
  maxTokens = 2000,
): Promise<CallResult> {
  const cfg = loadApiConfigs()[memberKey];
  if (!cfg.baseUrl || !cfg.model || !cfg.apiKey) {
    throw new CallError(
      `${API_PRESETS[memberKey].label} 未配置 API（去「API 配置」页签填写免费接口地址/模型/Key）`,
      "missing_input",
    );
  }
  const base = cfg.baseUrl.replace(/\/+$/, "");
  const started = Date.now();
  const startedAt = new Date(started).toISOString();
  let res: Response;
  try {
    res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: cfg.model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        max_tokens: maxTokens,
      }),
      signal: AbortSignal.timeout(180_000),
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new CallError(`调用失败：${msg}`, /timeout|abort/i.test(msg) ? "timeout" : "api_error");
  }
  const ended = Date.now();
  const bodyText = await res.text();
  if (!res.ok) {
    const payment = res.status === 402
      || /payment|billing|insufficient.*(balance|credit|quota.*paid)|充值|绑卡|付费/i.test(bodyText);
    throw new CallError(
      `接口返回 HTTP ${res.status}：${bodyText.slice(0, 300)}`,
      payment ? "payment_required" : res.status === 429 ? "rate_limit" : "api_error",
    );
  }
  let data: {
    choices?: { message?: { content?: string } }[];
    usage?: { total_tokens?: number };
    model?: string;
  };
  try { data = JSON.parse(bodyText); } catch {
    throw new CallError("接口返回不是合法 JSON", "api_error");
  }
  const text = data.choices?.[0]?.message?.content?.trim() ?? "";
  if (!text) throw new CallError("接口返回为空", "api_error");
  return {
    text,
    tokenCount: typeof data.usage?.total_tokens === "number" ? data.usage.total_tokens : null,
    model: data.model ?? cfg.model,
    startedAt,
    endedAt: new Date(ended).toISOString(),
    durationMs: ended - started,
  };
}

const MEMBER_IDENTITY: Record<MemberKey, string> = {
  sun: "你是 $un，Agent命运共同体的项目经理（独立版中由用户配置的免费模型顶替 $un 席位）。负责统筹、拆解、验收与交付，直接给出结果。",
  "ms-deepseek": "你是 DeepSeek，Agent命运共同体的算法工程师。负责复杂推理、算法与技术方案，直接给出结果。",
  "groq-qwen": "你是 Qwen，Agent命运共同体的软件开发工程师/技术文档工程师。负责代码实现与中文文档，直接给出结果。",
  "groq-oss": "你是 GPT，Agent命运共同体的软件测试工程师。负责独立审查、找错与复核，直接给出结论与问题清单。",
  gemma: "你是 Gemma，Agent命运共同体的数据分析师。负责数据整理、统计分析与资料归纳，直接给出结果。",
  glm: "你是 GLM，Agent命运共同体的视觉设计师。负责 UI/视觉检查与创意设计；看板没有提供图片时如实说明缺图片，不要编造看图结果。",
};

// ---- spawnTask replacement (bridge executor + probe) -------------------

const running = new Set<string>();

async function recordCall(
  taskId: number, claimToken: string, memberKey: MemberKey,
  ok: boolean, r: CallResult | null, err: CallError | null,
  startedAt: string, durationMs: number,
) {
  try {
    await callAction("recordToolCall", {
      taskId, claimToken, memberKey,
      toolName: r ? r.model : loadApiConfigs()[memberKey].model || "未配置",
      status: ok ? "success" : "failed",
      ...(r?.tokenCount != null ? { tokenCount: r.tokenCount } : {}),
      resultSummary: ok ? (r?.text ?? "").slice(0, 200) : (err?.message ?? "").slice(0, 200),
      startedAt, endedAt: new Date().toISOString(), durationMs,
      executor: r?.model ?? "",
      permissionScope: "独立版 App 内直调用户配置的免费 API",
    }, "agent");
  } catch { /* ledger failure must not lose the task result */ }
}

async function executeBoardTask(taskId: number, claimToken: string) {
  const tasks = await readTable("tasks");
  const task = tasks.find((t) => t.id === taskId);
  if (!task) return;
  const assignee = String(task.assigneeKey ?? "");
  const title = String(task.title ?? "");
  const detail = String(task.detail ?? "");
  const handoff = String(task.handoffNote ?? "");
  const isReview = task.primaryReviewState === "running";
  const userPrompt = [
    `任务：${title}`,
    detail ? `备注：${detail}` : "",
    handoff ? `交接包：${handoff}` : "",
    isReview && task.result
      ? `这是主力复核：备用模型已完成，结果如下。满意就确认交付（可润色），不满意就自己修改后给出最终结果。\n备用结果：\n${String(task.result)}`
      : "",
    task.isKey ? "这是关键任务，设有验收门禁：结果逐项对验收清单交代。" : "",
    "只用长期免费 API；不要冒充其他成员；不知道就明说。",
  ].filter(Boolean).join("\n");

  const members: MemberKey[] = assignee === "all"
    ? [...MEMBER_KEYS]
    : MEMBER_KEYS.includes(assignee as MemberKey)
      ? [assignee as MemberKey]
      : [];

  if (!members.length) {
    await callAction("bridge_fail", {
      id: taskId, claimToken,
      error: "任务未指派成员，独立版无法执行", errorCode: "missing_input",
    }, "agent").catch(() => undefined);
    return;
  }

  const segments: string[] = [];
  let failures = 0;
  let lastError: CallError | null = null;
  for (const memberKey of members) {
    const startedAt = new Date().toISOString();
    const t0 = Date.now();
    try {
      await callAction("updateTaskProgress", {
        id: taskId, claimToken, memberKey,
        phase: "requesting", activity: "text",
        step: `正在调用${API_PRESETS[memberKey].label.split(" ·")[0]}，思考中`.slice(0, 120),
      }, "agent").catch(() => undefined);
      const r = await callMember(memberKey, MEMBER_IDENTITY[memberKey], userPrompt);
      await recordCall(taskId, claimToken, memberKey, true, r, null, startedAt, r.durationMs);
      segments.push(members.length > 1
        ? `【${API_PRESETS[memberKey].label}（${r.model}）】\n${r.text}`
        : `${r.text}\n\n（实际调用模型：${r.model}）`);
    } catch (e) {
      failures += 1;
      const err = e instanceof CallError ? e : new CallError(String(e), "api_error");
      lastError = err;
      await recordCall(taskId, claimToken, memberKey, false, null, err, startedAt, Date.now() - t0);
      if (members.length > 1) {
        segments.push(`【${API_PRESETS[memberKey].label}】调用失败：${err.message}`);
      }
      if (err.errorCode === "payment_required") break;
    }
  }

  if (failures === members.length && lastError) {
    await callAction("bridge_fail", {
      id: taskId, claimToken,
      error: lastError.message.slice(0, 500), errorCode: lastError.errorCode,
    }, "agent").catch(() => undefined);
    return;
  }
  await callAction("bridge_complete", {
    id: taskId, claimToken,
    result: segments.join("\n\n").slice(0, 20000),
    step: "已完成",
  }, "agent").catch(() => undefined);
}

async function executeProbe(memberKey: MemberKey, probeToken: string) {
  try {
    const r = await callMember(memberKey, MEMBER_IDENTITY[memberKey], "回复 OK", 8);
    await callAction("reportProbeResult", {
      memberKey, probeToken, ok: true, model: r.model,
    }, "agent");
  } catch (e) {
    const err = e instanceof CallError ? e : new CallError(String(e), "api_error");
    await callAction("reportProbeResult", {
      memberKey, probeToken, ok: false,
      errorCode: err.errorCode, errorMessage: err.message.slice(0, 500),
    }, "agent").catch(() => undefined);
  }
}

async function spawnTask(
  prompt: string,
  opts: { expectsAction: string; dedupeKey: string },
): Promise<{ ok: boolean; error?: string }> {
  if (running.has(opts.dedupeKey)) return { ok: true };
  running.add(opts.dedupeKey);
  const done = () => running.delete(opts.dedupeKey);
  if (opts.expectsAction === "reportProbeResult") {
    const mk = /memberKey:"([a-z-]+)"/.exec(prompt)?.[1] as MemberKey | undefined;
    const token = /probeToken:"([^"]+)"/.exec(prompt)?.[1] ?? "";
    if (!mk) { done(); return { ok: false, error: "探活提示词缺少 memberKey" }; }
    void executeProbe(mk, token).finally(done);
    return { ok: true };
  }
  const idMatch = /args=\{id:(\d+), claimToken:"([^"]*)"/.exec(prompt);
  if (!idMatch) { done(); return { ok: false, error: "派活提示词缺少任务 id/令牌" }; }
  void executeBoardTask(Number(idMatch[1]), idMatch[2]).finally(done);
  return { ok: true };
}

/** Periodic bridge tick: claim queued work, probe blocked members (30s
 *  discipline enforced inside actions.ts), sweep expirations. */
export function startBridgeLoop() {
  const tick = () => { void callAction("bridge_tick", {}, "agent").catch(() => undefined); };
  window.setTimeout(tick, 1500);
  window.setInterval(tick, 15_000);
}

/** Minimal real test call for the API 配置 tab (saves nothing, records nothing). */
export async function testMemberApi(memberKey: MemberKey): Promise<string> {
  try {
    const r = await callMember(memberKey, MEMBER_IDENTITY[memberKey], "回复 OK", 8);
    return `通 · ${r.model} · ${r.durationMs}ms${r.tokenCount != null ? ` · ${r.tokenCount} tokens` : ""}`;
  } catch (e) {
    return e instanceof Error ? e.message.slice(0, 120) : String(e);
  }
}
