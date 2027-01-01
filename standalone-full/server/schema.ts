import { index, integer, real, sqliteTable, text } from "../src/shims/sqlite-core";

export const tasks = sqliteTable("tasks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  detail: text("detail").notNull().default(""),
  assigneeKey: text("assignee_key"),
  status: text("status", { enum: ["todo", "doing", "done"] }).notNull().default("todo"),
  // Step progress for real dispatched work: who (assigneeKey) is on which
  // step (step text + stepCurrent/stepTotal). source='dispatch' marks a
  // card $un created automatically when really dispatching; dispatchKey is
  // the caller's idempotency key so retries update the same card.
  step: text("step").notNull().default(""),
  stepCurrent: integer("step_current").notNull().default(0),
  stepTotal: integer("step_total").notNull().default(0),
  source: text("source", { enum: ["manual", "dispatch"] }).notNull().default("manual"),
  dispatchKey: text("dispatch_key"),
  // Auto-dispatch bridge: a manual board task is a real work order.
  // executionState pending = issued, not yet claimed; running = claimed by
  // bridge_tick and the assigned AI is being called; done/failed = result
  // written back by bridge_complete/bridge_fail; blocked = assignee is
  // 待命/受阻 (or unassigned), no call issued, retried by the bridge tick
  // once unblocked. claimedAt is the atomic-claim timestamp.
  result: text("result").notNull().default(""),
  claimedAt: integer("claimed_at", { mode: "timestamp_ms" }),
  // paused = a 进行中 card the user deliberately moved back to 待办
  // (with an optional todoReason): the bridge never claims it until the
  // card is moved back to 进行中, which re-issues it. A card already
  // running cannot be paused this way — it stays running and its result
  // still writes back.
  executionState: text("execution_state", {
    enum: ["pending", "running", "done", "failed", "blocked", "paused", "review", "gate"],
  }).notNull().default("pending"),
  // Acceptance gate （验收门禁， user rule 2026-12-28): a key
  // task (isKey, ONLY owner-manually checked in the form — urgent
  // never auto-marks; non-key goes straight to GPT review) cannot close on
  // ANY completion path (updateTaskProgress done / moveTask done /
  // bridge_complete / updateTask into done / human-review approve)
  // until every acceptance-checklist item is checked AND an
  // independent review （复核人 = GPT seat or the owner) approved.
  // acceptanceChecklist is a JSON array of
  // {id,label,checked,checkedBy,checkedAt}. gateReviewStatus:
  // unreviewed 未复核 / approved 通过 / rejected 退回； a rejection
  // sends the card back to 进行中, increments gateRejectCount
  // (≥3 = 高危 on the card) and keeps the checklist as-is.
  // executionState=gate = result written back, waiting at the gate
  // （待验收）: the bridge result is saved, never lost, and the card
  // is not stale-reclaimed or re-executed while it waits.
  isKey: integer("is_key", { mode: "boolean" }).notNull().default(false),
  acceptanceChecklist: text("acceptance_checklist").notNull().default("[]"),
  gateReviewStatus: text("gate_review_status", {
    enum: ["unreviewed", "approved", "rejected"],
  }).notNull().default("unreviewed"),
  gateReviewer: text("gate_reviewer").notNull().default(""),
  gateReviewNote: text("gate_review_note").notNull().default(""),
  gateReviewAt: integer("gate_review_at", { mode: "timestamp_ms" }),
  gateRejectCount: integer("gate_reject_count").notNull().default(0),
  // Why a 进行中 card was moved back to 待办 (optional; empty when the
  // user skipped). Shown on the card while it sits in 待办 and mirrored
  // into the status-change log; cleared when the card leaves 待办.
  todoReason: text("todo_reason").notNull().default(""),
  todoReasonAt: integer("todo_reason_at", { mode: "timestamp_ms" }),
  // Why a 进行中 card was manually marked 已完成 (optional; empty when
  // skipped). Shown on the card while it sits in 已完成 and mirrored
  // into the status-change log; cleared when the card leaves 已完成.
  // A manual completion also terminates execution: executionState=done,
  // claim token/claimedAt cleared, late agent writebacks rejected.
  doneReason: text("done_reason").notNull().default(""),
  doneReasonAt: integer("done_reason_at", { mode: "timestamp_ms" }),
  // One-time per-claim secret handed only to the spawned execution agent;
  // bridge_complete/bridge_fail callbacks without an authenticated
  // owner/agent/schedule viewer must present it. Never exposed to clients.
  claimToken: text("claim_token"),
  // How many times the bridge has claimed this card. A running card with
  // no progress/writeback for 8 minutes is reclaimed and re-issued, up
  // to 3 claims total, then marked failed instead of looping forever.
  // Reset whenever the user re-issues the card (edit / move back).
  claimAttempts: integer("claim_attempts").notNull().default(0),
  // Scheduling: priority orders the bridge queue (urgent > normal,
  // then oldest first); urgentAt stamps the 紧急优先
  // button so the most recently escalated card jumps first.
  priority: text("priority", { enum: ["normal", "urgent"] }).notNull().default("normal"),
  urgentAt: integer("urgent_at", { mode: "timestamp_ms" }),
  // Task dependency: the bridge never claims this card until the
  // depended-on card is 已完成 (a deleted dependency releases it).
  // Multi-dependency （第三批 2026-12-28): dependsOnTaskIds is the
  // authoritative JSON id list — ALL must be 已完成 before the
  // bridge claims; dependsOnTaskId stays synced to the first id
  // for legacy readers. Cycle-checked on every write (create /
  // update / setTaskPlan). rollbackNote = 回滚点 (how to undo if
  // this goes wrong); handoffNote = 交接包 （目标/已完成/待办/风险）
  // handed to whoever executes or takes over.
  dependsOnTaskId: integer("depends_on_task_id"),
  dependsOnTaskIds: text("depends_on_task_ids").notNull().default("[]"),
  rollbackNote: text("rollback_note").notNull().default(""),
  handoffNote: text("handoff_note").notNull().default(""),
  // Human review gate: when 1, a finished execution lands in
  // executionState=review instead of 已完成 until the user approves
  // (→ done) or rejects with a reason (→ re-issued with the feedback).
  requiresReview: integer("requires_review", { mode: "boolean" }).notNull().default(false),
  reviewNote: text("review_note").notNull().default(""),
  reviewAt: integer("review_at", { mode: "timestamp_ms" }),
  // Real execution phase for live status mapping (redefined
  // 2026-12-27 by activity kind): queued = assigned, not yet
  // received （空闲气泡注明排队）; claimed = member received the task
  // （思考中 from that instant); requesting = pure-text exchange
  // （收到/思考/输出/多轮接力全程思考中， stage text results never
  // flip it); stage = a skill truly executing （画图/写代码/转写/
  // 跑工具， 工作中 while it runs, skill end back to requesting or
  // done); review/done/failed/paused mirror the outcome.
  // phaseAt stamps the last phase event; startedAt the first claim /
  // request; completedAt the final delivery; error* the last fault.
  phase: text("phase", {
    enum: ["", "queued", "claimed", "requesting", "stage", "review", "done", "failed", "paused"],
  }).notNull().default(""),
  phaseAt: integer("phase_at", { mode: "timestamp_ms" }),
  startedAt: integer("started_at", { mode: "timestamp_ms" }),
  completedAt: integer("completed_at", { mode: "timestamp_ms" }),
  errorCode: text("error_code").notNull().default(""),
  errorMessage: text("error_message").notNull().default(""),
  // Blocked-model fallback (user rule 2026-12-27): when the assignee
  // is in auto-fault 受阻, the bridge reassigns the card instead of
  // waiting — first to the same seat's backup model (assigneeKey
  // stays, actualExecutor names the backup), then to the best idle
  // member (assigneeKey changes). originalAssigneeKey preserves who
  // it was first given to; fallbackCount caps reassignments so a
  // chain of failures cannot loop forever. The original member
  // recovering never re-runs a card already reassigned/completed.
  originalAssigneeKey: text("original_assignee_key"),
  actualExecutor: text("actual_executor").notNull().default(""),
  fallbackCount: integer("fallback_count").notNull().default(0),
  // Primary-review handoff (user rule 2026-12-27): if the primary
  // model recovers WHILE a backup is executing this card, the backup
  // is never preempted — it finishes first, then the card is queued
  // back to the primary (primaryReviewMemberKey) to check
  // satisfaction: satisfied = confirm as-is, unsatisfied = the
  // primary revises it herself before final delivery.
  // primaryReviewState: "" none; "pending" primary recovered during
  // fallback execution (or fallback done, review queued/awaiting
  // primary); "running" primary review claimed; "done" reviewed.
  // fallbackRecoveredAt stamps the mid-execution recovery;
  // primaryReviewResult/At keep the verdict + final delivery.
  primaryReviewMemberKey: text("primary_review_member_key"),
  primaryReviewState: text("primary_review_state", {
    enum: ["", "pending", "running", "done"],
  }).notNull().default(""),
  fallbackRecoveredAt: integer("fallback_recovered_at", { mode: "timestamp_ms" }),
  primaryReviewResult: text("primary_review_result").notNull().default(""),
  primaryReviewAt: integer("primary_review_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

// Audit trail of member status changes: who (actor) changed whom
// (memberKey) from what to what, when. Rows are never updated; the owner
// can clear the whole log at once from the status-record box.
export const statusChangeLog = sqliteTable("status_change_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  memberKey: text("member_key").notNull(),
  actor: text("actor", { enum: ["user", "sun", "board", "system", "unknown"] }).notNull().default("unknown"),
  fromStatus: text("from_status", {
    enum: ["working", "thinking", "idle", "done", "standby", "recovering"],
  }),
  toStatus: text("to_status", {
    enum: ["working", "thinking", "idle", "done", "standby", "recovering"],
  }).notNull(),
  fromBubble: text("from_bubble").notNull().default(""),
  toBubble: text("to_bubble").notNull().default(""),
  source: text("source", { enum: ["manual", "bubble", "board", "dispatch", "legacy", "system"] }).notNull().default("manual"),
  note: text("note").notNull().default(""),
  // Live-mapping audit linkage: the task that caused the change, the
  // member's monotonic status version after it, and the unique event
  // id — stale events can be identified and dropped, never replayed
  // over a newer status.
  taskId: integer("task_id"),
  version: integer("version").notNull().default(0),
  eventId: text("event_id").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

// Full-chain work log: every task lifecycle event (created, claimed,
// progress, blocked, urgent escalation, dependency wait/release,
// review requested/approved/rejected, completed, failed, moved,
// edited, deleted, load-balanced assignment, stale recovery) with the
// verified actor. Merged with statusChangeLog into the compact
// 工作日志 feed. taskTitle is a snapshot so deleted cards stay readable.
export const taskEvents = sqliteTable("task_events", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  taskId: integer("task_id"),
  taskTitle: text("task_title").notNull().default(""),
  event: text("event").notNull(),
  actor: text("actor", { enum: ["user", "sun", "board", "system", "unknown"] }).notNull().default("unknown"),
  detail: text("detail").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

// Small key/value settings. Holds the 30-minute auto-clear cycle's
// last sweep timestamp (auto_clear_last_at, epoch ms as text).
export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const memberStates = sqliteTable("member_states", {
  memberKey: text("member_key").primaryKey(),
  status: text("status", {
    enum: ["working", "thinking", "idle", "done", "standby", "recovering"],
  }).notNull(),
  bubble: text("bubble").notNull().default(""),
  // 1 = status was set manually in the member detail: it is $un's dispatch
  // control and the task board must never override it. 0 = row only carries
  // a custom bubble; status still derives from the board.
  manualStatus: integer("manual_status", { mode: "boolean" }).notNull().default(true),
  // Server timestamp of when the current status began.
  statusSince: integer("status_since", { mode: "timestamp_ms" }),
  // Live status mapping (2026-12-27): one authoritative event record
  // per member. statusSource distinguishes a manual lock （待命/受阻
  // set by the user — never auto-overwritten, blocks dispatch) from
  // dispatch/system events (real execution; an auto fault 受阻 may be
  // retried by a new dispatch). version increases monotonically per
  // member so a stale event can never overwrite a newer status;
  // lastEventId identifies the event that produced this row.
  // completionExpiresAt = taskCompletedAt + 45s: 已完成 is display
  // only, then sweeps back to 空闲； a new task cancels it at once.
  // error* records the current fault （受阻）: type, reason, time.
  previousStatus: text("previous_status", {
    enum: ["working", "thinking", "idle", "done", "standby", "recovering"],
  }),
  statusSource: text("status_source", { enum: ["manual", "dispatch", "system"] }).notNull().default("manual"),
  currentTaskId: integer("current_task_id"),
  taskStartedAt: integer("task_started_at", { mode: "timestamp_ms" }),
  taskCompletedAt: integer("task_completed_at", { mode: "timestamp_ms" }),
  completionExpiresAt: integer("completion_expires_at", { mode: "timestamp_ms" }),
  errorCode: text("error_code").notNull().default(""),
  errorMessage: text("error_message").notNull().default(""),
  errorAt: integer("error_at", { mode: "timestamp_ms" }),
  // Blocked-model probe rule (user rule 2026-12-27): an AUTO fault
  // 受阻 (never a manual lock, never $un who has no external model)
  // is probed with a minimal real request every 30 seconds by the
  // 30-second bridge tick. blockedSince = when the fault began;
  // nextProbeAt = earliest next probe (fault/claim/failure + 30s,
  // null = probing stopped, e.g. payment wall); probeToken is the
  // one-time claim secret for the in-flight probe agent, exactly
  // like tasks.claimToken; faultRecoveredAt is the watermark that
  // retires older failed cards from presenting 受阻 after a probe
  // (or a newer primary-model request) proves recovery.
  blockedSince: integer("blocked_since", { mode: "timestamp_ms" }),
  nextProbeAt: integer("next_probe_at", { mode: "timestamp_ms" }),
  lastProbeAt: integer("last_probe_at", { mode: "timestamp_ms" }),
  probeAttempts: integer("probe_attempts").notNull().default(0),
  probeToken: text("probe_token"),
  probeClaimedAt: integer("probe_claimed_at", { mode: "timestamp_ms" }),
  faultRecoveredAt: integer("fault_recovered_at", { mode: "timestamp_ms" }),
  version: integer("version").notNull().default(0),
  lastEventId: text("last_event_id").notNull().default(""),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

// Real tool/model call records behind the Token浪费中心 (user rule
// 2026-12-28: 真数据，绝不编造）. One row per REAL call $un or the
// bridge actually made (recordToolCall action, or updateTaskProgress
// carrying toolCall info). tokenCount stays NULL when the channel
// did not report usage — the panel shows 未记录 and excludes it
// from the token total, never inventing a number. Rows are never
// auto-cleared with the 30-minute board sweep: they are the
// long-term call ledger the waste stats aggregate over.
export const toolCalls = sqliteTable("tool_calls", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  taskId: integer("task_id"),
  memberKey: text("member_key").notNull(),
  toolName: text("tool_name").notNull(),
  startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
  endedAt: integer("ended_at", { mode: "timestamp_ms" }),
  status: text("status", { enum: ["success", "failed", "retry"] }).notNull().default("success"),
  // Ledger provenance: executor = who really executed (member /
  // backup model name), permissionScope = the real execution path
  // the record came through （主人/$un 登记 vs 看板桥领取令牌）.
  // There is NO real sandbox inside this space — member tool
  // execution happens on the $un side and is registered here;
  // historical rows keep empty = 未记录， never backfilled.
  executor: text("executor").notNull().default(""),
  permissionScope: text("permission_scope").notNull().default(""),
  tokenCount: integer("token_count"),
  resultSummary: text("result_summary").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
}, (t) => [
  index("tool_calls_task_idx").on(t.taskId),
  index("tool_calls_member_idx").on(t.memberKey),
]);

// Per-member long-term memory (user rule 2026-12-28: 每人长期记忆 +
// 重要性评分，记忆不再全靠 $un 一个人扛）. Strictly isolated by
// memberKey — a member's memories are only ever read for that
// member (listMemberMemories filters by memberKey; dispatchTask
// brings back only the dispatched member's own top memories).
// source: only 纠正/偏好/踩坑/教训 are written now (user rule
// 2026-12-28 — task completions no longer settle 流水账 memories,
// and the long-press detail no longer displays memories; dispatch
// still brings back the member's Top5). Legacy user_correction /
// task_result / self_note rows stay readable; task_result rows
// were archived wholesale by migration (restorable, never
// hard-deleted). importanceScore is the last computed 0-100 score
// (source base + log reference bonus - recency decay); reads
// recompute it so decay is always current. ≥80 高价值， ≤20 建议
// 归档； per-member cap archives the lowest-scored overflow.
export const memberMemories = sqliteTable("member_memories", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  memberKey: text("member_key").notNull(),
  content: text("content").notNull(),
  source: text("source", {
    enum: [
      "correction", "preference", "pitfall", "lesson",
      "user_correction", "task_result", "self_note",
    ],
  }).notNull().default("lesson"),
  importanceScore: real("importance_score").notNull().default(0),
  referenceCount: integer("reference_count").notNull().default(0),
  // Card that produced a legacy task_result memory (traceability;
  // null for 纠正/偏好/踩坑/教训 memories).
  taskId: integer("task_id"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  lastReferencedAt: integer("last_referenced_at", { mode: "timestamp_ms" }),
  archived: integer("archived", { mode: "boolean" }).notNull().default(false),
}, (t) => [
  index("member_memories_member_idx").on(t.memberKey, t.archived),
]);

// Team asset library + RAG knowledge base (user rule 2026-12-28,
// 第二批）: team output （报告/方案/提示词/文档） settles here instead
// of scattering across chat. A completed card auto-settles one
// asset (title + result summary/body, deduped by sourceTaskId —
// re-completing the same card updates it, never duplicates);
// manual assets are added from the panel. authorMemberKey is the
// member who really executed (null when a same-seat backup model
// delivered — authorName then carries the backup label, never
// fake credit to the blocked primary). Keyword search weights
// title/tags/summary/body; dispatchTask returns the Top3 assets
// matching the task title and bumps referenceCount for the ones
// actually brought into context. Assets are never auto-cleared
// with the 30-minute board sweep — they are the long-term library.
export const assets = sqliteTable("assets", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  type: text("type", {
    enum: ["task_result", "report", "plan", "prompt", "doc", "other"],
  }).notNull().default("task_result"),
  sourceTaskId: integer("source_task_id"),
  authorMemberKey: text("author_member_key"),
  authorName: text("author_name").notNull().default(""),
  summary: text("summary").notNull().default(""),
  body: text("body").notNull().default(""),
  // Space/comma separated keywords; auto-settled assets derive
  // them from the task title, manual ones from the form.
  tags: text("tags").notNull().default(""),
  referenceCount: integer("reference_count").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
}, (t) => [
  index("assets_source_task_idx").on(t.sourceTaskId),
  index("assets_author_idx").on(t.authorMemberKey),
]);
