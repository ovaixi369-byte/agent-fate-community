import { defineAction, z, type ActionsModule, type Ctx } from "../src/shims/space-sdk";
import { and, asc, count, desc, eq, inArray, ne } from "../src/shims/drizzle";
import * as schema from "./schema";

// Six-person core organization (2026-12-26 upgrade). Resident employees are
// EXACTLY these six, $un included; original member IDs are reused so task
// references and status rows keep working. One seat per manufacturer, but a
// manufacturer may staff its seat with two models of different strengths
// (2026-12-27: Alibaba Qwen 3.8 27B code + Qwen4-35B-A3B Chinese long text;
// OpenAI GPT-OSS 120B review + Whisper transcription) — dispatch picks the
// model by capability, and both may run back-to-back on one task. Duplicate
// capabilities across manufacturers keep only the strongest seat (Chinese
// long text is Qwen's alone; GLM keeps vision only). The other connected
// free models live in BACKUPS below: configs preserved, callable by $un on
// demand, but they hold no workstation and are never resident employees.
// No paid models,
// no Codex / TRAE / phone-app members / SambaNova (stopped: payment required).
// Scene seating: deliberately casual and irregular (no two-row/three-column
// grid). Only rule is COLOR order （红绿蓝橙黄紫）: body centers read strictly
// left → right red Gemma, green GPT-OSS, blue $un, orange GLM-4.6V-Flash,
// yellow DeepSeek, purple Qwen — by theme color, not the original AI order —
// with uneven spacing, depths, scales, head heights and postures in all
// three scenes. The chalet follows the user's reference screenshots:
// warm-wood European chalet background/furniture and exactly the layout
// screenshot's six position slots, filled in color order — Gemma at the
// far-left large desk, GPT-OSS at the back-left workstation, $un at the
// foreground long table, GLM (orange scholar: black mortarboard cap, round
// glasses, book/tablet) at the middle back-row workstation, DeepSeek standing by the right window behind the sofa, Qwen reclining
// on the far-right chaise by the stone fireplace, flames clear of figures
// and labels. Poses natural/free; slots and furniture match the reference.
// 城市雨夜 is dim, lit almost only by desk lamps and computer
// screens; the third scene is 深海之境. Scene order: 雪山庄园, 城市雨夜, 深海之境. x/y anchor each label above her head
// (chalet values; client holds per-scene anchors), staggered for phones.
const MEMBERS = [
  { key: "sun", name: "$un", role: "项目经理", zone: "", color: "#3b82f6", initial: "$", x: 45, y: 68.5, defaultStatus: "idle", defaultBubble: "", note: "只管接任务、拆解、派活、验收与交付" },
  { key: "ms-deepseek", name: "DeepSeek-V4.1-Flash", role: "算法工程师", zone: "", color: "#eab308", initial: "D", x: 67.5, y: 28, defaultStatus: "idle", defaultBubble: "难题尽管来", note: "只管复杂推理与技术方案，不写落地业务代码" },
  { key: "groq-qwen", name: "Qwen 3.8 27B + Qwen4-35B-A3B", role: "软件开发工程师 / 技术文档工程师", zone: "", color: "#a855f7", initial: "Q", x: 91, y: 53, defaultStatus: "idle", defaultBubble: "随时开写", note: "管按方案写代码与功能实现，也管中文长文档理解与技术文档" },
  { key: "groq-oss", name: "GPT-OSS 120B + Whisper", role: "软件测试工程师 / 语音识别工程师", zone: "", color: "#22c55e", initial: "O", x: 33.5, y: 33, defaultStatus: "idle", defaultBubble: "清单与耳机都备好了", note: "管独立审查、找错与复核，也管语音转写，不写生产代码" },
  { key: "gemma", name: "Gemma 4 26B", role: "数据分析师", zone: "", color: "#ef4444", initial: "G", x: 11.5, y: 49, defaultStatus: "idle", defaultBubble: "等一堆数字", note: "只管数据整理、统计分析与资料归纳，任务拆小逐项处理" },
  { key: "glm", name: "GLM-4.6V-Flash", role: "视觉设计师", zone: "", color: "#f97316", initial: "智", x: 55, y: 40, defaultStatus: "standby", defaultBubble: "眼睛睁着呢", note: "只管看图、UI/视觉检查与创意设计" },
] as const;

// Backup call resources: original IDs/configs preserved, NOT employees.
// $un evaluates and calls them only when a core member is unavailable or the
// task type calls for it (e.g. long-context work, channel failover).
// Qwen4-35B-A3B and Whisper are no longer backups: they joined their
// manufacturers' resident seats (Qwen / GPT-OSS) as second models.
// GLM-4.7-Flash long-text was dropped the same way — Chinese long text
// belongs to Qwen4-35B-A3B alone, GLM keeps vision only.
const BACKUPS = [
  { key: "ms-glm", name: "魔搭 GLM", role: "强模型替补（暂停）", channel: "魔搭 ModelScope · GLM-5.2", color: "#9aa7b8", initial: "M", state: "暂停使用", usage: "当前暂停调用，等待服务恢复后再验证。", note: "当前无可用服务商，状态如实标注；恢复后只用免费魔粒。" },
  { key: "cloudflare", name: "Cloudflare Workers AI", role: "备用模型基础设施", channel: "Cloudflare Workers AI · Workers Free", color: "#ffb35c", initial: "C", state: "备用", usage: "轻量聊天、视觉、向量检索与语音转写的全天候备份。", note: "只用 Workers Free 免费额度；不绑卡、不买额度、不升级付费版。" },
  { key: "openrouter", name: "OpenRouter 免费模型组", role: "长上下文及特殊任务备用资源", channel: "OpenRouter · 零价 :free 模型", color: "#ffd166", initial: "R", state: "备用", usage: "长文档、长上下文分析与特殊任务的后备通道。", note: "只调用 openrouter/free 或明确零价的 :free 模型；转为付费立即停用。" },
] as const;

type MemberKey = (typeof MEMBERS)[number]["key"];
const memberKeys = MEMBERS.map((m) => m.key) as [MemberKey, ...MemberKey[]];
// Task assignees: one of the six, "all" = 协同处理 (all six staff
// handling it together, split by post), or "auto" = 智能派活 (the bridge
// picks the most idle of the six — lowest load, freest status, ties
// rotate to the least recently assigned; manual 待命/受阻 never
// picked — at claim time and writes the concrete assignee back).
// Neither is a seventh employee.
const assigneeKeys = [...memberKeys, "all", "auto"] as const;

// Employee dossier: position, channel, motto, duties, strengths, call
// rules. motto is the static personal quote in the long-press detail,
// written per post and deliberately decoupled from the live status
// bubble: $un's bubble is empty by rule and task bubbles repeat across
// members, so the quote must never reuse bubble text.
// Static confirmed facts only — no live quota or API status is claimed.
const DETAILS: Record<MemberKey, {
  title: string; channel: string; motto: string; duties: string; strengths: string[]; rules: string;
}> = {
  sun: {
    title: "项目经理",
    channel: "Muse · $un 本体",
    motto: "活儿从我这儿派出去，成果从我这儿交回来。",
    duties: "负责：接任务、拆解需求、按岗位边界派活、传递必要上下文、验收结果并交付。",
    strengths: ["接任务", "拆解派活", "验收", "交付"],
    rules: "所有任务先由 $un 判断类型并只派给对应岗位；跨岗位任务拆开分别派发，不让多人重复做同一件事。$un 自己开始任何明面工作之前，必须先在看板挂牌（dispatchTask 指派给自己，状态先切思考中/工作中），确认挂牌后才开始工作，不许先工作后补卡。只调用已接入的长期免费 API，任一渠道出现付费、绑卡、充值或升级要求立即停用。",
  },
  "ms-deepseek": {
    title: "算法工程师",
    channel: "ModelScope 魔搭 · DeepSeek-V4.1-Flash",
    motto: "先把问题想透，方案才配落地。",
    duties: "负责：复杂推理、算法与技术方案设计、难题攻坚。",
    strengths: ["复杂推理", "算法设计", "技术方案", "难题攻坚"],
    rules: "只在需要推理、算法或方案设计时调用，方案交 Qwen 实现、交 GPT-OSS 审查。只用免费魔粒；不使用付费百炼/DashScope、不充值、不购买魔粒。",
  },
  "groq-qwen": {
    title: "软件开发工程师 / 技术文档工程师",
    channel: "Groq API · Qwen 3.8 27B + ModelScope · Qwen4-35B-A3B",
    motto: "代码写得利落，长文读得透彻。",
    duties: "负责：按既定方案写代码、改代码、完成具体功能实现（Qwen 3.8 27B）；中文长文档理解、需求与规格文档梳理、技术文档撰写与整理（Qwen4-35B-A3B）。",
    strengths: ["代码编写", "中文长文理解", "功能实现", "代码修改", "技术文档"],
    rules: "按能力选模型：写改代码与功能实现调用 Qwen 3.8 27B（Groq 免费通道），中文长文理解与技术文档调用 Qwen4-35B-A3B（魔搭免费魔粒）；同一任务两者都需要时先后调用、先长文后实现；两个模型同时被调用时，席位状态优先呈现第一个模型 Qwen 3.8 27B 的状态。方案问题退回 DeepSeek，审查与语音转写交 GPT-OSS，视觉问题交 GLM，数据统计交 Gemma。任一通道出现付费、绑卡或充值要求立即停用该通道。",
  },
  "groq-oss": {
    title: "软件测试工程师 / 语音识别工程师",
    channel: "Groq API · GPT-OSS 120B + Whisper",
    motto: "专挑错处，也听清每一句录音。",
    duties: "负责：独立审查、找错、风险识别，并复核修改后的结果（GPT-OSS 120B）；录音与音频的语音转写（Whisper），需要时先转写再审查转写稿。",
    strengths: ["独立审查", "语音转写", "找错", "风险识别", "复核结果"],
    rules: "按能力选模型：审查、找错与复核调用 GPT-OSS 120B，语音转写调用 Whisper；同一任务两者都需要时先转写、后审查；两个模型同时被调用时，席位状态优先呈现第一个模型 GPT-OSS 120B 的状态。必须保持独立审查立场，只指出问题与风险，修改仍交原岗位完成后再复核。只用 Groq 免费通道，出现付费要求立即停用。",
  },
  gemma: {
    title: "数据分析师",
    channel: "Cloudflare Workers AI · Gemma 4 26B",
    motto: "数据再乱，也能算出条理。",
    duties: "负责：数据整理、统计分析、资料归纳与多模态信息辅助处理，任务拆小逐项完成。",
    strengths: ["数据整理", "统计分析", "资料归纳", "多模态辅助"],
    rules: "只接数据与资料分析类任务，$un 把任务拆小后逐项派发；视觉交 GLM，方案交 DeepSeek，实现交 Qwen，审查找 GPT-OSS。经 Cloudflare Workers AI 免费额度调用；只用免费通道，出现付费、绑卡或充值要求立即停用。",
  },
  glm: {
    title: "视觉设计师",
    channel: "智谱 API · GLM-4.6V-Flash",
    motto: "画面里藏的问题，一眼看穿。",
    duties: "负责：看图理解、UI 检查、视觉检查与创意设计。",
    strengths: ["看图理解", "UI 检查", "视觉检查", "创意设计"],
    rules: "只接图片与视觉任务；数据与资料分析交 Gemma，方案交 DeepSeek，实现交 Qwen，审查找 GPT-OSS。经智谱官方免费通道调用（视觉已实测）；只用免费通道，出现付费、绑卡或充值要求立即停用。",
  },
};
const statusEnum = z.enum(["working", "thinking", "idle", "done", "standby", "recovering"]);
const taskStatusEnum = z.enum(["todo", "doing", "done"]);
const priorityEnum = z.enum(["normal", "urgent"]);
type Priority = z.infer<typeof priorityEnum>;
const PRIORITY_WEIGHT: Record<Priority, number> = { urgent: 1, normal: 0 };
const PRIORITY_LABELS: Record<Priority, string> = {
  urgent: "紧急", normal: "普通",
};
const executionEnum = z.enum(["pending", "running", "done", "failed", "blocked", "paused", "review", "gate"]);
// Acceptance gate （验收门禁， 地基一 2026-12-28): key tasks (isKey,
// urgent by default) close only when the acceptance checklist is
// fully checked AND independent review （复核人 GPT 席或主人）
// approved. Every completion path calls assertGatePassed — there
// is no side door. Normal tasks are never gated.
const gateReviewStatusEnum = z.enum(["unreviewed", "approved", "rejected"]);
type GateReviewStatus = z.infer<typeof gateReviewStatusEnum>;
const acceptanceItemIn = z.object({
  label: z.string().trim().min(1, "验收条目不能为空").max(160),
  checked: z.boolean().optional(),
});
const acceptanceItemOut = z.object({
  id: z.string(), label: z.string(), checked: z.boolean(),
  checkedBy: z.string(), checkedAt: z.string().nullable(),
});
type GateItem = {
  id: string; label: string; checked: boolean;
  checkedBy: string; checkedAt: string | null;
};
function parseChecklist(raw: string): GateItem[] {
  try {
    const parsed: unknown = JSON.parse(raw || "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item, i) => {
      if (!item || typeof item !== "object") return [];
      const o = item as Record<string, unknown>;
      const label = typeof o.label === "string" ? o.label.trim() : "";
      if (!label) return [];
      return [{
        id: typeof o.id === "string" && o.id ? o.id : `item-${i + 1}`,
        label: label.slice(0, 160),
        checked: o.checked === true,
        checkedBy: typeof o.checkedBy === "string" ? o.checkedBy : "",
        checkedAt: typeof o.checkedAt === "string" ? o.checkedAt : null,
      }];
    });
  } catch {
    return [];
  }
}
// Build stored checklist items from caller input, preserving the
// checked state of same-label items already on the card (editing a
// checklist never silently unchecks or pre-checks acceptance).
function buildChecklist(
  input: { label: string; checked?: boolean }[],
  existing: GateItem[] = [],
): GateItem[] {
  const pool = [...existing];
  return input.slice(0, 30).map((item, i) => {
    const idx = pool.findIndex((e) => e.label === item.label.trim());
    const prev = idx >= 0 ? pool.splice(idx, 1)[0] : undefined;
    const checked = item.checked ?? prev?.checked ?? false;
    return {
      id: prev?.id ?? `item-${Date.now().toString(36)}-${i + 1}`,
      label: item.label.trim().slice(0, 160),
      checked,
      checkedBy: checked ? (prev?.checkedBy ?? "") : "",
      checkedAt: checked ? (prev?.checkedAt ?? null) : null,
    };
  });
}
type GateFields = {
  isKey: boolean; acceptanceChecklist: string;
  gateReviewStatus: GateReviewStatus; gateRejectCount: number;
};
// What still blocks closing; [] = gate passed (or not a key task).
function gateMissing(task: GateFields): string[] {
  if (!task.isKey) return [];
  const items = parseChecklist(task.acceptanceChecklist);
  const missing: string[] = [];
  if (items.length === 0) {
    missing.push("验收清单为空（关键任务必须先设验收清单并逐项勾选）");
  } else {
    const unchecked = items.filter((i) => !i.checked);
    if (unchecked.length > 0) {
      missing.push(`验收清单未勾选 ${unchecked.length}/${items.length} 项：${unchecked.map((i) => i.label).join("、")}`);
    }
  }
  if (task.gateReviewStatus !== "approved") {
    missing.push(task.gateReviewStatus === "rejected"
      ? `复核已退回 ${task.gateRejectCount} 次，待重新复核通过（复核人：GPT 席或主人）`
      : "尚未复核通过（需 GPT 席独立复核或主人复核，不过不关卡）");
  }
  return missing;
}
function assertGatePassed(task: GateFields & { title: string }): void {
  const missing = gateMissing(task);
  if (missing.length > 0) {
    throw new Error(`验收门禁未通过，关键任务「${task.title}」不能关卡。缺：${missing.join("；")}`);
  }
}
const GATE_REVIEWER_LABELS: Record<string, string> = {
  "groq-oss": "GPT 席（GPT-OSS 120B）", owner: "主人",
};
const actorEnum = z.enum(["user", "sun", "board", "system", "unknown"]);
const assigneeEnum = z.enum(assigneeKeys);
type MemberStatus = z.infer<typeof statusEnum>;
type Actor = z.infer<typeof actorEnum>;
// 待命/受阻 are the hard dispatch block: no NEW call may be issued to that
// member. A call already in flight cannot be stopped instantly by this
// space; $un pauses or reassigns at the next checkpoint.
const BLOCKED_STATUSES: MemberStatus[] = ["standby", "recovering"];
const STATUS_LABELS: Record<MemberStatus, string> = {
  idle: "空闲", working: "工作中", thinking: "思考中",
  done: "已完成", standby: "待命", recovering: "受阻",
};
// Live status mapping (user directive 2026-12-27, redefined later
// that night): status mirrors REAL execution events only, split by
// activity kind. 思考中 = the WHOLE pure-text exchange: the dispatch
// instant, the member receiving the task, thinking, and outputting
// the result (phase=claimed/requesting, or a chat dispatchTask at
// dispatch time). Multi-round text relay stays 思考中 throughout —
// a returned stage text result NEVER flips to 工作中. 工作中 = the
// member is truly calling a skill to do the work （画图/写代码/转写/
// 跑工具执行）, switched by skill start/end events (phase=stage while
// the skill runs; skill end returns to 思考中 for text output, or
// 已完成 on delivery; waiting at the human review gate also presents
// 工作中待审核）. Queued (assigned, not yet received by the member)
// is neither: 空闲 with a bubble naming the queued task
// （已接单，等待调用）. 已完成 = final result delivered; it displays
// for exactly 45 seconds (persisted completionExpiresAt, swept back
// to 空闲 by office()/bridge_tick, version-guarded and idempotent)
// and is NOT a dispatch lock: a new task cancels the countdown and
// flips the member at once. 待命 = manual pause only, never expires.
// 受阻 = a real fault (API failure/timeout/payment wall/…) recorded
// with type+reason+time+task; a manual 受阻 locks dispatch, an auto
// fault 受阻 may be retried by a new dispatch, which clears it when
// the new request is issued. Parallel tasks aggregate per member by strict priority:
// 受阻 (fault) > 待命 (manual pause) > 思考中 > 工作中 > 已完成
// (45s) > 空闲 — a fault is never masked by another task thinking/
// working; it clears only when a newer request/stage event proves
// recovery (or a manual resume/stop after the fault). A dual-model
// seat with both models active presents the FIRST model.
// Dual-model seats (same manufacturer, two models): when BOTH models
// are called at once, the seat's presented status/bubble follows the
// FIRST model (user rule 2026-12-27: Qwen prioritizes 3.8 27B over
// Qwen4-35B-A3B, GPT prioritizes GPT-OSS 120B over Whisper). The
// model a card is calling is named in its step (dispatch rule), so
// rank by step/title text; an unnamed card ranks as the first model.
const SEAT_MODEL_PATTERNS: Record<string, { first: RegExp; second: RegExp }> = {
  "groq-qwen": { first: /27B/, second: /35B|Qwen4/i },
  "groq-oss": { first: /GPT-OSS/i, second: /Whisper/i },
};
function taskModelRank(memberKey: string, t: { step: string; title: string }): number {
  const pats = SEAT_MODEL_PATTERNS[memberKey];
  if (!pats) return 0;
  const text = `${t.step} ${t.title}`;
  if (pats.first.test(text)) return 0;
  if (pats.second.test(text)) return 1;
  return 0;
}
// Bridge stuck-claim recovery: a claimed (running) board card whose
// execution agent never writes back (died, was closed, lost the callback)
// must not sit in 进行中 forever. If neither a progress update nor a
// writeback lands for this long, the 30-second tick reclaims the card:
// still in 进行中 → re-issued and re-claimed with a fresh token (the old
// agent's late writeback is then rejected); shelved back to 待办 by the
// user → paused, never re-dispatched behind their back. After
// MAX_CLAIM_ATTEMPTS claims with no writeback the card is marked failed
// with the reason on it, instead of retrying forever.
const STALE_RUNNING_MS = 8 * 60_000;
const MAX_CLAIM_ATTEMPTS = 3;
// 已完成 display window: 45 seconds from final delivery, then 空闲.
const DONE_DISPLAY_MS = 45_000;
// Blocked-model probe rule (user rule 2026-12-27, team-reviewed):
// an AUTO fault 受阻 is probed with ONE minimal real request per
// model every 30 seconds (short heartbeat, no context — the smallest
// free-quota call possible; zero consumption cannot be promised,
// and any payment demand stops that channel immediately and stops
// probing it). Recovery switches the member back to the status her
// real task state dictates （有待办续跑→收到任务思考中；无任务→空闲；
// 任务已被备用完成→空闲不重跑）. While blocked, her board work is
// reassigned: same-seat backup model first, then same-capability
// idle, then general idle — never another blocked/overloaded
// member, never duplicating a finished/reassigned card (atomic
// reassignment + claim token + fallback cap). A MANUAL 受阻/待命 is
// the user's hard lock: never probed, never auto-recovered, never
// bypassed by reassignment. $un has no external model: no probe.
const PROBE_INTERVAL_MS = 30_000;
const MAX_FALLBACKS = 2;
const SPACE_SLUG = "agentming-yun-gong-tong-ti";

const memberOut = z.object({
  key: z.string(), name: z.string(), role: z.string(), zone: z.string(),
  color: z.string(), initial: z.string(), x: z.number(), y: z.number(),
  status: statusEnum, bubble: z.string(), note: z.string(),
  manualStatus: statusEnum, manualBubble: z.string(), idleBubble: z.string(),
  hasActiveTask: z.boolean(), manualOverride: z.boolean(),
  // Live-mapping record: monotonic version, when the status began,
  // the task behind it, the 45s completion expiry, and fault detail.
  statusVersion: z.number(), statusChangedAt: z.string().nullable(),
  previousStatus: statusEnum.nullable(),
  currentTaskId: z.number().nullable(), currentTaskTitle: z.string(),
  taskStartedAt: z.string().nullable(), taskCompletedAt: z.string().nullable(),
  completionExpiresAt: z.string().nullable(),
  errorCode: z.string(), errorMessage: z.string(), errorAt: z.string().nullable(),
  // Auto-fault probe schedule (manual locks / $un: all null/false).
  autoBlocked: z.boolean(),
  blockedSince: z.string().nullable(), nextProbeAt: z.string().nullable(),
  lastProbeAt: z.string().nullable(), probeAttempts: z.number(),
  probeInFlight: z.boolean(), fallbackExecutor: z.string(),
  // Current load: cards actually in progress for this member
  // (status=doing and executionState running/review, one per card;
  // 待办/已完成 never count; 协同处理 counts for everyone). Drives
  // 智能派活 and is shown in the assignee picker.
  load: z.number(),
  title: z.string(), channel: z.string(), motto: z.string(), duties: z.string(),
  strengths: z.array(z.string()), rules: z.string(),
});
// One real recorded tool/model call (Token浪费中心真数据）.
// tokenCount null = the channel never reported usage: rendered
// 未记录 and excluded from every total, never estimated.
const toolCallOut = z.object({
  id: z.number(), taskId: z.number().nullable(),
  memberKey: z.string(), memberName: z.string(), toolName: z.string(),
  startedAt: z.string(), endedAt: z.string().nullable(),
  status: z.enum(["success", "failed", "retry"]),
  durationMs: z.number().nullable(), tokenCount: z.number().nullable(),
  resultSummary: z.string(),
  // Ledger provenance: empty = 未记录 (historical rows).
  executor: z.string(), permissionScope: z.string(),
});
// Per-member Token浪费中心 aggregate, ONE window for everything
// （全部已记录历史， user rule 2026-12-28): call/success/failed/
// retry/duration/token from the tool_calls ledger;
// dispatched/completedTasks/failedTasks/blockedEvents/
// avgTaskDurationMs from the current board + status log PLUS the
// archive folded in before every 30-minute/manual clear, so the
// two sides always reconcile. Null = 未记录， not zero.
const tokenStatsOut = z.object({
  members: z.array(z.object({
    memberKey: z.string(), memberName: z.string(),
    calls: z.number(), success: z.number(), failed: z.number(), retry: z.number(),
    wasteRate: z.number().nullable(), avgDurationMs: z.number().nullable(),
    tokenTotal: z.number().nullable(),
    tokenRecordedCalls: z.number(), tokenUnrecordedCalls: z.number(),
    dispatched: z.number(), completedTasks: z.number(),
    failedTasks: z.number(), blockedEvents: z.number(),
    avgTaskDurationMs: z.number().nullable(),
  })),
  totalCalls: z.number(),
  sourceNote: z.string(),
});
// ===== 通道健康 / 成果资料库 (user rule 2026-12-28) =====
// All derived from real records
// only (tool_calls ledger, board, status/task logs); anything not
// recorded renders 未记录 — quota limits are never invented.
const healthLevelEnum = z.enum(["ok", "warn", "severe", "none"]);
const channelHealthOut = z.object({
  members: z.array(z.object({
    memberKey: z.string(), memberName: z.string(), channel: z.string(),
    calls: z.number(), success: z.number(), failed: z.number(), retry: z.number(),
    successRate: z.number().nullable(), failureRate: z.number().nullable(),
    retry429Count: z.number(), retry429Rate: z.number().nullable(),
    lastFailureAt: z.string().nullable(),
    level: healthLevelEnum, reasons: z.array(z.string()),
    // No quota-limit data exists for any free channel: always
    // 配额未记录， never a fabricated usage percentage.
    quotaNote: z.string(),
    fallbackSuggestion: z.string(),
    channels: z.array(z.object({
      toolName: z.string(), calls: z.number(), success: z.number(),
      failed: z.number(), retry: z.number(),
      successRate: z.number().nullable(),
      lastFailureAt: z.string().nullable(),
    })),
  })),
  alertCount: z.number(), severeCount: z.number(),
});
const assetTypeEnum = z.enum(["task_result", "report", "plan", "prompt", "doc", "other"]);
const assetOut = z.object({
  id: z.number(), title: z.string(), type: assetTypeEnum, typeLabel: z.string(),
  sourceTaskId: z.number().nullable(),
  authorMemberKey: z.string().nullable(), authorName: z.string(),
  summary: z.string(), tags: z.string(),
  referenceCount: z.number(),
  createdAt: z.string(), updatedAt: z.string(),
  // Present only on search/get/dispatch returns (body can be
  // long; the office snapshot carries summaries only).
  body: z.string().optional(),
  score: z.number().optional(),
});
// Memory sources narrowed (user rule 2026-12-28): only 纠正/偏好/
// 踩坑/教训 are written now — task completions no longer settle
// 流水账 memories. Legacy values stay readable for old rows
// (task_result rows were archived by migration, restorable via
// archiveMemberMemory; user_correction/self_note keep working).
const memorySourceEnum = z.enum(["correction", "preference", "pitfall", "lesson"]);
const memorySourceOutEnum = z.enum([
  "correction", "preference", "pitfall", "lesson",
  "user_correction", "task_result", "self_note",
]);
const memoryOut = z.object({
  id: z.number(), memberKey: z.string(), memberName: z.string(),
  content: z.string(), source: memorySourceOutEnum, sourceLabel: z.string(),
  importanceScore: z.number(),
  level: z.enum(["high", "normal", "archive_suggested"]),
  referenceCount: z.number(), taskId: z.number().nullable(),
  createdAt: z.string(), lastReferencedAt: z.string().nullable(),
  archived: z.boolean(),
});
const backupOut = z.object({
  key: z.string(), name: z.string(), role: z.string(), channel: z.string(),
  color: z.string(), initial: z.string(), state: z.string(),
  usage: z.string(), note: z.string(),
});
const taskOut = z.object({
  id: z.number(), title: z.string(), detail: z.string(),
  assigneeKey: z.string().nullable(), status: taskStatusEnum,
  step: z.string(), stepCurrent: z.number(), stepTotal: z.number(),
  source: z.enum(["manual", "dispatch"]), dispatchKey: z.string().nullable(),
  result: z.string(), claimedAt: z.string().nullable(), claimAttempts: z.number(),
  executionState: executionEnum,
  todoReason: z.string(), todoReasonAt: z.string().nullable(),
  doneReason: z.string(), doneReasonAt: z.string().nullable(),
  priority: priorityEnum, urgentAt: z.string().nullable(),
  dependsOnTaskId: z.number().nullable(), dependsOnTitle: z.string().nullable(),
  dependsOnDone: z.boolean(),
  // Multi-dependency: full list with per-dependency
  // state, parallel layer (0 = no prerequisites; same layer can
  // run in parallel) and the 回滚点/交接包 fields.
  dependsOnTaskIds: z.array(z.number()),
  dependencies: z.array(z.object({
    id: z.number(), title: z.string(), status: taskStatusEnum, done: z.boolean(),
  })),
  parallelLevel: z.number(), parallelHint: z.string(),
  rollbackNote: z.string(), handoffNote: z.string(),
  requiresReview: z.boolean(), reviewNote: z.string(), reviewAt: z.string().nullable(),
  isKey: z.boolean(),
  acceptanceChecklist: z.array(acceptanceItemOut),
  gateReviewStatus: gateReviewStatusEnum,
  gateReviewer: z.string(), gateReviewNote: z.string(),
  gateReviewAt: z.string().nullable(), gateRejectCount: z.number(),
  gateMissing: z.array(z.string()),
  phase: z.string(), phaseAt: z.string().nullable(),
  startedAt: z.string().nullable(), completedAt: z.string().nullable(),
  errorCode: z.string(), errorMessage: z.string(),
  originalAssigneeKey: z.string().nullable(), actualExecutor: z.string(),
  fallbackCount: z.number(),
  primaryReviewMemberKey: z.string().nullable(),
  primaryReviewState: z.enum(["", "pending", "running", "done"]),
  fallbackRecoveredAt: z.string().nullable(),
  primaryReviewResult: z.string(), primaryReviewAt: z.string().nullable(),
  createdAt: z.string(), updatedAt: z.string(),
  // Recorded tool calls for this card (newest 30, chronological);
  // toolCallCount is the full recorded count. Zero = 未记录 —
  // historical cards without records say so, never a fake number.
  toolCallCount: z.number(),
  toolCalls: z.array(toolCallOut),
});
const workLogOut = z.object({
  id: z.string(), kind: z.enum(["task", "status"]), actor: actorEnum,
  text: z.string(), createdAt: z.string(),
  // Double-click detail sheet fields: heading (task title / member),
  // event label, and the full untruncated detail lines.
  title: z.string(), event: z.string(), detail: z.string(),
});
const statusLogOut = z.object({
  id: z.number(), memberKey: z.string(), memberName: z.string(),
  actor: actorEnum, fromStatus: statusEnum.nullable(), toStatus: statusEnum,
  fromBubble: z.string(), toBubble: z.string(),
  source: z.enum(["manual", "bubble", "board", "dispatch", "legacy", "system"]),
  note: z.string(), createdAt: z.string(),
  taskId: z.number().nullable(), version: z.number(), eventId: z.string(),
});

let recoveringStale = false;
let sweepingDone = false;
let sweepingRetention = false;
// Periodic auto-clear (user rule 2026-12-28, replacing the 24-hour
// retention): every 30 minutes the whole work log and every
// completed （已完成） task are deleted in one sweep.
// 待办/进行中/待审核 cards are never touched. The last sweep time
// persists in settings so the cycle survives restarts.
const AUTO_CLEAR_INTERVAL_MS = 30 * 60_000;
const AUTO_CLEAR_SETTINGS_KEY = "auto_clear_last_at";
// Token浪费中心 all-history archive (user rule 2026-12-28): before
// the 30-minute sweep / manual clears delete done cards or status
// logs, their dispatched/completed/failed/blocked/duration counts
// fold into this settings JSON, so 派活/完成/失败受阻 share the
// tool-call ledger's 全部已记录历史口径 and never shrink on clear.
const STATS_ARCHIVE_SETTINGS_KEY = "token_stats_archive_v1";

type TaskRow = typeof schema.tasks.$inferSelect;
type MemberRow = typeof schema.memberStates.$inferSelect;

// ===== Multi-dependency orchestration （第三批 2026-12-28) =====
// dependsOnTaskIds (JSON) is authoritative; the legacy single
// dependsOnTaskId is unioned in on read (pre-migration rows) and
// kept synced to the first id on write. ALL dependencies must be
// 已完成 before the bridge claims the card; a deleted dependency
// releases its slot. Cycles are rejected on every write.
function parseDepIds(
  task: Pick<TaskRow, "dependsOnTaskId" | "dependsOnTaskIds">,
): number[] {
  let ids: number[] = [];
  try {
    const parsed: unknown = JSON.parse(task.dependsOnTaskIds || "[]");
    if (Array.isArray(parsed)) {
      ids = parsed.filter(
        (v): v is number => typeof v === "number" && Number.isInteger(v) && v > 0);
    }
  } catch { ids = []; }
  if (task.dependsOnTaskId != null && !ids.includes(task.dependsOnTaskId)) {
    ids = [task.dependsOnTaskId, ...ids];
  }
  return [...new Set(ids)].slice(0, 20);
}
function depWriteFields(ids: number[]) {
  const clean = [...new Set(ids)].slice(0, 20);
  return {
    dependsOnTaskIds: JSON.stringify(clean),
    dependsOnTaskId: clean[0] ?? null,
  };
}
// Validate a proposed dependency set for card selfId (null = new
// card, cannot cycle yet): every id exists, none is the card
// itself, and following dependencies from any of them never
// reaches back to selfId （环检测拦截）.
function assertDepsValid(
  all: TaskRow[], selfId: number | null, depIds: number[],
): void {
  const byId = new Map(all.map((t) => [t.id, t]));
  for (const depId of depIds) {
    if (selfId != null && depId === selfId) {
      throw new Error("任务不能依赖自己");
    }
    if (!byId.has(depId)) {
      throw new Error("依赖的任务不存在，可能已被删除");
    }
  }
  if (selfId == null) return;
  const visited = new Set<number>();
  const stack = [...depIds];
  while (stack.length) {
    const cur = stack.pop() as number;
    if (cur === selfId) {
      throw new Error("依赖关系成环：被依赖的任务（直接或间接）依赖了本任务，已拦截");
    }
    if (visited.has(cur)) continue;
    visited.add(cur);
    const row = byId.get(cur);
    if (row) stack.push(...parseDepIds(row));
  }
}
// Parallel layer per card: 0 = no prerequisites; otherwise
// 1 + deepest dependency layer. Cards on the same layer have no
// dependency between them and can run in parallel （并行层级提示）.
// Deleted dependencies don't count; a legacy cycle (impossible
// through current writes) is cut by the visiting guard.
function parallelLevels(all: TaskRow[]): Map<number, number> {
  const byId = new Map(all.map((t) => [t.id, t]));
  const memo = new Map<number, number>();
  const level = (id: number, visiting: Set<number>): number => {
    const hit = memo.get(id);
    if (hit != null) return hit;
    const row = byId.get(id);
    if (!row || visiting.has(id)) return 0;
    visiting.add(id);
    const deps = parseDepIds(row).filter((d) => byId.has(d));
    const value = deps.length
      ? 1 + Math.max(...deps.map((d) => level(d, visiting)))
      : 0;
    visiting.delete(id);
    memo.set(id, value);
    return value;
  };
  for (const t of all) level(t.id, new Set());
  return memo;
}
// Remove deleted card ids from every dependent's dependency list
// (a deleted dependency releases the gate, never sticks it).
// Returns how many cards were released.
async function releaseDependencies(
  ctx: Ctx, deletedIds: number[],
): Promise<number> {
  if (!deletedIds.length) return 0;
  const db = ctx.db<typeof schema>();
  const gone = new Set(deletedIds);
  const all = await db.select().from(schema.tasks);
  let released = 0;
  for (const t of all) {
    if (gone.has(t.id)) continue;
    const deps = parseDepIds(t);
    if (!deps.some((d) => gone.has(d))) continue;
    await db.update(schema.tasks)
      .set({ ...depWriteFields(deps.filter((d) => !gone.has(d))), updatedAt: new Date() })
      .where(eq(schema.tasks.id, t.id));
    released++;
  }
  return released;
}

// A manual 待命/受阻 is the user's dispatch lock: never auto-overwritten
// and blocks new calls. An auto fault 受阻 (source dispatch/system) is
// not a lock — a new dispatch retries and clears it.
function isManualLock(row: MemberRow | undefined): boolean {
  return Boolean(row && row.manualStatus && row.statusSource === "manual"
    && BLOCKED_STATUSES.includes(row.status));
}

// Same-seat backup model per resident (first fallback while the
// primary is auto-fault 受阻）: the dual-model seat's other model
// when it can do the work, otherwise the existing free backup
// resources (Cloudflare Workers AI / OpenRouter zero-price) on a
// DIFFERENT channel from the faulted one. $un has none.
type FallbackDef = { label: string; guide: string };
function sameSeatBackup(memberKey: string, faultText: string, taskText: string): FallbackDef | null {
  const fault = faultText || "";
  const task = taskText || "";
  switch (memberKey) {
    case "glm":
      return {
        label: "Cloudflare Llama Scout（GLM 视觉备用）",
        guide: "通过 Cloudflare Workers AI 连接器调用 Llama Scout 视觉模型（GLM-4.6V-Flash 受阻期间的视觉备用），只用 Workers Free 免费额度；任务需要图片但看板没有提供图片时如实 bridge_fail 说明缺图片，不要编造看图结果。",
      };
    case "ms-deepseek":
      return {
        label: "OpenRouter 免费 DeepSeek（DeepSeek 备用）",
        guide: "通过 OpenRouter 连接器调用当前零价的 :free DeepSeek 模型（或 openrouter/free 免费路由），只用明确零价模型；没有零价 DeepSeek 时改用 Cloudflare Workers AI 的 DeepSeek 蒸馏模型（Workers Free）。任一渠道要求付费/绑卡/充值立即停用并如实 bridge_fail。",
      };
    case "groq-qwen":
      return /35B|Qwen4/i.test(fault)
        ? {
            label: "Qwen 3.8 27B（同席另一模型）",
            guide: "通过 Groq 连接器调用 Qwen 3.8 27B（同席另一模型，Qwen4-35B-A3B 受阻期间顶替），只用 Groq 免费通道。",
          }
        : {
            label: "Qwen4-35B-A3B（同席另一模型）",
            guide: "通过魔搭 ModelScope 连接器调用 Qwen4-35B-A3B（同席另一模型，Qwen 3.8 27B 受阻期间顶替；写代码时同样由它完成并在结果里注明），只用免费魔粒。",
          };
    case "groq-oss":
      return /Whisper|转写|录音|音频/i.test(`${fault} ${task}`)
        ? {
            label: "Cloudflare Whisper（语音备用）",
            guide: "通过 Cloudflare Workers AI 连接器调用 Whisper 做语音转写（Groq Whisper 受阻期间的备用），只用 Workers Free 免费额度。",
          }
        : {
            label: "Cloudflare GPT-OSS 120B（审查备用）",
            guide: "通过 Cloudflare Workers AI 连接器调用 GPT-OSS 120B 做独立审查（Groq 通道受阻期间的同名备用），只用 Workers Free 免费额度；保持独立审查立场。",
          };
    case "gemma":
      return {
        label: "OpenRouter 免费模型组（Gemma 数据备用）",
        guide: "通过 OpenRouter 连接器调用当前零价的 :free 模型做数据整理/统计分析（Gemma 4 26B 受阻期间的备用；不用同为 Cloudflare 的通道，避免同一故障），只用明确零价模型，任务拆小逐项处理；要求付费立即停用并如实 bridge_fail。",
      };
    default:
      return null;
  }
}

// Idle-member fallback order by capability affinity (second tier,
// after the same-seat backup): same-capability idle first, then
// general idle. $un (project manager) is never a professional
// fallback and his own work is never auto-reassigned.
const FALLBACK_MEMBER_ORDER: Record<string, string[]> = {
  // keyed by blocked member key
  glm: ["gemma", "groq-qwen", "ms-deepseek", "groq-oss"],
  "ms-deepseek": ["groq-oss", "groq-qwen", "gemma", "glm"],
  "groq-qwen": ["ms-deepseek", "groq-oss", "gemma", "glm"],
  "groq-oss": ["ms-deepseek", "groq-qwen", "gemma", "glm"],
  gemma: ["groq-qwen", "ms-deepseek", "groq-oss", "glm"],
  sun: [],
};

// A card executing on the same seat's backup model: its phase events
// prove the BACKUP works, never that the faulted primary recovered,
// so they must not clear the probe schedule or the fault record.
function isSameSeatFallbackTask(memberKey: string, t: TaskRow): boolean {
  return t.originalAssigneeKey === memberKey
    && t.assigneeKey === memberKey && Boolean(t.actualExecutor);
}

// Minimal real probe per member channel: one short heartbeat
// request, no context, smallest output the channel allows. The
// faulted model of a dual seat is probed when the fault names it.
function probeGuide(memberKey: string, faultText: string): string | null {
  switch (memberKey) {
    case "glm":
      return "通过智谱连接器调用 GLM-4.6V-Flash 发一条最小探活请求（只让它回复 OK，输出压到最小；若该视觉模型不接受纯文本，用一张极小的测试图问它看到了什么）。429/过载/超时都算未恢复。";
    case "ms-deepseek":
      return "通过魔搭 ModelScope 连接器调用 DeepSeek 发一条最小探活请求（只让它回复 OK，输出压到最小，只用免费魔粒）。";
    case "groq-qwen":
      return /35B|Qwen4/i.test(faultText)
        ? "通过魔搭 ModelScope 连接器调用 Qwen4-35B-A3B 发一条最小探活请求（只让它回复 OK，输出压到最小，只用免费魔粒）。"
        : "通过 Groq 连接器调用 Qwen 3.8 27B 发一条最小探活请求（只让它回复 OK，输出压到最小，只用 Groq 免费通道）。";
    case "groq-oss":
      return /Whisper/i.test(faultText)
        ? "通过 Groq 连接器调用 Whisper 做一次最小探活（极短的测试音频转写）；无法构造测试音频时改探同通道 GPT-OSS 120B 一条最小文本请求，并在回报里注明实际探的模型。只用 Groq 免费通道。"
        : "通过 Groq 连接器调用 GPT-OSS 120B 发一条最小探活请求（只让它回复 OK，输出压到最小，只用 Groq 免费通道）。";
    case "gemma":
      return "通过 Cloudflare Workers AI 连接器调用 Gemma 4 26B 发一条最小探活请求（只让它回复 OK，输出压到最小，只用 Workers Free 免费额度）。";
    default:
      return null;
  }
}

// One active task's contribution to its member's live status.
// claimed/requesting -> 思考中 (task received; pure-text exchange:
// receiving, thinking and outputting are all 思考中, multi-round
// text relay included — a stage text result never flips it);
// stage -> 工作中 (a skill is truly executing: 画图/写代码/转写/
// 跑工具）; review -> 工作中待审核； queued -> 空闲 with a queue
// bubble (assigned but not yet received by the member).
function taskCandidate(
  memberKey: string, t: TaskRow, row: MemberRow | undefined,
): { status: MemberStatus; bubble: string; task: TaskRow; rank: number } {
  const rank = taskModelRank(memberKey, t);
  // 协同处理 runs the six sequentially: the per-member event row for
  // this card is that member's true phase, not the card's single phase.
  if (t.assigneeKey === "all" && row && row.currentTaskId === t.id
    && row.statusSource === "dispatch"
    && (row.status === "thinking" || row.status === "working")) {
    return { status: row.status, bubble: row.bubble || `协同处理：${t.title}`, task: t, rank };
  }
  if (t.executionState === "review" || t.phase === "review") {
    return { status: "working", bubble: `待审核：${t.title}`, task: t, rank };
  }
  if (t.executionState === "gate") {
    return { status: "working", bubble: `待验收：${t.title}`, task: t, rank };
  }
  if (t.phase === "requesting" || (t.executionState === "running" && !t.phase && t.source === "dispatch")) {
    return { status: "thinking", bubble: t.step || `等待回复：${t.title}`, task: t, rank };
  }
  if (t.phase === "stage") {
    return { status: "working", bubble: t.step || t.title, task: t, rank };
  }
  if (t.phase === "claimed" || t.executionState === "running") {
    // Received the task: the text exchange has begun, so 思考中 from
    // the receiving instant (user redefinition 2026-12-27).
    return { status: "thinking", bubble: t.step || `已收到任务，思考中：${t.title}`, task: t, rank };
  }
  // queued / pending / blocked: assigned, not yet received.
  const waiting = t.step && (t.step.startsWith("等待依赖") || t.step.startsWith("未发出调用"))
    ? t.step : `已接单，等待调用：${t.title}`;
  return { status: "idle", bubble: waiting, task: t, rank };
}

function activeTasksFor(memberKey: string, taskRows: TaskRow[]): TaskRow[] {
  return taskRows.filter((t) => {
    if (t.status === "done") return false;
    if (!["running", "pending", "blocked", "review", "gate"].includes(t.executionState)) return false;
    if (t.assigneeKey === memberKey) return true;
    // A queued 协同处理 card has not reached anyone yet; it only
    // drives the six once actually running / at the review gate.
    return t.assigneeKey === "all"
      && (t.executionState === "running" || t.executionState === "review" || t.executionState === "gate");
  });
}

// 45-second 已完成 sweep: a member whose persisted completion window
// has passed and who has no active task returns to 空闲. Version- and
// expiry-guarded so it is idempotent and a new task (which rewrites
// the row and clears the expiry) always wins the race. Runs on page
// read and on every bridge tick, so no separate timer is needed and
// a refresh/reconnect can never resurrect an expired 已完成.
async function sweepExpiredDone(ctx: Ctx): Promise<void> {
  if (sweepingDone) return;
  sweepingDone = true;
  try {
    const db = ctx.db<typeof schema>();
    const now = new Date();
    const [stateRows, taskRows] = await Promise.all([
      db.select().from(schema.memberStates),
      db.select().from(schema.tasks),
    ]);
    for (const row of stateRows) {
      if (row.status !== "done" || !row.completionExpiresAt) continue;
      if (row.completionExpiresAt.getTime() > now.getTime()) continue;
      if (activeTasksFor(row.memberKey, taskRows).length > 0) continue;
      if (isManualLock(row)) continue;
      const idleBubble = MEMBERS.find((m) => m.key === row.memberKey)?.defaultBubble ?? "";
      const version = row.version + 1;
      const eventId = crypto.randomUUID();
      const [updated] = await db.update(schema.memberStates)
        .set({
          status: "idle", bubble: idleBubble, manualStatus: false,
          statusSource: "system", previousStatus: "done",
          currentTaskId: null, completionExpiresAt: null,
          statusSince: now, version, lastEventId: eventId, updatedAt: now,
        })
        .where(and(
          eq(schema.memberStates.memberKey, row.memberKey),
          eq(schema.memberStates.status, "done"),
          eq(schema.memberStates.version, row.version),
          eq(schema.memberStates.completionExpiresAt, row.completionExpiresAt),
        ))
        .returning({ memberKey: schema.memberStates.memberKey });
      if (!updated) continue;
      await logStatusChange(ctx, {
        memberKey: row.memberKey, actor: "system",
        fromStatus: "done", toStatus: "idle",
        fromBubble: row.bubble, toBubble: idleBubble,
        source: "system", note: "已完成显示满45秒，自动回到空闲",
        taskId: row.currentTaskId, version, eventId,
      });
      ctx.invalidateQueries();
    }
  } finally {
    sweepingDone = false;
  }
}

// 30-minute periodic auto-clear (user rule 2026-12-28, replacing
// the 24-hour retention): once every 30 minutes the whole work log
// (task events + status changes) and every 已完成 task are deleted
// in one sweep. Checked on every office() read — page load and the
// 30-second bridge tick both go through office() — so no separate
// timer is needed; the last sweep time persists in settings, so
// the cycle survives restarts and a missed window clears on the
// next read instead of drifting. First run only stamps the cycle
// start (no surprise wipe); the first clear lands 30 minutes
// later. Only status="done" cards are eligible, and never one
// still awaiting human review or primary review; 待办/进行中/
// 待审核 cards and member states are never touched. The sweep
// writes no log entry of its own. Manual one-click clears stay.
async function sweepPeriodicAutoClear(ctx: Ctx): Promise<void> {
  if (sweepingRetention) return;
  sweepingRetention = true;
  try {
    const db = ctx.db<typeof schema>();
    const now = Date.now();
    const [stamp] = await db.select().from(schema.settings)
      .where(eq(schema.settings.key, AUTO_CLEAR_SETTINGS_KEY));
    const lastAt = stamp ? Number(stamp.value) : NaN;
    if (!Number.isFinite(lastAt)) {
      await db.insert(schema.settings)
        .values({ key: AUTO_CLEAR_SETTINGS_KEY, value: String(now), updatedAt: new Date(now) })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: String(now), updatedAt: new Date(now) },
        });
      return;
    }
    if (now - lastAt < AUTO_CLEAR_INTERVAL_MS) return;
    // Archive the exact rows about to be deleted into the
    // all-history Token stats first (see STATS_ARCHIVE_SETTINGS_KEY),
    // then delete those ids only — rows created mid-sweep survive
    // to the next cycle instead of vanishing unarchived.
    const [statusRows, doneRows] = await Promise.all([
      db.select({
        id: schema.statusChangeLog.id,
        memberKey: schema.statusChangeLog.memberKey,
        toStatus: schema.statusChangeLog.toStatus,
      }).from(schema.statusChangeLog),
      db.select().from(schema.tasks).where(and(
        eq(schema.tasks.status, "done"),
        ne(schema.tasks.executionState, "review"),
        ne(schema.tasks.primaryReviewState, "pending"),
        ne(schema.tasks.primaryReviewState, "running"),
      )),
    ]);
    await archiveDeletedStats(ctx, doneRows, statusRows);
    const [events, statuses, deleted] = await Promise.all([
      db.delete(schema.taskEvents).returning({ id: schema.taskEvents.id }),
      statusRows.length
        ? db.delete(schema.statusChangeLog)
          .where(inArray(schema.statusChangeLog.id, statusRows.map((r) => r.id)))
          .returning({ id: schema.statusChangeLog.id })
        : Promise.resolve([] as { id: number }[]),
      doneRows.length
        ? db.delete(schema.tasks)
          .where(inArray(schema.tasks.id, doneRows.map((r) => r.id)))
          .returning({ id: schema.tasks.id })
        : Promise.resolve([] as { id: number }[]),
    ]);
    // Release cards that depended on the cleared done cards.
    await releaseDependencies(ctx, deleted.map((d) => d.id));
    await db.insert(schema.settings)
      .values({ key: AUTO_CLEAR_SETTINGS_KEY, value: String(now), updatedAt: new Date(now) })
      .onConflictDoUpdate({
        target: schema.settings.key,
        set: { value: String(now), updatedAt: new Date(now) },
      });
    if (events.length + statuses.length + deleted.length > 0) ctx.invalidateQueries();
  } finally {
    sweepingRetention = false;
  }
}

async function office(ctx: Ctx) {
  // 卡死回收 + 已完成45秒回归都随页面读取扫一遍（只回收/暂停/标失败/
  // 过期回归，不领取不派活；重新领取仍由桥 tick 或建卡触发），打开
  // 页面就看到真实状态，不用等整分钟。recoveringStale 防递归回读。
  if (!recoveringStale) {
    recoveringStale = true;
    try {
      await recoverStaleRunning(ctx, "system");
      await sweepExpiredDone(ctx);
      await sweepPeriodicAutoClear(ctx);
    } finally {
      recoveringStale = false;
    }
  }
  const db = ctx.db<typeof schema>();
  const [taskRows, stateRows, logRows, eventRows, toolCallRows, statusCountRows, statsArchive, assetRows, assetCountRows] = await Promise.all([
    db.select().from(schema.tasks).orderBy(desc(schema.tasks.updatedAt), desc(schema.tasks.id)),
    db.select().from(schema.memberStates),
    db.select().from(schema.statusChangeLog)
      .orderBy(desc(schema.statusChangeLog.createdAt), desc(schema.statusChangeLog.id))
      .limit(60),
    db.select().from(schema.taskEvents)
      .orderBy(desc(schema.taskEvents.createdAt), desc(schema.taskEvents.id))
      .limit(80),
    // Token浪费中心 ledger (all recorded history, never auto-cleared).
    db.select().from(schema.toolCalls)
      .orderBy(asc(schema.toolCalls.startedAt), asc(schema.toolCalls.id)),
    // Full current status log (30-minute auto-clear bounds it) for
    // the per-member 受阻 count in token stats; display rows
    // stay capped at 60.
    db.select({
      memberKey: schema.statusChangeLog.memberKey,
      toStatus: schema.statusChangeLog.toStatus,
      createdAt: schema.statusChangeLog.createdAt,
    }).from(schema.statusChangeLog),
    loadStatsArchive(ctx),
    // 成果资料库 recent summaries for the panel (body stays out of
    // the 3-second snapshot; search/view fetch it on demand).
    db.select().from(schema.assets)
      .orderBy(desc(schema.assets.updatedAt), desc(schema.assets.id))
      .limit(50),
    db.select({ n: count() }).from(schema.assets),
  ]);
  const toolCallsByTask = new Map<number, ToolCallRow[]>();
  for (const c of toolCallRows) {
    if (c.taskId == null) continue;
    const list = toolCallsByTask.get(c.taskId) ?? [];
    list.push(c);
    toolCallsByTask.set(c.taskId, list);
  }
  const load = loadMap(taskRows);
  const states = new Map(stateRows.map((s) => [s.memberKey, s]));
  const nowMs = Date.now();
  const members = MEMBERS.map((m) => {
    const row = states.get(m.key);
    const manualLock = isManualLock(row);
    const manualStatus = row?.status ?? m.defaultStatus;
    const manualBubble = row?.bubble ?? "";
    const active = activeTasksFor(m.key, taskRows);
    const candidates = active.map((t) => taskCandidate(m.key, t, row));
    // Dual-model seat, both models active: present the FIRST model
    // (Qwen 27B over Qwen4-35B-A3B, GPT-OSS over Whisper), whatever
    // phase the second model is in. Otherwise 思考中 outranks 工作中.
    let pool = candidates;
    if (SEAT_MODEL_PATTERNS[m.key]) {
      const first = candidates.filter((c) => c.rank === 0);
      const second = candidates.filter((c) => c.rank === 1);
      if (first.length && second.length) pool = first;
    }
    const lead = [...pool].sort((a, b) =>
      (a.status === "thinking" ? 0 : 1) - (b.status === "thinking" ? 0 : 1)
      || (b.task.phaseAt?.getTime() ?? b.task.updatedAt.getTime())
        - (a.task.phaseAt?.getTime() ?? a.task.updatedAt.getTime()))[0];
    const activelyRunning = candidates.some((c) =>
      c.status === "thinking" || c.status === "working");
    // Fault candidate: the latest failed task (or per-member fault
    // row from a 协同处理 member failure). It outranks every other
    // status until recovery is proven by a newer requesting/stage/
    // review event, or a manual stop/resume after the fault.
    const faultTask = taskRows
      .filter((t) => t.phase === "failed" && t.executionState === "failed"
        && (t.assigneeKey === m.key || t.assigneeKey === "all"))
      .sort((a, b) => (b.phaseAt?.getTime() ?? b.updatedAt.getTime())
        - (a.phaseAt?.getTime() ?? a.updatedAt.getTime()))[0];
    const rowFaultAt = row?.status === "recovering" && row.statusSource !== "manual"
      ? (row.errorAt?.getTime() ?? row.statusSince?.getTime() ?? 0) : 0;
    const faultAt = Math.max(
      faultTask ? (faultTask.phaseAt?.getTime() ?? faultTask.updatedAt.getTime()) : 0,
      rowFaultAt,
      row?.blockedSince?.getTime() ?? 0,
    );
    // Probe-rule fault schedule: blockedSince persists while the
    // PRIMARY model is auto-fault 受阻， even while the seat's backup
    // model executes reassigned work. faultRecoveredAt retires
    // older failed cards once a probe / newer primary request has
    // proven recovery, so they never resurrect 受阻.
    const recoveredWatermark = row?.faultRecoveredAt?.getTime() ?? 0;
    const leadPhaseAt = lead
      ? (lead.task.phaseAt?.getTime() ?? lead.task.updatedAt.getTime()) : 0;
    const leadIsFallback = Boolean(lead && isSameSeatFallbackTask(m.key, lead.task));
    // Recovery proof needs a real primary-model event (text request
    // issued / skill executing / review), not merely a claimed card:
    // claimed now presents 思考中 from the receiving instant, and a
    // 协同处理 claim must not mask a member's auto fault before her
    // own (or her backup's) per-member event lands.
    const leadProvesRecovery = Boolean(lead && (
      ["requesting", "stage", "review"].includes(lead.task.phase)
      || (lead.task.assigneeKey === "all" && row?.currentTaskId === lead.task.id
        && row.statusSource === "dispatch"
        && (row.status === "thinking" || row.status === "working"))));
    const leadPrimaryActive = Boolean(lead && activelyRunning && !leadIsFallback
      && leadProvesRecovery && leadPhaseAt > faultAt);
    const leadFallbackActive = Boolean(lead && activelyRunning && leadIsFallback);
    const manualAfterFault = Boolean(row?.statusSource === "manual" && row.manualStatus
      && (row.statusSince?.getTime() ?? 0) > faultAt);
    const scheduleFault = Boolean(row?.blockedSince) && !manualLock;
    const legacyFault = faultAt > 0 && faultAt > recoveredWatermark;
    const faultActive = (scheduleFault || legacyFault)
      && !leadPrimaryActive && !manualAfterFault;
    // Primary still auto-blocked (probe schedule live), whatever the
    // seat currently presents. Drives fallback reassignment and
    // dispatch redirection; manual locks and $un never qualify.
    const autoBlocked = faultActive && m.key !== "sun";
    const probeInFlight = Boolean(autoBlocked && row?.probeToken
      && row?.probeClaimedAt
      && nowMs - row.probeClaimedAt.getTime() < PROBE_INTERVAL_MS);
    const rawNextProbeMs = row?.nextProbeAt?.getTime()
      ?? (autoBlocked && faultAt > 0 ? faultAt + PROBE_INTERVAL_MS : 0);
    // Legacy schedules written under the old 3-minute rule can sit up
    // to 3 minutes out; the 30-second rule clamps them to due-now.
    const nextProbeMs = rawNextProbeMs > nowMs + PROBE_INTERVAL_MS
      ? nowMs : rawNextProbeMs;
    // Latest final delivery, for the 45s 已完成 window when the row
    // itself was not the writer (e.g. a manually completed card).
    const latestDone = taskRows
      .filter((t) => t.status === "done"
        && (t.assigneeKey === m.key || t.assigneeKey === "all")
        // A backup model's delivery before the primary recovered
        // must not present 已完成 after recovery: the rule is
        // 任务已被备用完成 → 空闲不重跑， not a fresh 45s window.
        && !(isSameSeatFallbackTask(m.key, t)
          && (t.completedAt?.getTime() ?? t.updatedAt.getTime()) <= recoveredWatermark))
      .sort((a, b) => (b.completedAt?.getTime() ?? b.updatedAt.getTime())
        - (a.completedAt?.getTime() ?? a.updatedAt.getTime()))[0];
    const doneAtMs = Math.max(
      row?.status === "done" ? (row.taskCompletedAt?.getTime() ?? row.statusSince?.getTime() ?? 0) : 0,
      latestDone ? (latestDone.completedAt?.getTime() ?? latestDone.updatedAt.getTime()) : 0,
    );
    const doneExpiresMs = row?.status === "done" && row.completionExpiresAt
      ? row.completionExpiresAt.getTime()
      : doneAtMs > 0 ? doneAtMs + DONE_DISPLAY_MS : 0;
    let status: MemberStatus;
    let bubble: string;
    let currentTask: TaskRow | undefined;
    if (leadFallbackActive && lead && !manualLock) {
      // Same-seat backup model is executing the reassigned work:
      // the seat follows the ACTUAL executor （思考中/工作中， bubble
      // names the backup model) while the primary stays on the
      // 30-second probe schedule in the background.
      status = lead.status; bubble = lead.bubble; currentTask = lead.task;
    } else if (faultActive) {
      // 受阻 outranks 待命/思考中/工作中/已完成/空闲. The bubble
      // carries the probe rhythm (no extra explanatory text): the
      // member stays 受阻 through probing until a probe succeeds.
      status = "recovering";
      const msg = faultTask?.errorMessage || row?.errorMessage || "";
      const probeNote = m.key === "sun" ? ""
        : probeInFlight ? "探活中"
        : row?.errorCode === "payment_required" ? "付费墙已停用该通道"
        : nextProbeMs > 0
          ? nextProbeMs <= nowMs ? "即将探活"
            : `下次探活约${Math.max(1, Math.ceil((nextProbeMs - nowMs) / 1000))}秒后`
          : "";
      const head = msg ? `受阻：${msg}` : "受阻";
      bubble = probeNote
        ? `${head.slice(0, Math.max(10, 56 - probeNote.length))} · ${probeNote}`
        : head;
      currentTask = faultTask ?? lead?.task;
    } else if (manualLock && row) {
      status = row.status; bubble = row.bubble || m.defaultBubble;
      currentTask = lead?.task;
    } else if (row?.statusSource === "manual" && row.manualStatus && row.status === "idle") {
      // Manual stop/resume stands until a real task event overwrites
      // it. Manual 思考中/工作中 are rejected at the action boundary
      // (activity must come from real events, never hand-set).
      status = "idle"; bubble = row.bubble || m.defaultBubble;
      currentTask = lead?.task;
    } else if (lead && lead.status !== "idle") {
      status = lead.status; bubble = lead.bubble; currentTask = lead.task;
    } else if (lead && doneExpiresMs <= nowMs) {
      // Queued only (not yet received): 空闲, bubble names the task.
      status = "idle"; bubble = lead.bubble; currentTask = lead.task;
    } else if (doneExpiresMs > nowMs) {
      status = "done";
      bubble = latestDone
        && (latestDone.completedAt?.getTime() ?? latestDone.updatedAt.getTime())
          > (row?.taskCompletedAt?.getTime() ?? row?.statusSince?.getTime() ?? 0)
        ? `已完成：${latestDone.title}`
        : row?.status === "done" && row.bubble
          ? row.bubble
          : latestDone ? `已完成：${latestDone.title}` : "已完成";
      currentTask = latestDone;
    } else if (!row && m.defaultStatus === "standby") {
      status = "standby"; bubble = m.defaultBubble;
    } else {
      status = "idle"; bubble = m.defaultBubble;
    }
    // A custom bubble only decorates quiet states; while a task is
    // live the bubble must name that task/call (dual-model seats
    // included), never stale custom text.
    if (!lead && !manualLock && manualBubble && status !== "done" && status !== "recovering"
      && row && !row.manualStatus) {
      bubble = manualBubble;
    }
    return {
      key: m.key, name: m.name, role: m.role, zone: m.zone, color: m.color,
      initial: m.initial, x: m.x, y: m.y, status, bubble: bubble.slice(0, 60), note: m.note,
      manualStatus, manualBubble, idleBubble: m.defaultBubble,
      hasActiveTask: active.length > 0,
      // True only for a manual 待命/受阻 dispatch lock (GLM's default
      // 待命 with no row yet counts as locked until changed by hand).
      manualOverride: manualLock || (!row && m.defaultStatus === "standby"),
      statusVersion: row?.version ?? 0,
      statusChangedAt: row?.statusSince ? row.statusSince.toISOString() : null,
      previousStatus: row?.previousStatus ?? null,
      currentTaskId: currentTask?.id ?? row?.currentTaskId ?? null,
      currentTaskTitle: currentTask?.title ?? "",
      taskStartedAt: currentTask?.startedAt
        ? currentTask.startedAt.toISOString()
        : row?.taskStartedAt ? row.taskStartedAt.toISOString() : null,
      taskCompletedAt: status === "done" && doneAtMs > 0
        ? new Date(doneAtMs).toISOString()
        : row?.taskCompletedAt ? row.taskCompletedAt.toISOString() : null,
      completionExpiresAt: status === "done" && doneExpiresMs > 0
        ? new Date(doneExpiresMs).toISOString() : null,
      errorCode: status === "recovering" || autoBlocked ? (faultTask?.errorCode || row?.errorCode || "") : "",
      errorMessage: status === "recovering" || autoBlocked ? (faultTask?.errorMessage || row?.errorMessage || "") : "",
      errorAt: (status === "recovering" || autoBlocked) && faultAt > 0 ? new Date(faultAt).toISOString() : null,
      autoBlocked,
      blockedSince: autoBlocked && faultAt > 0 ? new Date(row?.blockedSince?.getTime() ?? faultAt).toISOString() : null,
      nextProbeAt: autoBlocked && nextProbeMs > 0 && row?.errorCode !== "payment_required"
        ? new Date(nextProbeMs).toISOString() : null,
      lastProbeAt: row?.lastProbeAt ? row.lastProbeAt.toISOString() : null,
      probeAttempts: row?.probeAttempts ?? 0,
      probeInFlight,
      fallbackExecutor: autoBlocked
        ? sameSeatBackup(m.key, `${faultTask?.errorMessage ?? ""} ${row?.errorMessage ?? ""} ${faultTask?.step ?? ""}`, "")?.label ?? ""
        : "",
      load: load.get(m.key) ?? 0,
      ...DETAILS[m.key],
    };
  });
  const levels = parallelLevels(taskRows);
  return {
    // Snapshot identity for reconnect/refresh: clients re-read the
    // full authoritative snapshot and can tell it apart from an older
    // one by serverTime + per-member statusVersion.
    serverTime: new Date().toISOString(),
    members,
    backups: BACKUPS.map((b) => ({ ...b })),
    tasks: taskRows.map((t) => {
      const depIds = parseDepIds(t);
      const dependencies = depIds.flatMap((id) => {
        const d = taskRows.find((x) => x.id === id);
        return d ? [{
          id: d.id, title: d.title, status: d.status,
          done: d.status === "done",
        }] : [];
      });
      const dep = dependencies[0];
      const level = levels.get(t.id) ?? 0;
      const waiting = dependencies.filter((d) => !d.done);
      return {
        id: t.id, title: t.title, detail: t.detail, assigneeKey: t.assigneeKey,
        status: t.status, step: t.step, stepCurrent: t.stepCurrent, stepTotal: t.stepTotal,
        source: t.source, dispatchKey: t.dispatchKey,
        result: t.result, claimedAt: t.claimedAt ? t.claimedAt.toISOString() : null,
        claimAttempts: t.claimAttempts,
        executionState: t.executionState,
        todoReason: t.todoReason,
        todoReasonAt: t.todoReasonAt ? t.todoReasonAt.toISOString() : null,
        doneReason: t.doneReason,
        doneReasonAt: t.doneReasonAt ? t.doneReasonAt.toISOString() : null,
        priority: t.priority,
        urgentAt: t.urgentAt ? t.urgentAt.toISOString() : null,
        dependsOnTaskId: depIds[0] ?? null,
        dependsOnTitle: dep ? dep.title : null,
        dependsOnDone: waiting.length === 0,
        dependsOnTaskIds: depIds,
        dependencies,
        parallelLevel: level,
        parallelHint: dependencies.length === 0
          ? "可并行：无前置依赖"
          : waiting.length === 0
            ? `第 ${level} 层 · 依赖已全部完成，可执行`
            : `第 ${level} 层 · 等 ${waiting.length}/${dependencies.length} 个依赖完成，同层任务可并行`,
        rollbackNote: t.rollbackNote,
        handoffNote: t.handoffNote,
        requiresReview: t.requiresReview,
        reviewNote: t.reviewNote,
        reviewAt: t.reviewAt ? t.reviewAt.toISOString() : null,
        isKey: t.isKey,
        acceptanceChecklist: parseChecklist(t.acceptanceChecklist),
        gateReviewStatus: t.gateReviewStatus,
        gateReviewer: t.gateReviewer,
        gateReviewNote: t.gateReviewNote,
        gateReviewAt: t.gateReviewAt ? t.gateReviewAt.toISOString() : null,
        gateRejectCount: t.gateRejectCount,
        gateMissing: gateMissing(t),
        phase: t.phase,
        phaseAt: t.phaseAt ? t.phaseAt.toISOString() : null,
        startedAt: t.startedAt ? t.startedAt.toISOString() : null,
        completedAt: t.completedAt ? t.completedAt.toISOString() : null,
        errorCode: t.errorCode, errorMessage: t.errorMessage,
        originalAssigneeKey: t.originalAssigneeKey,
        actualExecutor: t.actualExecutor, fallbackCount: t.fallbackCount,
        primaryReviewMemberKey: t.primaryReviewMemberKey,
        primaryReviewState: t.primaryReviewState,
        fallbackRecoveredAt: t.fallbackRecoveredAt ? t.fallbackRecoveredAt.toISOString() : null,
        primaryReviewResult: t.primaryReviewResult,
        primaryReviewAt: t.primaryReviewAt ? t.primaryReviewAt.toISOString() : null,
        createdAt: t.createdAt.toISOString(), updatedAt: t.updatedAt.toISOString(),
        toolCallCount: (toolCallsByTask.get(t.id) ?? []).length,
        toolCalls: (toolCallsByTask.get(t.id) ?? []).slice(-30).map(toolCallView),
      };
    }),
    tokenStats: aggregateTokenStats(taskRows, toolCallRows, statusCountRows, statsArchive),
    channelHealth: aggregateChannelHealth(toolCallRows),
    assets: {
      total: assetCountRows[0]?.n ?? assetRows.length,
      items: assetRows.map((r) => assetView(r)),
    },
    workLogs: mergeWorkLogs(eventRows, logRows),
    statusLogs: logRows.map((l) => ({
      id: l.id, memberKey: l.memberKey,
      memberName: MEMBERS.find((m) => m.key === l.memberKey)?.name ?? l.memberKey,
      actor: l.actor, fromStatus: l.fromStatus, toStatus: l.toStatus,
      fromBubble: l.fromBubble, toBubble: l.toBubble, source: l.source,
      note: l.note, createdAt: l.createdAt.toISOString(),
      taskId: l.taskId, version: l.version, eventId: l.eventId,
    })),
  };
}

type OfficeData = Awaited<ReturnType<typeof office>>;
type StatusSnapshot = Map<string, { status: MemberStatus; bubble: string }>;

function snapshot(data: OfficeData): StatusSnapshot {
  return new Map(data.members.map((m) => [m.key, { status: m.status, bubble: m.bubble }]));
}

async function logStatusChange(ctx: Ctx, entry: {
  memberKey: string; actor: Actor; fromStatus: MemberStatus | null; toStatus: MemberStatus;
  fromBubble?: string; toBubble?: string;
  source: "manual" | "bubble" | "board" | "dispatch" | "legacy" | "system"; note?: string;
  taskId?: number | null; version?: number; eventId?: string;
}) {
  const db = ctx.db<typeof schema>();
  await db.insert(schema.statusChangeLog).values({
    memberKey: entry.memberKey, actor: entry.actor,
    fromStatus: entry.fromStatus, toStatus: entry.toStatus,
    fromBubble: entry.fromBubble ?? "", toBubble: entry.toBubble ?? "",
    source: entry.source, note: entry.note ?? "",
    taskId: entry.taskId ?? null, version: entry.version ?? 0,
    eventId: entry.eventId ?? "",
  });
}

const ACTOR_LABELS: Record<Actor, string> = {
  user: "你", sun: "$un", board: "看板", system: "系统", unknown: "未记录",
};

// Member load for 负载动态派活: the number of cards actually in
// progress for the member — status=doing and executionState
// running/review, each card counted once (user rule 2026-12-28:
// 1 张进行中卡 load=1, 无卡 load=0; 待办/已完成不计). 协同处理
// counts toward everyone; unassigned/auto cards count toward
// nobody until resolved. getOffice / checkDispatch / 智能派活 all
// read this one map, so the count can never disagree between them.
function loadMap(taskRows: (typeof schema.tasks.$inferSelect)[]): Map<string, number> {
  const load = new Map<string, number>(MEMBERS.map((m) => [m.key, 0]));
  for (const t of taskRows) {
    if (t.status !== "doing") continue;
    if (t.executionState !== "running" && t.executionState !== "review" && t.executionState !== "gate") continue;
    for (const key of memberKeysFor(t.assigneeKey)) {
      load.set(key, (load.get(key) ?? 0) + 1);
    }
  }
  return load;
}

// One compact full-chain feed: task lifecycle events + member status
// changes, newest first. Text is composed server-side so the client
// renders one slim line per entry.
function mergeWorkLogs(
  eventRows: (typeof schema.taskEvents.$inferSelect)[],
  logRows: (typeof schema.statusChangeLog.$inferSelect)[],
) {
  const EVENT_LABELS: Record<string, string> = {
    created: "创建任务", edited: "编辑任务", moved: "移动任务", deleted: "删除任务",
    claimed: "领取执行", completed: "执行完成", failed: "执行失败", blocked: "执行受阻",
    urgent: "紧急优先", recovered: "卡死回收", cleared: "清空日志",
    dependency_waiting: "等待依赖", dependency_released: "依赖解除",
    review_requested: "等待审核", review_approved: "审核通过", review_rejected: "审核退回",
    load_balanced: "负载派活", progress: "进度更新",
    reassigned: "受阻改派", probe_started: "发出探活", probe_failed: "探活未恢复", probe_recovered: "探活恢复",
    primary_review_pending: "主力待复核", primary_review_queued: "转主力复核",
    primary_review_done: "主力复核完成",
    gate_waiting: "待验收", gate_checked: "验收勾选", gate_unchecked: "验收取消勾选",
    gate_item_added: "验收清单新增", gate_approved: "复核通过", gate_rejected: "复核退回",
    gate_blocked: "门禁拦截",
    plan_edited: "依赖与交接包",
  };
  const taskEntries = eventRows.map((e) => ({
    id: `task-${e.id}`, kind: "task" as const, actor: e.actor,
    text: e.detail || `「${e.taskTitle}」${e.event}`,
    title: e.taskTitle || "工作日志",
    event: EVENT_LABELS[e.event] ?? e.event,
    detail: e.detail,
    createdAt: e.createdAt.toISOString(), ts: e.createdAt.getTime(),
  }));
  const statusEntries = logRows.map((l) => {
    const name = MEMBERS.find((m) => m.key === l.memberKey)?.name ?? l.memberKey;
    const change = l.fromStatus && l.fromStatus !== l.toStatus
      ? `从${STATUS_LABELS[l.fromStatus]}改为${STATUS_LABELS[l.toStatus]}`
      : `设为${STATUS_LABELS[l.toStatus]}`;
    const SOURCE_LABELS: Record<string, string> = {
      manual: "手动切换", bubble: "气泡更新", board: "看板联动",
      dispatch: "派活联动", legacy: "历史记录", system: "系统自动",
    };
    const detailLines = [
      l.fromStatus && l.fromStatus !== l.toStatus
        ? `状态：${STATUS_LABELS[l.fromStatus]} → ${STATUS_LABELS[l.toStatus]}`
        : `状态：设为${STATUS_LABELS[l.toStatus]}`,
      l.note ? `原因：${l.note}` : "",
      l.toBubble && l.toBubble !== l.fromBubble ? `气泡：${l.fromBubble ? `「${l.fromBubble}」→ ` : ""}「${l.toBubble}」` : "",
      `来源：${SOURCE_LABELS[l.source] ?? l.source}`,
    ].filter(Boolean).join("\n");
    return {
      id: `status-${l.id}`, kind: "status" as const, actor: l.actor,
      text: `${ACTOR_LABELS[l.actor]}把${name}${change}${l.note ? `（${l.note}）` : ""}`,
      title: name,
      event: "状态变更",
      detail: detailLines,
      createdAt: l.createdAt.toISOString(), ts: l.createdAt.getTime(),
    };
  });
  return [...taskEntries, ...statusEntries]
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 80)
    .map(({ ts: _ts, ...rest }) => rest);
}

async function logTaskEvent(ctx: Ctx, entry: {
  taskId: number | null; taskTitle: string; event: string; actor: Actor; detail: string;
}) {
  const db = ctx.db<typeof schema>();
  await db.insert(schema.taskEvents).values({
    taskId: entry.taskId, taskTitle: entry.taskTitle.slice(0, 120),
    event: entry.event, actor: entry.actor, detail: entry.detail.slice(0, 300),
  });
}

function assigneeLabel(assigneeKey: string | null): string {
  if (!assigneeKey) return "未指派";
  if (assigneeKey === "all") return "协同处理";
  if (assigneeKey === "auto") return "智能派活";
  return MEMBERS.find((m) => m.key === assigneeKey)?.name ?? assigneeKey;
}

// 智能派活 (user rule 2027-01-01, replacing the 2026-12-27
// Gemma-first rule): all six residents — Gemma and $un included —
// compete equally; nobody is preferred or deprioritised by identity.
// The most idle member wins, by real state only:
//   1. manual 待命/受阻 (manualOverride) is never picked;
//   2. an auto-fault 受阻 member is only a last resort (picked solely
//      when everyone else is manually locked, so the existing
//      backup-reassignment path can still take the card);
//   3. lowest current load （进行中卡数） first;
//   4. then freest status: 空闲 > 已完成 (45s display, free to take
//      work) > 思考中/工作中；
//   5. ties rotate to whoever was assigned least recently (oldest
//      last-assigned card first, never-assigned counts as oldest);
//   6. a still-exact tie is broken at random — never by roster
//      order, so no member is the fixed default.
function resolveAutoAssignee(data: OfficeData): { key: string; name: string; load: number } | null {
  const statusRank = (s: string) => (s === "idle" ? 0 : s === "done" ? 1 : 2);
  const lastAssignedAt = new Map<string, number>();
  for (const t of data.tasks) {
    if (!t.assigneeKey || t.assigneeKey === "all" || t.assigneeKey === "auto") continue;
    const at = Date.parse(t.startedAt ?? t.createdAt) || 0;
    if (at > (lastAssignedAt.get(t.assigneeKey) ?? 0)) lastAssignedAt.set(t.assigneeKey, at);
  }
  const ranked = data.members
    .filter((m) => !m.manualOverride)
    .map((m) => ({
      member: m,
      blockedTier: m.autoBlocked || m.status === "recovering" ? 1 : 0,
      rank: statusRank(m.status),
      lastAt: lastAssignedAt.get(m.key) ?? 0,
    }))
    .sort((a, b) =>
      a.blockedTier - b.blockedTier
      || a.member.load - b.member.load
      || a.rank - b.rank
      || a.lastAt - b.lastAt);
  const best = ranked[0];
  if (!best) return null;
  const ties = ranked.filter((r) =>
    r.blockedTier === best.blockedTier
    && r.member.load === best.member.load
    && r.rank === best.rank
    && r.lastAt === best.lastAt);
  const pick = (ties[Math.floor(Math.random() * ties.length)] ?? best).member;
  return { key: pick.key, name: pick.name, load: pick.load };
}

// After a board/dispatch mutation, record any member whose effective
// (board-derived) status actually changed, so the trail shows who caused
// it and when. Manual statuses never change this way, by design.
async function logDerivedChanges(
  ctx: Ctx, before: StatusSnapshot, actor: Actor,
  source: "board" | "dispatch", note: string, onlyKeys?: (string | null)[],
) {
  const after = await office(ctx);
  for (const m of after.members) {
    if (onlyKeys && !onlyKeys.includes(m.key) && !onlyKeys.includes("all")) continue;
    const prev = before.get(m.key);
    if (!prev || prev.status === m.status) continue;
    await logStatusChange(ctx, {
      memberKey: m.key, actor, fromStatus: prev.status, toStatus: m.status,
      fromBubble: prev.bubble, toBubble: m.bubble, source, note,
    });
  }
  return after;
}

function dispatchView(data: OfficeData) {
  return data.members.map((m) => {
    // Only a manual 待命/受阻 lock blocks dispatch. An auto fault
    // 受阻 is retryable: the new request clears it when issued.
    // 已完成 (45s display) never blocks.
    const blocked = m.manualOverride;
    return {
      key: m.key, name: m.name, role: m.role, status: m.status,
      statusLabel: STATUS_LABELS[m.status], bubble: m.bubble,
      manualOverride: m.manualOverride, load: m.load,
      autoBlocked: m.autoBlocked, blockedSince: m.blockedSince,
      nextProbeAt: m.nextProbeAt, probeInFlight: m.probeInFlight,
      fallbackExecutor: m.fallbackExecutor, errorMessage: m.errorMessage,
      canDispatch: !blocked,
      blockedReason: blocked
        ? `${m.name} 当前${STATUS_LABELS[m.status]}，不得发出新调用；已发出的调用在下一检查点暂停或改派`
        : "",
      activeTasks: data.tasks
        .filter((t) => (t.assigneeKey === m.key || t.assigneeKey === "all") && t.status !== "done")
        .map((t) => ({
          id: t.id, title: t.title, status: t.status, step: t.step,
          stepCurrent: t.stepCurrent, stepTotal: t.stepTotal, dispatchKey: t.dispatchKey,
          executionState: t.executionState, todoReason: t.todoReason,
        })),
    };
  });
}

function checkStepRange(stepCurrent: number, stepTotal: number) {
  if (stepTotal > 0 && stepCurrent > stepTotal) {
    throw new Error(`步骤进度不合理：当前第 ${stepCurrent} 步超过总步数 ${stepTotal}`);
  }
}

// Write authorization + audit actor, derived server-side from the verified
// viewer — never from caller-supplied arguments, so the status-change log
// cannot be forged. Only the space owner (the user on the page) and the
// owner's Muse ($un, delegate="agent") may mutate; everyone else with
// access is read-only. Reads (getOffice/checkDispatch/getStatusLog) stay
// open to viewers.
function requireWriter(ctx: Ctx): Actor {
  const viewer = ctx.viewer;
  if (!viewer || !viewer.isOwner) {
    throw new Error("只有空间主人和 $un 可以修改状态与看板，其他访客只能查看");
  }
  if (viewer.source === "local" && viewer.delegate === "agent") return "sun";
  if (viewer.source === "local" && viewer.delegate === "schedule") return "system";
  return "user";
}

// Bridge actions run from the per-minute schedule and the spawned
// background agent, whose viewer is not the page owner. Authenticated
// owner/agent/schedule delegates are trusted; a viewer-less callback is
// only trusted with the one-time per-claim token issued at claim time.
function bridgeActor(ctx: Ctx): Actor | null {
  const viewer = ctx.viewer;
  if (!viewer) return null;
  if (viewer.isOwner) return requireWriter(ctx);
  if (viewer.source === "local" && viewer.delegate === "agent") return "sun";
  if (viewer.source === "local" && viewer.delegate === "schedule") return "system";
  return null;
}

function requireBridgeWriter(ctx: Ctx): Actor {
  const actor = bridgeActor(ctx);
  if (!actor) throw new Error("只有空间主人、$un 和自动派活桥可以执行看板任务");
  return actor;
}

// bridge_complete/bridge_fail authorization: while a claim token is
// outstanding, ONLY the exact token for the current claim may write
// back — even for authenticated delegates. That is what stops a stale
// execution agent (whose card was reclaimed after a timeout and
// re-issued under a fresh token) from overwriting the new attempt.
// Token-less legacy rows fall back to authenticated-delegate-only.
function authorizeBridgeCallback(
  ctx: Ctx, task: typeof schema.tasks.$inferSelect, claimToken: string,
): Actor {
  if (task.claimToken) {
    if (claimToken && claimToken === task.claimToken) return bridgeActor(ctx) ?? "system";
    throw new Error("写回被拒绝：领取令牌已失效（任务可能已被回收重新领取）");
  }
  const actor = bridgeActor(ctx);
  if (actor) return actor;
  throw new Error("写回被拒绝：缺少有效的领取令牌");
}

// The single writer for member status events. Every real execution
// event (text exchange / skill execution / final delivery / fault /
// manual pause-resume / 45s expiry) lands here: the member row is
// rewritten with a monotonic version + unique event id, the task
// linkage, fault detail or 45s completion expiry, and the change is
// audit-logged with taskId+version+eventId. A manual 待命/受阻 lock
// is never overwritten by dispatch/system events (skipManualLock).
// Clients are invalidated immediately; polling is only a fallback.
async function recordMemberEvent(ctx: Ctx, entry: {
  key: string; status: MemberStatus; bubble: string; actor: Actor;
  source: "manual" | "dispatch" | "system";
  logSource: "manual" | "board" | "dispatch" | "system";
  note: string; taskId?: number | null;
  errorCode?: string; errorMessage?: string;
  skipManualLock?: boolean;
  // True only when this event proves the PRIMARY model works again
  // (probe success, or a primary-model requesting/stage/done event).
  // Backup-model execution passes false: the fault + probe schedule
  // survive underneath the seat's 思考中/工作中 presentation.
  clearFault?: boolean;
  // The member's real derived status/bubble captured BEFORE the
  // task row was mutated (user rule 2026-12-28: the status log's
  // from must be the true pre-change state, never a post-change
  // derivation or a default 空闲）. Callers that mutate the task
  // first (delivery / failure / claim / progress) must pass the
  // snapshot they took before mutating; omitted = derive now,
  // which is only truthful when nothing has changed yet.
  before?: { status: MemberStatus; bubble: string } | null;
  // True when the caller already wrote this transition to the
  // status log itself (manual move with reason): update the row
  // without logging the same transition twice.
  skipLog?: boolean;
}): Promise<boolean> {
  const db = ctx.db<typeof schema>();
  const [row] = await db.select().from(schema.memberStates)
    .where(eq(schema.memberStates.memberKey, entry.key)).limit(1);
  if (entry.skipManualLock && isManualLock(row)) return false;
  if (entry.skipManualLock && !row
    && MEMBERS.find((m) => m.key === entry.key)?.defaultStatus === "standby") return false;
  const before = entry.before !== undefined
    ? entry.before ?? undefined
    : snapshot(await office(ctx)).get(entry.key);
  const now = new Date();
  const bubble = entry.bubble.slice(0, 60);
  const version = (row?.version ?? 0) + 1;
  const eventId = crypto.randomUUID();
  const isDone = entry.status === "done";
  const isFault = entry.status === "recovering";
  // Probe schedule bookkeeping (see PROBE_INTERVAL_MS): an auto
  // fault starts/refreshes the 30-second probe clock (payment wall
  // stops probing that channel for good — hard-stop rule); a manual
  // status takes the member out of auto-probing entirely; a
  // primary-proving event clears the fault and stamps the recovery
  // watermark; anything else (queued idle, claimed thinking, backup-model
  // execution) preserves the schedule untouched.
  const manual = entry.source === "manual";
  const faultProven = entry.clearFault
    ?? (!manual && (entry.status === "thinking" || entry.status === "working" || isDone));
  const probeFields = isFault && !manual
    ? {
        blockedSince: row?.blockedSince ?? now,
        // First fault: first probe at blockedSince+30s. A repeat fault
        // event never pushes an already-earlier due probe later.
        nextProbeAt: entry.key === "sun" || entry.errorCode === "payment_required"
          ? null
          : row?.nextProbeAt && row.nextProbeAt.getTime() < now.getTime() + PROBE_INTERVAL_MS
            ? row.nextProbeAt
            : new Date(now.getTime() + PROBE_INTERVAL_MS),
        probeToken: null, probeClaimedAt: null,
        faultRecoveredAt: row?.faultRecoveredAt ?? null,
      }
    : manual || faultProven
      ? {
          blockedSince: null, nextProbeAt: null,
          probeToken: null, probeClaimedAt: null,
          faultRecoveredAt: isFault ? (row?.faultRecoveredAt ?? null) : now,
        }
      : {
          blockedSince: row?.blockedSince ?? null,
          nextProbeAt: row?.nextProbeAt ?? null,
          probeToken: row?.probeToken ?? null,
          probeClaimedAt: row?.probeClaimedAt ?? null,
          faultRecoveredAt: row?.faultRecoveredAt ?? null,
        };
  const values = {
    memberKey: entry.key, status: entry.status, bubble,
    manualStatus: entry.source === "manual",
    statusSource: entry.source,
    previousStatus: before?.status ?? row?.status ?? null,
    currentTaskId: entry.taskId ?? null,
    taskStartedAt: entry.status === "thinking" || entry.status === "working"
      ? (row?.currentTaskId === entry.taskId && row?.taskStartedAt ? row.taskStartedAt : now)
      : row?.taskStartedAt ?? null,
    taskCompletedAt: isDone ? now : row?.taskCompletedAt ?? null,
    completionExpiresAt: isDone ? new Date(now.getTime() + DONE_DISPLAY_MS) : null,
    // Fault detail survives backup-model execution (clearFault
    // false) so the probe agent and the bubble keep the real cause;
    // it clears only when the primary is proven back or by hand.
    errorCode: isFault ? (entry.errorCode ?? "execution_failed")
      : faultProven || manual ? "" : (row?.errorCode ?? ""),
    errorMessage: isFault ? (entry.errorMessage ?? entry.note).slice(0, 300)
      : faultProven || manual ? "" : (row?.errorMessage ?? ""),
    errorAt: isFault ? now
      : faultProven || manual ? null : (row?.errorAt ?? null),
    ...probeFields,
    statusSince: before && before.status === entry.status && row?.statusSince
      ? row.statusSince : now,
    version, lastEventId: eventId, updatedAt: now,
  };
  await db.insert(schema.memberStates).values(values)
    .onConflictDoUpdate({
      target: schema.memberStates.memberKey,
      set: {
        status: values.status, bubble: values.bubble,
        manualStatus: values.manualStatus, statusSource: values.statusSource,
        previousStatus: values.previousStatus,
        currentTaskId: values.currentTaskId,
        taskStartedAt: values.taskStartedAt,
        taskCompletedAt: values.taskCompletedAt,
        completionExpiresAt: values.completionExpiresAt,
        errorCode: values.errorCode, errorMessage: values.errorMessage,
        errorAt: values.errorAt,
        blockedSince: values.blockedSince, nextProbeAt: values.nextProbeAt,
        probeToken: values.probeToken, probeClaimedAt: values.probeClaimedAt,
        faultRecoveredAt: values.faultRecoveredAt,
        statusSince: values.statusSince,
        version: values.version, lastEventId: values.lastEventId,
        updatedAt: values.updatedAt,
      },
    });
  if (!entry.skipLog
    && (!before || before.status !== entry.status || before.bubble !== bubble)) {
    await logStatusChange(ctx, {
      memberKey: entry.key, actor: entry.actor,
      fromStatus: before?.status ?? null, toStatus: entry.status,
      fromBubble: before?.bubble ?? "", toBubble: bubble,
      source: entry.logSource, note: entry.note,
      taskId: entry.taskId ?? null, version, eventId,
    });
  }
  ctx.invalidateQueries();
  return true;
}

// Dispatch-driven member status (queued → 空闲气泡注明排队； claimed/
// requesting → 思考中纯文本往来全程； stage → 工作中技能执行中；
// delivered → 已完成+45s; fault → 受阻）. Manual locks never overwritten.
async function setBridgeMemberStatus(
  ctx: Ctx, keys: string[], status: MemberStatus, bubble: string,
  actor: Actor, note: string, skipBlocked: boolean,
  taskId?: number | null, errorCode?: string, errorMessage?: string,
  clearFault?: boolean,
  opts?: { before?: StatusSnapshot; skipLog?: boolean },
) {
  for (const key of keys) {
    await recordMemberEvent(ctx, {
      key, status, bubble, actor, source: "dispatch", logSource: "dispatch",
      note, taskId: taskId ?? null, errorCode, errorMessage,
      skipManualLock: skipBlocked, clearFault,
      before: opts?.before ? opts.before.get(key) ?? null : undefined,
      skipLog: opts?.skipLog,
    });
  }
}

// Release a member after one task ends (complete / fail / review /
// manual complete / delete / pause). Parallel work aggregates: if
// another card is still active for that member the seat follows that
// card's real phase (dual-model seats present the first model), so
// ending one call never flips the seat to 已完成/空闲/受阻 while the
// other model is still running. Only when nothing else is active
// does the fallback status/bubble apply. Manual locks never change.
async function releaseMemberAfterTask(
  ctx: Ctx, keys: string[], fallbackStatus: MemberStatus, fallbackBubble: string,
  actor: Actor, note: string, excludeTaskId: number,
  onlyIfOtherRunning = false,
  errorCode?: string, errorMessage?: string,
  // Whether the ending task's delivery proves the PRIMARY model is
  // back (false when a same-seat backup model did the work).
  clearFault?: boolean,
  // Pre-mutation status snapshot for a truthful log from (see
  // recordMemberEvent.before); skipLog when the caller already
  // logged this exact transition (manual move with reason).
  opts?: { before?: StatusSnapshot; skipLog?: boolean },
) {
  const db = ctx.db<typeof schema>();
  const taskRows = await db.select().from(schema.tasks);
  const stateRows = await db.select().from(schema.memberStates);
  const states = new Map(stateRows.map((r) => [r.memberKey, r]));
  for (const key of keys) {
    const others = activeTasksFor(key, taskRows).filter((t) => t.id !== excludeTaskId);
    let pool = others.map((t) => taskCandidate(key, t, states.get(key)));
    if (SEAT_MODEL_PATTERNS[key]) {
      const first = pool.filter((c) => c.rank === 0);
      const second = pool.filter((c) => c.rank === 1);
      if (first.length && second.length) pool = first;
    }
    const lead = [...pool].sort((a, b) =>
      (a.status === "thinking" ? 0 : 1) - (b.status === "thinking" ? 0 : 1)
      || (b.task.phaseAt?.getTime() ?? b.task.updatedAt.getTime())
        - (a.task.phaseAt?.getTime() ?? a.task.updatedAt.getTime()))[0];
    if (lead && fallbackStatus !== "recovering") {
      await setBridgeMemberStatus(ctx, [key], lead.status, lead.bubble,
        actor, note, true, lead.task.id, undefined, undefined,
        // Following another card: only a primary-model text/skill
        // event proves recovery — a merely claimed card (now also
        // 思考中 from the receiving instant) or a backup-model card
        // does not.
        ["requesting", "stage", "review"].includes(lead.task.phase)
          && !isSameSeatFallbackTask(key, lead.task), opts);
    } else if (!onlyIfOtherRunning) {
      // Fault fallback records 受阻 even while another card is active:
      // aggregation presents the fault until recovery is proven.
      const bubble = fallbackBubble === "等你派活"
        ? MEMBERS.find((m) => m.key === key)?.defaultBubble ?? ""
        : fallbackBubble;
      await setBridgeMemberStatus(ctx, [key], fallbackStatus, bubble,
        actor, note, true, excludeTaskId, errorCode, errorMessage,
        clearFault ?? ((fallbackStatus === "thinking" || fallbackStatus === "working"
          || fallbackStatus === "done")
          && !taskRows.some((t) => t.id === excludeTaskId
            && isSameSeatFallbackTask(key, t))), opts);
    }
  }
}

// A board card was issued/re-issued but the member has not received
// it yet: 空闲 with a queue bubble （已接单，等待调用）. The bridge
// claim is the receiving instant — 思考中 from there through the
// whole pure-text exchange (phase=requesting per round; a stage
// text result never flips to 工作中）; phase=stage only while a
// skill truly executes （画图/写代码/转写/跑工具）, skill end back
// to 思考中 output or 已完成 (45s) on delivery, fault to 受阻.
// A member already active on another card keeps that status
// (aggregation in office()); manual locks never change.
// 智能派活 resolves its pick here so the picked member shows the
// queued task immediately too.
async function markDispatchedQueued(
  ctx: Ctx, assigneeKey: string | null, title: string,
  actor: Actor, note: string, excludeTaskId?: number,
  before?: StatusSnapshot,
) {
  if (!assigneeKey) return;
  let key = assigneeKey;
  if (key === "auto") {
    const pick = resolveAutoAssignee(await office(ctx));
    if (!pick) return;
    key = pick.key;
  }
  const db = ctx.db<typeof schema>();
  const taskRows = await db.select().from(schema.tasks);
  const autoBlockedKeys = new Set<string>(
    (await office(ctx)).members.filter((m) => m.autoBlocked).map((m) => m.key),
  );
  for (const k of memberKeysFor(key)) {
    // Auto-fault 受阻 members keep their 受阻 presentation; the
    // bridge tick reassigns their queued work to a backup/idle
    // member instead of a queue bubble masking the fault.
    if (autoBlockedKeys.has(k)) continue;
    const active = activeTasksFor(k, taskRows).some((t) =>
      t.id !== excludeTaskId
      && ["claimed", "requesting", "stage", "review"].includes(t.phase));
    if (active) continue;
    await setBridgeMemberStatus(ctx, [k], "idle",
      key === "all" ? `协同处理已接单，等待调用：${title}` : `已接单，等待调用：${title}`,
      actor, note, true, excludeTaskId ?? null, undefined, undefined,
      undefined, before ? { before } : undefined);
  }
}

function memberKeysFor(assigneeKey: string | null): string[] {
  if (!assigneeKey) return [];
  if (assigneeKey === "all") return MEMBERS.map((m) => m.key);
  return [assigneeKey];
}

// ===== Token浪费中心真数据 + 每人长期记忆 (user rule 2026-12-28) =====
// Tool calls are recorded only when a real call happened
// (recordToolCall / updateTaskProgress toolCall); token counts the
// channel never reported stay null = 未记录 and never enter a
// total. Memories are isolated per memberKey at the data layer:
// every read filters by memberKey, dispatch brings back only the
// dispatched member's own memories.
type ToolCallRow = typeof schema.toolCalls.$inferSelect;
type MemoryRow = typeof schema.memberMemories.$inferSelect;
type MemorySource = z.infer<typeof memorySourceEnum>;
const MEMORY_SOURCE_LABELS: Record<MemoryRow["source"], string> = {
  correction: "用户纠正", preference: "偏好", pitfall: "踩坑", lesson: "教训",
  user_correction: "用户纠正", task_result: "任务结果", self_note: "自记",
};
// Importance score 0-100 = source base （纠正 75 > 踩坑 65 > 教训
// 55 > 偏好 50; legacy 用户纠正 75/任务结果 50/自记 30 keep their
// old bases so existing rows never rescore) + reference bonus
// 10*log2(1+refs) capped at 30 (log growth: 1 ref +10, 3 refs
// +20, 7 refs +30) - recency decay 0.4/day since last referenced
// (or created), capped at 35. ≥80 高价值 (a fresh 纠正 needs one
// reference), ≤20 建议归档 (an unreferenced 偏好/教训 decays there
// over ~2-3 months). Recomputed on every read so decay is always
// current; the stored column is refreshed on write/reference.
// Per-member cap 100 still auto-archives the lowest-scored.
const MEMORY_SOURCE_BASE: Record<MemoryRow["source"], number> = {
  correction: 75, pitfall: 65, lesson: 55, preference: 50,
  user_correction: 75, task_result: 50, self_note: 30,
};
const MEMORY_CAP_PER_MEMBER = 100;
function memoryScore(
  row: Pick<MemoryRow, "source" | "referenceCount" | "createdAt" | "lastReferencedAt">,
  nowMs: number,
): number {
  const refBonus = Math.min(30, 10 * Math.log2(1 + row.referenceCount));
  const anchor = (row.lastReferencedAt ?? row.createdAt).getTime();
  const ageDays = Math.max(0, (nowMs - anchor) / 86_400_000);
  const decay = Math.min(35, ageDays * 0.4);
  const score = MEMORY_SOURCE_BASE[row.source] + refBonus - decay;
  return Math.round(Math.min(100, Math.max(0, score)) * 10) / 10;
}
function memoryView(row: MemoryRow, nowMs: number) {
  const importanceScore = memoryScore(row, nowMs);
  return {
    id: row.id, memberKey: row.memberKey,
    memberName: MEMBERS.find((m) => m.key === row.memberKey)?.name ?? row.memberKey,
    content: row.content, source: row.source,
    sourceLabel: MEMORY_SOURCE_LABELS[row.source],
    importanceScore,
    level: (importanceScore >= 80 ? "high"
      : importanceScore <= 20 ? "archive_suggested" : "normal") as
      "high" | "normal" | "archive_suggested",
    referenceCount: row.referenceCount, taskId: row.taskId,
    createdAt: row.createdAt.toISOString(),
    lastReferencedAt: row.lastReferencedAt ? row.lastReferencedAt.toISOString() : null,
    archived: row.archived,
  };
}
// Insert a memory, deduping identical unarchived content for the
// same member (a repeat bumps referenceCount + freshness instead
// of a duplicate row), then enforce the per-member cap by
// archiving the lowest-scored overflow.
async function upsertMemory(ctx: Ctx, entry: {
  memberKey: string; content: string; source: MemorySource; taskId?: number | null;
}): Promise<{ id: number; deduped: boolean; importanceScore: number }> {
  const db = ctx.db<typeof schema>();
  const now = new Date();
  const content = entry.content.trim().slice(0, 500);
  const [existing] = await db.select().from(schema.memberMemories)
    .where(and(
      eq(schema.memberMemories.memberKey, entry.memberKey),
      eq(schema.memberMemories.content, content),
      eq(schema.memberMemories.archived, false),
    )).limit(1);
  if (existing) {
    const referenceCount = existing.referenceCount + 1;
    const importanceScore = memoryScore(
      { ...existing, referenceCount, lastReferencedAt: now }, now.getTime());
    await db.update(schema.memberMemories)
      .set({ referenceCount, lastReferencedAt: now, importanceScore })
      .where(eq(schema.memberMemories.id, existing.id));
    return { id: existing.id, deduped: true, importanceScore };
  }
  const importanceScore = memoryScore(
    { source: entry.source, referenceCount: 0, createdAt: now, lastReferencedAt: null },
    now.getTime());
  const [row] = await db.insert(schema.memberMemories).values({
    memberKey: entry.memberKey, content, source: entry.source,
    importanceScore, referenceCount: 0, taskId: entry.taskId ?? null,
    createdAt: now, lastReferencedAt: null, archived: false,
  }).returning({ id: schema.memberMemories.id });
  if (!row) throw new Error("记忆写入失败，请重试");
  const active = await db.select().from(schema.memberMemories)
    .where(and(
      eq(schema.memberMemories.memberKey, entry.memberKey),
      eq(schema.memberMemories.archived, false),
    ));
  if (active.length > MEMORY_CAP_PER_MEMBER) {
    const overflow = active
      .map((r) => ({ id: r.id, score: memoryScore(r, now.getTime()) }))
      .sort((a, b) => a.score - b.score)
      .slice(0, active.length - MEMORY_CAP_PER_MEMBER);
    for (const o of overflow) {
      await db.update(schema.memberMemories)
        .set({ archived: true })
        .where(eq(schema.memberMemories.id, o.id));
    }
  }
  return { id: row.id, deduped: false, importanceScore };
}
// Task completions no longer settle 流水账 memories (user rule
// 2026-12-28): memory holds only 纠正/偏好/踩坑/教训 written via
// addMemberMemory. The asset library still settles every real
// completion; NOT_CALLED_RE is its fake-credit guard — a card
// closed without a real call （代关 / 未调用注明） settles nothing.
const NOT_CALLED_RE = /未真实调用|未调用|没有调用|未发出调用|未执行|代关|代为关闭|未派发/;
// Members with a recorded real tool/model call on this card —
// hard evidence of execution for the fake-memory guard.
async function toolCallMemberKeys(ctx: Ctx, taskId: number): Promise<string[]> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select({ memberKey: schema.toolCalls.memberKey })
    .from(schema.toolCalls).where(eq(schema.toolCalls.taskId, taskId));
  return [...new Set(rows.map((r) => r.memberKey))];
}
// Dispatch带入： the dispatched member's Top-N unarchived memories
// by current score; returned memories count as referenced
// (referenceCount+1, lastReferencedAt=now) when touch=true. Each
// memory stays tagged with its owner — for 协同处理 $un passes
// each member only her own, never another member's.
async function topMemoriesForDispatch(
  ctx: Ctx, keys: string[], perMember: number, touch: boolean,
) {
  const db = ctx.db<typeof schema>();
  const now = new Date();
  const out: ReturnType<typeof memoryView>[] = [];
  for (const key of keys) {
    const rows = await db.select().from(schema.memberMemories)
      .where(and(
        eq(schema.memberMemories.memberKey, key),
        eq(schema.memberMemories.archived, false),
      ));
    const top = rows
      .sort((a, b) => memoryScore(b, now.getTime()) - memoryScore(a, now.getTime())
        || b.id - a.id)
      .slice(0, perMember);
    for (const row of top) {
      if (touch) {
        const referenceCount = row.referenceCount + 1;
        const importanceScore = memoryScore(
          { ...row, referenceCount, lastReferencedAt: now }, now.getTime());
        await db.update(schema.memberMemories)
          .set({ referenceCount, lastReferencedAt: now, importanceScore })
          .where(eq(schema.memberMemories.id, row.id));
        out.push(memoryView(
          { ...row, referenceCount, lastReferencedAt: now, importanceScore },
          now.getTime()));
      } else {
        out.push(memoryView(row, now.getTime()));
      }
    }
  }
  return out;
}
// Real call timing for the ledger (user rule 2026-12-28: 记账必须
// 带真实时长）. Accepts startedAt+endedAt, or durationMs with
// either endpoint, or durationMs alone (ends at record time).
// Nothing supplied = duration 未记录 (endedAt null), never a
// fabricated number. Contradictory inputs are rejected.
function resolveCallTimes(input: {
  startedAt?: string; endedAt?: string; durationMs?: number;
}): { startedAt: Date; endedAt: Date | null; durationMs: number | null } {
  const started = input.startedAt ? new Date(input.startedAt) : null;
  const ended = input.endedAt ? new Date(input.endedAt) : null;
  if ((started && Number.isNaN(started.getTime()))
    || (ended && Number.isNaN(ended.getTime()))) {
    throw new Error("时间格式不正确，请用 ISO 时间");
  }
  const dur = input.durationMs;
  if (started && ended) {
    const diff = ended.getTime() - started.getTime();
    if (diff < 0) throw new Error("结束时间不能早于开始时间");
    if (dur != null && Math.abs(diff - dur) > 1000) {
      throw new Error("durationMs 与 startedAt/endedAt 不一致，请只填真实测得的一组");
    }
    return { startedAt: started, endedAt: ended, durationMs: diff };
  }
  if (dur != null) {
    if (started) {
      return {
        startedAt: started,
        endedAt: new Date(started.getTime() + dur), durationMs: dur,
      };
    }
    const end = ended ?? new Date();
    return {
      startedAt: new Date(end.getTime() - dur), endedAt: end, durationMs: dur,
    };
  }
  return { startedAt: started ?? new Date(), endedAt: ended, durationMs: null };
}
async function insertToolCall(ctx: Ctx, entry: {
  taskId: number | null; memberKey: string; toolName: string;
  startedAt: Date; endedAt: Date | null;
  status: "success" | "failed" | "retry";
  tokenCount: number | null; resultSummary: string;
  // Ledger provenance: who really executed + the real execution
  // path. Callers always pass both (derived from the
  // authenticated path when not stated); empty stays 未记录.
  executor?: string; permissionScope?: string;
}): Promise<number> {
  const db = ctx.db<typeof schema>();
  const [row] = await db.insert(schema.toolCalls).values({
    taskId: entry.taskId, memberKey: entry.memberKey,
    toolName: entry.toolName.slice(0, 120),
    startedAt: entry.startedAt, endedAt: entry.endedAt,
    status: entry.status, tokenCount: entry.tokenCount,
    resultSummary: entry.resultSummary.slice(0, 500),
    executor: (entry.executor ?? "").slice(0, 120),
    permissionScope: (entry.permissionScope ?? "").slice(0, 160),
  }).returning({ id: schema.toolCalls.id });
  if (!row) throw new Error("工具调用记录失败，请重试");
  return row.id;
}
function toolCallView(row: ToolCallRow) {
  return {
    id: row.id, taskId: row.taskId, memberKey: row.memberKey,
    memberName: MEMBERS.find((m) => m.key === row.memberKey)?.name ?? row.memberKey,
    toolName: row.toolName,
    startedAt: row.startedAt.toISOString(),
    endedAt: row.endedAt ? row.endedAt.toISOString() : null,
    status: row.status,
    durationMs: row.endedAt
      ? Math.max(0, row.endedAt.getTime() - row.startedAt.getTime()) : null,
    tokenCount: row.tokenCount, resultSummary: row.resultSummary,
    executor: row.executor, permissionScope: row.permissionScope,
  };
}
const TOKEN_STATS_SOURCE_NOTE =
  "全部统一为全部已记录历史口径：调用/成功/失败/重试/平均时长/token 来自已记录的工具调用；派活/任务完成/失败受阻/平均任务时长来自当前看板与状态日志，加上每次清理（30分钟自动清除/手动清空）前归档的计数，不受清理影响、只增不减；未记录 token/时长不计入合计与平均，绝不估算。";
// All-history archive folded in before any clear deletes the
// source rows (see STATS_ARCHIVE_SETTINGS_KEY). Counts only ever
// grow; a card still on the board counts from the board, once
// cleared it counts from here — never both, never neither.
type StatsArchiveEntry = {
  dispatched: number; completedTasks: number; failedTasks: number;
  blockedEvents: number; taskDurationTotalMs: number;
  taskDurationCount: number;
};
type StatsArchive = Record<string, StatsArchiveEntry>;
const emptyArchiveEntry = (): StatsArchiveEntry => ({
  dispatched: 0, completedTasks: 0, failedTasks: 0, blockedEvents: 0,
  taskDurationTotalMs: 0, taskDurationCount: 0,
});
async function loadStatsArchive(ctx: Ctx): Promise<StatsArchive> {
  const db = ctx.db<typeof schema>();
  const [row] = await db.select().from(schema.settings)
    .where(eq(schema.settings.key, STATS_ARCHIVE_SETTINGS_KEY)).limit(1);
  if (!row) return {};
  try {
    const parsed = JSON.parse(row.value) as Record<string, Partial<StatsArchiveEntry>>;
    const out: StatsArchive = {};
    for (const m of MEMBERS) {
      const e = parsed[m.key];
      if (!e) continue;
      const num = (v: unknown) =>
        typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
      out[m.key] = {
        dispatched: num(e.dispatched),
        completedTasks: num(e.completedTasks),
        failedTasks: num(e.failedTasks),
        blockedEvents: num(e.blockedEvents),
        taskDurationTotalMs: num(e.taskDurationTotalMs),
        taskDurationCount: num(e.taskDurationCount),
      };
    }
    return out;
  } catch {
    return {};
  }
}
// Fold rows about to be deleted into the archive. Task rows carry
// dispatched/completed/failed/duration per assignee （协同处理
// counts for each of the six, same as the live aggregate); status
// rows carry 受阻 events. No-op when nothing is being deleted.
async function archiveDeletedStats(
  ctx: Ctx,
  taskRows: Pick<TaskRow, "assigneeKey" | "status" | "executionState" | "startedAt" | "completedAt">[],
  statusRows: { memberKey: string; toStatus: string }[],
): Promise<void> {
  if (!taskRows.length && !statusRows.length) return;
  const archive = await loadStatsArchive(ctx);
  const entry = (key: string) => archive[key] ?? (archive[key] = emptyArchiveEntry());
  for (const t of taskRows) {
    for (const key of memberKeysFor(t.assigneeKey)) {
      if (!MEMBERS.some((m) => m.key === key)) continue;
      const e = entry(key);
      e.dispatched += 1;
      if (t.status === "done") e.completedTasks += 1;
      if (t.executionState === "failed") e.failedTasks += 1;
      if (t.status === "done" && t.startedAt && t.completedAt) {
        e.taskDurationTotalMs += Math.max(0,
          t.completedAt.getTime() - t.startedAt.getTime());
        e.taskDurationCount += 1;
      }
    }
  }
  for (const l of statusRows) {
    if (l.toStatus === "recovering"
      && MEMBERS.some((m) => m.key === l.memberKey)) {
      entry(l.memberKey).blockedEvents += 1;
    }
  }
  const db = ctx.db<typeof schema>();
  const now = new Date();
  await db.insert(schema.settings)
    .values({
      key: STATS_ARCHIVE_SETTINGS_KEY,
      value: JSON.stringify(archive), updatedAt: now,
    })
    .onConflictDoUpdate({
      target: schema.settings.key,
      set: { value: JSON.stringify(archive), updatedAt: now },
    });
}
function aggregateTokenStats(
  taskRows: TaskRow[],
  toolCallRows: ToolCallRow[],
  statusLogRows: { memberKey: string; toStatus: string }[],
  archive: StatsArchive = {},
) {
  const members = MEMBERS.map((m) => {
    const calls = toolCallRows.filter((c) => c.memberKey === m.key);
    const success = calls.filter((c) => c.status === "success").length;
    const failed = calls.filter((c) => c.status === "failed").length;
    const retry = calls.filter((c) => c.status === "retry").length;
    const durations = calls
      .filter((c) => c.endedAt)
      .map((c) => Math.max(0, (c.endedAt as Date).getTime() - c.startedAt.getTime()));
    const recorded = calls.filter((c) => c.tokenCount != null);
    const mine = taskRows.filter(
      (t) => t.assigneeKey === m.key || t.assigneeKey === "all");
    const taskDurations = mine
      .filter((t) => t.status === "done" && t.startedAt && t.completedAt)
      .map((t) => Math.max(0,
        (t.completedAt as Date).getTime() - (t.startedAt as Date).getTime()));
    const avg = (xs: number[]) => xs.length
      ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null;
    // Live board/log counts + archived counts from before past
    // clears = the same 全部已记录历史 window as the call ledger.
    const arch = archive[m.key] ?? emptyArchiveEntry();
    const durationTotal = arch.taskDurationTotalMs
      + taskDurations.reduce((a, b) => a + b, 0);
    const durationCount = arch.taskDurationCount + taskDurations.length;
    return {
      memberKey: m.key, memberName: m.name,
      calls: calls.length, success, failed, retry,
      wasteRate: calls.length ? (failed + retry) / calls.length : null,
      avgDurationMs: avg(durations),
      tokenTotal: recorded.length
        ? recorded.reduce((a, c) => a + (c.tokenCount ?? 0), 0) : null,
      tokenRecordedCalls: recorded.length,
      tokenUnrecordedCalls: calls.length - recorded.length,
      dispatched: arch.dispatched + mine.length,
      completedTasks: arch.completedTasks
        + mine.filter((t) => t.status === "done").length,
      failedTasks: arch.failedTasks
        + mine.filter((t) => t.executionState === "failed").length,
      blockedEvents: arch.blockedEvents + statusLogRows.filter(
        (l) => l.memberKey === m.key && l.toStatus === "recovering").length,
      avgTaskDurationMs: durationCount
        ? Math.round(durationTotal / durationCount) : null,
    };
  });
  return {
    members, totalCalls: toolCallRows.length,
    sourceNote: TOKEN_STATS_SOURCE_NOTE,
  };
}

// ===== 通道健康 / 成果资料库 =====
// (user rule 2026-12-28). Everything below aggregates REAL
// records only: the tool_calls ledger (never auto-cleared), the
// current board + all-history archive, and the status/task logs
// (30-minute auto-clear bounds them to recent history by
// construction). Unrecorded stays 未记录； no quota percentage,
// quota figure is ever fabricated.
const RATE_LIMIT_RE = /429|rate.?limit|限流|too many requests/i;
function isRateLimitedCall(c: ToolCallRow): boolean {
  return RATE_LIMIT_RE.test(`${c.toolName} ${c.resultSummary}`);
}
// 通道健康： per member (+ per recorded toolName channel) success /
// failure / retry-or-429 rates from the call ledger, all recorded
// history. Thresholds (user rule): 成功率 <95% 警告、<85% 严重；
// 重试/429率 >5% 警告、>15% 严重. Sample size ships with every
// rate so a 1-of-4 severe reads as exactly that. No free channel
// reports a quota limit to this space, so quota is always
// 配额未记录 — never an invented usage percentage. Alert rows
// name the same-seat backup to reassign to.
function aggregateChannelHealth(toolCallRows: ToolCallRow[]) {
  const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
  const members = MEMBERS.map((m) => {
    const calls = toolCallRows.filter((c) => c.memberKey === m.key);
    const success = calls.filter((c) => c.status === "success").length;
    const failed = calls.filter((c) => c.status === "failed").length;
    const retry = calls.filter((c) => c.status === "retry").length;
    const retry429 = calls.filter(
      (c) => c.status === "retry" || isRateLimitedCall(c)).length;
    const failures = calls.filter((c) => c.status !== "success");
    const lastFailure = failures.length
      ? failures.reduce((a, c) =>
          c.startedAt.getTime() > a.startedAt.getTime() ? c : a)
      : null;
    const successRate = calls.length ? success / calls.length : null;
    const failureRate = calls.length ? failed / calls.length : null;
    const retry429Rate = calls.length ? retry429 / calls.length : null;
    const reasons: string[] = [];
    // Severity rank: 0 ok / 1 warn / 2 severe (numeric so the
    // closure assignments below stay visible to the typechecker).
    let rank = 0;
    const raise = (next: "warn" | "severe", reason: string) => {
      reasons.push(reason);
      rank = Math.max(rank, next === "severe" ? 2 : 1);
    };
    if (successRate != null && successRate < 0.85) {
      raise("severe", `成功率 ${pct(successRate)}（${success}/${calls.length}）低于 85%`);
    } else if (successRate != null && successRate < 0.95) {
      raise("warn", `成功率 ${pct(successRate)}（${success}/${calls.length}）低于 95%`);
    }
    if (retry429Rate != null && retry429Rate > 0.15) {
      raise("severe", `重试/429率 ${pct(retry429Rate)}（${retry429}/${calls.length}）高于 15%`);
    } else if (retry429Rate != null && retry429Rate > 0.05) {
      raise("warn", `重试/429率 ${pct(retry429Rate)}（${retry429}/${calls.length}）高于 5%`);
    }
    const byChannel = new Map<string, ToolCallRow[]>();
    for (const c of calls) {
      const list = byChannel.get(c.toolName) ?? [];
      list.push(c);
      byChannel.set(c.toolName, list);
    }
    const channels = [...byChannel.entries()].map(([toolName, rows]) => {
      const chFailures = rows.filter((c) => c.status !== "success");
      const chLast = chFailures.length
        ? chFailures.reduce((a, c) =>
            c.startedAt.getTime() > a.startedAt.getTime() ? c : a)
        : null;
      const chSuccess = rows.filter((c) => c.status === "success").length;
      return {
        toolName, calls: rows.length, success: chSuccess,
        failed: rows.filter((c) => c.status === "failed").length,
        retry: rows.filter((c) => c.status === "retry").length,
        successRate: rows.length ? chSuccess / rows.length : null,
        lastFailureAt: chLast ? chLast.startedAt.toISOString() : null,
      };
    }).sort((a, b) => b.calls - a.calls);
    const level: "ok" | "warn" | "severe" | "none" = !calls.length
      ? "none" : rank >= 2 ? "severe" : rank >= 1 ? "warn" : "ok";
    const fallback = level === "warn" || level === "severe"
      ? sameSeatBackup(m.key, "", "")?.label ?? ""
      : "";
    return {
      memberKey: m.key, memberName: m.name, channel: DETAILS[m.key].channel,
      calls: calls.length, success, failed, retry,
      successRate, failureRate,
      retry429Count: retry429, retry429Rate,
      lastFailureAt: lastFailure ? lastFailure.startedAt.toISOString() : null,
      level, reasons,
      quotaNote: "配额未记录",
      fallbackSuggestion: fallback
        ? `建议改派备用：${fallback}`
        : level === "warn" || level === "severe"
          ? "建议暂停新派活，确认通道恢复后再派"
          : "",
      channels,
    };
  });
  return {
    members,
    alertCount: members.filter((x) => x.level === "warn" || x.level === "severe").length,
    severeCount: members.filter((x) => x.level === "severe").length,
  };
}
// 成果资料库 + RAG (user rule 2026-12-28): keyword retrieval over
// title/tags/summary/body with field weights （标题×5 标签×4
// 摘要×2 正文×1, per-keyword occurrences capped so one repeated
// word cannot dominate). Chinese text has no word boundaries, so
// CJK runs contribute the whole run plus its bigrams; latin/digit
// runs contribute whole tokens. Dispatch brings back the Top3
// assets matching the task title and bumps their referenceCount.
type AssetRow = typeof schema.assets.$inferSelect;
type AssetType = z.infer<typeof assetTypeEnum>;
const ASSET_TYPE_LABELS: Record<AssetType, string> = {
  task_result: "任务成果", report: "报告", plan: "方案",
  prompt: "提示词", doc: "文档", other: "其他",
};
function assetView(row: AssetRow, opts?: { body?: boolean; score?: number }) {
  return {
    id: row.id, title: row.title, type: row.type,
    typeLabel: ASSET_TYPE_LABELS[row.type],
    sourceTaskId: row.sourceTaskId,
    authorMemberKey: row.authorMemberKey,
    authorName: row.authorName
      || (row.authorMemberKey
        ? MEMBERS.find((m) => m.key === row.authorMemberKey)?.name
          ?? row.authorMemberKey
        : ""),
    summary: row.summary, tags: row.tags,
    referenceCount: row.referenceCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    ...(opts?.body ? { body: row.body } : {}),
    ...(opts?.score != null ? { score: opts.score } : {}),
  };
}
function assetKeywords(text: string): string[] {
  const out = new Set<string>();
  const lower = text.toLowerCase();
  for (const token of lower.split(/[^a-z0-9一-鿿]+/)) {
    if (!token) continue;
    if (/^[a-z0-9]+$/.test(token)) {
      if (token.length >= 2) out.add(token);
      continue;
    }
    // CJK run (possibly mixed): whole run when short, plus every
    // bigram so 验收门禁 matches 门禁/验收 queries and vice versa.
    const cjk = token.replace(/[^一-鿿]/g, "");
    if (cjk.length >= 2 && cjk.length <= 8) out.add(cjk);
    for (let i = 0; i + 2 <= cjk.length; i += 1) {
      out.add(cjk.slice(i, i + 2));
    }
    for (const part of token.split(/[一-鿿]+/)) {
      if (part.length >= 2) out.add(part);
    }
  }
  return [...out].slice(0, 60);
}
function assetScore(row: AssetRow, keywords: string[]): number {
  if (!keywords.length) return 0;
  const fields: [string, number][] = [
    [row.title.toLowerCase(), 5],
    [row.tags.toLowerCase(), 4],
    [row.summary.toLowerCase(), 2],
    [row.body.toLowerCase(), 1],
  ];
  let score = 0;
  for (const kw of keywords) {
    for (const [text, weight] of fields) {
      let hits = 0;
      let idx = text.indexOf(kw);
      while (idx >= 0 && hits < 3) {
        hits += 1;
        idx = text.indexOf(kw, idx + kw.length);
      }
      score += hits * weight;
    }
  }
  return score;
}
async function searchAssetRows(
  ctx: Ctx, query: string, limit: number,
): Promise<{ row: AssetRow; score: number }[]> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.assets)
    .orderBy(desc(schema.assets.updatedAt), desc(schema.assets.id));
  const keywords = assetKeywords(query);
  if (!keywords.length) {
    return rows.slice(0, limit).map((row) => ({ row, score: 0 }));
  }
  return rows
    .map((row) => ({ row, score: assetScore(row, keywords) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score
      || b.row.referenceCount - a.row.referenceCount
      || b.row.id - a.row.id)
    .slice(0, limit);
}
// Card completion auto-沉淀 into the asset library: ONE asset per
// card (deduped by sourceTaskId; re-completion refreshes
// summary/body/tags and keeps referenceCount). Only real
// execution settles — callers pass the same evidence keys as the
// memory settle, or an explicit fallback author label for a
// same-seat backup delivery (authorMemberKey stays null, never
// fake credit to the blocked primary). Empty result settles
// nothing.
async function settleTaskAsset(
  ctx: Ctx,
  task: { id: number; title: string },
  resultText: string,
  author: { keys: string[]; fallbackName?: string },
): Promise<void> {
  const body = resultText.trim().slice(0, 8000);
  if (!body) return;
  if (!author.keys.length && !author.fallbackName) return;
  if (!author.keys.length && NOT_CALLED_RE.test(body)) return;
  const db = ctx.db<typeof schema>();
  const now = new Date();
  const summary = body.replace(/\s+/g, " ").slice(0, 160);
  const tags = assetKeywords(task.title).slice(0, 6).join(" ");
  const authorMemberKey = author.keys[0] ?? null;
  const authorName = author.keys.length
    ? author.keys
        .map((k) => MEMBERS.find((m) => m.key === k)?.name ?? k)
        .join("、")
    : author.fallbackName ?? "";
  const [existing] = await db.select().from(schema.assets)
    .where(eq(schema.assets.sourceTaskId, task.id)).limit(1);
  if (existing) {
    await db.update(schema.assets).set({
      title: task.title.slice(0, 120), summary, body, tags,
      authorMemberKey, authorName, updatedAt: now,
    }).where(eq(schema.assets.id, existing.id));
    return;
  }
  await db.insert(schema.assets).values({
    title: task.title.slice(0, 120), type: "task_result",
    sourceTaskId: task.id, authorMemberKey, authorName,
    summary, body, tags, referenceCount: 0,
    createdAt: now, updatedAt: now,
  });
}
// Dispatch带入成果： Top3 assets matching the task title keywords;
// returned assets count as referenced when touch=true (fresh
// dispatch only — a blocked/idempotent re-dispatch brings nothing
// into context and bumps nothing, same as member memories).
async function topAssetsForDispatch(
  ctx: Ctx, title: string, touch: boolean,
) {
  const hits = await searchAssetRows(ctx, title, 3);
  const db = ctx.db<typeof schema>();
  const out: ReturnType<typeof assetView>[] = [];
  for (const { row, score } of hits) {
    if (score <= 0) continue;
    if (touch) {
      const referenceCount = row.referenceCount + 1;
      await db.update(schema.assets)
        .set({ referenceCount })
        .where(eq(schema.assets.id, row.id));
      out.push(assetView({ ...row, referenceCount }, { body: true, score }));
    } else {
      out.push(assetView(row, { body: true, score }));
    }
  }
  return out;
}

// How the background agent must reach each resident. Only the user's
// long-term free channels; any payment/card/top-up prompt is a hard stop.
const CALL_GUIDE: Record<string, string> = {
  sun: "$un 本体（项目经理）：由你亲自完成统筹类任务，不要转派给其他成员冒充；需要专业产出时如实说明并给出你的统筹结果。",
  "ms-deepseek": "DeepSeek-V4.1-Flash（算法工程师）：通过魔搭 ModelScope 连接器调用 DeepSeek，只用免费魔粒。",
  "groq-qwen": "Qwen 3.8 27B + Qwen4-35B-A3B（软件开发工程师 / 技术文档工程师，阿里巴巴）：按任务能力选模型——写改代码、功能实现通过 Groq 连接器调用 Qwen 3.8 27B；中文长文理解、技术文档通过魔搭 ModelScope 连接器调用 Qwen4-35B-A3B（只用免费魔粒）。同一任务两个能力都需要时，在同一张任务卡里先后调用两个模型接力完成（通常先用 Qwen4-35B-A3B 读懂长文档，再用 Qwen 3.8 27B 落地实现），结果里分别注明两个模型的产出。只用免费通道。",
  "groq-oss": "GPT-OSS 120B + Whisper（软件测试工程师 / 语音识别工程师，OpenAI）：按任务能力选模型——独立审查、找错、复核通过 Groq 连接器调用 GPT-OSS 120B；语音转写通过 Groq 连接器调用 Whisper。同一任务两者都需要时先后调用（先 Whisper 转写，再 GPT-OSS 120B 审查转写稿），结果里分别注明。只用免费通道。",
  gemma: "Gemma 4 26B（数据分析师）：通过 Cloudflare Workers AI 连接器调用 Gemma 4 26B，只用 Workers Free 免费额度；任务拆小逐项处理。",
  glm: "GLM-4.6V-Flash（视觉设计师）：通过智谱连接器调用 GLM-4.6V-Flash，只用免费通道；任务需要图片但看板没有提供图片时，调用 bridge_fail 如实说明缺图片，不要编造看图结果。",
};

function bridgePrompt(
  task: typeof schema.tasks.$inferSelect,
  data?: OfficeData,
): string {
  const isAll = task.assigneeKey === "all";
  const member = MEMBERS.find((m) => m.key === task.assigneeKey);
  const original = task.originalAssigneeKey
    ? MEMBERS.find((m) => m.key === task.originalAssigneeKey) : undefined;
  const autoBlockedMembers = (data?.members ?? []).filter((m) => m.autoBlocked);
  const fallbackGuide = task.actualExecutor && original
    ? sameSeatBackup(original.key, "", `${task.title} ${task.detail}`)?.guide
    : undefined;
  const reviewMember = task.primaryReviewState === "running"
    ? MEMBERS.find((m) => m.key === (task.primaryReviewMemberKey ?? task.assigneeKey))
    : undefined;
  const who = reviewMember
    ? `主力复核（不是重做整单）：备用模型（${task.actualExecutor || "改派执行者"}）已在主力${reviewMember.name}受阻期间完成当前任务，主力已恢复，现在由主力${reviewMember.name}本人检查满意度。\n调用方式：${CALL_GUIDE[reviewMember.key] ?? "由 $un 亲自完成。"}（只调用主力模型，不要再调用备用模型。）\n把原任务、验收标准和下面「备用模型已完成的结果」一并交给主力${reviewMember.name}，请它明确判断：满意就确认交付并说明理由；不满意就由主力${reviewMember.name}自己修改，给出修改后的最终交付（不要只列问题退回）。\n备用模型已完成的结果：\n${task.result || "（备用结果见备注）"}\n写回 result 必须以「【主力复核结论】满意」或「【主力复核结论】不满意，已由主力修改」开头，随后给出最终交付全文，并注明原指派、备用实际执行者与主力复核者。phase 事件 step 以「主力复核中：」开头。`
    : isAll
    ? `协同处理：把任务按岗位拆给全体六人，逐个真实调用并汇总。\n${MEMBERS.map((m) => `- ${CALL_GUIDE[m.key]}`).join("\n")}${autoBlockedMembers.length ? `\n受阻改派（自动故障受阻、每30秒探活中）：${autoBlockedMembers.map((m) => `${m.name} 主模型受阻，不要调用主模型，其子任务改派备用模型「${m.fallbackExecutor}」执行（${sameSeatBackup(m.key, m.errorMessage, task.title)?.guide ?? ""}）；phase 事件仍带 memberKey="${m.key}"、step 写明实际执行的备用模型、executor 字段填备用模型名，结果里注明原指派与实际执行者。若原成员在备用执行中探活恢复，不抢占：备用先完成子任务，随后系统自动转主力复核满意度（满意确认，不满意主力自己修改）；你照常完成并写回，不要等待或改调主力。`).join("\n")}` : ""}`
    : task.actualExecutor && original && task.assigneeKey === original.key
      ? `原指派成员：${original.name}（${original.role}）主模型自动故障受阻、每30秒探活中，不要调用主模型。\n实际执行者（改派备用）：${task.actualExecutor}。\n调用方式：${fallbackGuide ?? CALL_GUIDE[task.assigneeKey ?? ""] ?? "由 $un 亲自完成。"}\n结果里注明原指派与实际执行者；phase 事件 step 以「备用模型工作中：」开头并写明实际执行者。若原成员在你执行中探活恢复，不抢占：你先完成当前任务并写回，随后系统自动转主力复核满意度（满意确认，不满意主力自己修改），不要等待或改调主力。`
      : task.actualExecutor && original
        ? `原指派成员：${original.name}（${original.role}）自动故障受阻、每30秒探活中。\n实际执行者（改派空闲成员）：${member?.name ?? task.assigneeKey}（${member?.role ?? ""}）。\n调用方式：${CALL_GUIDE[task.assigneeKey ?? ""] ?? "由 $un 亲自完成。"}\n结果里注明原指派与实际执行者；phase 事件 step 以「备用模型工作中：」开头并写明实际执行者。若原成员在你执行中探活恢复，不抢占：你先完成当前任务并写回，随后系统自动转主力复核满意度（满意确认，不满意主力自己修改），不要等待或改调主力。`
        : `指派成员：${member?.name ?? task.assigneeKey}（${member?.role ?? ""}）。\n调用方式：${CALL_GUIDE[task.assigneeKey ?? ""] ?? "由 $un 亲自完成。"}`;
  return `你是「Agent命运共同体」看板的自动派活执行 agent。用户在任务看板发出了下面这张任务卡，系统已原子领取（executionState=running），现在必须真实调用对应 AI 完成它，并把结果写回卡片。不要只在回复里说说，结果必须通过 action 写回。

任务卡 id=${task.id}
标题：${task.title}
备注/验收标准：${task.detail || "（无）"}${task.handoffNote ? `\n交接包（目标/已完成/待办/风险）：${task.handoffNote}` : ""}${task.rollbackNote ? `\n回滚点：${task.rollbackNote}（执行出问题时按回滚点恢复，不要硬撑）` : ""}
优先级：${PRIORITY_LABELS[task.priority]}${task.requiresReview ? "；本任务设有人工审核节点：你写回结果后会先进入待人工审核，用户通过才算完成，所以结果要写完整、可直接审核" : ""}${task.isKey ? `；本任务是关键任务，设有验收门禁：验收清单 ${parseChecklist(task.acceptanceChecklist).map((i, n) => `${n + 1}. ${i.label}`).join("；") || "（尚未设置）"}。结果必须逐项对清单交代；你 bridge_complete 写回后卡片会停在「待验收」，等清单全部勾选且 GPT 席/主人复核通过才关卡——bridge_complete 返回门禁未通过是正常停靠，结果已保存，不要重试写回、不要 bridge_fail` : ""}
${who}

铁律：
1. 只用长期免费 API；任一渠道出现付费、绑卡、充值、升级或额度购买要求，立即停用该渠道，调用 bridge_fail 写明原因，一分钱不花。
2. 必须真实调用上面指派的 AI（$un 本体任务除外），结果里注明实际调用的模型（双模型成员按能力选模型，同一任务需要两个能力时先后调用并分别注明）；不要冒充该 AI 自己编造它的回答。调用失败就如实 bridge_fail，不要假装完成。
3. 开始调用前先用 artifact.invoke_action 调 slug="${SPACE_SLUG}" 的 checkDispatch 确认成员状态：人工待命/受阻（manualOverride=true）是硬锁，不要发出调用、不要改派绕过，调 bridge_fail {id:${task.id}, claimToken:"${task.claimToken ?? ""}", error:"成员已人工待命/受阻，未发出调用", blocked:true}；自动故障受阻（autoBlocked=true）主模型每30秒探活中，不要调用主模型，按上面写明的改派备用模型/空闲成员执行（主力复核卡除外：复核只能由主力本人做，主力再次受阻时调 bridge_fail 说明等待主力恢复，不要改派备用复核）。
4. 状态按活动种类分（2026-12-27 新定义），靠 updateTaskProgress 的 phase+activity 事件采集。先分清这张卡在干什么：纯文本往来（咨询、建议、方案、审查意见、汇总、接力讨论）全程「思考中」——从派任务/成员收到任务的一瞬间起，思考和输出结果都算思考中，多轮文本接力始终思考中，阶段文本结果返回也绝不切工作中；真调用技能干活（画图/改图、写代码落地、语音转写、跑工具执行/文件操作）才「工作中」，以技能开始/结束事件切换。报法：①纯文本：每次发出模型请求前调 updateTaskProgress {id:${task.id}, claimToken:"${task.claimToken ?? ""}", phase:"requesting", activity:"text", step:"正在调用<模型>，思考中"}；回复已回、还要接力/汇总/下一轮时仍报 phase:"requesting", activity:"text", step:"<模型>已输出，正在<下一步>（纯文本接力）"，或直接下一轮请求再报，禁止为文本阶段结果报 phase:"stage"；单次答复即交付的直接 bridge_complete，全程思考中→已完成。②技能执行：技能真正开始的那一刻调 updateTaskProgress {id:${task.id}, claimToken:"${task.claimToken ?? ""}", phase:"stage", activity:"skill", step:"技能执行中：<画图/写代码/转写/跑工具>（<模型>）"}（成员切工作中）；技能结束、回到文本输出/接力时报 phase:"requesting", activity:"text", step:"技能已结束，正在输出结果"（回思考中），或直接 bridge_complete 交付。混合任务（先文本讨论、再技能执行、再文本汇总）就按每段实际活动逐段切换，不要整单预先标工作中。协同处理逐个调用时带上 memberKey 指明当前成员（sun/ms-deepseek/groq-qwen/groq-oss/gemma/glm），每位成员按其子任务的活动种类报事件；改派备用模型执行的子任务另带 executor:"<备用模型名>"，让系统知道这不证明原主模型已恢复（探活继续）。双模型成员每次单独调用某个模型、以及接力切换时，step 写明当前模型（如「正在调用 Qwen4-35B-A3B 读长文，思考中」「技能执行中：Qwen 3.8 27B 写代码」），气泡同步显示。卡片 8 分钟没有任何进度更新或写回会被判定卡死并回收重新派发，旧令牌写回会被拒绝，长任务务必靠 phase 事件报平安。${task.claimAttempts > 1 ? `注意：这是第 ${task.claimAttempts} 次领取，前面的执行没有写回结果。` : ""}
5. 每次真实调用成员/工具后用 recordToolCall 记账（taskId=${task.id}、memberKey=被调用成员、status 如实、tokenCount 只填渠道真实报出数、executor=实际执行模型名、permissionScope=真实执行路径如「看板桥执行 agent 经领取令牌调用」），记账必须带真实时长：startedAt+endedAt 或 durationMs（真实测得，禁止估算）。空间内无真沙箱，工具执行由你（$un 侧）完成并登记账本，不要声称在沙箱内执行。完成后必须调用 artifact.invoke_action slug="${SPACE_SLUG}" action="bridge_complete" args={id:${task.id}, claimToken:"${task.claimToken ?? ""}", result:"完整结果（注明调用的模型；协同处理按六人分段汇总）", step:"已完成"}。失败则 action="bridge_fail" args={id:${task.id}, claimToken:"${task.claimToken ?? ""}", error:"失败原因", errorCode:"故障类型，如 api_error/timeout/payment_required/permission_denied/missing_input"}，成员会切受阻并记录故障类型、原因与时间，不要把失败伪装成完成或空闲。claimToken 是本次领取的一次性令牌，写回必须原样带上，不要外传。
6. 数数等开放式任务：按标题/备注的范围真实执行并给出实际数到/做到的结果，不要无限循环。`;
}

// A board work order the bridge owns: user-issued (manual) cards, plus
// legacy cards $un created through createTask before it routed through
// the bridge (source=dispatch but no dispatchKey — nobody is executing
// those). dispatchTask cards carry a dispatchKey and are $un's own real
// dispatch records; the bridge never respawns those.
function isBridgeTask(task: typeof schema.tasks.$inferSelect): boolean {
  return task.source === "manual" || !task.dispatchKey;
}

// Reclaim running board cards whose execution agent never wrote back.
// Returns how many cards were recovered (re-queued / paused / failed).
async function recoverStaleRunning(ctx: Ctx, actor: Actor): Promise<number> {
  const db = ctx.db<typeof schema>();
  const now = Date.now();
  const running = await db.select().from(schema.tasks)
    .where(eq(schema.tasks.executionState, "running"))
    .orderBy(asc(schema.tasks.createdAt), asc(schema.tasks.id));
  let recovered = 0;
  for (const task of running) {
    if (!isBridgeTask(task)) continue;
    // Manually completed while running (legacy rows from before manual
    // completion terminated execution): fix immediately, no stale wait.
    if (task.status === "done") {
      const [fixed] = await db.update(schema.tasks)
        .set({
          executionState: "done", claimedAt: null, claimToken: null,
          phase: "done", phaseAt: new Date(), completedAt: new Date(),
          step: "已手动标记完成，执行已终止", updatedAt: new Date(),
        })
        .where(and(
          eq(schema.tasks.id, task.id),
          eq(schema.tasks.executionState, "running"),
          eq(schema.tasks.updatedAt, task.updatedAt),
        ))
        .returning({ id: schema.tasks.id });
      if (fixed) recovered++;
      continue;
    }
    const lastActivity = Math.max(
      task.claimedAt?.getTime() ?? task.createdAt.getTime(),
      task.updatedAt.getTime(),
    );
    if (now - lastActivity < STALE_RUNNING_MS) continue;
    const keys = memberKeysFor(task.assigneeKey);
    // True pre-recovery status for the log from (the task row is
    // about to flip to paused/failed, which would re-derive the
    // member as 空闲/受阻 and falsify the from).
    const before = snapshot(await office(ctx));
    // User shelved it back to 待办 while it was running: the execution
    // is dead, so honor the shelving — pause, never re-dispatch.
    // Attempts exhausted: fail honestly instead of looping.
    // Otherwise: back to the queue; the same tick re-claims it below.
    const shelved = task.status === "todo";
    const exhausted = !shelved && task.claimAttempts >= MAX_CLAIM_ATTEMPTS;
    const executionState = shelved ? "paused" as const
      : exhausted ? "failed" as const : "pending" as const;
    const step = shelved
      ? "执行超时未写回，已回收并暂停；移到进行中重新发出"
      : exhausted
        ? `执行超时未写回，已自动重试${task.claimAttempts}次仍无结果，已停止重试`
        : `执行超时未写回，已回收，等待重新调用（第${task.claimAttempts + 1}次）`;
    // Version-guarded on updatedAt so a writeback landing concurrently
    // wins and this recovery becomes a no-op for that card.
    const [updated] = await db.update(schema.tasks)
      .set({
        source: "manual", executionState, step,
        ...(task.primaryReviewState === "running"
          ? { primaryReviewState: "pending" as const } : {}),
        phase: shelved ? "paused" as const : exhausted ? "failed" as const : "queued" as const,
        phaseAt: new Date(),
        ...(exhausted ? { errorCode: "execution_timeout", errorMessage: step } : {}),
        status: exhausted ? "todo" as const : task.status,
        claimedAt: null, claimToken: null,
        ...(exhausted
          ? { result: `执行超时未写回：后台执行 ${task.claimAttempts} 次都没有返回结果，已停止自动重试。编辑任务可重新发出。` }
          : {}),
        updatedAt: new Date(),
      })
      .where(and(
        eq(schema.tasks.id, task.id),
        eq(schema.tasks.executionState, "running"),
        eq(schema.tasks.updatedAt, task.updatedAt),
      ))
      .returning({ id: schema.tasks.id });
    if (!updated) continue;
    recovered++;
    await logTaskEvent(ctx, {
      taskId: task.id, taskTitle: task.title, event: "recovered", actor,
      detail: `系统回收卡死的「${task.title}」：${step}`,
    });
    if (executionState !== "pending") {
      // No longer executing: release the member(s), unless another
      // card (e.g. the seat's other model) is still running for them —
      // then stay 工作中 with the bubble on that call. Never override
      // 待命/受阻.
      // Shelved by the user -> 空闲； retries exhausted is a real
      // fault -> 受阻 with the timeout recorded, never fake 空闲.
      await releaseMemberAfterTask(ctx, keys,
        shelved ? "idle" : "recovering",
        shelved ? "任务已暂停" : `受阻：执行超时未写回，已重试${task.claimAttempts}次`,
        actor, `看板任务「${task.title}」执行超时回收`, task.id,
        false, exhausted ? "execution_timeout" : undefined,
        exhausted ? step : undefined, undefined, { before });
    }
  }
  if (recovered > 0) ctx.invalidateQueries();
  return recovered;
}

type BridgeTickResult = {
  claimed: boolean; taskId: number | null; assigneeKey: string | null;
  memberName: string; executionState: string; blockedCount: number;
  recoveredCount: number; message: string;
  probeMembers: string[]; reassigned: boolean;
};

// Pick who actually executes a card whose assignee is auto-fault
// 受阻： (0) the original member again if she has since recovered
// and the card failed under a fallback; (1) first reassignment =
// same-seat backup model; (2) later reassignment = best idle member
// by capability affinity, then any idle specialist, then a member
// in her 45s 已完成 window (free to take work). Blocked/manual-lock
// members and $un are never picked. Null = nobody available, the
// card waits for the next probe / a member freeing up.
function pickFallback(
  data: OfficeData, task: TaskRow, blockedKey: string,
): { assigneeKey: string; executorLabel: string } | null {
  const byKey = new Map<string, OfficeData["members"][number]>(
    data.members.map((m) => [m.key, m]),
  );
  const originalKey = task.originalAssigneeKey;
  if (originalKey && originalKey !== blockedKey) {
    const original = byKey.get(originalKey);
    if (original && !original.autoBlocked && !original.manualOverride
      && original.status !== "recovering") {
      return { assigneeKey: originalKey, executorLabel: "" };
    }
  }
  if (task.fallbackCount === 0) {
    const member = byKey.get(blockedKey);
    const backup = sameSeatBackup(
      blockedKey,
      `${member?.errorMessage ?? ""} ${task.errorMessage} ${task.step}`,
      `${task.title} ${task.detail}`,
    );
    if (backup) return { assigneeKey: blockedKey, executorLabel: backup.label };
  }
  const order = FALLBACK_MEMBER_ORDER[blockedKey] ?? [];
  const usable = (key: string) => {
    const m = byKey.get(key);
    return m && key !== blockedKey && key !== "sun"
      && !m.autoBlocked && !m.manualOverride && m.status !== "recovering"
      ? m : undefined;
  };
  for (const wanted of ["idle", "done"] as const) {
    for (const key of order) {
      const m = usable(key);
      if (m && m.status === wanted) {
        return { assigneeKey: key, executorLabel: `${m.name}（空闲改派）` };
      }
    }
    const any = data.members
      .filter((m) => usable(m.key) && m.status === wanted)
      .sort((a, b) => a.load - b.load)[0];
    if (any) return { assigneeKey: any.key, executorLabel: `${any.name}（空闲改派）` };
  }
  return null;
}

// Atomically reassign a pending/blocked/failed card away from its
// auto-blocked assignee. The where-clause pins the exact state the
// caller saw, so two ticks can never reassign (or later execute)
// the same card twice; the claim token then guards execution.
async function reassignBlockedTask(
  ctx: Ctx, task: TaskRow, data: OfficeData, actor: Actor,
): Promise<TaskRow | null> {
  const blockedKey = task.assigneeKey;
  if (!blockedKey || blockedKey === "all" || blockedKey === "auto") return null;
  // A queued primary review is never reassigned to a backup: only
  // the recovered primary may judge/revise the backup's result.
  if (task.primaryReviewState === "pending" || task.primaryReviewState === "running") return null;
  if (task.fallbackCount >= MAX_FALLBACKS
    && !(task.originalAssigneeKey && task.originalAssigneeKey !== blockedKey)) {
    return null;
  }
  const pick = pickFallback(data, task, blockedKey);
  if (!pick) return null;
  const db = ctx.db<typeof schema>();
  const blockedName = MEMBERS.find((m) => m.key === blockedKey)?.name ?? blockedKey;
  const originalKey = task.originalAssigneeKey ?? blockedKey;
  const originalName = MEMBERS.find((m) => m.key === originalKey)?.name ?? originalKey;
  const executorLabel = pick.executorLabel
    || (MEMBERS.find((m) => m.key === pick.assigneeKey)?.name ?? pick.assigneeKey);
  const note = `【受阻改派】原指派${originalName}自动故障受阻（每30秒探活中），实际执行：${executorLabel}。若主力在备用执行中恢复，不抢占：备用先完成，随后主力复核满意度（满意确认，不满意主力自己修改）。`;
  const [updated] = await db.update(schema.tasks)
    .set({
      assigneeKey: pick.assigneeKey,
      originalAssigneeKey: originalKey,
      actualExecutor: pick.executorLabel,
      fallbackCount: task.fallbackCount + 1,
      // The bridge owns the takeover from here (incl. a failed chat
      // dispatch card): source=manual so claiming, stale recovery and
      // bridge_complete close the ORIGINAL card when the backup
      // finishes, instead of leaving it hanging as 执行失败.
      source: "manual",
      status: "todo", executionState: "pending",
      phase: "queued", phaseAt: new Date(),
      claimedAt: null, claimToken: null, claimAttempts: 0,
      errorCode: "", errorMessage: "", result: "",
      step: `备用模型工作中：${executorLabel}（原指派${blockedName}受阻）`.slice(0, 120),
      detail: task.detail.includes(note) ? task.detail
        : task.detail ? `${task.detail}\n${note}` : note,
      updatedAt: new Date(),
    })
    .where(and(
      eq(schema.tasks.id, task.id),
      eq(schema.tasks.assigneeKey, blockedKey),
      eq(schema.tasks.executionState, task.executionState),
      eq(schema.tasks.fallbackCount, task.fallbackCount),
      ne(schema.tasks.status, "done"),
    ))
    .returning();
  if (!updated) return null;
  await logTaskEvent(ctx, {
    taskId: task.id, taskTitle: task.title, event: "reassigned", actor,
    detail: `「${task.title}」原指派${originalName}受阻，备用模型工作中：${executorLabel}（第${updated.fallbackCount}次改派；主力中途恢复不抢占，备用完成后主力复核）`,
  });
  ctx.invalidateQueries();
  return updated;
}

// Re-issue failed board cards that were waiting on a member who
// just recovered (probe success / manual resume): cards still
// assigned to her, plus cards that failed under a fallback while
// she was the original assignee. Cards already reassigned and
// running/done are untouched — never re-run finished work.
async function requeueFailedCardsFor(
  ctx: Ctx, memberKey: string, actor: Actor, step: string,
): Promise<number> {
  const db = ctx.db<typeof schema>();
  const failed = await db.select().from(schema.tasks)
    .where(eq(schema.tasks.executionState, "failed"));
  let count = 0;
  for (const task of failed) {
    if (task.status === "done" || !isBridgeTask(task)) continue;
    const mine = task.assigneeKey === memberKey
      && (!task.originalAssigneeKey || task.originalAssigneeKey === memberKey);
    const backToOriginal = task.originalAssigneeKey === memberKey
      && task.assigneeKey !== memberKey;
    if (!mine && !backToOriginal) continue;
    const reviewPending = task.primaryReviewState === "pending"
      || task.primaryReviewState === "running";
    const [updated] = await db.update(schema.tasks)
      .set({
        assigneeKey: memberKey,
        // A queued primary review keeps the backup's name + result:
        // the primary still has to judge that exact delivery.
        actualExecutor: reviewPending ? task.actualExecutor : "",
        ...(reviewPending ? { primaryReviewState: "pending" as const } : {}),
        status: "todo", executionState: "pending",
        phase: "queued", phaseAt: new Date(),
        claimedAt: null, claimToken: null, claimAttempts: 0,
        errorCode: "", errorMessage: "",
        result: reviewPending ? task.result : "",
        step: reviewPending
          ? `主力已恢复，重新发出主力复核：${task.title}`.slice(0, 120) : step,
        updatedAt: new Date(),
      })
      .where(and(
        eq(schema.tasks.id, task.id),
        eq(schema.tasks.executionState, "failed"),
      ))
      .returning({ id: schema.tasks.id });
    if (updated) {
      count++;
      await logTaskEvent(ctx, {
        taskId: task.id, taskTitle: task.title, event: "progress", actor,
        detail: `「${task.title}」${step}`,
      });
    }
  }
  if (count > 0) ctx.invalidateQueries();
  return count;
}

// Primary-review handoff (user rule 2026-12-27): the primary model
// recovers WHILE a backup is executing her card. The backup is never
// preempted — it finishes the current task first — then the card is
// queued back to the primary, who checks satisfaction: satisfied =
// confirm as-is; unsatisfied = the primary revises it herself before
// final delivery. Marking is idempotent (state "" → "pending" only,
// version-guarded by the state in the where-clause), so duplicate
// recovery reports can never queue two reviews for one execution.
async function markPrimaryReviewPending(
  ctx: Ctx, memberKey: string, actor: Actor,
): Promise<number> {
  const db = ctx.db<typeof schema>();
  const running = await db.select().from(schema.tasks)
    .where(and(
      eq(schema.tasks.executionState, "running"),
      eq(schema.tasks.primaryReviewState, ""),
    ));
  const memberName = MEMBERS.find((m) => m.key === memberKey)?.name ?? memberKey;
  let marked = 0;
  for (const task of running) {
    const fallbackForMember = Boolean(task.actualExecutor)
      && task.originalAssigneeKey === memberKey;
    // 协同处理： the recovered member's sub-task was running on her
    // backup model inside the shared card; review that sub-result.
    const collabForMember = task.assigneeKey === "all";
    if (!fallbackForMember && !collabForMember) continue;
    const now = new Date();
    const note = `【主力已恢复】${memberName}在备用模型执行期间恢复：不抢占，备用先完成当前任务，完成后由${memberName}复核满意度（满意确认交付，不满意由${memberName}自己修改后交付）。`;
    const [updated] = await db.update(schema.tasks)
      .set({
        primaryReviewMemberKey: memberKey,
        primaryReviewState: "pending",
        fallbackRecoveredAt: now,
        detail: task.detail.includes(note) ? task.detail
          : task.detail ? `${task.detail}\n${note}` : note,
        updatedAt: now,
      })
      .where(and(
        eq(schema.tasks.id, task.id),
        eq(schema.tasks.executionState, "running"),
        eq(schema.tasks.primaryReviewState, ""),
      ))
      .returning({ id: schema.tasks.id });
    if (!updated) continue;
    marked++;
    await logTaskEvent(ctx, {
      taskId: task.id, taskTitle: task.title,
      event: "primary_review_pending", actor,
      detail: `「${task.title}」主力${memberName}在备用执行中恢复：不抢占，备用先完成，完成后转${memberName}复核满意度`,
    });
  }
  if (marked > 0) ctx.invalidateQueries();
  return marked;
}

// The backup finished a card whose primary already recovered: queue
// the SAME card back to the primary for the satisfaction review
// (backup result preserved in result + detail for the review call).
// Atomic on executionState=running + state=pending, so a duplicate
// writeback can never queue the review twice.
async function queuePrimaryReview(
  ctx: Ctx, task: TaskRow, fallbackResult: string, actor: Actor,
): Promise<TaskRow | null> {
  const memberKey = task.primaryReviewMemberKey ?? task.originalAssigneeKey;
  if (!memberKey) return null;
  const db = ctx.db<typeof schema>();
  const memberName = MEMBERS.find((m) => m.key === memberKey)?.name ?? memberKey;
  const now = new Date();
  const note = `【转主力复核】备用模型（${task.actualExecutor || "改派执行者"}）已完成当前任务，主力${memberName}已恢复，现由${memberName}检查满意度：满意确认交付，不满意由${memberName}自己修改后交付。`;
  const [updated] = await db.update(schema.tasks)
    .set({
      assigneeKey: memberKey,
      status: "todo", executionState: "pending",
      phase: "queued", phaseAt: now,
      source: "manual",
      claimedAt: null, claimToken: null, claimAttempts: 0,
      completedAt: null, errorCode: "", errorMessage: "",
      result: fallbackResult || task.result,
      step: `备用已完成，等待主力${memberName}复核满意度`.slice(0, 120),
      detail: task.detail.includes(note) ? task.detail
        : task.detail ? `${task.detail}\n${note}` : note,
      updatedAt: now,
    })
    .where(and(
      eq(schema.tasks.id, task.id),
      eq(schema.tasks.executionState, "running"),
      eq(schema.tasks.primaryReviewState, "pending"),
    ))
    .returning();
  if (!updated) return null;
  await logTaskEvent(ctx, {
    taskId: task.id, taskTitle: task.title,
    event: "primary_review_queued", actor,
    detail: `「${task.title}」备用模型已完成，转主力${memberName}复核满意度（满意确认，不满意主力自己修改）`,
  });
  ctx.invalidateQueries();
  return updated;
}

function probePrompt(memberKey: string, memberName: string, faultText: string, probeToken: string): string {
  return `你是「Agent命运共同体」空间的成员恢复检查 agent。空间主人（用户）设定的规则：成员 ${memberName} 因真实故障处于受阻状态时，系统每30秒做一次恢复检查，现在轮到本次检查。你的唯一工作是确认该成员的模型现在是否已经恢复可用，并把结果回报给空间；不要执行看板任务，不要调用其他成员。

检查方式：${probeGuide(memberKey, faultText) ?? "该成员无外部模型，不应检查。"}

规则：
1. 只发送这一条正常的最小请求（让模型回复 OK 即可，输出压到最小），只用用户已接入的长期免费通道。探活无法保证零额度消耗，只能用最小免费额度。若仍被限流/过载（429 等），立即停止、不要重试、不要换通道绕过，如实回报未恢复；任一渠道出现付费、绑卡、充值、升级或额度购买要求，立即停下，回报 ok=false、errorCode="payment_required"，一分钱不花。
2. 成员在检查期间保持受阻显示；只有你的成功回报才能让她切回对应状态。
3. 检查完必须调用 artifact.invoke_action slug="${SPACE_SLUG}" action="reportProbeResult" args={memberKey:"${memberKey}", probeToken:"${probeToken}", ok:true 或 false, model:"实际检查的模型名", errorCode:"失败时的故障类型，如 api_error/timeout/overloaded/payment_required/permission_denied", errorMessage:"失败原因原文摘要"}。probeToken 是本次检查的回报编号，原样带上即可。成功标准：模型真实返回了有效回复（哪怕只有一个 OK）；429 过载、超时、报错都算未恢复，如实回报，不要假装恢复。`;
}

// Claim every due auto-fault probe (one valid probe token per
// member, starts at least 30 seconds apart — nextProbeAt is pushed
// to claim+30s atomically, so a slow/dead probe agent can never
// cause a probe storm; its late report is rejected by token).
// Manual locks and $un are never probed. Returns probed keys.
async function claimDueProbes(
  ctx: Ctx, actor: Actor, data: OfficeData,
): Promise<string[]> {
  const db = ctx.db<typeof schema>();
  const now = new Date();
  const probed: string[] = [];
  const rows = await db.select().from(schema.memberStates);
  const rowByKey = new Map(rows.map((r) => [r.memberKey, r]));
  for (const member of data.members) {
    const row = rowByKey.get(member.key);
    // Recovery already proven by a primary-model execution but the
    // schedule row is stale (legacy data): retire it, no probe.
    if (row?.blockedSince && !member.autoBlocked && !member.manualOverride
      && (member.status === "thinking" || member.status === "working")) {
      await db.update(schema.memberStates)
        .set({
          blockedSince: null, nextProbeAt: null, probeToken: null,
          probeClaimedAt: null, faultRecoveredAt: now,
          errorCode: "", errorMessage: "", errorAt: null, updatedAt: now,
        })
        .where(and(
          eq(schema.memberStates.memberKey, member.key),
          eq(schema.memberStates.version, row.version),
        ));
      continue;
    }
    if (!member.autoBlocked || member.key === "sun") continue;
    if (row && isManualLock(row)) continue;
    if (row?.errorCode === "payment_required" && !row.nextProbeAt) continue;
    const rawDueMs = row?.nextProbeAt?.getTime()
      ?? (member.nextProbeAt ? new Date(member.nextProbeAt).getTime() : 0);
    // Legacy 3-minute schedules sit >30s out: under the 30-second
    // rule they are due immediately (e.g. GLM already blocked when
    // this shipped starts probing on the new rhythm at once).
    const dueMs = rawDueMs > now.getTime() + PROBE_INTERVAL_MS ? 0 : rawDueMs;
    if (dueMs > now.getTime()) continue;
    if (row?.probeToken && row.probeClaimedAt
      && now.getTime() - row.probeClaimedAt.getTime() < PROBE_INTERVAL_MS) continue;
    const probeToken = crypto.randomUUID();
    const faultText = `${member.errorMessage} ${row?.errorMessage ?? ""}`;
    // Atomic claim guarded by the member row version (or by the
    // absence of a row for legacy fault-card-only members).
    let claimed = false;
    if (row) {
      const [updated] = await db.update(schema.memberStates)
        .set({
          blockedSince: row.blockedSince
            ?? (member.blockedSince ? new Date(member.blockedSince) : now),
          probeToken, probeClaimedAt: now,
          nextProbeAt: new Date(now.getTime() + PROBE_INTERVAL_MS),
          updatedAt: now,
        })
        .where(and(
          eq(schema.memberStates.memberKey, member.key),
          eq(schema.memberStates.version, row.version),
        ))
        .returning({ memberKey: schema.memberStates.memberKey });
      claimed = Boolean(updated);
    } else {
      const inserted = await db.insert(schema.memberStates)
        .values({
          memberKey: member.key, status: "recovering",
          bubble: member.bubble, manualStatus: false,
          statusSource: "system", statusSince: now,
          blockedSince: member.blockedSince ? new Date(member.blockedSince) : now,
          probeToken, probeClaimedAt: now,
          nextProbeAt: new Date(now.getTime() + PROBE_INTERVAL_MS),
          errorCode: member.errorCode, errorMessage: member.errorMessage,
          errorAt: member.errorAt ? new Date(member.errorAt) : now,
          version: 1, lastEventId: crypto.randomUUID(), updatedAt: now,
        })
        .onConflictDoNothing()
        .returning({ memberKey: schema.memberStates.memberKey });
      claimed = inserted.length > 0;
    }
    if (!claimed) continue;
    const res = await ctx.agent.spawnTask(
      probePrompt(member.key, member.name, faultText, probeToken),
      {
        expectsAction: "reportProbeResult",
        dedupeKey: `probe-${member.key}-${probeToken}`,
      },
    );
    if (!res.ok) {
      await db.update(schema.memberStates)
        .set({ probeToken: null, probeClaimedAt: null, updatedAt: new Date() })
        .where(and(
          eq(schema.memberStates.memberKey, member.key),
          eq(schema.memberStates.probeToken, probeToken),
        ));
      await logTaskEvent(ctx, {
        taskId: member.currentTaskId, taskTitle: member.currentTaskTitle || member.name,
        event: "probe_failed", actor,
        detail: `${member.name} 探活派发失败（${res.error ?? "未知错误"}），30秒后再探`,
      });
      continue;
    }
    await logTaskEvent(ctx, {
      taskId: member.currentTaskId, taskTitle: member.currentTaskTitle || member.name,
      event: "probe_started", actor,
      detail: `${member.name} 发出探活（每30秒一次最小真实请求；备用接手与探活并行，互不等待）`,
    });
    probed.push(member.key);
  }
  if (probed.length > 0) ctx.invalidateQueries();
  return probed;
}

// Claim ONE unexecuted manual board task and spawn the background agent
// that really calls the assigned AI. Queue order: priority first
// （紧急 > 高 > 普通 > 低； among urgent, most recently escalated first),
// then oldest first. A card whose dependency is not 已完成 is never
// claimed (marked blocked 等待依赖， released automatically when the
// dependency completes). Standby/blocked assignees are never claimed;
// 协同处理 is blocked if any one of the six is standby/blocked;
// 智能派活 (auto) resolves to the most idle dispatchable member.
async function runBridgeTick(ctx: Ctx, actor: Actor): Promise<BridgeTickResult> {
  // First reclaim any stuck running card (dead execution agent), so a
  // recovered card can be re-claimed by this very tick.
  const recoveredCount = await recoverStaleRunning(ctx, actor);
  const db = ctx.db<typeof schema>();
  const data = await office(ctx);
  // Blocked-model probe rule: due auto-fault members get one
  // minimal real probe (starts ≥30s apart) before task claiming,
  // so recovery and fallback reassignment proceed in parallel.
  const probeMembers = await claimDueProbes(ctx, actor, data);
  const probeNote = probeMembers.length
    ? `已对${probeMembers.map((k) => MEMBERS.find((m) => m.key === k)?.name ?? k).join("、")}发出探活（每30秒一次）`
    : "";
  const view = dispatchView(data);
  const allTasks = await db.select().from(schema.tasks);
  // A failed card never hangs in 进行中： normalize status back to
  // 待办 (failure mark + reason stay on the card) until a backup
  // takes over and closes it, or it is re-issued.
  for (const t of allTasks) {
    if (t.executionState === "failed" && t.status === "doing") {
      await db.update(schema.tasks)
        .set({ status: "todo", updatedAt: new Date() })
        .where(and(eq(schema.tasks.id, t.id),
          eq(schema.tasks.executionState, "failed"),
          eq(schema.tasks.status, "doing")));
      t.status = "todo";
      ctx.invalidateQueries();
    }
  }
  const byId = new Map(allTasks.map((t) => [t.id, t]));
  // Fresh chat-dispatch failures join the same fallback queue as
  // board cards (user rule 2026-12-28): member fails 受阻 -> backup
  // takes over the SAME card -> backup completion auto-closes it to
  // 已完成 noting 备用完成. The 2-hour freshness window keeps ancient
  // failed dispatch records (work long since handled in chat) from
  // being resurrected and re-executed; those keep their failure
  // mark + reason. Truly unclaimed failures also keep theirs.
  const freshFailedDispatch = (t: TaskRow) => t.source === "dispatch"
    && t.executionState === "failed"
    && Date.now() - (t.phaseAt ?? t.updatedAt).getTime() < 2 * 60 * 60 * 1000;
  const candidates = allTasks
    .filter((t) => ((t.source === "manual"
      && (t.executionState === "pending" || t.executionState === "blocked"
        // Failed cards join the queue ONLY for fallback
        // reassignment while their assignee is auto-fault 受阻
        // (or back to a recovered original); otherwise they wait
        // for the user/$un to re-issue, as before.
        || t.executionState === "failed"))
      || freshFailedDispatch(t))
      && t.status !== "done")
    .sort((a, b) =>
      PRIORITY_WEIGHT[b.priority] - PRIORITY_WEIGHT[a.priority]
      || (b.urgentAt?.getTime() ?? 0) - (a.urgentAt?.getTime() ?? 0)
      || a.createdAt.getTime() - b.createdAt.getTime()
      || a.id - b.id)
    .slice(0, 50);
  let blockedCount = 0;
  for (let task of candidates) {
    let reassigned = false;
    // Multi-dependency gate （第三批）: never claim until EVERY
    // dependency is 已完成. Deleted dependencies release their
    // slot; the rest keep the card waiting with the missing
    // ones named on the step.
    const depIds = parseDepIds(task);
    if (depIds.length) {
      const alive = depIds.filter((id) => byId.has(id));
      if (alive.length !== depIds.length) {
        await db.update(schema.tasks)
          .set({ ...depWriteFields(alive), updatedAt: new Date() })
          .where(eq(schema.tasks.id, task.id));
        await logTaskEvent(ctx, {
          taskId: task.id, taskTitle: task.title, event: "dependency_released", actor,
          detail: `「${task.title}」的 ${depIds.length - alive.length} 个依赖任务已被删除，该部分依赖解除`,
        });
        task = { ...task, ...depWriteFields(alive) };
      }
      const waitingDeps = alive
        .map((id) => byId.get(id))
        .filter((d): d is TaskRow => Boolean(d) && d?.status !== "done");
      if (waitingDeps.length) {
        if (task.executionState === "failed") { blockedCount++; continue; }
        const names = waitingDeps.map((d) => `「${d.title}」`).join("");
        const step = `等待依赖${names}完成后再执行（已完成 ${alive.length - waitingDeps.length}/${alive.length}）`.slice(0, 120);
        if (task.executionState !== "blocked" || task.step !== step) {
          await db.update(schema.tasks)
            .set({ executionState: "blocked", phase: "queued", phaseAt: new Date(), step, updatedAt: new Date() })
            .where(and(eq(schema.tasks.id, task.id), inArray(schema.tasks.executionState, ["pending", "blocked"])));
          await logTaskEvent(ctx, {
            taskId: task.id, taskTitle: task.title, event: "dependency_waiting", actor,
            detail: `「${task.title}」等待依赖${names}完成（${alive.length - waitingDeps.length}/${alive.length} 已完成），暂不执行`,
          });
          ctx.invalidateQueries();
        }
        blockedCount++;
        continue;
      }
    }
    if (!task.assigneeKey) {
      if (task.executionState === "failed") { blockedCount++; continue; }
      if (task.executionState !== "blocked") {
        await db.update(schema.tasks)
          .set({ executionState: "blocked", phase: "queued", phaseAt: new Date(), step: task.step || "未指派，未发出调用", updatedAt: new Date() })
          .where(eq(schema.tasks.id, task.id));
      }
      blockedCount++;
      continue;
    }
    // 智能派活：resolve to the most idle member now.
    let assigneeKey = task.assigneeKey;
    let autoNote = "";
    if (assigneeKey === "auto") {
      const pick = resolveAutoAssignee(data);
      if (!pick) {
        const step = "智能派活等待：全体成员待命/受阻，未发出调用";
        if (task.executionState !== "blocked" || task.step !== step) {
          await db.update(schema.tasks)
            .set({ executionState: "blocked", phase: "queued", phaseAt: new Date(), step, updatedAt: new Date() })
            .where(and(eq(schema.tasks.id, task.id), inArray(schema.tasks.executionState, ["pending", "blocked"])));
          await logTaskEvent(ctx, {
            taskId: task.id, taskTitle: task.title, event: "blocked", actor,
            detail: `「${task.title}」智能派活被拦截：全体成员待命/受阻`,
          });
          ctx.invalidateQueries();
        }
        blockedCount++;
        continue;
      }
      assigneeKey = pick.key;
      autoNote = `智能派活按最空闲选中${pick.name}（当前负载${pick.load}）`;
    }
    // Blocked-model fallback: a card assigned to an auto-fault
    // 受阻 member never waits on the primary — it is reassigned
    // (same-seat backup model, then idle member) and claimed by
    // this same tick. Manual 待命/受阻 is never bypassed this way.
    // 协同处理 claims as-is; the prompt reassigns the blocked
    // member's sub-task to her backup model.
    const targetMember = data.members.find((m) => m.key === assigneeKey);
    // Queued primary review: only the primary herself may judge the
    // backup's result. If she faulted again (or is manually locked)
    // the review waits — probing continues every 30 seconds — and
    // is never reassigned to another backup.
    if (task.primaryReviewState === "pending"
      && (targetMember?.autoBlocked || targetMember?.manualOverride)) {
      const step = targetMember.autoBlocked
        ? `备用已完成，等待主力${targetMember.name}恢复后复核（每30秒探活中）`
        : `备用已完成，等待主力${targetMember.name}解除待命/受阻后复核`;
      if (task.executionState !== "failed" && task.step !== step) {
        await db.update(schema.tasks)
          .set({ step: step.slice(0, 120), updatedAt: new Date() })
          .where(and(eq(schema.tasks.id, task.id),
            inArray(schema.tasks.executionState, ["pending", "blocked"])));
        ctx.invalidateQueries();
      }
      blockedCount++;
      continue;
    }
    // Fresh failed chat-dispatch card whose primary already
    // recovered (or never faulted): hand it to the bridge and
    // re-issue to the primary herself instead of leaving it failed.
    // Manual 待命/受阻 keeps the failure mark and waits, never bypassed.
    if (task.source === "dispatch" && task.executionState === "failed"
      && assigneeKey !== "all" && targetMember
      && !targetMember.autoBlocked && !targetMember.manualOverride) {
      const [reissued] = await db.update(schema.tasks)
        .set({
          source: "manual", status: "todo", executionState: "pending",
          phase: "queued", phaseAt: new Date(),
          claimedAt: null, claimToken: null, claimAttempts: 0,
          errorCode: "", errorMessage: "",
          step: `主力${targetMember.name}已恢复，重新发出执行`,
          updatedAt: new Date(),
        })
        .where(and(eq(schema.tasks.id, task.id),
          eq(schema.tasks.executionState, "failed")))
        .returning();
      if (!reissued) continue;
      task = reissued;
      await logTaskEvent(ctx, {
        taskId: task.id, taskTitle: task.title, event: "progress", actor,
        detail: `「${task.title}」原执行失败，主力${targetMember.name}已恢复，重新发出执行`,
      });
      ctx.invalidateQueries();
    }
    if (assigneeKey !== "all" && targetMember?.autoBlocked) {
      const updated = await reassignBlockedTask(ctx, task, data, actor);
      if (!updated) {
        const step = `原指派${targetMember.name}受阻，暂无可用备用，等待探活恢复`;
        if (task.executionState !== "failed" && task.step !== step) {
          await db.update(schema.tasks)
            .set({ step, updatedAt: new Date() })
            .where(and(eq(schema.tasks.id, task.id),
              inArray(schema.tasks.executionState, ["pending", "blocked"])));
          ctx.invalidateQueries();
        }
        blockedCount++;
        continue;
      }
      task = updated;
      reassigned = true;
      assigneeKey = updated.assigneeKey ?? assigneeKey;
      autoNote = `${autoNote ? `${autoNote}；` : ""}原指派${targetMember.name}受阻，改派${updated.actualExecutor || (MEMBERS.find((m) => m.key === assigneeKey)?.name ?? assigneeKey)}执行`;
    } else if (task.executionState === "failed") {
      // Not a fallback situation: failed cards wait for re-issue.
      continue;
    }
    const keys = memberKeysFor(assigneeKey);
    const blockedMembers = view.filter((m) => keys.includes(m.key) && !m.canDispatch);
    const memberName = assigneeKey === "all"
      ? "协同处理"
      : view.find((m) => m.key === assigneeKey)?.name ?? assigneeKey;
    if (task.claimAttempts >= MAX_CLAIM_ATTEMPTS) {
      // Spawn kept failing / writeback never landed: stop, don't loop.
      await db.update(schema.tasks)
        .set({
          executionState: "failed", status: "todo", claimedAt: null, claimToken: null,
          phase: "failed", phaseAt: new Date(), errorCode: "execution_timeout",
          errorMessage: `后台执行 ${task.claimAttempts} 次都没有返回结果`,
          step: task.primaryReviewState === "pending"
            ? `主力复核派发重试${task.claimAttempts}次仍无结果，已停止重试（备用结果保留）`
            : `已自动重试${task.claimAttempts}次仍无结果，已停止重试`,
          result: task.primaryReviewState === "pending"
            ? task.result
            : `后台执行 ${task.claimAttempts} 次都没有返回结果，已停止自动重试。编辑任务可重新发出。`,
          updatedAt: new Date(),
        })
        .where(and(eq(schema.tasks.id, task.id), inArray(schema.tasks.executionState, ["pending", "blocked"])));
      await logTaskEvent(ctx, {
        taskId: task.id, taskTitle: task.title, event: "failed", actor,
        detail: `「${task.title}」自动重试${task.claimAttempts}次仍无结果，已停止重试`,
      });
      ctx.invalidateQueries();
      continue;
    }
    if (blockedMembers.length > 0) {
      const reason = blockedMembers.map((m) => `${m.name}${m.statusLabel}`).join("、");
      if (task.executionState !== "blocked" || !task.step.startsWith("未发出调用")) {
        await db.update(schema.tasks)
          .set({ executionState: "blocked", phase: "queued", phaseAt: new Date(), step: `未发出调用：${reason}`, updatedAt: new Date() })
          .where(and(eq(schema.tasks.id, task.id), inArray(schema.tasks.executionState, ["pending", "blocked"])));
        await logTaskEvent(ctx, {
          taskId: task.id, taskTitle: task.title, event: "blocked", actor,
          detail: `「${task.title}」未发出调用：${reason}`,
        });
        ctx.invalidateQueries();
      }
      blockedCount++;
      continue;
    }
    // Atomic claim: only one tick wins pending/blocked → running.
    const claimedAt = new Date();
    const claimToken = crypto.randomUUID();
    const [claimed] = await db.update(schema.tasks)
      .set({
        executionState: "running", status: "doing", claimedAt, claimToken,
        phase: "claimed", phaseAt: claimedAt,
        startedAt: task.startedAt ?? claimedAt, errorCode: "", errorMessage: "",
        assigneeKey,
        claimAttempts: task.claimAttempts + 1,
        todoReason: "", todoReasonAt: null,
        ...(task.primaryReviewState === "pending"
          ? { primaryReviewState: "running" as const } : {}),
        step: task.primaryReviewState === "pending"
          ? `主力复核中：${memberName}检查备用结果满意度`
          : task.actualExecutor
            ? `备用模型工作中：${task.actualExecutor}`
            : task.claimAttempts > 0
            ? `已重新收到任务（第${task.claimAttempts + 1}次），思考中：正在调用${memberName}`
            : `已收到任务，思考中：正在调用${memberName}`,
        stepCurrent: task.stepCurrent > 0 ? task.stepCurrent : 1,
        updatedAt: claimedAt,
      })
      .where(and(
        eq(schema.tasks.id, task.id),
        inArray(schema.tasks.executionState, ["pending", "blocked"]),
        ne(schema.tasks.status, "done"),
      ))
      .returning();
    if (!claimed) continue;
    await logTaskEvent(ctx, {
      taskId: task.id, taskTitle: task.title, event: "claimed", actor,
      detail: task.primaryReviewState === "pending"
        ? `「${task.title}」备用已完成，主力${memberName}开始复核满意度（满意确认，不满意主力自己修改）`
        : `「${task.title}」被领取执行（${PRIORITY_LABELS[task.priority]}，指派${memberName}${task.actualExecutor ? `；备用模型工作中：${task.actualExecutor}` : ""}${autoNote ? `；${autoNote}` : ""}）`,
    });
    // Claim = the member receives the task: 思考中 from that instant
    // (pure-text exchange whole-process definition). Only a skill
    // start event (phase=stage) flips to 工作中. Claiming alone
    // proves nothing about a faulted primary, so clearFault=false:
    // probe schedule survives underneath. Auto-blocked members of a
    // 协同处理 card keep their 受阻 presentation (their sub-task
    // runs on the backup model; the agent's per-member phase event
    // flips the seat then).
    const statusKeys = assigneeKey === "all"
      ? keys.filter((k) => !data.members.find((m) => m.key === k)?.autoBlocked)
      : keys;
    await setBridgeMemberStatus(ctx, statusKeys, "thinking",
      task.primaryReviewState === "pending"
        ? `主力复核中：${task.title}`
        : task.actualExecutor
          ? `备用模型已接手，思考中：${task.actualExecutor}`
          : assigneeKey === "all" ? `协同处理，思考中：${task.title}` : `已收到任务，思考中：${task.title}`,
      actor, `看板自动派活「${task.title}」`, false, claimed.id,
      undefined, undefined, false, { before: snapshot(data) });
    const res = await ctx.agent.spawnTask(bridgePrompt(claimed, data), {
      expectsAction: "bridge_complete",
      dedupeKey: `board-task-${claimed.id}-${claimedAt.getTime()}`,
    });
    if (!res.ok) {
      const beforeSpawnFail = snapshot(await office(ctx));
      await db.update(schema.tasks)
        .set({
          executionState: "pending", claimedAt: null, claimToken: null,
          phase: "queued", phaseAt: new Date(),
          ...(claimed.primaryReviewState === "running"
            ? { primaryReviewState: "pending" as const } : {}),
          step: claimed.primaryReviewState === "running"
            ? "主力复核派活失败，等待下一轮重试" : "派活失败，等待下一轮重试",
          updatedAt: new Date(),
        })
        .where(eq(schema.tasks.id, claimed.id));
      await releaseMemberAfterTask(ctx, statusKeys, "idle", `已接单，等待调用：${task.title}`, actor,
        `看板任务「${task.title}」派活失败`, claimed.id,
        false, undefined, undefined, undefined, { before: beforeSpawnFail });
      await logTaskEvent(ctx, {
        taskId: task.id, taskTitle: task.title, event: "failed", actor,
        detail: `「${task.title}」派活失败，已退回待执行队列：${res.error ?? "未知错误"}`,
      });
      ctx.invalidateQueries();
      return {
        claimed: false, taskId: claimed.id, assigneeKey,
        memberName, executionState: "pending", blockedCount, recoveredCount,
        probeMembers, reassigned,
        message: `任务「${task.title}」派活失败，已退回待执行队列：${res.error ?? "未知错误"}${probeNote ? `；${probeNote}` : ""}`,
      };
    }
    ctx.invalidateQueries();
    return {
      claimed: true, taskId: claimed.id, assigneeKey,
      memberName, executionState: "running", blockedCount, recoveredCount,
      probeMembers, reassigned,
      message: `已领取任务「${task.title}」，正在调用${task.actualExecutor || memberName}执行${autoNote ? `（${autoNote}）` : ""}${probeNote ? `；${probeNote}` : ""}`,
    };
  }
  return {
    claimed: false, taskId: null, assigneeKey: null, memberName: "",
    executionState: "pending", blockedCount, recoveredCount,
    probeMembers, reassigned: false,
    message: [
      recoveredCount > 0 ? `已回收 ${recoveredCount} 张卡死的执行中任务` : "",
      blockedCount > 0
        ? `没有可领取的任务（${blockedCount} 张因待命/受阻/未指派被拦截或等待备用）`
        : "没有待执行的看板任务",
      probeNote,
    ].filter(Boolean).join("；"),
  };
}

export const Actions = {
  getOffice: defineAction({
    description: "Returns the authoritative live-status snapshot: six resident employees (status aggregated from real task events — manual 待命/受阻 lock > 思考中 pure-text exchange whole process (dispatch/receiving/thinking/output, multi-round text relay included, a stage text result never flips it) > 工作中 skill truly executing (画图/写代码/转写/跑工具, phase=stage) or review gate > auto-fault 受阻 > 已完成 within its 45s window > 空闲 — with version, current task, completion expiry, fault detail and the auto-fault probe schedule: autoBlocked/blockedSince/nextProbeAt/probeInFlight/fallbackExecutor; a same-seat backup model executing reassigned work presents 思考中/工作中 while autoBlocked stays true and probing continues), backup call resources, all tasks with phase/step progress and originalAssigneeKey/actualExecutor for reassigned cards, and recent status-change log entries. Scene bubbles, member cards and the six-status counts all render from this one snapshot.",
    request: z.object({}),
    response: z.object({
      serverTime: z.string(),
      members: z.array(memberOut), backups: z.array(backupOut),
      tasks: z.array(taskOut), statusLogs: z.array(statusLogOut),
      workLogs: z.array(workLogOut),
      tokenStats: tokenStatsOut,
      channelHealth: channelHealthOut,
      assets: z.object({
        total: z.number(), items: z.array(assetOut),
      }),
    }),
    async handler(ctx) { return office(ctx); },
  }),

  setMemberStatus: defineAction({
    description: "Sets a member's MANUAL status (pause/resume/stop) with an optional reason in the status-change log (reason required for 受阻； actor from the verified viewer). Manual 待命 (pause) / 受阻 is a hard dispatch lock: no new call is issued, checkpoints never overwrite it, 待命 never auto-expires, and it is NEVER auto-probed, auto-recovered or bypassed by fallback reassignment — only auto-fault 受阻 gets the 30-second probe + backup/idle reassignment rule. Setting a manual status also stops any running auto-probe schedule for that member. Switching back to 空闲 resumes dispatch, re-issues her failed board cards and immediately claims queued work. Manual 已完成 displays 45 seconds then sweeps to 空闲. Real execution status otherwise comes from task events （思考中=pure-text exchange whole process from dispatch/receiving through thinking/output, multi-round text relay included; 工作中=a skill truly executing — 画图/写代码/转写/跑工具 — switched by skill start/end events phase=stage, or waiting at the review gate; 排队未收到=空闲气泡注明； 已完成=delivered+45s; auto-fault 受阻=recorded API failure, probed every 30 seconds until recovery; 待命 is manual pause only, never waiting-for-confirmation) — do not hand-set 思考中/工作中 to fake activity; dispatch a real task instead.",
    request: z.object({
      key: z.enum(memberKeys),
      status: statusEnum,
      bubble: z.string().trim().max(60).default(""),
      // Why the status changed (stop / standby / blocked / delivery
      // note). Written into the status-change log's note so the trail
      // answers "who stopped whom, and why". 受阻 without a reason is
      // rejected: a blocked member with no recorded cause is useless
      // for dispatch decisions.
      reason: z.string().trim().max(120).default(""),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const actor = requireWriter(ctx);
      if (args.status === "recovering" && !args.reason) {
        throw new Error("标记受阻必须填写原因");
      }
      if (args.status === "thinking" || args.status === "working") {
        throw new Error("思考中/工作中只能由真实执行事件产生（纯文本往来/技能执行），不能手动设置；请通过看板或 dispatchTask 派发真实任务");
      }
      const before = snapshot(await office(ctx)).get(args.key);
      const wasLocked = before?.status === "standby" || before?.status === "recovering";
      await recordMemberEvent(ctx, {
        key: args.key, status: args.status,
        bubble: args.bubble || before?.bubble || "",
        actor, source: "manual", logSource: "manual",
        note: args.reason
          ? `原因：${args.reason}`
          : before?.status === args.status ? "手动锁定当前状态" : "手动设置调度状态",
        errorCode: args.status === "recovering" ? "manual_blocked" : undefined,
        errorMessage: args.status === "recovering" ? args.reason : undefined,
        before: before ?? null,
      });
      // Resuming from a manual lock (or manually clearing an
      // auto-fault 受阻）: her failed board cards are re-issued and
      // queued work is claimed at once; her status then follows
      // the real phase events （收到任务思考中→技能执行工作中→已完成45秒）.
      if (wasLocked && !BLOCKED_STATUSES.includes(args.status)) {
        await markPrimaryReviewPending(ctx, args.key, actor);
        await requeueFailedCardsFor(ctx, args.key, actor, "已恢复，重新发出执行");
        await runBridgeTick(ctx, actor);
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  setMemberBubble: defineAction({
    description: "Saves a member's custom bubble text without touching their status; the bubble change is recorded in the status-change log with the verified actor.",
    request: z.object({
      key: z.enum(memberKeys),
      bubble: z.string().trim().max(60).default(""),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const actor = requireWriter(ctx);
      const db = ctx.db<typeof schema>();
      const before = snapshot(await office(ctx)).get(args.key);
      const now = new Date();
      const fallback = MEMBERS.find((m) => m.key === args.key)?.defaultStatus ?? "idle";
      await db.insert(schema.memberStates)
        .values({ memberKey: args.key, status: fallback, bubble: args.bubble, manualStatus: false, statusSince: null, updatedAt: now })
        .onConflictDoUpdate({ target: schema.memberStates.memberKey, set: { bubble: args.bubble, updatedAt: now } });
      if (before && before.bubble !== args.bubble) {
        await logStatusChange(ctx, {
          memberKey: args.key, actor: actor,
          fromStatus: before.status, toStatus: before.status,
          fromBubble: before.bubble, toBubble: args.bubble,
          source: "bubble", note: "修改气泡文案",
        });
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  createTask: defineAction({
    description: "Creates a task on the board; a board task assigned to a member, 协同处理 or 智能派活 (auto = the most idle of the six, by lowest load then freest status, ties rotating to the least recently assigned, manual 待命/受阻 never picked, resolved at claim time) is immediately claimed by the auto-dispatch bridge in priority order （紧急>普通）, which really calls the assigned AI and writes phase events + the result back (member: 排队未收到时空闲气泡已接单等待调用 → 领取收到任务起思考中（纯文本往来全程：收到/思考/输出，多轮文本接力始终思考中，阶段文本结果不切工作中）→ 真调用技能干活（画图/写代码/转写/跑工具，phase=stage）时工作中、技能结束回思考中输出 → 已完成 for 45s then 空闲； API failure → auto-fault 受阻 with fault recorded, probed every 30 seconds until recovery, and the card reassigned to the same-seat backup model or an idle member instead of waiting). Manual 待命/受阻 members are never called, probed or bypassed by reassignment; 已完成 never blocks re-dispatch; dependsOnTaskIds (multi-dependency, unioned with legacy dependsOnTaskId) waits until ALL listed cards are 已完成 — cycle-checked, deleted dependencies release, card shows parallel layer; rollbackNote （回滚点） and handoffNote （交接包：目标/已完成/待办/风险） travel with the card into the bridge prompt; requiresReview holds at the review gate. $un's chat direct calls use dispatchTask instead. Acceptance gate (user rule 2026-12-28): a task is key ONLY when the owner manually checks 「关键任务·验收门禁」 in the form (isKey=true) — urgent priority never auto-marks key, and $un must not mark key when the user did not say so. Key tasks cannot close on any path until the checklist is fully checked and submitReview (GPT seat or owner) approved; non-key tasks skip the gate checklist entirely and go straight to GPT review via submitReview (recorded, never blocking close).",
    request: z.object({
      title: z.string().trim().min(1, "任务标题不能为空").max(120),
      detail: z.string().trim().max(500).default(""),
      assigneeKey: assigneeEnum.nullable().default(null),
      status: taskStatusEnum.default("todo"),
      step: z.string().trim().max(120).default(""),
      stepCurrent: z.number().int().min(0).max(999).default(0),
      stepTotal: z.number().int().min(0).max(999).default(0),
      priority: priorityEnum.default("normal"),
      dependsOnTaskId: z.number().int().positive().nullable().default(null),
      // Multi-dependency （第三批）: ALL listed cards must be 已完成
      // before the bridge claims this one; unioned with the legacy
      // single dependsOnTaskId. rollbackNote=回滚点，
      // handoffNote=交接包（目标/已完成/待办/风险）.
      dependsOnTaskIds: z.array(z.number().int().positive()).max(20).default([]),
      rollbackNote: z.string().trim().max(1000).default(""),
      handoffNote: z.string().trim().max(1000).default(""),
      requiresReview: z.boolean().default(false),
      // Acceptance gate: isKey is set ONLY by the owner manually
      // checking 「关键任务·验收门禁」 in the form — urgent never
      // auto-marks key. Key: checklist all checked + independent
      // review approved before closing. Non-key: no gate, direct
      // GPT review via submitReview.
      isKey: z.boolean().default(false),
      acceptanceChecklist: z.array(acceptanceItemIn).max(30).default([]),
    }),
    response: z.object({ id: z.number(), executionState: z.string(), message: z.string() }),
    async handler(ctx, args) {
      const actor = requireWriter(ctx);
      checkStepRange(args.stepCurrent, args.stepTotal);
      const isKey = args.isKey;
      const checklist = buildChecklist(args.acceptanceChecklist);
      // Creating straight into 已完成 is a completion path too:
      // a key task cannot be born closed past the gate.
      if (args.status === "done") {
        assertGatePassed({
          title: args.title, isKey,
          acceptanceChecklist: JSON.stringify(checklist),
          gateReviewStatus: "unreviewed", gateRejectCount: 0,
        });
      }
      const db = ctx.db<typeof schema>();
      const before = snapshot(await office(ctx));
      // Every board card is a real work order for the bridge, whoever
      // created it. ($un creating a card used to land as a source=
      // dispatch record nobody executed — it sat in running forever.)
      const source = "manual" as const;
      const executionState = args.status === "done" ? "done" as const
        : args.assigneeKey ? "pending" as const : "blocked" as const;
      const depIds = [...new Set([
        ...(args.dependsOnTaskId != null ? [args.dependsOnTaskId] : []),
        ...args.dependsOnTaskIds,
      ])].slice(0, 20);
      let depTitle = "";
      if (depIds.length) {
        const all = await db.select().from(schema.tasks);
        assertDepsValid(all, null, depIds);
        depTitle = depIds
          .map((id) => all.find((t) => t.id === id)?.title ?? "")
          .filter(Boolean)
          .map((t) => `「${t}」`).join("");
      }
      const [row] = await db.insert(schema.tasks)
        .values({
          title: args.title, detail: args.detail, assigneeKey: args.assigneeKey, status: args.status,
          step: args.step || (executionState === "blocked" ? "未指派，未发出调用" : ""),
          stepCurrent: args.stepCurrent, stepTotal: args.stepTotal,
          source, executionState,
          phase: args.status === "done" ? "done" as const : "queued" as const,
          phaseAt: new Date(),
          completedAt: args.status === "done" ? new Date() : null,
          priority: args.priority,
          urgentAt: args.priority === "urgent" ? new Date() : null,
          ...depWriteFields(depIds),
          rollbackNote: args.rollbackNote,
          handoffNote: args.handoffNote,
          requiresReview: args.requiresReview,
          isKey, acceptanceChecklist: JSON.stringify(checklist),
        })
        .returning({ id: schema.tasks.id });
      if (!row) throw new Error("创建任务失败，请重试");
      await logTaskEvent(ctx, {
        taskId: row.id, taskTitle: args.title, event: "created", actor,
        detail: `${ACTOR_LABELS[actor]}新建任务「${args.title}」（${PRIORITY_LABELS[args.priority]}，指派${assigneeLabel(args.assigneeKey)}${depTitle ? `，依赖${depTitle}（全部完成才执行）` : ""}${args.handoffNote ? "，带交接包" : ""}${args.rollbackNote ? "，带回滚点" : ""}${args.requiresReview ? "，需人工审核" : ""}${isKey ? `，关键任务·验收清单 ${checklist.length} 项` : ""}）`,
      });
      await logDerivedChanges(ctx, before, actor, "board", `新建任务「${args.title}」`, [args.assigneeKey]);
      // Created straight into 已完成： nobody executed anything, so
      // NO 任务结果 memory settles (fake-memory guard 2026-12-28).
      // Real execution settles via bridge_complete /
      // updateTaskProgress executed=true / tool-call evidence.
      // Board-issued task = real work order: claim + call the assigned AI
      // right away instead of waiting for the 30-second bridge tick.
      let message = "任务已加入看板";
      if (executionState === "pending") {
        // Issued but not yet received: 空闲 · 已接单，等待调用.
        // 思考中 begins at the bridge claim (receiving instant).
        await markDispatchedQueued(ctx, args.assigneeKey, args.title, actor,
          `派活「${args.title}」已接单，等待调用`, row.id, before);
        const tick = await runBridgeTick(ctx, actor);
        message = tick.taskId === row.id || tick.claimed ? tick.message : "任务已加入待执行队列，桥会按顺序调用";
      }
      if (isKey && checklist.length === 0) {
        message += "（关键任务尚未设验收清单，关卡前必须补齐并复核通过）";
      }
      ctx.invalidateQueries();
      const [fresh] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, row.id)).limit(1);
      return { id: row.id, executionState: fresh?.executionState ?? executionState, message };
    },
  }),

  updateTask: defineAction({
    description: "Edits a task's title, detail, assignee, column, step progress, priority, multi-dependency set dependsOnTaskIds (ALL must complete before execution; cycle-checked and rejected if it loops), rollbackNote （回滚点）, handoffNote （交接包） or review gate (omitted optional fields keep their current values).",
    request: z.object({
      id: z.number().int().positive(),
      title: z.string().trim().min(1, "任务标题不能为空").max(120),
      detail: z.string().trim().max(500).default(""),
      assigneeKey: assigneeEnum.nullable().default(null),
      status: taskStatusEnum,
      step: z.string().trim().max(120).optional(),
      stepCurrent: z.number().int().min(0).max(999).optional(),
      stepTotal: z.number().int().min(0).max(999).optional(),
      priority: priorityEnum.optional(),
      dependsOnTaskId: z.number().int().positive().nullable().optional(),
      // Multi-dependency （第三批）: when present (even empty) it is
      // the full new dependency set, cycle-checked; omitted keeps
      // the current set. rollbackNote/handoffNote omitted = keep.
      dependsOnTaskIds: z.array(z.number().int().positive()).max(20).optional(),
      rollbackNote: z.string().trim().max(1000).optional(),
      handoffNote: z.string().trim().max(1000).optional(),
      requiresReview: z.boolean().optional(),
      isKey: z.boolean().optional(),
      acceptanceChecklist: z.array(acceptanceItemIn).max(30).optional(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const actor = requireWriter(ctx);
      const db = ctx.db<typeof schema>();
      const [existing] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, args.id)).limit(1);
      if (!existing) throw new Error("任务不存在，可能已被删除");
      const stepCurrent = args.stepCurrent ?? existing.stepCurrent;
      const stepTotal = args.stepTotal ?? existing.stepTotal;
      checkStepRange(stepCurrent, stepTotal);
      const priority = args.priority ?? existing.priority;
      const existingDepIds = parseDepIds(existing);
      const depIds = args.dependsOnTaskIds !== undefined
        ? [...new Set(args.dependsOnTaskIds)].slice(0, 20)
        : args.dependsOnTaskId !== undefined
          ? (args.dependsOnTaskId != null ? [args.dependsOnTaskId] : [])
          : existingDepIds;
      const rollbackNote = args.rollbackNote ?? existing.rollbackNote;
      const handoffNote = args.handoffNote ?? existing.handoffNote;
      const requiresReview = args.requiresReview ?? existing.requiresReview;
      // Acceptance gate merge: key only from the owner's manual
      // form check — priority changes never touch the mark; an
      // explicit isKey=false unmarks it. Changing the
      // checklist or the key mark invalidates any prior review —
      // approval was for the old acceptance terms.
      const isKey = args.isKey ?? existing.isKey;
      const existingItems = parseChecklist(existing.acceptanceChecklist);
      const checklist = args.acceptanceChecklist !== undefined
        ? buildChecklist(args.acceptanceChecklist, existingItems)
        : existingItems;
      const gateChanged = isKey !== existing.isKey
        || JSON.stringify(checklist.map((i) => [i.label, i.checked]))
          !== JSON.stringify(existingItems.map((i) => [i.label, i.checked]));
      const gateReviewStatus: GateReviewStatus = gateChanged
        ? "unreviewed" : existing.gateReviewStatus;
      // Editing into 已完成 is a completion path: gate applies.
      // So is adding the key mark to an already-done card.
      if (args.status === "done" && (existing.status !== "done" || gateChanged)) {
        assertGatePassed({
          title: args.title, isKey,
          acceptanceChecklist: JSON.stringify(checklist),
          gateReviewStatus, gateRejectCount: existing.gateRejectCount,
        });
      }
      if (depIds.length) {
        // Multi-dependency cycle check: following any dependency
        // chain must never reach back to this card.
        const all = await db.select().from(schema.tasks);
        assertDepsValid(all, args.id, depIds);
      }
      const before = snapshot(await office(ctx));
      // Editing a failed/blocked/finished manual task re-issues it to the
      // bridge (unless it is already running); editing a running task
      // only updates its text. A paused card （移回待办搁置） stays paused
      // through edits — only moving it back to 进行中 re-issues it.
      const requeue = isBridgeTask(existing) && args.status !== "done" && Boolean(args.assigneeKey)
        && (["failed", "blocked", "done"].includes(existing.executionState)
          || (existing.executionState === "paused" && args.status === "doing"));
      // Editing into 已完成 also terminates execution (claim cancelled),
      // same as moving there — never 已完成 + 执行中.
      const executionState = args.status === "done"
        ? "done" as const
        : requeue ? "pending" as const
        : !args.assigneeKey && isBridgeTask(existing)
            && (existing.executionState === "pending"
              || (existing.executionState === "paused" && args.status === "doing"))
          ? "blocked" as const
          : existing.executionState;
      await db.update(schema.tasks)
        .set({
          title: args.title, detail: args.detail, assigneeKey: args.assigneeKey, status: args.status,
          step: requeue ? "已重新发出，等待调用"
            : executionState === "blocked" && existing.executionState === "paused" ? "未指派，未发出调用"
            : args.step ?? existing.step,
          stepCurrent, stepTotal,
          executionState, priority, ...depWriteFields(depIds),
          rollbackNote, handoffNote, requiresReview,
          isKey,
          // Re-issuing for a fresh run resets acceptance: items
          // unchecked, review back to 未复核 (reject count kept).
          acceptanceChecklist: JSON.stringify(requeue
            ? checklist.map((i) => ({ ...i, checked: false, checkedBy: "", checkedAt: null }))
            : checklist),
          gateReviewStatus: requeue ? "unreviewed" as const : gateReviewStatus,
          ...(gateChanged || requeue
            ? { gateReviewer: "", gateReviewNote: "", gateReviewAt: null } : {}),
          ...(priority === "urgent" && existing.priority !== "urgent" ? { urgentAt: new Date() } : {}),
          ...(args.status !== "todo" ? { todoReason: "", todoReasonAt: null } : {}),
          ...(args.status !== "done" ? { doneReason: "", doneReasonAt: null } : {}),
          ...(args.status === "done" && existing.executionState !== "done"
            ? { claimedAt: null, claimToken: null }
            : {}),
          ...(requeue ? { result: "", claimedAt: null, claimToken: null, claimAttempts: 0, source: "manual" as const, phase: "queued" as const, phaseAt: new Date(), errorCode: "", errorMessage: "", completedAt: null } : {}),
          ...(args.status === "done" && existing.status !== "done" ? { phase: "done" as const, phaseAt: new Date(), completedAt: new Date() } : {}),
          updatedAt: new Date(),
        })
        .where(eq(schema.tasks.id, args.id));
      await logDerivedChanges(ctx, before, actor, "board", `编辑任务「${args.title}」`, [existing.assigneeKey, args.assigneeKey]);
      const changes: string[] = [];
      if (priority !== existing.priority) changes.push(`优先级${PRIORITY_LABELS[existing.priority]}→${PRIORITY_LABELS[priority]}`);
      if (JSON.stringify(depIds) !== JSON.stringify(existingDepIds)) {
        changes.push(depIds.length ? `依赖任务${depIds.map((id) => `#${id}`).join("、")}（全部完成才执行）` : "取消依赖");
      }
      if (rollbackNote !== existing.rollbackNote) changes.push(rollbackNote ? "更新回滚点" : "清除回滚点");
      if (handoffNote !== existing.handoffNote) changes.push(handoffNote ? "更新交接包" : "清除交接包");
      if (requiresReview !== existing.requiresReview) changes.push(requiresReview ? "开启人工审核" : "关闭人工审核");
      if (isKey !== existing.isKey) changes.push(isKey ? `标为关键任务（验收清单 ${checklist.length} 项）` : "取消关键标记");
      else if (gateChanged) changes.push(`验收清单更新（${checklist.length} 项，复核重置）`);
      if (args.assigneeKey !== existing.assigneeKey) changes.push(`指派${assigneeLabel(existing.assigneeKey)}→${assigneeLabel(args.assigneeKey)}`);
      await logTaskEvent(ctx, {
        taskId: args.id, taskTitle: args.title, event: "edited", actor,
        detail: `${ACTOR_LABELS[actor]}编辑任务「${args.title}」${changes.length ? `（${changes.join("，")}）` : ""}`,
      });
      // Edited into 已完成： settle an asset only with execution
      // evidence — a result already written back, or recorded
      // tool calls for the assignee. A bare manual edit settles
      // nothing. (Memories never settle on completion.)
      if (args.status === "done" && existing.status !== "done") {
        const evidence = await toolCallMemberKeys(ctx, args.id);
        const keys = memberKeysFor(args.assigneeKey).filter(
          (k) => evidence.includes(k)
            || (existing.result.trim() !== ""
              && !NOT_CALLED_RE.test(existing.result)));
        await settleTaskAsset(ctx,
          { id: args.id, title: args.title },
          existing.result || args.detail, { keys });
      }
      if (isBridgeTask(existing) && executionState === "pending") {
        await markDispatchedQueued(ctx, args.assigneeKey, args.title, actor,
          `派活「${args.title}」已接单，等待调用`, args.id, before);
        await runBridgeTick(ctx, actor);
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  moveTask: defineAction({
    description: "Moves a task to another board column; step progress follows (doing starts step 1, done completes all steps) and any derived member-status change is logged. Moving a 进行中 card back to 待办 accepts an optional reason (recorded on the card and in the status-change log) and pauses auto-execution until the card returns to 进行中; a card already running keeps running and its result still writes back. Moving a 进行中 card to 已完成 accepts an optional completion reason (same recording) and TERMINATES execution immediately: executionState=done, claim cancelled, late agent writebacks rejected — a manually completed card never still shows 执行中. Idempotent completion (2026-12-28): moving an already-completed card to 已完成 again returns success immediately with NO duplicate status log and NO duplicate move event — completion is logged exactly once (status log from = the real pre-completion state, plus one task event), whether the card was closed by updateTaskProgress status=done (which auto-moves it into the 已完成 column in the same call) or by this move.",
    request: z.object({
      id: z.number().int().positive(), status: taskStatusEnum,
      // Why a 进行中 card is being moved back to 待办 (todo reason) or
      // marked 已完成 (completion reason); optional, the sheet's 跳过
      // sends "". Ignored for other moves.
      reason: z.string().trim().max(120).default(""),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const actor = requireWriter(ctx);
      const db = ctx.db<typeof schema>();
      const [task] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, args.id)).orderBy(asc(schema.tasks.id)).limit(1);
      if (!task) throw new Error("任务不存在，可能已被删除");
      // Idempotent completion (user rule 2026-12-28): a card already
      // in the 已完成 column (or delivered via updateTaskProgress
      // status=done, which auto-moves it there — the legacy
      // status=doing + executionState/phase=done residue of the old
      // two-call close included) moved to 已完成 again succeeds
      // immediately: no duplicate status log, no duplicate move
      // event, no member-status churn. The legacy residue is
      // silently normalized into the column so status and column
      // agree; its original completion log/event stand as the only
      // ones. A card deliberately reopened to 待办 is NOT covered:
      // completing it again is a real transition and logs normally.
      if (args.status === "done"
        && (task.status === "done"
          || (task.status === "doing" && task.executionState === "done" && task.phase === "done"))) {
        if (task.status !== "done" || task.executionState !== "done" || !task.completedAt) {
          const now = new Date();
          await db.update(schema.tasks).set({
            status: "done" as const, executionState: "done" as const,
            phase: "done" as const, phaseAt: task.phaseAt ?? now,
            completedAt: task.completedAt ?? now,
            claimedAt: null, claimToken: null, updatedAt: now,
          }).where(eq(schema.tasks.id, task.id));
        }
        ctx.invalidateQueries();
        return { ok: true };
      }
      // Acceptance gate: moving a key task to 已完成 requires the
      // checklist fully checked + review approved. No side door —
      // this also covers approving from the 待人工审核/待验收 states
      // by hand.
      if (args.status === "done") assertGatePassed(task);
      const before = snapshot(await office(ctx));
      const stepCurrent = args.status === "done" && task.stepTotal > 0
        ? task.stepTotal
        : args.status === "doing" && task.stepCurrent === 0 ? 1 : task.stepCurrent;
      // 进行中 → 待办 is a deliberate deferral （搁置）, the board twin of
      // 工作中 → 空闲： an optional reason is recorded on the card and in
      // the status-change log, and a manual card that is not already
      // running pauses (executionState=paused) so the bridge does not
      // immediately re-claim and bounce it back to 进行中. Moving it back
      // to 进行中 re-issues it. A running card cannot be stopped
      // instantly: it keeps running and its result still writes back
      // (done → 已完成， failed/blocked → 待办 with the reason showing).
      const deferring = task.status === "doing" && args.status === "todo";
      const completing = task.status === "doing" && args.status === "done";
      const wasRunning = task.executionState === "running";
      const pausing = deferring && isBridgeTask(task) && task.executionState !== "running";
      // Moving a finished/failed/blocked manual card back to 待办/进行中
      // (or a paused card back to 进行中） re-issues it to the bridge;
      // moving to 已完成 closes execution.
      const requeue = !deferring && isBridgeTask(task) && args.status !== "done" && Boolean(task.assigneeKey)
        && (["failed", "blocked", "done"].includes(task.executionState)
          || (task.executionState === "paused" && args.status === "doing"));
      // Manual completion terminates execution unconditionally — even a
      // running card: claim cancelled below, token cleared, so the
      // execution agent's late writeback is rejected and the card can
      // never sit in 已完成 still showing 执行中.
      const executionState = args.status === "done"
        ? "done" as const
        : pausing ? "paused" as const
        : requeue ? "pending" as const
        : task.executionState === "paused" && args.status === "doing" && !task.assigneeKey
          ? "blocked" as const
          : task.executionState;
      const now = new Date();
      await db.update(schema.tasks)
        .set({
          status: args.status, stepCurrent, executionState,
          ...(requeue ? { result: "", claimedAt: null, claimToken: null, claimAttempts: 0, source: "manual" as const, step: "已重新发出，等待调用", phase: "queued" as const, phaseAt: now, errorCode: "", errorMessage: "", completedAt: null, acceptanceChecklist: JSON.stringify(parseChecklist(task.acceptanceChecklist).map((i) => ({ ...i, checked: false, checkedBy: "", checkedAt: null }))), gateReviewStatus: "unreviewed" as const, gateReviewer: "", gateReviewNote: "", gateReviewAt: null } : {}),
          ...(pausing ? { step: "已暂停，移到进行中重新发出", phase: "paused" as const, phaseAt: now } : {}),
          ...(executionState === "blocked" && task.executionState === "paused" ? { step: "未指派，未发出调用" } : {}),
          ...(args.status === "done" && task.executionState !== "done"
            ? {
                claimedAt: null, claimToken: null,
                phase: "done" as const, phaseAt: now, completedAt: now,
                step: wasRunning ? "已手动标记完成，执行已终止" : "已手动标记完成",
              }
            : {}),
          ...(deferring
            ? { todoReason: args.reason, todoReasonAt: args.reason ? now : null }
            : args.status !== "todo" ? { todoReason: "", todoReasonAt: null } : {}),
          ...(completing
            ? { doneReason: args.reason, doneReasonAt: args.reason ? now : null }
            : args.status !== "done" ? { doneReason: "", doneReasonAt: null } : {}),
          updatedAt: now,
        })
        .where(eq(schema.tasks.id, args.id));
      if (deferring) {
        // Always log a deferral for each assignee member (even when a
        // manual status means nothing derived changed), so the trail
        // answers who shelved the task and why. Unassigned cards keep
        // the reason on the card only.
        const after = await office(ctx);
        const note = `任务「${task.title}」从进行中移回待办${args.reason ? `，待办原因：${args.reason}` : "（未填写待办原因）"}${task.executionState === "running" ? "；已发出的调用无法瞬间停止，结果仍会写回" : pausing ? "；已暂停自动执行，移到进行中重新发出" : ""}`;
        for (const key of memberKeysFor(task.assigneeKey)) {
          const prev = before.get(key);
          const next = after.members.find((m) => m.key === key);
          if (!next) continue;
          await logStatusChange(ctx, {
            memberKey: key, actor,
            fromStatus: prev?.status ?? next.status, toStatus: next.status,
            fromBubble: prev?.bubble ?? next.bubble, toBubble: next.bubble,
            source: "board", note, taskId: task.id,
          });
        }
      } else if (completing) {
        // Always log a manual completion for each assignee member, so
        // the trail answers who completed it and why. Unassigned cards
        // keep the reason on the card only.
        const after = await office(ctx);
        const note = `任务「${task.title}」从进行中手动标记已完成${args.reason ? `，完成理由：${args.reason}` : "（未填写完成理由）"}${wasRunning ? "；执行已终止，领取已取消，迟到写回会被拒绝" : ""}`;
        for (const key of memberKeysFor(task.assigneeKey)) {
          const prev = before.get(key);
          const next = after.members.find((m) => m.key === key);
          if (!next) continue;
          await logStatusChange(ctx, {
            memberKey: key, actor,
            fromStatus: prev?.status ?? next.status, toStatus: next.status,
            fromBubble: prev?.bubble ?? next.bubble, toBubble: next.bubble,
            source: "board", note, taskId: task.id,
          });
        }
      } else {
        await logDerivedChanges(ctx, before, actor, "board", `任务「${task.title}」移到${args.status === "todo" ? "待办" : args.status === "doing" ? "进行中" : "已完成"}`, [task.assigneeKey]);
      }
      if (args.status === "done" && task.status !== "done") {
        // Manual completion is a real delivery event: member shows
        // 已完成 for 45s then 空闲, unless another card is still
        // active — then she follows that card's phase instead.
        await releaseMemberAfterTask(ctx, memberKeysFor(task.assigneeKey), "done",
          `已完成：${task.title}`, actor,
          `看板任务「${task.title}」手动标记完成${wasRunning ? "，执行终止" : ""}`, task.id,
          false, undefined, undefined, undefined, { before, skipLog: true });
        // Manual completion settles an asset ONLY with execution
        // evidence (result written back / recorded tool calls /
        // review gate reached). 代关 a card nobody ran settles
        // nothing — no fake credit (user rule 2026-12-28). The
        // idempotent repeat-done path above never re-settles.
        const evidence = await toolCallMemberKeys(ctx, task.id);
        const settleKeys = memberKeysFor(task.assigneeKey).filter(
          (k) => evidence.includes(k)
            || ((task.result.trim() !== ""
              || task.executionState === "review")
              && !NOT_CALLED_RE.test(
                `${task.result} ${args.reason || task.doneReason}`)));
        await settleTaskAsset(ctx, task,
          task.result || args.reason || task.doneReason,
          { keys: settleKeys });
      }
      if (pausing) {
        // Shelved before any call: member is free again （空闲） unless
        // another card is active.
        await releaseMemberAfterTask(ctx, memberKeysFor(task.assigneeKey), "idle",
          "等你派活", actor,
          `看板任务「${task.title}」移回待办，已暂停自动执行`, task.id,
          false, undefined, undefined, undefined, { before, skipLog: true });
      }
      await logTaskEvent(ctx, {
        taskId: task.id, taskTitle: task.title, event: "moved", actor,
        detail: `${ACTOR_LABELS[actor]}把「${task.title}」移到${args.status === "todo" ? "待办" : args.status === "doing" ? "进行中" : "已完成"}${args.reason ? `（${deferring ? "待办原因" : "完成理由"}：${args.reason}）` : ""}${completing && task.executionState === "review" ? "（人工审核通过）" : ""}`,
      });
      if (isBridgeTask(task) && executionState === "pending") {
        await markDispatchedQueued(ctx, task.assigneeKey, task.title, actor,
          `派活「${task.title}」已接单，等待调用`, task.id, before);
      }
      if (isBridgeTask(task) && (executionState === "pending" || args.status === "done")) {
        // Pending: claim now. Done: release any card waiting on this
        // one as its dependency (and advance the queue).
        await runBridgeTick(ctx, actor);
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteTask: defineAction({
    description: "Deletes a task from the board; any derived member-status change is logged.",
    request: z.object({
      id: z.number().int().positive(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const actor = requireWriter(ctx);
      const db = ctx.db<typeof schema>();
      const [task] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, args.id)).limit(1);
      const before = snapshot(await office(ctx));
      // Cards depending on the deleted one are released, not stuck
      // (multi-dependency: only this id leaves their lists).
      const allBefore = await db.select().from(schema.tasks);
      const dependents = allBefore.filter(
        (t) => t.id !== args.id && parseDepIds(t).includes(args.id));
      // Fold into all-history Token stats before the row goes.
      if (task) await archiveDeletedStats(ctx, [task], []);
      await db.delete(schema.tasks).where(eq(schema.tasks.id, args.id));
      await releaseDependencies(ctx, [args.id]);
      if (task) {
        if (task.executionState === "running") {
          // Deleting a running card ends that call's claim on the
          // seat: release to 空闲, or follow the seat's other
          // still-active call's phase (dual-model included). The
          // release logs the transition from the pre-delete state.
          await releaseMemberAfterTask(ctx, memberKeysFor(task.assigneeKey), "idle",
            "等你派活", actor, `看板任务「${task.title}」被删除，执行终止`, task.id,
            false, undefined, undefined, undefined, { before });
        } else {
          await logDerivedChanges(ctx, before, actor, "board", `删除任务「${task.title}」`, [task.assigneeKey]);
        }
        await logTaskEvent(ctx, {
          taskId: task.id, taskTitle: task.title, event: "deleted", actor,
          detail: `${ACTOR_LABELS[actor]}删除任务「${task.title}」${dependents.length ? `（解除 ${dependents.length} 张卡的依赖）` : ""}`,
        });
      }
      if (dependents.length > 0) await runBridgeTick(ctx, actor);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  checkDispatch: defineAction({
    description: "调度检查：$un 在真实调用任何成员前先调这个。$un 自己的状态映射必须在她工作之前就更新（用户规则 2026-12-28）：$un 开始任何明面工作之前——回复、派活、调工具、改空间、验收之前——必须先 dispatchTask assigneeKey=sun 给自己建卡挂牌，状态在工作开始前先切思考中（真调用技能干活的时段再 updateTaskProgress phase=stage, activity=skill 切工作中），以 dispatchTask 返回 memberStatus=thinking 为挂牌确认，确认后才开始工作，绝不许先工作后补卡、更不许工作时还显示空闲；交付时 updateTaskProgress status=done 切已完成。聊天直调也必须经看板：checkDispatch 确认后，派任务那一刻 dispatchTask 建卡切思考中——思考中=纯文本往来全程（派任务/收到任务/思考/输出结果，多轮文本接力始终思考中，阶段文本结果返回也不切工作中，文本咨询类任务全程思考中→已完成）；工作中=真调用技能干活（画图/写代码/转写/跑工具执行），技能真正开始时 updateTaskProgress phase=stage, activity=skill 切工作中，技能结束回 phase=requesting, activity=text 思考中输出或直接交付；成员答复完必须立即 updateTaskProgress status=done 关卡（一次调用自动移入已完成列、切已完成显示45秒后自动空闲），不得等整轮构建/交付结束再批量关卡，思考中只覆盖真实纯文本往来时长；重复关卡幂等不重复记日志。调用失败 phase=failed 切受阻并记录故障；持续追问每一轮重复，不许绕过看板直调）。返回六人真实状态、能否派活和各自进行中的任务/阶段：人工待命/受阻 canDispatch=false 必须拦截且不探活不改派绕过；自动故障受阻 autoBlocked=true（blockedSince/nextProbeAt/probeInFlight 给出探活节奏，系统每30秒对主模型发一条最小真实探活请求，恢复后自动切回对应状态：有待办续跑、无任务空闲、恢复前已被备用完成的只回空闲不重跑；备用执行中恢复则不抢占，备用先完成，随后主力复核满意度（满意确认，不满意主力自己修改）），此时不要直调主模型——dispatchTask 会把卡改派同席备用模型 fallbackExecutor（或看板桥改派空闲成员），按返回的 actualExecutor 调用；已完成45秒内也可直接再派，新任务立即取消倒计时。已发出的调用不能瞬间停止，只能在下一检查点暂停或改派。代执行/子代理没有看板写权限（只有空间主人和主 $un 可写，禁止放宽）：由子代理代执行时，必须由主 $un 在执行前先为每位参与成员 dispatchTask 建卡挂牌，成员答复后由主 $un updateTaskProgress 更新进度/关闭卡片；无卡不得调用成员，更不得让成员真干活却显示空闲。",
    request: z.object({
      memberKey: z.enum(memberKeys).optional(),
    }),
    response: z.object({
      checkedAt: z.string(),
      rule: z.string(),
      members: z.array(z.object({
        key: z.string(), name: z.string(), role: z.string(),
        status: statusEnum, statusLabel: z.string(), bubble: z.string(),
        manualOverride: z.boolean(), load: z.number(),
        autoBlocked: z.boolean(), blockedSince: z.string().nullable(),
        nextProbeAt: z.string().nullable(), probeInFlight: z.boolean(),
        fallbackExecutor: z.string(),
        canDispatch: z.boolean(), blockedReason: z.string(),
        activeTasks: z.array(z.object({
          id: z.number(), title: z.string(), status: taskStatusEnum, step: z.string(),
          stepCurrent: z.number(), stepTotal: z.number(), dispatchKey: z.string().nullable(),
          executionState: executionEnum,
          todoReason: z.string(),
        })),
      })),
      target: z.object({
        key: z.string(), name: z.string(), status: statusEnum,
        canDispatch: z.boolean(), blockedReason: z.string(),
        autoBlocked: z.boolean(), nextProbeAt: z.string().nullable(),
        fallbackExecutor: z.string(),
      }).nullable(),
      // 智能派活 recommendation: the most idle dispatchable member.
      autoRecommendation: z.object({
        key: z.string(), name: z.string(), load: z.number(),
      }).nullable(),
    }),
    async handler(ctx, args) {
      const data = await office(ctx);
      const members = dispatchView(data);
      const target = args.memberKey ? members.find((m) => m.key === args.memberKey) : undefined;
      return {
        checkedAt: new Date().toISOString(),
        rule: "$un 先挂牌后工作：开始任何明面工作之前，先 dispatchTask assigneeKey=sun 给自己建卡，状态在工作前先切思考中（技能执行段 phase=stage 切工作中），确认返回 memberStatus=thinking 后才开始，不许先工作后补卡；交付 status=done。聊天直调与看板派活同一条路：调用前先 checkDispatch，人工待命/受阻不得发出新调用、不探活、不改派绕过；自动故障受阻（autoBlocked=true）主模型由系统每30秒最小探活一次、恢复自动切回对应状态（有待办续跑/无任务空闲/恢复前已被备用完成的只回空闲不重跑；备用执行中恢复则不抢占，备用先完成，随后主力复核满意度（满意确认，不满意主力自己修改）），期间不要直调主模型，dispatchTask 会改派同席备用模型、看板任务由桥改派备用或空闲成员，按 actualExecutor 真实调用并在结果里注明原指派与实际执行者；可派时派任务那一刻 dispatchTask 建卡切思考中（思考中=纯文本往来全程：派任务/收到/思考/输出，多轮文本接力始终思考中，阶段文本结果不切工作中，文本咨询全程思考中→已完成）；工作中只给真调用技能干活（画图/写代码/转写/跑工具）：技能开始 updateTaskProgress phase=stage, activity=skill 切工作中，技能结束 phase=requesting, activity=text 回思考中输出或直接交付；成员纯文本答复完必须立即 updateTaskProgress status=done 关卡——一次调用即自动把卡移入已完成列、成员切已完成（显示45秒后自动空闲，期间可直接再派、新任务立即取消倒计时），不得等整轮构建/交付结束再批量关卡；思考中只覆盖真实纯文本往来时长，答复完到关卡之间的等待不许算进思考中。重复关卡幂等：已完成卡再 updateTaskProgress done 或 moveTask done 直接成功、不重复记状态日志与任务事件，完成只记一条。调用失败 phase=failed 切受阻记录故障并启动探活+改派。持续追问每一轮重复。待命仅人工暂停，等确认不算待命。探活只用最小免费额度，遇付费要求立即停该通道。已发出的调用不会被空间瞬间停止，$un 在下一检查点暂停或改派。代执行/子代理没有看板写权限（只有空间主人和主 $un 可写，禁止放宽）：由子代理代执行时，必须由主 $un 在执行前先为每位参与成员 dispatchTask 建卡挂牌，成员答复后由主 $un updateTaskProgress 更新进度/关闭卡片；无卡不得调用成员，更不得让成员真干活却显示空闲。每人长期记忆只记四类——纠正/偏好/踩坑/教训（用户规则 2026-12-28）：dispatchTask 返回 memberMemories（该成员重要性 Top5 未归档记忆，协同处理按 memberKey 分人）——派活时必须把成员自己的记忆带入她的上下文（只给她本人的，绝不串给别人），引用次数已自动累加，评分与自动归档（每人上限100、≤20建议归档）照常；任务完成不再自动沉淀流水账记忆（成果资料库沉淀不受影响），长按详情也不再展示记忆。用户纠正某成员、或出现踩坑/教训、或用户明确偏好时，$un 必须当场用 addMemberMemory 写入该成员记忆（source=correction/preference/pitfall/lesson），不许只留在聊天里；记忆按成员隔离互不可见。未真实调用就关卡（代关）必须 updateTaskProgress status=done 带 executed=false（或在 step/detail 注明未调用），系统不沉淀成果、绝不记假功；真实执行关卡带 executed=true。Token浪费中心真数据：每次真实调用成员或工具后必须记录——recordToolCall，或 updateTaskProgress 带 toolCall{toolName,status,tokenCount,resultSummary,startedAt,endedAt,durationMs}；记账必须带真实时长（调用开始/结束时间 startedAt+endedAt，或真实测得的 durationMs，禁止估算；实在测不到才省略、面板标未记录不进平均）；渠道没报 token 用量就省略 tokenCount（显示未记录、不计入合计），绝不估算编造；失败/重试如实标 status=failed/retry。$un 本人行（Token浪费中心/通道健康）：$un 的派活/完成任务数取真实看板数据；Muse 平台不向空间报 $un 的调用与 token 用量，如实标未记录、绝不估算，也不得为凑数给自己记假调用——只有真实发生的工具调用才 recordToolCall memberKey=sun。验收门禁（用户规则 2026-12-28）：取消一切自动标关键——紧急任务也不默认关键；只有主人手动在表单勾选「关键任务·验收门禁」时才标关键、走清单+复核门禁。用户未说明要标关键任务时 $un 不得标关键（dispatchTask/createTask 不得传 isKey=true），直接由 GPT 复核：真实调用 GPT-OSS 独立审查后 submitReview reviewer=groq-oss 记录结论，未标关键不走门禁清单、不拦截关卡。已手动标关键的任务：关卡前验收清单必须全部勾选（setAcceptanceItem 逐项勾选），且必须经 GPT 席独立复核或主人复核通过，不过不关卡——updateTaskProgress done / moveTask done / bridge_complete / 编辑进已完成 / 人工审核通过全部被门禁拦截并返回缺什么，不许绕过；复核退回则卡回进行中、退回次数+1、清单保留，改完重新复核；退回≥3次为高危。成果资料库+RAG（第二批）：dispatchTask 同时返回 relatedAssets——按任务标题关键词从成果资料库检索的 Top3 相关成果（标题/标签/摘要/正文加权，带正文），派活时把相关成果引用进成员上下文避免重复劳动，引用次数已自动累加（拦截未发出时为空且不累加）；任务真实完成关卡时系统自动沉淀一条成果（标题+结果摘要/正文，按来源任务去重，未真实调用/代关不沉淀），手动成果用 addAsset 写入，检索用 searchAssets。通道健康在 getOffice 的 channelHealth（或 getChannelHealth）：健康警告/严重成员按 fallbackSuggestion 改派备用，配额一律未记录不编造；成果资料库页面不展示，自动沉淀与 relatedAssets 引用照常。多步骤任务用 createTask/updateTask/setTaskPlan 的 dependsOnTaskIds 编排多依赖——全部依赖已完成桥才领取，成环会被服务端拒绝，同层任务可并行（卡片 parallelHint）；交接时写 handoffNote 交接包（目标/已完成/待办/风险）与 rollbackNote 回滚点，dispatchTask 同样可带。记账带 executor（实际执行模型，备用顶替填备用名）与 permissionScope（真实执行路径），空间内无真沙箱、成员工具执行由 $un 侧完成并登记，不许声称沙箱内执行。",
        members,
        target: target
          ? {
              key: target.key, name: target.name, status: target.status,
              canDispatch: target.canDispatch, blockedReason: target.blockedReason,
              autoBlocked: target.autoBlocked, nextProbeAt: target.nextProbeAt,
              fallbackExecutor: target.fallbackExecutor,
            }
          : null,
        autoRecommendation: resolveAutoAssignee(data),
      };
    },
  }),

  dispatchTask: defineAction({
    description: "真实派活建卡，在派任务的那一刻调用（聊天直调也必须走这里，不许绕过看板）。$un 给自己挂牌也走这里且必须在工作之前：开始任何明面工作之前先 dispatchTask assigneeKey=sun，卡片进进行中、$un 状态先切思考中并即时失效推送到页面，返回 memberStatus=thinking 即挂牌确认，确认后才开始工作（技能执行段 updateTaskProgress phase=stage, activity=skill 切工作中，交付 status=done）；不许先工作后补卡。派给其他成员时：先拦截人工待命/受阻（不发出调用，卡片进待办注明未发出，锁定状态不覆盖、不探活不改派绕过；已完成45秒内不拦截、直接再派并取消倒计时）。目标成员自动故障受阻（autoBlocked）时不直调主模型：卡片改派同席备用模型（originalAssigneeKey 记原指派、actualExecutor 记实际执行者，返回 reassigned=true 与 actualExecutor，$un 按备用模型真实调用并在结果里注明两者；主模型每30秒探活；若主力在备用执行中恢复，不抢占，备用先完成，随后主力复核满意度（满意确认，不满意主力自己修改）；协同处理中受阻成员的子任务同样改派备用）。可派时卡片进进行中 phase=requesting、成员切思考中（思考中=纯文本往来全程：派任务/收到任务/思考/输出结果，多轮文本接力始终思考中，阶段文本结果返回不切工作中，文本咨询类全程思考中→已完成；协同处理六人一起切）。工作中只给真调用技能干活（画图/写代码/转写/跑工具执行）：技能真正开始时 updateTaskProgress phase=stage, activity=skill 切工作中，技能结束 phase=requesting, activity=text 回思考中输出或直接交付；双模型成员 step 写明当前模型、气泡同步，两模型同时调用时状态优先呈现第一个模型（Qwen 优先 27B、GPT 优先 GPT-OSS）；dispatchKey 幂等。最终交付 status=done 切已完成（45秒后自动空闲；同席位另一模型还在执行时跟随剩余调用；备用模型交付不清除主模型故障，探活继续）；调用失败 phase=failed 切受阻记录故障并启动探活+改派。持续追问每一轮重复思考中（技能执行段才工作中）→已完成。代执行/子代理没有看板写权限（只有空间主人和主 $un 可写，禁止放宽）：由子代理代执行时，必须由主 $un 在执行前先为每位参与成员 dispatchTask 建卡挂牌，成员答复后由主 $un updateTaskProgress 更新进度/关闭卡片；无卡不得调用成员，更不得让成员真干活却显示空闲。返回 memberMemories：该成员重要性 Top5 未归档长期记忆（协同处理按 memberKey 分人、每人 Top5），派活时把成员自己的记忆带入她的上下文、绝不串给别人，引用次数已自动累加（拦截未发出调用时为空且不累加）；记忆只记纠正/偏好/踩坑/教训，任务完成不再自动沉淀流水账（成果资料库照常沉淀），用户纠正某成员或出现踩坑教训时 $un 必须用 addMemberMemory 写入该成员。返回 relatedAssets：按任务标题关键词从成果资料库检索的 Top3 相关成果（标题×5/标签×4/摘要×2/正文×1 加权，带正文与作者），派活时引用进成员上下文，引用次数已自动累加（拦截未发出时为空且不累加）；任务真实完成时自动沉淀成果（按来源任务去重，代关不沉淀）。",
    request: z.object({
      dispatchKey: z.string().trim().min(1, "dispatchKey 不能为空").max(120),
      title: z.string().trim().min(1, "任务标题不能为空").max(120),
      detail: z.string().trim().max(500).default(""),
      assigneeKey: assigneeEnum,
      step: z.string().trim().max(120).default(""),
      stepCurrent: z.number().int().min(0).max(999).default(1),
      stepTotal: z.number().int().min(0).max(999).default(0),
      priority: priorityEnum.default("normal"),
      requiresReview: z.boolean().default(false),
      // Acceptance gate: isKey ONLY when the user explicitly said
      // to mark key (owner manual form check); never auto-mark,
      // urgent included. User didn't say → leave false, direct
      // GPT review. Key: checklist all checked + GPT seat
      // 或主人复核通过，不过不关卡。
      isKey: z.boolean().default(false),
      acceptanceChecklist: z.array(acceptanceItemIn).max(30).default([]),
      // 交接包/回滚点 （第三批）: handoffNote=目标/已完成/待办/风险，
      // rollbackNote=出问题时如何回滚；随卡保存、卡片折叠展示。
      rollbackNote: z.string().trim().max(1000).default(""),
      handoffNote: z.string().trim().max(1000).default(""),
    }),
    response: z.object({
      ok: z.boolean(), blocked: z.boolean(), taskId: z.number(),
      memberKey: z.string(), memberName: z.string(), memberStatus: statusEnum,
      canDispatch: z.boolean(), taskStatus: taskStatusEnum, message: z.string(),
      reassigned: z.boolean(), actualExecutor: z.string(),
      originalAssigneeKey: z.string().nullable(),
      // The dispatched member's own Top5 long-term memories by
      // importance score (协同处理： each member's Top5, tagged by
      // memberKey — pass each member only her own). Returned
      // memories count as referenced. Empty when blocked (no call
      // issued, nothing brought into context).
      memberMemories: z.array(memoryOut),
      // 成果资料库 RAG: Top3 assets matching the task title
      // keywords (title/tags/summary/body weighted), with body,
      // for $un to cite into the member's context. Returned
      // assets count as referenced on a fresh dispatch. Empty
      // when blocked or nothing matches — never filler.
      relatedAssets: z.array(assetOut),
    }),
    async handler(ctx, args) {
      const actor = requireWriter(ctx);
      checkStepRange(args.stepCurrent, args.stepTotal);
      const db = ctx.db<typeof schema>();
      const data = await office(ctx);
      const before = snapshot(data);
      const view = dispatchView(data);
      const isAll = args.assigneeKey === "all";
      // 智能派活 in a direct dispatch resolves immediately (most idle).
      const autoPick = args.assigneeKey === "auto" ? resolveAutoAssignee(data) : null;
      const assigneeKey = args.assigneeKey === "auto"
        ? (autoPick?.key ?? "auto") : args.assigneeKey;
      const blockedMembers = view.filter((m) => !m.canDispatch);
      const single = view.find((m) => m.key === assigneeKey);
      if (!isAll && !single) throw new Error("成员不存在");
      const member = isAll
        ? {
            key: "all", name: "协同处理", statusLabel: blockedMembers.length ? blockedMembers.map((m) => `${m.name}${m.statusLabel}`).join("、") : "全体可派",
            status: (blockedMembers[0]?.status ?? "working") as MemberStatus,
            canDispatch: blockedMembers.length === 0,
            blockedReason: blockedMembers.length
              ? `协同处理被拦截：${blockedMembers.map((m) => m.blockedReason).join("；")}`
              : "",
          }
        : single ?? { key: assigneeKey, name: assigneeKey === "auto" ? "智能派活" : assigneeKey, statusLabel: "受阻", status: "recovering" as MemberStatus, canDispatch: false, blockedReason: "成员不存在" };
      const blocked = !member.canDispatch;
      const taskStatus = blocked ? "todo" as const : "doing" as const;
      const [existing] = await db.select().from(schema.tasks)
        .where(eq(schema.tasks.dispatchKey, args.dispatchKey)).limit(1);
      // Acceptance gate fields: no auto key marking (urgent
      // included); an existing owner-marked key card keeps its
      // mark on re-dispatch. A fresh
      // run of a previously finished/failed card resets acceptance
      // (unchecked, 未复核）; an idempotent re-dispatch of a running
      // card keeps its checklist/review state untouched.
      const isKey = args.isKey || (existing?.isKey ?? false);
      const freshRun = !existing || existing.executionState !== "running";
      const checklist = args.acceptanceChecklist.length > 0
        ? buildChecklist(args.acceptanceChecklist,
            freshRun ? [] : parseChecklist(existing?.acceptanceChecklist ?? "[]"))
        : freshRun && existing
          ? parseChecklist(existing.acceptanceChecklist)
              .map((i) => ({ ...i, checked: false, checkedBy: "", checkedAt: null }))
          : parseChecklist(existing?.acceptanceChecklist ?? "[]");
      // Auto-fault 受阻 target: never call the primary — redirect
      // this dispatch to the same-seat backup model. The primary
      // keeps probing every 30 seconds and never re-runs this card.
      const backup = !isAll && !blocked && single?.autoBlocked
        ? sameSeatBackup(assigneeKey, single.errorMessage ?? "",
            `${args.title} ${args.detail}`)
        : null;
      const alreadyReassigned = Boolean(existing?.actualExecutor
        && existing?.originalAssigneeKey === assigneeKey);
      const reassigned = Boolean(backup && !alreadyReassigned);
      const actualExecutor = backup
        ? (existing?.actualExecutor || backup.label)
        : (existing?.actualExecutor ?? "");
      const originalAssigneeKey = backup
        ? (existing?.originalAssigneeKey ?? assigneeKey)
        : (existing?.originalAssigneeKey ?? null);
      const step = args.step || (blocked
        ? `未发出调用：${member.name}当前${member.statusLabel}`
        : backup
          ? `备用模型工作中：${actualExecutor}（原指派${member.name}受阻），正在调用，等待回复`
          : `已收到任务，思考中：正在调用${member.name}`);
      const detailNote = reassigned
        ? `【受阻改派】原指派${member.name}自动故障受阻（每30秒探活中），实际执行：${actualExecutor}。若主力在备用执行中恢复，不抢占：备用先完成，随后主力复核满意度（满意确认，不满意主力自己修改）。`
        : "";
      const detail = detailNote && !args.detail.includes(detailNote)
        ? (args.detail ? `${args.detail}\n${detailNote}` : detailNote)
        : args.detail;
      let taskId: number;
      if (existing) {
        taskId = existing.id;
        await db.update(schema.tasks).set({
          title: args.title, detail, assigneeKey,
          originalAssigneeKey, actualExecutor,
          fallbackCount: existing.fallbackCount + (reassigned ? 1 : 0),
          status: taskStatus, step, stepCurrent: args.stepCurrent, stepTotal: args.stepTotal,
          source: "dispatch", executionState: blocked ? "blocked" : "running",
          phase: blocked ? "queued" as const : "requesting" as const, phaseAt: new Date(),
          startedAt: blocked ? existing.startedAt : (existing.startedAt ?? new Date()),
          completedAt: null, errorCode: "", errorMessage: "",
          priority: args.priority, requiresReview: args.requiresReview,
          isKey, acceptanceChecklist: JSON.stringify(checklist),
          rollbackNote: args.rollbackNote || existing.rollbackNote,
          handoffNote: args.handoffNote || existing.handoffNote,
          ...(freshRun
            ? { gateReviewStatus: "unreviewed" as const, gateReviewer: "", gateReviewNote: "", gateReviewAt: null }
            : {}),
          claimedAt: blocked ? null : new Date(), updatedAt: new Date(),
        }).where(eq(schema.tasks.id, existing.id));
      } else {
        const [row] = await db.insert(schema.tasks).values({
          title: args.title, detail, assigneeKey,
          originalAssigneeKey, actualExecutor,
          fallbackCount: reassigned ? 1 : 0,
          status: taskStatus, step, stepCurrent: args.stepCurrent, stepTotal: args.stepTotal,
          source: "dispatch", dispatchKey: args.dispatchKey,
          priority: args.priority, requiresReview: args.requiresReview,
          isKey, acceptanceChecklist: JSON.stringify(checklist),
          rollbackNote: args.rollbackNote, handoffNote: args.handoffNote,
          executionState: blocked ? "blocked" : "running",
          phase: blocked ? "queued" as const : "requesting" as const, phaseAt: new Date(),
          startedAt: blocked ? null : new Date(),
          claimedAt: blocked ? null : new Date(),
        }).returning({ id: schema.tasks.id });
        if (!row) throw new Error("派活建卡失败，请重试");
        taskId = row.id;
      }
      if (blocked) {
        // Intercepted before any call: 待命/受阻 is the user's control
        // and stays exactly as set; the card waits in 待办.
        await logDerivedChanges(ctx, before, actor, "dispatch",
          `派活被拦截「${args.title}」：${member.blockedReason}`, [assigneeKey]);
      } else {
        // dispatchTask is called at the dispatch instant: 思考中
        // from receiving through thinking/output (pure-text whole
        // process; only a skill start event flips to 工作中).
        // Cancels any 45s
        // 已完成 countdown at once. Manual locks never overwritten
        // (blocked path above). A primary-model request clears an
        // auto fault; a backup-model request (reassigned card, or a
        // 协同处理 sub-task for an auto-blocked member) does not —
        // probing continues underneath.
        for (const key of memberKeysFor(assigneeKey)) {
          const keyAutoBlocked = data.members.find((m) => m.key === key)?.autoBlocked;
          await setBridgeMemberStatus(ctx, [key], "thinking",
            isAll ? `协同处理：${step}` : step,
            actor, `真实派活「${args.title}」已派发，思考中（纯文本往来）`, true, taskId,
            undefined, undefined, !keyAutoBlocked, { before });
        }
      }
      await logTaskEvent(ctx, {
        taskId, taskTitle: args.title,
        event: blocked ? "blocked" : reassigned ? "reassigned" : "dispatched", actor,
        detail: blocked
          ? `派活「${args.title}」被拦截：${member.blockedReason}`
          : `${ACTOR_LABELS[actor]}真实派活「${args.title}」给${member.name}（${PRIORITY_LABELS[args.priority]}${autoPick ? `，智能派活按最空闲选中，负载${autoPick.load}` : ""}${args.requiresReview ? "，需人工审核" : ""}${isKey ? `，关键任务·验收清单 ${checklist.length} 项` : ""}）${backup ? `；原指派${member.name}受阻探活中，改派${actualExecutor}执行` : ""}`,
      });
      // 派活带入长期记忆： the dispatched member's Top5 unarchived
      // memories by importance score ride back for $un to put into
      // her context (协同处理： each member's own Top5, tagged —
      // never another member's). A fresh dispatch counts them as
      // referenced; an idempotent re-dispatch of a still-running
      // card and a blocked dispatch (no call issued) do not.
      const freshDispatch = !existing || existing.executionState !== "running";
      const memberMemories = blocked
        ? []
        : await topMemoriesForDispatch(
            ctx,
            memberKeysFor(assigneeKey).filter(
              (k) => MEMBERS.some((m) => m.key === k)),
            5, freshDispatch);
      // 派活带入相关成果： Top3 by task-title keywords, cited
      // into context by $un; referenceCount bumps only on a
      // fresh, actually-issued dispatch.
      const relatedAssets = blocked
        ? []
        : await topAssetsForDispatch(ctx, args.title, freshDispatch);
      ctx.invalidateQueries();
      const allBlockedNote = isAll
        ? data.members.filter((m) => m.autoBlocked)
            .map((m) => `${m.name}受阻，其子任务改派${m.fallbackExecutor}`).join("；")
        : "";
      return {
        ok: !blocked, blocked, taskId, memberMemories, relatedAssets,
        memberKey: member.key, memberName: member.name,
        memberStatus: blocked ? member.status : "thinking" as MemberStatus,
        canDispatch: member.canDispatch, taskStatus,
        reassigned, actualExecutor, originalAssigneeKey,
        message: blocked
          ? member.blockedReason
          : backup
          ? `原指派 ${member.name} 自动故障受阻（每30秒探活中），已改派备用模型 ${actualExecutor}，看板卡片 #${taskId} 进行中。不要调用主模型；调用方式：${backup.guide} 结果里注明原指派与实际执行者。`
          : isAll
          ? `已派给全体工作人员协同处理，看板卡片 #${taskId} 进行中：${step}${allBlockedNote ? `（${allBlockedNote}）` : ""}`
          : `已派给 ${member.name}，看板卡片 #${taskId} 进行中：${step}`,
      };
    },
  }),

  updateTaskProgress: defineAction({
    description: "上报真实执行事件并同步成员状态/气泡（看板桥与聊天直调共用），按活动种类分（2026-12-27 新定义）：思考中=纯文本往来全程（派任务/收到任务/思考/输出结果，多轮文本接力始终思考中，阶段文本结果返回不切工作中，文本咨询类全程思考中→已完成）——纯文本事件报 phase=requesting, activity=text（step 写明正在调用哪个模型/接力到哪一步）；工作中=真调用技能干活（画图/写代码/转写/跑工具执行）——技能真正开始报 phase=stage, activity=skill 切工作中，技能结束回 phase=requesting, activity=text 思考中输出或直接交付。activity 是判定依据：activity=text 永远思考中（即使误报 phase=stage 也按文本接力处理），activity=skill 永远工作中；不带 activity 时 phase=stage 视为技能执行、phase=requesting 视为纯文本。只报 status=doing 不带 phase 不再冒充工作中：跟随卡片当前阶段（文本思考中/技能工作中）。协同处理单人交付（memberKey+status=done）是文本阶段交付，成员保持思考中接力，整卡由 bridge_complete 收尾。status=done 最终交付：一次调用即关卡——卡自动移入已完成列（status 与列一致、completedAt 写入、依赖解除），成员切已完成显示45秒后自动空闲（需人工审核的先工作中待审核）；成员纯文本答复完必须立即这样关卡，不得等整轮构建/交付结束再批量关卡，思考中只覆盖真实纯文本往来时长；对已完成卡重复 status=done 幂等成功、不重复记状态日志与任务事件（完成只记一条，from 为真实前状态）；phase=failed 调用故障（切受阻，errorCode/errorMessage 记录故障类型与原因；失败卡自动进备用改派队列：同席备用/空闲成员接手同一张卡，备用完成原卡自动关闭到已完成并注明备用完成，不许长期挂进行中显示执行失败；真正无人接手且未完成的保留失败标记与原因，卡片回待办；不要把失败伪装成完成/空闲，也不要另建一张卡重复做）。协同处理逐个调用时带 memberKey 只更新该成员；双模型接力 step 写明当前模型、气泡同步，两模型同时调用时状态优先呈现第一个模型（Qwen 优先 27B、GPT 优先 GPT-OSS）；同席位另一张卡还在执行时跟随剩余调用。人工待命/受阻锁定不覆盖。用 id 或 dispatchKey 定位，桥执行 agent 可带 claimToken。返回成员当前状态供下一检查点判断。可选带 toolCall{toolName,status:success|failed|retry,tokenCount,resultSummary,startedAt,endedAt,memberKey} 记录这次真实工具/模型调用（Token浪费中心真数据、卡片折叠展示）；渠道没报 token 用量就省略 tokenCount（未记录、不计入合计），绝不估算。status=done 关卡不再沉淀流水账记忆（记忆只记纠正/偏好/踩坑/教训，由 $un 用 addMemberMemory 写入；成果资料库照常自动沉淀）；未真实调用/代关必须带 executed=false（或 step/detail 注明未调用），不沉淀假成果；真实执行带 executed=true。toolCall 记账必须带真实时长 startedAt+endedAt 或 durationMs，禁止估算。",
    request: z.object({
      id: z.number().int().positive().optional(),
      dispatchKey: z.string().trim().min(1).max(120).optional(),
      claimToken: z.string().trim().max(80).default(""),
      memberKey: z.enum(memberKeys).optional(),
      // Actual executor when a backup model runs a reassigned
      // （协同处理） sub-task: proves the backup works, never that
      // the blocked primary recovered — probing continues.
      executor: z.string().trim().max(120).default(""),
      phase: z.enum(["requesting", "stage", "failed"]).optional(),
      // Activity kind (user redefinition 2026-12-27): text = pure
      // text exchange （思考中 whole process, stage text results
      // included); skill = truly calling a skill to work （画图/
      // 写代码/转写/跑工具， 工作中 while it runs). When present it
      // decides the status; phase alone keeps the legacy shorthand
      // (requesting=text, stage=skill).
      activity: z.enum(["text", "skill"]).optional(),
      step: z.string().trim().max(120).optional(),
      stepCurrent: z.number().int().min(0).max(999).optional(),
      stepTotal: z.number().int().min(0).max(999).optional(),
      status: taskStatusEnum.optional(),
      // Fake-credit guard (2026-12-28): status=done settles an
      // asset ONLY for real execution (memories no longer settle
      // on completion at all). executed=false （未真实调用/代关）
      // settles nothing; executed=true asserts the assignee
      // really ran; omitted = infer from tool-call evidence and
      // 未调用 wording in step/detail.
      executed: z.boolean().optional(),
      detail: z.string().trim().max(500).optional(),
      errorCode: z.string().trim().max(60).default(""),
      errorMessage: z.string().trim().max(500).default(""),
      // Optional real tool/model call record carried with this
      // progress report (Token浪费中心真数据）: recorded verbatim,
      // tokenCount omitted = 未记录 (never estimated). memberKey
      // names the called member on a 协同处理 card; otherwise the
      // card's assignee. startedAt/endedAt are ISO instants;
      // omitted startedAt = now, omitted endedAt = still running /
      // unrecorded duration.
      toolCall: z.object({
        toolName: z.string().trim().min(1, "工具名不能为空").max(120),
        memberKey: z.enum(memberKeys).optional(),
        status: z.enum(["success", "failed", "retry"]).default("success"),
        tokenCount: z.number().int().min(0).max(100_000_000).nullable().optional(),
        resultSummary: z.string().trim().max(500).default(""),
        startedAt: z.string().trim().max(40).optional(),
        endedAt: z.string().trim().max(40).optional(),
        // Real measured call duration; with startedAt/endedAt or
        // alone. 记账必须带真实时长 (2026-12-28).
        durationMs: z.number().int().min(0).max(604_800_000).optional(),
        // Ledger provenance: actual executor + path.
        executor: z.string().trim().max(120).default(""),
        permissionScope: z.string().trim().max(160).default(""),
      }).optional(),
    }),
    response: z.object({
      ok: z.boolean(), taskId: z.number(), title: z.string(),
      taskStatus: taskStatusEnum, step: z.string(),
      stepCurrent: z.number(), stepTotal: z.number(),
      memberKey: z.string().nullable(), memberStatus: statusEnum.nullable(),
      canDispatch: z.boolean().nullable(), message: z.string(),
    }),
    async handler(ctx, args) {
      if (!args.id && !args.dispatchKey) throw new Error("需要提供任务 id 或 dispatchKey");
      const db = ctx.db<typeof schema>();
      const [task] = args.id
        ? await db.select().from(schema.tasks).where(eq(schema.tasks.id, args.id)).limit(1)
        : await db.select().from(schema.tasks).where(eq(schema.tasks.dispatchKey, args.dispatchKey ?? "")).limit(1);
      if (!task) throw new Error("任务不存在，可能已被删除");
      // True pre-event status/bubble for the status log from: the
      // task row flips phase/status below, after which derivation
      // would already show the NEW state and falsify the from.
      const before = snapshot(await office(ctx));
      // Owner/$un, or the bridge execution agent presenting the
      // current claim token for this card.
      const actor = args.claimToken && task.claimToken && args.claimToken === task.claimToken
        ? (bridgeActor(ctx) ?? "system" as Actor)
        : requireWriter(ctx);
      const perMember = Boolean(args.memberKey && task.assigneeKey === "all");
      // Record the carried real tool/model call first, so even the
      // idempotent-close and primary-review paths below keep the
      // ledger truthful. Unresolvable member （协同处理 without
      // memberKey) records nothing rather than guessing an owner.
      let toolCallNote = "";
      let toolCallMemberKey: string | undefined;
      if (args.toolCall) {
        const callMemberKey = args.toolCall.memberKey
          ?? (perMember ? args.memberKey : undefined)
          ?? (task.assigneeKey && MEMBERS.some((m) => m.key === task.assigneeKey)
            ? task.assigneeKey : undefined);
        if (callMemberKey) {
          const times = resolveCallTimes(args.toolCall);
          await insertToolCall(ctx, {
            taskId: task.id, memberKey: callMemberKey,
            toolName: args.toolCall.toolName,
            startedAt: times.startedAt, endedAt: times.endedAt,
            status: args.toolCall.status,
            tokenCount: args.toolCall.tokenCount ?? null,
            resultSummary: args.toolCall.resultSummary,
            executor: args.toolCall.executor
              || (MEMBERS.find((m) => m.key === callMemberKey)?.name ?? callMemberKey),
            permissionScope: args.toolCall.permissionScope
              || (args.claimToken && task.claimToken
                && args.claimToken === task.claimToken
                ? "看板桥执行 agent（领取令牌）· $un 侧执行登记"
                : "主人/$un 登记 · $un 侧执行"),
          });
          toolCallMemberKey = callMemberKey;
          toolCallNote = times.durationMs == null
            ? "；工具调用已记录（时长未记录，下次记账请带 startedAt/endedAt 或 durationMs 真实时长）"
            : "；工具调用已记录";
        } else {
          toolCallNote = "；工具调用未记录（协同处理需带 memberKey 指明被调用成员）";
        }
      }
      // Idempotent completion (user rule 2026-12-28): repeating
      // status=done on an already-completed card (in the 已完成
      // column, or the legacy status=doing + executionState/phase=
      // done residue) succeeds immediately with NO duplicate status
      // log and NO duplicate task event — completion was logged
      // exactly once, at the real delivery instant. The legacy
      // residue is silently normalized into the 已完成 column. A
      // card waiting at the 人工审核 gate likewise stays put on a
      // repeated done (approval is moveTask done, never a second
      // progress report bypassing review).
      if (args.status === "done" && !perMember
        && (task.status === "done" || task.executionState === "review"
          || (task.status === "doing" && task.executionState === "done" && task.phase === "done"))) {
        const inReview = task.executionState === "review" && task.status !== "done";
        if (!inReview && (task.status !== "done" || task.executionState !== "done" || !task.completedAt)) {
          const now = new Date();
          await db.update(schema.tasks).set({
            status: "done" as const, executionState: "done" as const,
            phase: "done" as const, phaseAt: task.phaseAt ?? now,
            completedAt: task.completedAt ?? now, updatedAt: now,
          }).where(eq(schema.tasks.id, task.id));
        }
        const after = await office(ctx);
        const member = task.assigneeKey && task.assigneeKey !== "all"
          ? dispatchView(after).find((m) => m.key === task.assigneeKey)
          : undefined;
        ctx.invalidateQueries();
        return {
          ok: true, taskId: task.id, title: task.title,
          taskStatus: inReview ? task.status : "done" as const,
          step: task.step, stepCurrent: task.stepCurrent, stepTotal: task.stepTotal,
          memberKey: task.assigneeKey,
          memberStatus: member?.status ?? null,
          canDispatch: member ? member.canDispatch : null,
          message: (inReview
            ? "已在人工审核节点等待审核，重复上报完成已幂等忽略（审核通过请 moveTask done）"
            : "卡片已完成，重复上报完成已幂等忽略，不重复记日志") + toolCallNote,
        };
      }
      // Backup delivery reported via progress (chat direct dispatch)
      // after the primary recovered mid-execution: queue the primary
      // satisfaction review instead of final delivery.
      if (args.status === "done" && !perMember
        && task.primaryReviewState === "pending"
        && task.executionState === "running") {
        const queued = await queuePrimaryReview(
          ctx, task, args.detail ?? task.result, actor);
        if (queued) {
          const reviewName = MEMBERS.find(
            (m) => m.key === queued.primaryReviewMemberKey)?.name
            ?? queued.primaryReviewMemberKey ?? "主力";
          await runBridgeTick(ctx, actor);
          const after = await office(ctx);
          const member = dispatchView(after).find(
            (m) => m.key === queued.assigneeKey);
          ctx.invalidateQueries();
          return {
            ok: true, taskId: task.id, title: task.title,
            taskStatus: "todo" as const, step: queued.step,
            stepCurrent: queued.stepCurrent, stepTotal: queued.stepTotal,
            memberKey: queued.assigneeKey,
            memberStatus: member?.status ?? null,
            canDispatch: member ? member.canDispatch : null,
            message: `备用模型已完成，已转主力${reviewName}复核满意度（满意确认交付，不满意主力自己修改）${toolCallNote}`,
          };
        }
      }
      // Acceptance gate: status=done closing a key task requires
      // the checklist fully checked + review approved, else the
      // close is rejected naming what is missing (card and member
      // status stay exactly as they were). Entering the human
      // review gate is not closing — approval there is gated too.
      if (args.status === "done" && !perMember
        && !(task.requiresReview && task.executionState !== "done"
          && task.executionState !== "review")) {
        assertGatePassed(task);
      }
      const keys = perMember && args.memberKey
        ? [args.memberKey]
        : memberKeysFor(task.assigneeKey);
      const now = new Date();
      // Activity kind decides 思考中 vs 工作中 (2026-12-27
      // redefinition): text = pure-text exchange whole process
      // （收到/思考/输出/多轮接力， stage text results included) ->
      // requesting/思考中， even if phase=stage was reported by old
      // habit; skill = truly calling a skill （画图/写代码/转写/
      // 跑工具） -> stage/工作中 while it runs, skill end reported
      // as text again. No activity: phase keeps its shorthand
      // (requesting=text, stage=skill).
      const eventPhase = args.phase === "failed" ? "failed" as const
        : args.activity === "text" ? "requesting" as const
        : args.activity === "skill" ? "stage" as const
        : args.phase;
      const hasEvent = Boolean(eventPhase);
      // A per-member done on a 协同处理 card is that member's text
      // stage delivery: she stays 思考中 for the relay, never flips
      // to 工作中 on a stage result; the card itself finishes via
      // bridge_complete.
      const fullDone = args.status === "done" && !perMember;
      // status=done closes the card in this one call (user rule
      // 2026-12-28): it outranks any phase/activity reported in the
      // same call, so the card auto-moves into the 已完成 column
      // (status/column agree, completedAt written below) instead of
      // staying 进行中 until a second moveTask done — the two-call
      // close that stretched 思考中 past the real text exchange and
      // logged completion twice. The coordinator closes each card
      // the moment its member answers; no batch close at round end.
      const status = perMember && args.status === "done"
        ? "doing" as const
        : fullDone ? "done" as const
        : args.phase === "failed" && !perMember
          ? "todo" as const
          : hasEvent ? "doing" as const
          : args.status ?? task.status;
      const stepTotal = args.stepTotal ?? task.stepTotal;
      let stepCurrent = args.stepCurrent ?? task.stepCurrent;
      if (fullDone && stepTotal > 0) stepCurrent = stepTotal;
      if (status === "doing" && stepCurrent === 0) stepCurrent = 1;
      checkStepRange(stepCurrent, stepTotal);
      const toReview = fullDone && task.requiresReview
        && task.executionState !== "done" && task.executionState !== "review";
      const effectiveStatus = toReview ? "doing" as const : status;
      // Backup completion reported on the original card (chat direct
      // dispatch): auto-close to 已完成 noting 备用完成 (user rule
      // 2026-12-28), never leave it hanging as 执行失败.
      const backupExecutor = fullDone && !toReview
        ? (args.executor || task.actualExecutor) : "";
      const backupDoneNote = backupExecutor
        ? `【备用完成】原指派${MEMBERS.find((m) => m.key === (task.originalAssigneeKey ?? task.assigneeKey))?.name ?? "成员"}失败受阻，备用${backupExecutor}已接手完成本任务，原卡自动关闭。`
        : "";
      const step = toReview ? "待人工审核"
        : backupDoneNote && (!args.step || args.step === "已完成")
          ? `备用已完成 · ${backupExecutor}`.slice(0, 120)
          : args.step ?? (fullDone && !task.step ? "已完成" : task.step);
      const phase = toReview ? "review" as const
        : fullDone ? "done" as const
        : eventPhase === "failed" && !perMember ? "failed" as const
        : eventPhase && !perMember ? eventPhase
        : args.status === "todo" ? "queued" as const
        // status=doing alone never fabricates 工作中： it follows
        // the card's current activity phase (text 思考中 / skill
        // 工作中）, defaulting to text 思考中 for a fresh card.
        : args.status === "doing"
          ? (["requesting", "stage", "claimed"].includes(task.phase)
            ? task.phase : "requesting" as const)
        : task.phase;
      await db.update(schema.tasks).set({
        ...(fullDone && task.primaryReviewState === "running" ? {
          primaryReviewState: "done" as const,
          primaryReviewResult: args.detail ?? task.result,
          primaryReviewAt: now,
        } : {}),
        ...(args.phase === "failed" && !perMember
          && task.primaryReviewState === "pending" ? {
            primaryReviewState: "" as const,
            primaryReviewMemberKey: null, fallbackRecoveredAt: null,
          } : {}),
        ...(args.phase === "failed" && !perMember
          && task.primaryReviewState === "running" ? {
            primaryReviewState: "pending" as const,
          } : {}),
        status: effectiveStatus, step, stepCurrent, stepTotal,
        phase, phaseAt: now,
        executionState: toReview ? "review" as const
          : fullDone ? "done" as const
          : args.phase === "failed" && !perMember ? "failed" as const
          : status === "doing" ? "running" as const
          : status === "todo" ? "pending" as const
          : task.executionState,
        ...((eventPhase === "requesting" || eventPhase === "stage") && !task.startedAt ? { startedAt: now } : {}),
        ...(fullDone && !toReview ? { completedAt: now } : {}),
        ...(args.phase === "failed" && !perMember
          ? { errorCode: args.errorCode || "execution_failed", errorMessage: args.errorMessage || step }
          : hasEvent ? { errorCode: "", errorMessage: "" } : {}),
        ...(backupDoneNote ? {
          actualExecutor: backupExecutor,
          originalAssigneeKey: task.originalAssigneeKey ?? task.assigneeKey,
          errorCode: "", errorMessage: "",
        } : {}),
        detail: backupDoneNote
          && !(args.detail ?? task.detail).includes(backupDoneNote)
          ? ((args.detail ?? task.detail)
            ? `${args.detail ?? task.detail}\n${backupDoneNote}` : backupDoneNote)
          : (args.detail ?? task.detail),
        updatedAt: now,
      }).where(eq(schema.tasks.id, task.id));
      // Member status follows the reported real event. Manual locks
      // are never overwritten; parallel cards aggregate in office().
      if (toReview) {
        await releaseMemberAfterTask(ctx, keys, "working",
          `待审核：${task.title}`, actor,
          `进度更新「${task.title}」：待人工审核`, task.id,
          false, undefined, undefined, undefined, { before });
      } else if (fullDone) {
        await releaseMemberAfterTask(ctx, keys, "done",
          `已完成：${task.title}`, actor,
          `真实派活「${task.title}」交付完成`, task.id,
          false, undefined, undefined, undefined, { before });
        // One-call close = final delivery: settle an asset ONLY
        // for members who really executed (fake-credit guard
        // 2026-12-28; memories never settle on completion).
        // executed=false or 未调用/代关 wording in
        // step/detail settles nothing; executed=true settles the
        // assignees; omitted settles members with tool-call
        // evidence on this card (incl. the call carried above),
        // plus $un on her own card (she really did the work), and
        // otherwise trusts a plain close with a result summary.
        // The review-gate path settles on approval instead.
        const closeText = `${step} ${args.detail ?? ""}`;
        let settleKeys: string[] = [];
        if (args.executed === false || NOT_CALLED_RE.test(closeText)) {
          settleKeys = [];
        } else if (args.executed === true) {
          settleKeys = keys;
        } else {
          const evidence = new Set(await toolCallMemberKeys(ctx, task.id));
          if (toolCallMemberKey) evidence.add(toolCallMemberKey);
          settleKeys = keys.filter((k) => evidence.has(k) || k === "sun");
          if (!settleKeys.length && (args.detail?.trim() || task.result.trim())) {
            settleKeys = keys;
          }
        }
        await settleTaskAsset(ctx, task,
          task.result || args.detail || step, { keys: settleKeys });
      } else if (args.phase === "failed") {
        const message = args.errorMessage || step || "执行失败";
        await releaseMemberAfterTask(ctx, keys, "recovering",
          `受阻：${message}`.slice(0, 60), actor,
          `真实派活「${task.title}」故障受阻：${message}`, task.id,
          false, args.errorCode || "execution_failed", message,
          undefined, { before });
      } else if ((perMember && args.status === "done") || eventPhase === "requesting") {
        // Pure-text exchange (or a member's text stage delivery in
        // a 协同处理 relay): 思考中 throughout, output included.
        for (const key of keys) {
          await setBridgeMemberStatus(ctx, [key], "thinking",
            step || `思考中：${task.title}`, actor,
            `进度更新「${task.title}」：纯文本往来，思考中`, true, task.id,
            undefined, undefined,
            !args.executor && !isSameSeatFallbackTask(key, task), { before });
        }
      } else if (eventPhase === "stage" || args.status === "doing") {
        // Skill truly executing -> 工作中. A bare status=doing
        // follows the card's activity phase instead of fabricating
        // 工作中 for text work.
        const workingNow = eventPhase === "stage" || phase === "stage";
        const bubble = task.assigneeKey === "all" && !perMember
          ? `协同处理：${task.title}`
          : (step && step !== "已完成" ? step : task.title);
        for (const key of keys) {
          await setBridgeMemberStatus(ctx, [key],
            workingNow ? "working" : "thinking", bubble, actor,
            `进度更新「${task.title}」：${workingNow ? "技能执行中，工作中" : "纯文本往来，思考中"}`, true, task.id,
            undefined, undefined,
            !args.executor && !isSameSeatFallbackTask(key, task), { before });
        }
      } else if (args.status === "todo") {
        await releaseMemberAfterTask(ctx, keys, "idle",
          `已接单，等待调用：${task.title}`, actor,
          `进度更新「${task.title}」：${step || status}`, task.id,
          false, undefined, undefined, undefined, { before });
      }
      let after = await office(ctx);
      if (step !== task.step || effectiveStatus !== task.status || hasEvent) {
        await logTaskEvent(ctx, {
          taskId: task.id, taskTitle: task.title,
          event: toReview ? "review_requested" : args.phase === "failed" ? "failed" : "progress", actor,
          detail: toReview
            ? `「${task.title}」执行完成，进入人工审核节点，等待你通过或退回`
            : fullDone
              ? `「${task.title}」交付完成，已自动移入已完成列${step && step !== "已完成" ? `：${step}` : ""}`
            : eventPhase === "requesting"
              ? `「${task.title}」纯文本往来，思考中：${step}`
              : eventPhase === "stage"
                ? `「${task.title}」技能执行中，工作中：${step}`
              : args.phase === "failed"
                ? `「${task.title}」故障受阻：${args.errorMessage || step}`
                : `「${task.title}」进度：${step || effectiveStatus}`,
        });
      }
      // A fresh auto fault starts the 30-second probe schedule and
      // fallback reassignment at once (board cards for the blocked
      // member are reassigned by this tick, not left waiting). A
      // one-call close likewise ticks at once, exactly like
      // moveTask done: cards waiting on this one as a dependency
      // are released and the queue advances in the same instant,
      // so status, column, logs and dependents all move together.
      if ((args.phase === "failed" && !perMember) || (fullDone && !toReview)) {
        await runBridgeTick(ctx, actor);
        after = await office(ctx);
      }
      const member = perMember && args.memberKey
        ? dispatchView(after).find((m) => m.key === args.memberKey)
        : task.assigneeKey && task.assigneeKey !== "all"
          ? dispatchView(after).find((m) => m.key === task.assigneeKey)
          : undefined;
      ctx.invalidateQueries();
      return {
        ok: true, taskId: task.id, title: task.title, taskStatus: effectiveStatus,
        step, stepCurrent, stepTotal,
        memberKey: perMember ? (args.memberKey ?? null) : task.assigneeKey,
        memberStatus: member?.status ?? null,
        canDispatch: member ? member.canDispatch : null,
        message: member && !member.canDispatch
          ? `${member.blockedReason}（进度已记录${toolCallNote}）`
          : `进度已记录：${step || status}${toolCallNote}`,
      };
    },
  }),

  bridge_tick: defineAction({
    description: "自动派活桥（每30秒静默运行，也在看板建卡时立即触发）：先扫已完成45秒过期回归空闲、每30分钟自动清除一次工作日志与已完成任务、回收卡死的执行中任务（8分钟无 phase 事件/写回：重新领取、移回待办则暂停、重试满3次标故障受阻）；再对到期自动故障受阻成员发出探活（每成员每30秒最多一条最小真实请求，探活 agent 经 reportProbeResult 回报，成功切回对应状态、失败保持受阻并排下一次，付费墙停探该通道；人工待命/受阻与 $un 不探活）；再原子领取一张未执行的看板任务（一次一张，优先级序；新鲜失败的聊天直调卡同样进备用改派队列，备用完成原卡自动关闭到已完成注明备用完成，无人接手的失败卡保留失败标记与原因并回待办、不挂进行中），人工待命/受阻不领取（blocked 等待解除、不改派绕过），自动故障受阻成员的卡改派同席备用模型优先、无备用改派能力最匹配的空闲成员（卡片标明「备用模型工作中」与实际执行者；主力在备用执行中恢复不抢占，备用先完成，随后主力复核满意度（满意确认，不满意主力自己修改）；改派上限2次防循环），协同处理中受阻成员子任务同样改派不整单卡死；领取即成员收到任务、切思考中（纯文本往来全程：收到/思考/输出，多轮文本接力始终思考中），agent 真实调用对应免费 AI 并以 phase+activity 事件写回（纯文本 requesting+text 思考中；真调用技能画图/写代码/转写/跑工具时 stage+skill 工作中，技能结束回 requesting+text）+ bridge_complete（已完成45秒）/bridge_fail（受阻记故障并启动探活+改派）。空队列什么都不做。",
    request: z.object({}),
    response: z.object({
      claimed: z.boolean(), taskId: z.number().nullable(),
      assigneeKey: z.string().nullable(), memberName: z.string(),
      executionState: z.string(), blockedCount: z.number(),
      recoveredCount: z.number(), message: z.string(),
      probeMembers: z.array(z.string()), reassigned: z.boolean(),
    }),
    async handler(ctx) {
      const actor = requireBridgeWriter(ctx);
      return runBridgeTick(ctx, actor);
    },
  }),

  reportProbeResult: defineAction({
    description: "探活 agent 回报自动故障受阻成员的最小真实探活结果（bridge_tick 每30秒领取一次探活时发放一次性 probeToken，过期/重复回报被拒绝，防旧探活覆盖新状态）：ok=true 表示主模型真实返回有效回复，成员立即切回对应状态——有待办/失败卡重新发出续跑（收到任务切思考中，纯文本往来全程）、无未完任务切空闲、任务已被备用完成只切空闲不重跑；ok=false 保持受阻，记录故障类型/原因/时间并排下一次探活（30秒后），errorCode=payment_required 时停用该通道且不再探活。恢复与每次探活失败都进工作日志与状态日志。人工受阻/待命不探活，也不能用本动作解除人工锁。",
    request: z.object({
      memberKey: z.enum(memberKeys),
      probeToken: z.string().trim().max(80).default(""),
      ok: z.boolean(),
      model: z.string().trim().max(120).default(""),
      errorCode: z.string().trim().max(60).default(""),
      errorMessage: z.string().trim().max(500).default(""),
    }),
    response: z.object({
      ok: z.boolean(), memberKey: z.string(), memberName: z.string(),
      memberStatus: statusEnum, recovered: z.boolean(),
      nextProbeAt: z.string().nullable(), message: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const memberName = MEMBERS.find((m) => m.key === args.memberKey)?.name ?? args.memberKey;
      const [row] = await db.select().from(schema.memberStates)
        .where(eq(schema.memberStates.memberKey, args.memberKey)).limit(1);
      // Token guard, same discipline as bridge claim tokens: while
      // a probe is outstanding only its exact token may report.
      let actor: Actor;
      if (row?.probeToken) {
        if (!args.probeToken || args.probeToken !== row.probeToken) {
          throw new Error("探活回报被拒绝：探活令牌已失效（可能已被新一轮探活取代）");
        }
        actor = bridgeActor(ctx) ?? "system";
      } else {
        actor = requireBridgeWriter(ctx);
        if (!row?.blockedSince) {
          const data = await office(ctx);
          const member = data.members.find((m) => m.key === args.memberKey);
          return {
            ok: true, memberKey: args.memberKey, memberName,
            memberStatus: member?.status ?? "idle" as MemberStatus,
            recovered: false, nextProbeAt: null,
            message: `${memberName} 当前不在自动故障受阻探活中，回报幂等忽略`,
          };
        }
      }
      if (row && isManualLock(row)) {
        throw new Error("人工待命/受阻不自动探活恢复，只能手动解除");
      }
      if (args.ok && !row?.probeToken && row?.errorCode === "payment_required") {
        throw new Error("该通道已遇付费墙停用且不再探活；确认恢复免费后由 $un 手动切回空闲");
      }
      const now = new Date();
      const before = snapshot(await office(ctx)).get(args.memberKey);
      if (args.ok) {
        // Recovery mid-fallback-execution: never preempt the backup.
        // Mark its running card(s) so completion queues the primary
        // satisfaction review. Cards a fallback already finished
        // before recovery are not re-run or reviewed.
        const reviewMarked = await markPrimaryReviewPending(ctx, args.memberKey, actor);
        // Retire the fault, re-issue her waiting failed cards, then
        // let the tick claim — 思考中 begins at the receiving
        // instant. No waiting work = 空闲.
        const requeued = await requeueFailedCardsFor(
          ctx, args.memberKey, actor, "探活恢复，重新发出执行");
        const data = await office(ctx);
        const member = data.members.find((m) => m.key === args.memberKey);
        const fallbackRunning = member
          && (member.status === "thinking" || member.status === "working");
        await db.update(schema.memberStates)
          .set({
            lastProbeAt: now, probeAttempts: 0,
            probeToken: null, probeClaimedAt: null, updatedAt: now,
          })
          .where(eq(schema.memberStates.memberKey, args.memberKey));
        await recordMemberEvent(ctx, {
          key: args.memberKey,
          status: fallbackRunning && member ? member.status : "idle",
          bubble: fallbackRunning && member
            ? member.bubble
            : MEMBERS.find((m) => m.key === args.memberKey)?.defaultBubble ?? "",
          actor, source: "system", logSource: "system",
          note: `探活成功${args.model ? `（${args.model}）` : ""}，主模型恢复${reviewMarked ? `；${reviewMarked} 张备用执行中任务不抢占，备用完成后主力复核` : ""}${requeued ? `，${requeued} 张待办卡重新发出续跑` : reviewMarked ? "" : "，无未完任务切回空闲"}`,
          taskId: member?.currentTaskId ?? row?.currentTaskId ?? null,
          clearFault: true,
          before: before ?? null,
        });
        await logTaskEvent(ctx, {
          taskId: member?.currentTaskId ?? null,
          taskTitle: member?.currentTaskTitle || memberName,
          event: "probe_recovered", actor,
          detail: `${memberName} 探活成功${args.model ? `（${args.model}）` : ""}，主模型恢复${reviewMarked ? `；${reviewMarked} 张备用执行中任务不抢占，备用完成后主力复核满意度` : ""}${requeued ? `，${requeued} 张待办卡重新发出续跑` : reviewMarked ? "" : "，切回空闲（恢复前已被备用完成的任务不重跑）"}`,
        });
        if (requeued > 0 || reviewMarked > 0) await runBridgeTick(ctx, actor);
        const after = await office(ctx);
        const afterMember = after.members.find((m) => m.key === args.memberKey);
        ctx.invalidateQueries();
        return {
          ok: true, memberKey: args.memberKey, memberName,
          memberStatus: afterMember?.status ?? "idle" as MemberStatus,
          recovered: true, nextProbeAt: null,
          message: `${memberName} 探活成功，已恢复${reviewMarked ? `；${reviewMarked} 张备用执行中任务不抢占，完成后主力复核` : ""}${requeued ? `，${requeued} 张待办卡重新发出续跑` : reviewMarked ? "" : "，切回空闲"}`,
        };
      }
      // Still blocked: record the fault, schedule the next probe
      // 3 minutes out (payment wall stops probing that channel).
      const errorCode = args.errorCode || "probe_failed";
      const errorMessage = args.errorMessage || "探活未恢复";
      const paymentWall = errorCode === "payment_required";
      const nextProbeAt = paymentWall
        ? null : new Date(now.getTime() + PROBE_INTERVAL_MS);
      await db.update(schema.memberStates)
        .set({
          errorCode, errorMessage: errorMessage.slice(0, 300), errorAt: now,
          blockedSince: row?.blockedSince ?? now,
          nextProbeAt, lastProbeAt: now,
          probeAttempts: (row?.probeAttempts ?? 0) + 1,
          probeToken: null, probeClaimedAt: null, updatedAt: now,
        })
        .where(eq(schema.memberStates.memberKey, args.memberKey));
      const after = await office(ctx);
      const afterMember = after.members.find((m) => m.key === args.memberKey);
      await logStatusChange(ctx, {
        memberKey: args.memberKey, actor,
        fromStatus: before?.status ?? "recovering",
        toStatus: afterMember?.status ?? "recovering",
        fromBubble: before?.bubble ?? "",
        toBubble: afterMember?.bubble ?? "",
        source: "system",
        note: paymentWall
          ? `探活遇付费墙（${errorMessage}），停用该通道且不再探活`
          : `探活未恢复（${errorCode}：${errorMessage}），30秒后再探`,
        taskId: afterMember?.currentTaskId ?? row?.currentTaskId ?? null,
        version: row?.version ?? 0, eventId: crypto.randomUUID(),
      });
      await logTaskEvent(ctx, {
        taskId: afterMember?.currentTaskId ?? null,
        taskTitle: afterMember?.currentTaskTitle || memberName,
        event: "probe_failed", actor,
        detail: paymentWall
          ? `${memberName} 探活遇付费墙（${errorMessage}），停用该通道且不再探活，保持受阻`
          : `${memberName} 探活未恢复（${errorCode}：${errorMessage}），保持受阻，30秒后再探`,
      });
      ctx.invalidateQueries();
      return {
        ok: true, memberKey: args.memberKey, memberName,
        memberStatus: afterMember?.status ?? "recovering" as MemberStatus,
        recovered: false,
        nextProbeAt: nextProbeAt ? nextProbeAt.toISOString() : null,
        message: paymentWall
          ? `${memberName} 探活遇付费墙，已停用该通道且不再探活，保持受阻`
          : `${memberName} 探活未恢复，保持受阻，30秒后再探`,
      };
    },
  }),

  bridge_complete: defineAction({
    description: "后台执行 agent 写回看板任务结果：一般卡片移到已完成、result 保存完整结果，成员切已完成显示45秒后自动空闲（同席位另一卡还在执行时跟随剩余调用）；需人工审核的先工作中待审核。若主力在备用执行中已恢复（primaryReviewState=pending），备用写回不算最终交付，卡片自动转回主力复核满意度（满意确认交付，不满意主力自己修改后由主力写回最终结果，primaryReviewState=done）。重复写回幂等，不覆盖首次结果。",
    request: z.object({
      id: z.number().int().positive(),
      claimToken: z.string().trim().max(80).default(""),
      result: z.string().trim().min(1, "结果不能为空").max(20000),
      step: z.string().trim().max(120).default("已完成"),
    }),
    response: z.object({
      ok: z.boolean(), taskId: z.number(), executionState: z.string(), message: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [task] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, args.id)).limit(1);
      if (!task) {
        requireBridgeWriter(ctx);
        return { ok: false, taskId: args.id, executionState: "failed", message: "任务不存在，可能已被删除，结果未写回" };
      }
      const actor = authorizeBridgeCallback(ctx, task, args.claimToken);
      if (task.executionState === "done") {
        return { ok: true, taskId: task.id, executionState: "done", message: "该任务已写回过结果，幂等忽略重复写回" };
      }
      if (task.executionState === "review") {
        return { ok: true, taskId: task.id, executionState: "review", message: "该任务已写回结果，正在等待人工审核" };
      }
      if (task.executionState !== "running" && task.executionState !== "gate") {
        return { ok: false, taskId: task.id, executionState: task.executionState, message: "该任务未在执行中，拒绝写回结果" };
      }
      const before = snapshot(await office(ctx));
      // Backup finished after the primary recovered mid-execution:
      // not final delivery yet — queue the primary satisfaction
      // review (satisfied confirm / unsatisfied primary revises).
      if (task.primaryReviewState === "pending") {
        const queued = await queuePrimaryReview(ctx, task, args.result, actor);
        if (queued) {
          const reviewName = MEMBERS.find(
            (m) => m.key === queued.primaryReviewMemberKey)?.name
            ?? queued.primaryReviewMemberKey ?? "主力";
          // Release the fallback executor's seat (done 45s) when it
          // differs from the primary; the primary seat follows the
          // queued review card via office() aggregation.
          if (task.assigneeKey && task.assigneeKey !== queued.assigneeKey
            && task.assigneeKey !== "all") {
            await releaseMemberAfterTask(ctx, [task.assigneeKey], "done",
              `已完成：${task.title}`, actor,
              `看板任务「${task.title}」备用执行完成，转主力复核`, task.id,
              false, undefined, undefined, undefined, { before });
          }
          await runBridgeTick(ctx, actor);
          ctx.invalidateQueries();
          return {
            ok: true, taskId: task.id, executionState: "pending",
            message: `任务「${task.title}」备用模型已完成，已转主力${reviewName}复核满意度（满意确认交付，不满意主力自己修改）`,
          };
        }
      }
      // Acceptance gate: a key task's result is saved and the card
      // parks at 待验收 (executionState=gate) until the checklist
      // is fully checked AND review approved. The writeback is
      // rejected as a CLOSE and returns what is missing, but the
      // result is never lost and the card is never re-executed
      // while it waits. Once the gate passes, closing proceeds
      // via moveTask done / updateTaskProgress done / a repeat
      // bridge_complete.
      const missing = gateMissing(task);
      if (missing.length > 0) {
        await db.update(schema.tasks).set({
          status: "doing", executionState: "gate", result: args.result,
          claimToken: null, claimedAt: null,
          phase: "review", phaseAt: new Date(),
          step: "待验收：清单勾选 + 复核通过后关卡",
          stepCurrent: task.stepTotal > 0 ? task.stepTotal : task.stepCurrent,
          updatedAt: new Date(),
        }).where(eq(schema.tasks.id, task.id));
        await logTaskEvent(ctx, {
          taskId: task.id, taskTitle: task.title, event: "gate_waiting", actor,
          detail: `「${task.title}」结果已写回，停在验收门禁待验收。缺：${missing.join("；")}`,
        });
        await releaseMemberAfterTask(ctx, memberKeysFor(task.assigneeKey), "working",
          `待验收：${task.title}`, actor,
          `看板任务「${task.title}」等待验收门禁`, task.id,
          false, undefined, undefined, undefined, { before });
        await runBridgeTick(ctx, actor);
        ctx.invalidateQueries();
        return {
          ok: false, taskId: task.id, executionState: "gate",
          message: `验收门禁未通过，关键任务「${task.title}」不能关卡。缺：${missing.join("；")}。结果已保存并停在待验收，不要重试写回、不要 bridge_fail；清单勾满且复核通过后关卡。`,
        };
      }
      const reviewDone = task.primaryReviewState === "running";
      const reviewFields = reviewDone ? {
        primaryReviewState: "done" as const,
        primaryReviewResult: args.result,
        primaryReviewAt: new Date(),
      } : {};
      // Human review gate: result is saved but the card stays in
      // 进行中 as 待人工审核 until the user approves or rejects.
      if (task.requiresReview) {
        await db.update(schema.tasks).set({
          ...reviewFields,
          status: "doing", executionState: "review", result: args.result, claimToken: null,
          phase: "review", phaseAt: new Date(),
          claimedAt: null, step: "待人工审核",
          stepCurrent: task.stepTotal > 0 ? task.stepTotal : task.stepCurrent,
          updatedAt: new Date(),
        }).where(eq(schema.tasks.id, task.id));
        await logTaskEvent(ctx, {
          taskId: task.id, taskTitle: task.title, event: "review_requested", actor,
          detail: `「${task.title}」执行完成，进入人工审核节点，等待你通过或退回`,
        });
        await releaseMemberAfterTask(ctx, memberKeysFor(task.assigneeKey), "working",
          `待审核：${task.title}`, actor,
          `看板任务「${task.title}」等待人工审核`, task.id,
          false, undefined, undefined, undefined, { before });
        await runBridgeTick(ctx, actor);
        ctx.invalidateQueries();
        return { ok: true, taskId: task.id, executionState: "review", message: `任务「${task.title}」已执行完成，等待人工审核` };
      }
      // Backup takeover completion auto-closes the ORIGINAL card to
      // 已完成 and notes 备用完成 (user rule 2026-12-28): it never
      // stays in 进行中/待办 showing 执行失败 after the backup did it.
      const backupDoneNote = !reviewDone && task.actualExecutor
        ? `【备用完成】原指派${MEMBERS.find((m) => m.key === task.originalAssigneeKey)?.name ?? task.originalAssigneeKey ?? "成员"}失败受阻，备用${task.actualExecutor}已接手完成本任务，原卡自动关闭。`
        : "";
      await db.update(schema.tasks).set({
        ...reviewFields,
        status: "done", executionState: "done", result: args.result, claimToken: null,
        phase: "done", phaseAt: new Date(), completedAt: new Date(),
        errorCode: "", errorMessage: "",
        todoReason: "", todoReasonAt: null, doneReason: "", doneReasonAt: null,
        ...(backupDoneNote && !task.detail.includes(backupDoneNote)
          ? { detail: task.detail ? `${task.detail}\n${backupDoneNote}` : backupDoneNote }
          : {}),
        step: reviewDone ? "主力复核完成，已交付"
          : backupDoneNote ? `备用已完成 · ${task.actualExecutor}`.slice(0, 120)
          : (args.step || "已完成"),
        stepCurrent: task.stepTotal > 0 ? task.stepTotal : task.stepCurrent,
        updatedAt: new Date(),
      }).where(eq(schema.tasks.id, task.id));
      await logTaskEvent(ctx, {
        taskId: task.id, taskTitle: task.title,
        event: reviewDone ? "primary_review_done" : "completed", actor,
        detail: reviewDone
          ? `「${task.title}」主力复核完成（满意确认或主力已修改），最终结果已写回卡片`
          : backupDoneNote
            ? `「${task.title}」备用已完成（${task.actualExecutor}），原卡自动关闭到已完成，结果已写回卡片`
            : `「${task.title}」执行完成，结果已写回卡片`,
      });
      await releaseMemberAfterTask(ctx, memberKeysFor(task.assigneeKey), "done",
        `已完成：${task.title}`, actor,
        `看板任务「${task.title}」执行完成`, task.id,
        false, undefined, undefined, undefined, { before });
      // Final delivery settles an asset for whoever really
      // executed: the assignee(s) on a normal bridge writeback; on
      // a same-seat backup completion the blocked original did NOT
      // run, so she settles nothing (fake-credit guard; memories
      // never settle on completion). A reassigned idle member is
      // the assignee and settles. The review-gate path settles on
      // approval instead, never twice.
      const settleKeys = backupDoneNote
        ? []
        : memberKeysFor(task.assigneeKey);
      // The asset library settles the delivered result even on a
      // backup completion — authored by the backup label, never
      // credited to the blocked primary.
      await settleTaskAsset(ctx, task, args.result, {
        keys: settleKeys,
        fallbackName: backupDoneNote ? task.actualExecutor : undefined,
      });
      // Advance the queue: claim the next card (incl. ones whose
      // dependency this completion just released).
      await runBridgeTick(ctx, actor);
      ctx.invalidateQueries();
      return { ok: true, taskId: task.id, executionState: "done", message: backupDoneNote ? `任务「${task.title}」备用已完成（${task.actualExecutor}），原卡已自动关闭到已完成` : `任务「${task.title}」已完成，结果已写回卡片` };
    },
  }),

  bridge_fail: defineAction({
    description: "后台执行 agent 写回看板任务故障：executionState=failed、卡片回待办保存失败原因，成员切自动故障受阻并记录故障类型（errorCode）/原因/时间/受影响任务（同席位另一卡还在执行时跟随剩余调用，故障记在卡片与日志），随即启动每30秒最小探活并由桥把本卡改派同席备用模型/空闲成员执行（主力在备用执行中恢复不抢占，备用先完成，随后主力复核满意度）；errorCode=payment_required 时停用该通道且不再探活。blocked=true 表示人工待命/受阻未发出调用，等待手动解除后桥重新领取，锁定状态不覆盖、不探活、不改派绕过。",
    request: z.object({
      id: z.number().int().positive(),
      claimToken: z.string().trim().max(80).default(""),
      error: z.string().trim().min(1, "失败原因不能为空").max(2000),
      errorCode: z.string().trim().max(60).default(""),
      step: z.string().trim().max(120).default(""),
      result: z.string().trim().max(20000).default(""),
      blocked: z.boolean().default(false),
    }),
    response: z.object({
      ok: z.boolean(), taskId: z.number(), executionState: z.string(), message: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [task] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, args.id)).limit(1);
      if (!task) {
        requireBridgeWriter(ctx);
        return { ok: false, taskId: args.id, executionState: "failed", message: "任务不存在，可能已被删除" };
      }
      const actor = authorizeBridgeCallback(ctx, task, args.claimToken);
      if (task.executionState === "done") {
        return { ok: false, taskId: task.id, executionState: "done", message: "该任务已完成，不接受失败写回" };
      }
      if (task.executionState !== "running") {
        return { ok: false, taskId: task.id, executionState: task.executionState, message: "该任务未在执行中，拒绝写回失败" };
      }
      const executionState = args.blocked ? "blocked" as const : "failed" as const;
      const before = snapshot(await office(ctx));
      // Fallback failed after primary recovery: no result to review —
      // clear the review mark; the tick hands the card back to the
      // recovered primary to execute. Primary review itself failed:
      // back to pending, waiting for the primary (30s probing),
      // backup result preserved for the retry.
      const reviewTransition = task.primaryReviewState === "pending"
        ? { primaryReviewState: "" as const, primaryReviewMemberKey: null, fallbackRecoveredAt: null }
        : task.primaryReviewState === "running"
          ? { primaryReviewState: "pending" as const }
          : {};
      await db.update(schema.tasks).set({
        ...reviewTransition,
        status: "todo", executionState,
        phase: args.blocked ? "queued" as const : "failed" as const, phaseAt: new Date(),
        errorCode: args.blocked ? "" : (args.errorCode || "execution_failed"),
        errorMessage: args.blocked ? "" : args.error,
        result: task.primaryReviewState === "running"
          ? task.result
          : (args.result || args.error),
        step: (args.step || (args.blocked ? `未发出调用：${args.error}` : `执行失败：${args.error}`)).slice(0, 120),
        claimedAt: args.blocked ? null : task.claimedAt,
        claimToken: null,
        // Blocked = never actually called; don't burn retry attempts.
        ...(args.blocked ? { claimAttempts: 0 } : {}),
        updatedAt: new Date(),
      }).where(eq(schema.tasks.id, task.id));
      await logTaskEvent(ctx, {
        taskId: task.id, taskTitle: task.title,
        event: args.blocked ? "blocked" : "failed", actor,
        detail: `「${task.title}」${args.blocked ? "被拦截未发出" : "执行失败"}：${args.error}`,
      });
      if (!args.blocked) {
        // Real fault -> 受阻 with type/reason/time/task recorded.
        // Never disguised as 空闲 or 已完成.
        await releaseMemberAfterTask(ctx, memberKeysFor(task.assigneeKey), "recovering",
          `受阻：${args.error}`.slice(0, 60), actor,
          `看板任务「${task.title}」执行故障受阻：${args.error}`, task.id,
          false, args.errorCode || "execution_failed", args.error,
          undefined, { before });
      } else {
        // Never called: leave 待命/受阻 untouched, but if the seat's
        // other model is still running, keep its bubble truthful.
        await releaseMemberAfterTask(ctx, memberKeysFor(task.assigneeKey), "idle",
          "执行失败，等待重新发出", actor,
          `看板任务「${task.title}」未发出调用`, task.id, true,
          undefined, undefined, undefined, { before });
      }
      await runBridgeTick(ctx, actor);
      ctx.invalidateQueries();
      return {
        ok: true, taskId: task.id, executionState,
        message: args.blocked
          ? `任务「${task.title}」未发出，成员解除待命/受阻后桥会自动重新领取`
          : `任务「${task.title}」执行失败，原因已写回卡片，编辑任务可重新发出`,
      };
    },
  }),

  getStatusLog: defineAction({
    description: "查询状态变更记录：谁（actor）何时把哪位成员从什么状态改成什么状态，可按成员过滤。",
    request: z.object({
      memberKey: z.enum(memberKeys).optional(),
      limit: z.number().int().min(1).max(200).default(50),
    }),
    response: z.object({ logs: z.array(statusLogOut) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = args.memberKey
        ? await db.select().from(schema.statusChangeLog)
            .where(eq(schema.statusChangeLog.memberKey, args.memberKey))
            .orderBy(desc(schema.statusChangeLog.createdAt), desc(schema.statusChangeLog.id))
            .limit(args.limit)
        : await db.select().from(schema.statusChangeLog)
            .orderBy(desc(schema.statusChangeLog.createdAt), desc(schema.statusChangeLog.id))
            .limit(args.limit);
      return {
        logs: rows.map((l) => ({
          id: l.id, memberKey: l.memberKey,
          memberName: MEMBERS.find((m) => m.key === l.memberKey)?.name ?? l.memberKey,
          actor: l.actor, fromStatus: l.fromStatus, toStatus: l.toStatus,
          fromBubble: l.fromBubble, toBubble: l.toBubble, source: l.source,
          note: l.note, createdAt: l.createdAt.toISOString(),
          taskId: l.taskId, version: l.version, eventId: l.eventId,
        })),
      };
    },
  }),

  setTaskUrgent: defineAction({
    description: "紧急优先按钮：把一张未完成任务提升为紧急优先级并排到执行队列最前（最近提升的先跑），立即触发派活桥领取；正在执行的调用不会被打断，紧急任务在下一领取时插队；依赖未完成或成员待命/受阻时仍等待，解除后优先执行。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      const actor = requireWriter(ctx);
      const db = ctx.db<typeof schema>();
      const [task] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, args.id)).limit(1);
      if (!task) throw new Error("任务不存在，可能已被删除");
      if (task.status === "done") throw new Error("任务已完成，不能再设紧急优先");
      const now = new Date();
      await db.update(schema.tasks)
        .set({ priority: "urgent", urgentAt: now, updatedAt: now })
        .where(eq(schema.tasks.id, args.id));
      await logTaskEvent(ctx, {
        taskId: task.id, taskTitle: task.title, event: "urgent", actor,
        detail: `${ACTOR_LABELS[actor]}把「${task.title}」设为紧急优先，排到队列最前（紧急不自动标关键，未手动标关键则直接由 GPT 复核）`,
      });
      let message = `「${task.title}」已设为紧急优先`;
      if (task.executionState === "running") {
        message += "（正在执行中）";
      } else if (task.executionState === "review") {
        message += "（等待人工审核）";
      } else if (task.executionState === "paused") {
        message += "（已暂停，移到进行中后优先执行）";
      } else {
        const tick = await runBridgeTick(ctx, actor);
        message += tick.taskId === task.id && tick.claimed
          ? "，已插队领取执行"
          : "，将在下一次领取时插队优先执行";
      }
      ctx.invalidateQueries();
      return { ok: true, message };
    },
  }),

  reviewTask: defineAction({
    description: "人工审核节点：对处于待人工审核（executionState=review，成员工作中待审核）的任务通过（→已完成，成员已完成显示45秒后自动空闲，释放依赖它的任务）或退回（必填原因，写入备注并重新发出，成员空闲气泡已接单等待调用）；只有空间主人和 $un 可审核。",
    request: z.object({
      id: z.number().int().positive(),
      decision: z.enum(["approve", "reject"]),
      reason: z.string().trim().max(300).default(""),
    }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      const actor = requireWriter(ctx);
      const db = ctx.db<typeof schema>();
      const [task] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, args.id)).limit(1);
      if (!task) throw new Error("任务不存在，可能已被删除");
      if (task.executionState !== "review") throw new Error("该任务不在待人工审核状态");
      if (args.decision === "reject" && !args.reason) throw new Error("退回必须填写原因");
      // Human-review approval closes the card: the acceptance
      // gate applies here too, no side door.
      if (args.decision === "approve") assertGatePassed(task);
      const before = snapshot(await office(ctx));
      const now = new Date();
      if (args.decision === "approve") {
        await db.update(schema.tasks).set({
          status: "done", executionState: "done", step: "人工审核通过",
          phase: "done", phaseAt: now, completedAt: now,
          reviewNote: args.reason, reviewAt: now,
          todoReason: "", todoReasonAt: null,
          stepCurrent: task.stepTotal > 0 ? task.stepTotal : task.stepCurrent,
          updatedAt: now,
        }).where(eq(schema.tasks.id, args.id));
        await logTaskEvent(ctx, {
          taskId: task.id, taskTitle: task.title, event: "review_approved", actor,
          detail: `${ACTOR_LABELS[actor]}人工审核通过「${task.title}」${args.reason ? `（${args.reason}）` : ""}`,
        });
        await releaseMemberAfterTask(ctx, memberKeysFor(task.assigneeKey), "done",
          `已完成：${task.title}`, actor,
          `看板任务「${task.title}」人工审核通过`, task.id,
          false, undefined, undefined, undefined, { before });
        // Approval is the completion instant for a review-gated
        // card: settle an asset here (deduped) — but only with
        // execution evidence (a written-back result or tool
        // calls); a review card with neither settles nothing.
        // Memories never settle on completion.
        const evidence = await toolCallMemberKeys(ctx, task.id);
        const settleKeys = memberKeysFor(task.assigneeKey).filter(
          (k) => evidence.includes(k)
            || (task.result.trim() !== ""
              && !NOT_CALLED_RE.test(task.result)));
        await settleTaskAsset(ctx, task, task.result || args.reason,
          { keys: settleKeys });
        await runBridgeTick(ctx, actor);
        ctx.invalidateQueries();
        return { ok: true, message: `「${task.title}」审核通过，已完成` };
      }
      // Reject: feedback goes into the detail so the re-run sees it,
      // then the card is re-issued to the bridge immediately.
      const feedback = `【人工审核退回 ${now.toLocaleString("zh-CN")}】${args.reason}`;
      await db.update(schema.tasks).set({
        status: "todo", executionState: "pending",
        phase: "queued", phaseAt: now, completedAt: null,
        detail: task.detail ? `${task.detail}\n${feedback}` : feedback,
        step: `审核退回：${args.reason}`.slice(0, 120),
        reviewNote: args.reason, reviewAt: now,
        claimedAt: null, claimToken: null, claimAttempts: 0,
        acceptanceChecklist: JSON.stringify(parseChecklist(task.acceptanceChecklist)
          .map((i) => ({ ...i, checked: false, checkedBy: "", checkedAt: null }))),
        gateReviewStatus: "unreviewed", gateReviewer: "", gateReviewNote: "", gateReviewAt: null,
        source: "manual", updatedAt: now,
      }).where(eq(schema.tasks.id, args.id));
      await logTaskEvent(ctx, {
        taskId: task.id, taskTitle: task.title, event: "review_rejected", actor,
        detail: `${ACTOR_LABELS[actor]}人工审核退回「${task.title}」：${args.reason}`,
      });
      await releaseMemberAfterTask(ctx, memberKeysFor(task.assigneeKey), "idle",
        `已接单，等待调用：${task.title}`, actor,
        `看板任务「${task.title}」人工审核退回`, task.id,
        false, undefined, undefined, undefined, { before });
      const tick = await runBridgeTick(ctx, actor);
      ctx.invalidateQueries();
      return {
        ok: true,
        message: tick.taskId === task.id && tick.claimed
          ? `「${task.title}」已退回并重新发出执行`
          : `「${task.title}」已退回，等待重新执行`,
      };
    },
  }),

  setAcceptanceItem: defineAction({
    description: "验收门禁逐项勾选：勾选/取消勾选关键任务验收清单的一项（记录勾选人与时间，写工作日志）。只有空间主人和 $un 可写，访客只读被拒。清单全部勾选后还须 submitReview 复核通过才能关卡。",
    request: z.object({
      id: z.number().int().positive(),
      itemId: z.string().trim().min(1).max(80),
      checked: z.boolean(),
    }),
    response: z.object({
      ok: z.boolean(), checkedCount: z.number(), totalCount: z.number(),
      gateMissing: z.array(z.string()), message: z.string(),
    }),
    async handler(ctx, args) {
      const actor = requireWriter(ctx);
      const db = ctx.db<typeof schema>();
      const [task] = await db.select().from(schema.tasks)
        .where(eq(schema.tasks.id, args.id)).limit(1);
      if (!task) throw new Error("任务不存在，可能已被删除");
      if (!task.isKey) throw new Error("该任务不是关键任务，没有验收清单");
      if (task.status === "done") throw new Error("任务已完成，验收清单已锁定");
      const items = parseChecklist(task.acceptanceChecklist);
      const item = items.find((i) => i.id === args.itemId);
      if (!item) throw new Error("验收条目不存在，可能清单已被更新");
      item.checked = args.checked;
      item.checkedBy = args.checked ? ACTOR_LABELS[actor] : "";
      item.checkedAt = args.checked ? new Date().toISOString() : null;
      await db.update(schema.tasks).set({
        acceptanceChecklist: JSON.stringify(items), updatedAt: new Date(),
      }).where(eq(schema.tasks.id, task.id));
      const checkedCount = items.filter((i) => i.checked).length;
      await logTaskEvent(ctx, {
        taskId: task.id, taskTitle: task.title,
        event: args.checked ? "gate_checked" : "gate_unchecked", actor,
        detail: `${ACTOR_LABELS[actor]}${args.checked ? "勾选" : "取消勾选"}「${task.title}」验收条目「${item.label}」（${checkedCount}/${items.length}）`,
      });
      const missing = gateMissing({ ...task, acceptanceChecklist: JSON.stringify(items) });
      ctx.invalidateQueries();
      return {
        ok: true, checkedCount, totalCount: items.length, gateMissing: missing,
        message: missing.length === 0
          ? "验收门禁已通过，可以关卡"
          : `验收清单 ${checkedCount}/${items.length}，还缺：${missing.join("；")}`,
      };
    },
  }),

  addAcceptanceItem: defineAction({
    description: "给手动标关键的任务验收清单补一条验收条目。新增条目会重置复核状态为未复核。只有空间主人和 $un 可写，访客只读被拒。",
    request: z.object({
      id: z.number().int().positive(),
      label: z.string().trim().min(1, "验收条目不能为空").max(160),
    }),
    response: z.object({
      ok: z.boolean(), totalCount: z.number(), message: z.string(),
    }),
    async handler(ctx, args) {
      const actor = requireWriter(ctx);
      const db = ctx.db<typeof schema>();
      const [task] = await db.select().from(schema.tasks)
        .where(eq(schema.tasks.id, args.id)).limit(1);
      if (!task) throw new Error("任务不存在，可能已被删除");
      if (!task.isKey) throw new Error("该任务不是关键任务，先标为关键再设验收清单");
      if (task.status === "done") throw new Error("任务已完成，验收清单已锁定");
      const items = parseChecklist(task.acceptanceChecklist);
      if (items.length >= 30) throw new Error("验收清单最多 30 项");
      items.push({
        id: `item-${Date.now().toString(36)}-${items.length + 1}`,
        label: args.label, checked: false, checkedBy: "", checkedAt: null,
      });
      await db.update(schema.tasks).set({
        acceptanceChecklist: JSON.stringify(items),
        gateReviewStatus: "unreviewed", gateReviewer: "",
        gateReviewNote: "", gateReviewAt: null,
        updatedAt: new Date(),
      }).where(eq(schema.tasks.id, task.id));
      await logTaskEvent(ctx, {
        taskId: task.id, taskTitle: task.title, event: "gate_item_added", actor,
        detail: `${ACTOR_LABELS[actor]}给「${task.title}」验收清单新增条目「${args.label}」（共 ${items.length} 项，复核重置）`,
      });
      ctx.invalidateQueries();
      return { ok: true, totalCount: items.length, message: `验收清单已补条目，共 ${items.length} 项` };
    },
  }),

  submitReview: defineAction({
    description: "复核：复核人只能是 GPT 席（reviewer=groq-oss，$un 真实调用 GPT-OSS 独立审查后代为提交）或主人（reviewer=owner）。未标关键的任务不走门禁清单，直接由 GPT 复核并记录结论（通过即可直接关卡，退回带说明返工）；只有主人手动标关键的任务才走清单+复核门禁：通过后清单勾满才可关卡，退回则卡回进行中、退回次数+1（≥3 高危）、验收清单保留。看板卡退回会带复核说明重新发出执行。只有空间主人和 $un 可写，访客只读被拒。",
    request: z.object({
      id: z.number().int().positive(),
      reviewer: z.enum(["groq-oss", "owner"]),
      decision: z.enum(["approve", "reject"]),
      note: z.string().trim().max(500).default(""),
    }),
    response: z.object({
      ok: z.boolean(), gateReviewStatus: gateReviewStatusEnum,
      gateRejectCount: z.number(), gateMissing: z.array(z.string()),
      message: z.string(),
    }),
    async handler(ctx, args) {
      const actor = requireWriter(ctx);
      const db = ctx.db<typeof schema>();
      const [task] = await db.select().from(schema.tasks)
        .where(eq(schema.tasks.id, args.id)).limit(1);
      if (!task) throw new Error("任务不存在，可能已被删除");
      if (task.status === "done") throw new Error("任务已完成，不能再复核");
      if (args.decision === "reject" && !args.note) {
        throw new Error("复核退回必须填写说明");
      }
      const reviewerLabel = GATE_REVIEWER_LABELS[args.reviewer] ?? args.reviewer;
      const now = new Date();
      const before = snapshot(await office(ctx));
      if (args.decision === "approve") {
        await db.update(schema.tasks).set({
          gateReviewStatus: "approved", gateReviewer: reviewerLabel,
          gateReviewNote: args.note, gateReviewAt: now, updatedAt: now,
        }).where(eq(schema.tasks.id, task.id));
        await logTaskEvent(ctx, {
          taskId: task.id, taskTitle: task.title, event: "gate_approved", actor,
          detail: `${reviewerLabel}复核通过「${task.title}」${args.note ? `：${args.note}` : ""}`,
        });
        const missing = gateMissing({ ...task, gateReviewStatus: "approved" });
        ctx.invalidateQueries();
        return {
          ok: true, gateReviewStatus: "approved" as const,
          gateRejectCount: task.gateRejectCount, gateMissing: missing,
          message: !task.isKey
            ? `GPT 复核通过「${task.title}」（未标关键，不走门禁清单，可直接关卡）`
            : missing.length === 0
              ? `复核通过，验收门禁已齐，可以关卡「${task.title}」`
              : `复核通过，还缺：${missing.join("；")}`,
        };
      }
      // Reject: back to 进行中, reject count +1, checklist kept.
      // A board card re-issues to the bridge with the feedback in
      // its detail; a dispatch card returns to running for $un to
      // re-dispatch the rework.
      const rejectCount = task.gateRejectCount + 1;
      const feedback = `【复核退回第 ${rejectCount} 次 · ${reviewerLabel} ${now.toLocaleString("zh-CN")}】${args.note}`;
      const isBoard = isBridgeTask(task);
      await db.update(schema.tasks).set({
        gateReviewStatus: "rejected", gateReviewer: reviewerLabel,
        gateReviewNote: args.note, gateReviewAt: now,
        gateRejectCount: rejectCount,
        status: "doing",
        executionState: isBoard && task.assigneeKey ? "pending" : "running",
        phase: isBoard && task.assigneeKey ? "queued" : "requesting",
        phaseAt: now, completedAt: null,
        detail: task.detail ? `${task.detail}\n${feedback}` : feedback,
        step: `复核退回第 ${rejectCount} 次：${args.note}`.slice(0, 120),
        claimedAt: null, claimToken: null, claimAttempts: 0,
        source: isBoard ? "manual" as const : task.source,
        updatedAt: now,
      }).where(eq(schema.tasks.id, task.id));
      await logTaskEvent(ctx, {
        taskId: task.id, taskTitle: task.title, event: "gate_rejected", actor,
        detail: `${reviewerLabel}复核退回「${task.title}」（第 ${rejectCount} 次${rejectCount >= 3 ? "，高危" : ""}）：${args.note}；卡回进行中${task.isKey ? "，验收清单保留" : "（未标关键，直接 GPT 复核）"}`,
      });
      if (isBoard && task.assigneeKey) {
        await releaseMemberAfterTask(ctx, memberKeysFor(task.assigneeKey), "idle",
          `已接单，等待调用：${task.title}`, actor,
          `看板任务「${task.title}」复核退回，重新发出`, task.id,
          false, undefined, undefined, undefined, { before });
        await runBridgeTick(ctx, actor);
      } else {
        for (const key of memberKeysFor(task.assigneeKey)) {
          await setBridgeMemberStatus(ctx, [key], "thinking",
            `复核退回，待返工：${task.title}`.slice(0, 60), actor,
            `任务「${task.title}」复核退回第 ${rejectCount} 次`, true, task.id,
            undefined, undefined, undefined, { before });
        }
      }
      const missing = gateMissing({
        ...task, gateReviewStatus: "rejected", gateRejectCount: rejectCount,
      });
      ctx.invalidateQueries();
      return {
        ok: true, gateReviewStatus: "rejected" as const,
        gateRejectCount: rejectCount, gateMissing: missing,
        message: `已退回「${task.title}」（第 ${rejectCount} 次${rejectCount >= 3 ? "，高危" : ""}），卡回进行中${task.isKey ? "，验收清单保留" : ""}`,
      };
    },
  }),

  getWorkLog: defineAction({
    description: "查询全链路工作日志：任务全生命周期事件（新建/领取/进度/拦截/紧急/依赖/审核/完成/失败/移动/编辑/删除/负载派活/卡死回收）与成员状态变更合并的时间线，最新在前。",
    request: z.object({
      limit: z.number().int().min(1).max(200).default(80),
    }),
    response: z.object({ logs: z.array(workLogOut) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [eventRows, logRows] = await Promise.all([
        db.select().from(schema.taskEvents)
          .orderBy(desc(schema.taskEvents.createdAt), desc(schema.taskEvents.id))
          .limit(args.limit),
        db.select().from(schema.statusChangeLog)
          .orderBy(desc(schema.statusChangeLog.createdAt), desc(schema.statusChangeLog.id))
          .limit(args.limit),
      ]);
      return { logs: mergeWorkLogs(eventRows, logRows).slice(0, args.limit) };
    },
  }),

  clearWorkLog: defineAction({
    description: "一键清空全部工作日志（任务事件 + 状态变更记录，不可恢复；工作日志每30分钟也会自动清除一次）；只有空间主人和 $un 可调用，返回删除条数。",
    request: z.object({}),
    response: z.object({ ok: z.boolean(), deleted: z.number() }),
    async handler(ctx) {
      requireWriter(ctx);
      const db = ctx.db<typeof schema>();
      // Archive 受阻 counts into all-history Token stats first.
      const statusRows = await db.select({
        id: schema.statusChangeLog.id,
        memberKey: schema.statusChangeLog.memberKey,
        toStatus: schema.statusChangeLog.toStatus,
      }).from(schema.statusChangeLog);
      await archiveDeletedStats(ctx, [], statusRows);
      const [events, statuses] = await Promise.all([
        db.delete(schema.taskEvents).returning({ id: schema.taskEvents.id }),
        statusRows.length
          ? db.delete(schema.statusChangeLog)
            .where(inArray(schema.statusChangeLog.id, statusRows.map((r) => r.id)))
            .returning({ id: schema.statusChangeLog.id })
          : Promise.resolve([] as { id: number }[]),
      ]);
      ctx.invalidateQueries();
      return { ok: true, deleted: events.length + statuses.length };
    },
  }),

  clearDoneTasks: defineAction({
    description: "一键清空看板「已完成」列的全部任务（不可恢复；已完成任务每30分钟也会自动清除一次）；只有空间主人和 $un 可调用，返回删除条数，成员派生状态变化会记入状态变更记录。",
    request: z.object({}),
    response: z.object({ ok: z.boolean(), deleted: z.number() }),
    async handler(ctx) {
      const actor = requireWriter(ctx);
      const db = ctx.db<typeof schema>();
      const before = snapshot(await office(ctx));
      const doneRows = await db.select().from(schema.tasks)
        .where(eq(schema.tasks.status, "done"));
      await archiveDeletedStats(ctx, doneRows, []);
      const deleted = doneRows.length
        ? await db.delete(schema.tasks)
          .where(inArray(schema.tasks.id, doneRows.map((r) => r.id)))
          .returning({ id: schema.tasks.id, assigneeKey: schema.tasks.assigneeKey })
        : [];
      if (deleted.length > 0) {
        // Release cards that depended on the cleared done cards.
        await releaseDependencies(ctx, deleted.map((d) => d.id));
        await logDerivedChanges(ctx, before, actor, "board",
          `一键清空已完成任务（${deleted.length} 项）`,
          [...new Set(deleted.map((t) => t.assigneeKey))]);
        await logTaskEvent(ctx, {
          taskId: null, taskTitle: "", event: "cleared", actor,
          detail: `${ACTOR_LABELS[actor]}一键清空已完成任务（${deleted.length} 项）`,
        });
      }
      ctx.invalidateQueries();
      return { ok: true, deleted: deleted.length };
    },
  }),

  clearStatusLog: defineAction({
    description: "一键清空全部状态变更记录（不可恢复）；只有空间主人和 $un 可调用，返回删除条数。",
    request: z.object({}),
    response: z.object({ ok: z.boolean(), deleted: z.number() }),
    async handler(ctx) {
      requireWriter(ctx);
      const db = ctx.db<typeof schema>();
      const statusRows = await db.select({
        id: schema.statusChangeLog.id,
        memberKey: schema.statusChangeLog.memberKey,
        toStatus: schema.statusChangeLog.toStatus,
      }).from(schema.statusChangeLog);
      await archiveDeletedStats(ctx, [], statusRows);
      const deleted = statusRows.length
        ? await db.delete(schema.statusChangeLog)
          .where(inArray(schema.statusChangeLog.id, statusRows.map((r) => r.id)))
          .returning({ id: schema.statusChangeLog.id })
        : [];
      ctx.invalidateQueries();
      return { ok: true, deleted: deleted.length };
    },
  }),

  recordToolCall: defineAction({
    description: "记录一次真实发生的工具/模型调用（Token浪费中心真数据、任务卡片折叠展示）：$un 或桥在真实调用成员或工具后写入，taskId 关联看板卡（可空），memberKey 是被调用成员，status 如实标 success/failed/retry，tokenCount 只填渠道真实报出的用量——没报就省略（显示未记录、不计入合计），绝不估算编造；记账必须带真实时长：startedAt+endedAt（ISO 时间）或 durationMs（真实测得毫秒，可与任一端点同填、也可单独填=以记账时刻为结束），禁止估算；实在测不到才全省略（时长标未记录、不进平均时长）。账本溯源：executor 填实际执行模型/工具名（备用模型顶替时填备用名，省略=被调用成员），permissionScope 填真实执行路径（省略时按认证路径自动记：主人/$un 登记或看板桥领取令牌）；空间内无真沙箱，成员工具执行由 $un 侧完成并登记，不要声称沙箱内执行。只有空间主人、$un 和带有效领取令牌的桥执行 agent 可写，访客只读被拒。",
    request: z.object({
      taskId: z.number().int().positive().nullable().default(null),
      claimToken: z.string().trim().max(80).default(""),
      memberKey: z.enum(memberKeys),
      toolName: z.string().trim().min(1, "工具名不能为空").max(120),
      status: z.enum(["success", "failed", "retry"]).default("success"),
      tokenCount: z.number().int().min(0).max(100_000_000).nullable().default(null),
      resultSummary: z.string().trim().max(500).default(""),
      startedAt: z.string().trim().max(40).optional(),
      endedAt: z.string().trim().max(40).optional(),
      // Real measured duration (记账必须带真实时长 2026-12-28):
      // with startedAt/endedAt, or alone (ends at record time).
      durationMs: z.number().int().min(0).max(604_800_000).optional(),
      // Ledger provenance: actual executor + real
      // execution path; defaults derive from the authenticated
      // path below, never invented.
      executor: z.string().trim().max(120).default(""),
      permissionScope: z.string().trim().max(160).default(""),
    }),
    response: z.object({
      ok: z.boolean(), id: z.number(), memberKey: z.string(),
      memberName: z.string(), durationMs: z.number().nullable(),
      message: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      // Owner/$un, or the bridge execution agent presenting the
      // current claim token for the linked card. Visitors (any
      // non-owner without that token) are rejected.
      let viaClaimToken = false;
      if (args.taskId != null) {
        const [task] = await db.select().from(schema.tasks)
          .where(eq(schema.tasks.id, args.taskId)).limit(1);
        if (!task) throw new Error("任务不存在，可能已被删除");
        if (args.claimToken && task.claimToken
          && args.claimToken === task.claimToken) {
          viaClaimToken = true;
        } else {
          requireWriter(ctx);
        }
      } else {
        requireWriter(ctx);
      }
      const memberName = MEMBERS.find((m) => m.key === args.memberKey)?.name
        ?? args.memberKey;
      const times = resolveCallTimes(args);
      const id = await insertToolCall(ctx, {
        taskId: args.taskId, memberKey: args.memberKey,
        toolName: args.toolName,
        startedAt: times.startedAt, endedAt: times.endedAt,
        status: args.status, tokenCount: args.tokenCount,
        resultSummary: args.resultSummary,
        executor: args.executor || memberName,
        permissionScope: args.permissionScope || (viaClaimToken
          ? "看板桥执行 agent（领取令牌）· $un 侧执行登记"
          : "主人/$un 登记 · $un 侧执行"),
      });
      ctx.invalidateQueries();
      return {
        ok: true, id, memberKey: args.memberKey, memberName,
        durationMs: times.durationMs,
        message: `已记录 ${memberName} 的工具调用「${args.toolName}」${args.tokenCount == null ? "（token 未记录）" : `（${args.tokenCount} token）`}${times.durationMs == null ? "（时长未记录，下次记账请带 startedAt/endedAt 或 durationMs 真实时长）" : `（时长 ${times.durationMs}ms）`}`,
      };
    },
  }),

  getTokenStats: defineAction({
    description: "Token浪费中心真实聚合（六人含 $un 本人行：$un 派活/完成取真实看板，平台不报其调用/token 如实未记录绝不估算）：每人调用次数/成功/失败/重试/浪费率=(失败+重试)/调用/平均时长/已记录 token 合计/未记录次数（来自已记录工具调用，全部历史），加派活次数/任务完成/失败受阻/平均任务时长（当前看板与状态日志 + 每次清理前归档的计数，与调用同为全部已记录历史口径，不受30分钟清理影响，见 sourceNote）。未记录 token 绝不估算；无数据为 0 或 null（未记录）。",
    request: z.object({}),
    response: tokenStatsOut,
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const [taskRows, toolCallRows, statusCountRows, statsArchive] = await Promise.all([
        db.select().from(schema.tasks),
        db.select().from(schema.toolCalls),
        db.select({
          memberKey: schema.statusChangeLog.memberKey,
          toStatus: schema.statusChangeLog.toStatus,
        }).from(schema.statusChangeLog),
        loadStatsArchive(ctx),
      ]);
      return aggregateTokenStats(taskRows, toolCallRows, statusCountRows, statsArchive);
    },
  }),

  addMemberMemory: defineAction({
    description: "给一位成员写入长期记忆（按成员隔离，互不可见），只记四类：source=correction 用户纠正（重要性最高）/pitfall 踩坑/lesson 教训/preference 偏好；任务流水账不再写入。用户纠正某成员、出现踩坑/教训或用户明确偏好时 $un 必须当场写入。同成员同内容未归档记忆去重（累加引用与新鲜度，不重复插入）；每人上限100条未归档，超限自动归档最低分。只有空间主人和 $un 可写，访客只读被拒。派活时 dispatchTask 自动带回该成员 Top5 记忆；长按详情不展示记忆。",
    request: z.object({
      memberKey: z.enum(memberKeys),
      content: z.string().trim().min(1, "记忆内容不能为空").max(500),
      source: memorySourceEnum.default("lesson"),
    }),
    response: z.object({
      ok: z.boolean(), id: z.number(), deduped: z.boolean(),
      importanceScore: z.number(), message: z.string(),
    }),
    async handler(ctx, args) {
      requireWriter(ctx);
      const result = await upsertMemory(ctx, {
        memberKey: args.memberKey, content: args.content, source: args.source,
      });
      const memberName = MEMBERS.find((m) => m.key === args.memberKey)?.name
        ?? args.memberKey;
      ctx.invalidateQueries();
      return {
        ok: true, ...result,
        message: result.deduped
          ? `${memberName} 已有相同记忆，已累加引用（重要性 ${result.importanceScore}）`
          : `已为 ${memberName} 记下（${MEMORY_SOURCE_LABELS[args.source]}，重要性 ${result.importanceScore}）`,
      };
    },
  }),

  listMemberMemories: defineAction({
    description: "列出一位成员的长期记忆（只返回该成员自己的，按 memberKey 隔离过滤），按重要性评分降序：分数=来源分（纠正75/踩坑65/教训55/偏好50，旧数据用户纠正75/任务结果50/自记30）+引用加成10*log2(1+引用次数)上限30-时效衰减0.4/天上限35；≥80 高价值、≤20 建议归档。默认只列未归档，includeArchived=true 连归档一起列（旧任务结果流水账已全部归档，可经 archiveMemberMemory 恢复）。",
    request: z.object({
      memberKey: z.enum(memberKeys),
      includeArchived: z.boolean().default(false),
      limit: z.number().int().min(1).max(200).default(100),
    }),
    response: z.object({
      memberKey: z.string(), memberName: z.string(),
      memories: z.array(memoryOut),
      activeCount: z.number(), archivedCount: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.memberMemories)
        .where(eq(schema.memberMemories.memberKey, args.memberKey));
      const nowMs = Date.now();
      const visible = rows
        .filter((r) => args.includeArchived || !r.archived)
        .sort((a, b) => Number(a.archived) - Number(b.archived)
          || memoryScore(b, nowMs) - memoryScore(a, nowMs) || b.id - a.id)
        .slice(0, args.limit);
      return {
        memberKey: args.memberKey,
        memberName: MEMBERS.find((m) => m.key === args.memberKey)?.name
          ?? args.memberKey,
        memories: visible.map((r) => memoryView(r, nowMs)),
        activeCount: rows.filter((r) => !r.archived).length,
        archivedCount: rows.filter((r) => r.archived).length,
      };
    },
  }),

  archiveMemberMemory: defineAction({
    description: "归档（archived=true，默认）或恢复（archived=false）一条成员长期记忆；归档后不再进入派活带入与默认列表。只有空间主人和 $un 可写，访客只读被拒。",
    request: z.object({
      id: z.number().int().positive(),
      archived: z.boolean().default(true),
    }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      requireWriter(ctx);
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.memberMemories)
        .where(eq(schema.memberMemories.id, args.id)).limit(1);
      if (!row) throw new Error("记忆不存在，可能已被删除");
      await db.update(schema.memberMemories)
        .set({ archived: args.archived })
        .where(eq(schema.memberMemories.id, args.id));
      ctx.invalidateQueries();
      return {
        ok: true,
        message: args.archived ? "记忆已归档" : "记忆已恢复",
      };
    },
  }),

  deleteMemberMemory: defineAction({
    description: "永久删除一条成员长期记忆（不可恢复）。只有空间主人和 $un 可写，访客只读被拒。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      requireWriter(ctx);
      const db = ctx.db<typeof schema>();
      const deleted = await db.delete(schema.memberMemories)
        .where(eq(schema.memberMemories.id, args.id))
        .returning({ id: schema.memberMemories.id });
      if (!deleted.length) throw new Error("记忆不存在，可能已被删除");
      ctx.invalidateQueries();
      return { ok: true, message: "记忆已删除" };
    },
  }),

  getChannelHealth: defineAction({
    description: "配额预警/通道健康：基于 tool_calls 真实记录按成员与通道（toolName）聚合调用/成功/失败/重试、成功率、失败率、重试/429率、最近失败/重试时间（lastFailureAt 含失败与重试记录，全部已记录历史）。成功率<95%警告、<85%严重，429/重试率>5%警告、>15%严重；异常成员给 fallbackSuggestion 改派备用。无配额上限数据的通道如实标配额未记录，绝不编造用量百分比；无调用记录为未记录（level=none）。",
    request: z.object({}),
    response: channelHealthOut,
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const toolCallRows = await db.select().from(schema.toolCalls);
      return aggregateChannelHealth(toolCallRows);
    },
  }),

  addAsset: defineAction({
    description: "手动添加一条团队成果到成果资料库（报告/方案/提示词/文档/其他）：标题必填，作者成员可选（不填=团队成果），摘要不填自动取正文前160字，标签空格/逗号分隔；同标题同正文去重（返回已有条目 deduped=true，不重复插入）。任务完成会自动沉淀成果，无需手动补。只有空间主人和 $un 可写，访客只读被拒。",
    request: z.object({
      title: z.string().trim().min(1, "成果标题不能为空").max(120),
      type: assetTypeEnum.default("other"),
      authorMemberKey: z.enum(memberKeys).nullable().default(null),
      summary: z.string().trim().max(500).default(""),
      body: z.string().trim().min(1, "成果正文不能为空").max(8000),
      tags: z.string().trim().max(200).default(""),
    }),
    response: z.object({
      ok: z.boolean(), id: z.number(), deduped: z.boolean(),
      message: z.string(), asset: assetOut,
    }),
    async handler(ctx, args) {
      requireWriter(ctx);
      const db = ctx.db<typeof schema>();
      const [existing] = await db.select().from(schema.assets)
        .where(and(
          eq(schema.assets.title, args.title),
          eq(schema.assets.body, args.body),
        )).limit(1);
      if (existing) {
        return {
          ok: true, id: existing.id, deduped: true,
          message: `资料库已有相同成果「${existing.title}」，未重复添加`,
          asset: assetView(existing, { body: true }),
        };
      }
      const now = new Date();
      const summary = args.summary
        || args.body.replace(/\s+/g, " ").slice(0, 160);
      const tags = args.tags
        || assetKeywords(args.title).slice(0, 6).join(" ");
      const [row] = await db.insert(schema.assets).values({
        title: args.title, type: args.type, sourceTaskId: null,
        authorMemberKey: args.authorMemberKey,
        authorName: args.authorMemberKey
          ? MEMBERS.find((m) => m.key === args.authorMemberKey)?.name ?? ""
          : "团队成果",
        summary, body: args.body, tags, referenceCount: 0,
        createdAt: now, updatedAt: now,
      }).returning();
      if (!row) throw new Error("成果写入失败，请重试");
      ctx.invalidateQueries();
      return {
        ok: true, id: row.id, deduped: false,
        message: `成果「${row.title}」已入资料库`,
        asset: assetView(row, { body: true }),
      };
    },
  }),

  searchAssets: defineAction({
    description: "成果资料库关键词检索（RAG）：按标题×5/标签×4/摘要×2/正文×1 加权匹配（中文按整词+二元组），返回带正文与匹配分的结果，引用次数高者优先；query 为空返回最近更新的成果。检索本身不累加引用次数——只有 dispatchTask 派活引用才累加。",
    request: z.object({
      query: z.string().trim().max(200).default(""),
      limit: z.number().int().min(1).max(50).default(20),
    }),
    response: z.object({
      query: z.string(), total: z.number(),
      assets: z.array(assetOut),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [hits, countRows] = await Promise.all([
        searchAssetRows(ctx, args.query, args.limit),
        db.select({ n: count() }).from(schema.assets),
      ]);
      return {
        query: args.query,
        total: countRows[0]?.n ?? 0,
        assets: hits.map(({ row, score }) =>
          assetView(row, { body: true, score })),
      };
    },
  }),

  getAsset: defineAction({
    description: "查看一条成果的全文（标题/类型/来源任务/作者/摘要/正文/标签/引用次数/时间）。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ asset: assetOut }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.assets)
        .where(eq(schema.assets.id, args.id)).limit(1);
      if (!row) throw new Error("成果不存在，可能已被删除");
      return { asset: assetView(row, { body: true }) };
    },
  }),

  deleteAsset: defineAction({
    description: "永久删除一条成果（不可恢复）。只有空间主人和 $un 可写，访客只读被拒。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      requireWriter(ctx);
      const db = ctx.db<typeof schema>();
      const deleted = await db.delete(schema.assets)
        .where(eq(schema.assets.id, args.id))
        .returning({ id: schema.assets.id, title: schema.assets.title });
      if (!deleted.length) throw new Error("成果不存在，可能已被删除");
      ctx.invalidateQueries();
      return { ok: true, message: `成果「${deleted[0]?.title ?? ""}」已删除` };
    },
  }),

  // 任务规划依赖编排 (user rule 2026-12-28)
  setTaskPlan: defineAction({
    description: "编辑一张卡的依赖编排与交接信息（卡片液态玻璃弹窗用）：dependsOnTaskIds 是完整的新多依赖集合（全部已完成才可执行，成环/自依赖/不存在直接拒绝并说明），rollbackNote=回滚点，handoffNote=交接包（目标/已完成/待办/风险）。保存后若依赖已满足且卡在待执行队列，桥立即尝试领取；正在执行的卡不被打断。只有空间主人和 $un 可写，访客只读被拒。",
    request: z.object({
      id: z.number().int().positive(),
      dependsOnTaskIds: z.array(z.number().int().positive()).max(20),
      rollbackNote: z.string().trim().max(1000).default(""),
      handoffNote: z.string().trim().max(1000).default(""),
    }),
    response: z.object({
      ok: z.boolean(), message: z.string(),
      dependsOnTaskIds: z.array(z.number()),
      parallelLevel: z.number(), parallelHint: z.string(),
    }),
    async handler(ctx, args) {
      const actor = requireWriter(ctx);
      const db = ctx.db<typeof schema>();
      const all = await db.select().from(schema.tasks);
      const task = all.find((t) => t.id === args.id);
      if (!task) throw new Error("任务不存在，可能已被删除");
      const depIds = [...new Set(args.dependsOnTaskIds)].slice(0, 20);
      assertDepsValid(all, args.id, depIds);
      await db.update(schema.tasks).set({
        ...depWriteFields(depIds),
        rollbackNote: args.rollbackNote,
        handoffNote: args.handoffNote,
        updatedAt: new Date(),
      }).where(eq(schema.tasks.id, args.id));
      const byId = new Map(all.map((t) => [t.id, t]));
      const waiting = depIds.filter(
        (id) => byId.get(id)?.status !== "done");
      const level = parallelLevels(all.map((t) => t.id === args.id
        ? { ...t, ...depWriteFields(depIds) } : t)).get(args.id) ?? 0;
      const parallelHint = depIds.length === 0
        ? "可并行：无前置依赖"
        : waiting.length === 0
          ? `第 ${level} 层 · 依赖已全部完成，可执行`
          : `第 ${level} 层 · 等 ${waiting.length}/${depIds.length} 个依赖完成，同层任务可并行`;
      await logTaskEvent(ctx, {
        taskId: task.id, taskTitle: task.title, event: "plan_edited", actor,
        detail: `${ACTOR_LABELS[actor]}更新「${task.title}」依赖与交接包（依赖 ${depIds.length} 个${waiting.length ? `，未完成 ${waiting.length} 个` : "，已全部完成"}${args.handoffNote ? "，带交接包" : ""}${args.rollbackNote ? "，带回滚点" : ""}）`,
      });
      // Dependencies satisfied + queued: let the bridge claim now.
      if (waiting.length === 0 && isBridgeTask(task)
        && (task.executionState === "pending" || task.executionState === "blocked")
        && task.status !== "done") {
        await runBridgeTick(ctx, actor);
      }
      ctx.invalidateQueries();
      return {
        ok: true,
        message: waiting.length
          ? `已保存：等 ${waiting.length} 个依赖完成后再执行`
          : "已保存：依赖已全部完成",
        dependsOnTaskIds: depIds, parallelLevel: level, parallelHint,
      };
    },
  }),

} satisfies ActionsModule;
