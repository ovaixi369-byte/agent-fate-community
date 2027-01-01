// Local full-chain self-test (node + bun): shims browser storage,
// mocks the member API endpoint, then drives the copied server actions
// through the standalone runtime exactly as the UI would.
const ls = new Map();
globalThis.localStorage = {
  getItem: (k) => ls.get(k) ?? null,
  setItem: (k, v) => ls.set(k, String(v)),
  removeItem: (k) => ls.delete(k),
};
globalThis.window = globalThis;
globalThis.indexedDB = undefined;

// Mock OpenAI-compatible endpoint: real HTTP shape, usage reported.
let fetchCalls = 0;
globalThis.fetch = async (url, opts) => {
  fetchCalls += 1;
  const body = JSON.parse(opts.body);
  return new Response(JSON.stringify({
    model: body.model,
    choices: [{ message: { content: `mock 回答：已处理「${body.messages[1].content.slice(0, 30)}」` } }],
    usage: { total_tokens: 123 },
  }), { status: 200, headers: { "Content-Type": "application/json" } });
};

const { callAction, saveApiConfigs, loadApiConfigs } = await import("./src/runtime.ts");

const results = [];
const check = (name, ok, extra = "") => {
  results.push([name, ok, extra]);
  console.log(`${ok ? "PASS" : "FAIL"} ${name} ${extra}`);
};

// configure Qwen mock endpoint
const cfgs = loadApiConfigs();
cfgs["groq-qwen"] = { baseUrl: "https://mock.local/v1", model: "mock-qwen", apiKey: "test-key" };
saveApiConfigs(cfgs);

const office0 = await callAction("getOffice", {});
check("getOffice 六人", office0.members.length === 6, office0.members.map((m) => m.key).join(","));
check("getOffice 初始空闲/待命", office0.members.every((m) => ["idle", "standby"].includes(m.status)),
  office0.members.map((m) => `${m.key}:${m.status}`).join(" "));

// board task -> bridge claim -> mock call -> complete -> ledger
const created = await callAction("createTask", {
  title: "自测任务：写个函数", detail: "standalone 全链路", assigneeKey: "groq-qwen",
});
check("createTask", Boolean(created.id ?? created.taskId ?? created.ok), JSON.stringify(created).slice(0, 120));
await new Promise((r) => setTimeout(r, 2500)); // executor runs async
const office1 = await callAction("getOffice", {});
const task = office1.tasks.find((t) => t.title.includes("自测任务"));
check("看板任务已完成", task?.status === "done", `status=${task?.status} exec=${task?.executionState} result=${(task?.result ?? "").slice(0, 60)}`);
check("成员 API 真调用", fetchCalls >= 1, `fetchCalls=${fetchCalls}`);
const stats = await callAction("getTokenStats", {});
const qwenStats = JSON.stringify(stats).includes("123") || JSON.stringify(office1.tokenStats).includes("123");
check("Token 记账真实 123", qwenStats, "");
const qwen = office1.members.find((m) => m.key === "groq-qwen");
check("Qwen 已完成45秒窗", ["done", "idle"].includes(qwen.status), qwen.status);

// manual standby lock
await callAction("setMemberStatus", { key: "gemma", status: "standby", reason: "自测" });
const chk = await callAction("checkDispatch", { memberKey: "gemma" }).catch((e) => ({ error: String(e) }));
check("人工待命锁定", chk.canDispatch === false || JSON.stringify(chk).includes("待命"), JSON.stringify(chk).slice(0, 160));
await callAction("setMemberStatus", { key: "gemma", status: "idle", reason: "" });

// dispatchTask + updateTaskProgress done (chat direct path)
const disp = await callAction("dispatchTask", {
  assigneeKey: "groq-qwen", dispatchKey: "selftest-1", title: "自测直调卡",
});
check("dispatchTask 建卡思考中", disp.memberStatus === "thinking", JSON.stringify(disp).slice(0, 160));
const closed = await callAction("updateTaskProgress", {
  dispatchKey: "selftest-1", status: "done", executed: true, detail: "自测完成",
  toolCall: { toolName: "mock-qwen", status: "success", tokenCount: 50, durationMs: 800 },
});
check("updateTaskProgress 关卡", closed.taskStatus === "done", JSON.stringify(closed).slice(0, 160));

// memory + asset + channel health actions smoke
await callAction("addMemberMemory", { memberKey: "groq-qwen", content: "自测教训：先备份", source: "lesson" }).catch((e) => console.log("addMemberMemory", String(e).slice(0, 100)));
const mems = await callAction("listMemberMemories", { memberKey: "groq-qwen" }).catch((e) => ({ error: String(e) }));
check("长期记忆", JSON.stringify(mems).includes("先备份"), JSON.stringify(mems).slice(0, 120));
const health = await callAction("getChannelHealth", {});
check("通道健康", Boolean(health), JSON.stringify(health).slice(0, 120));
const tick = await callAction("bridge_tick", {}, "agent");
check("bridge_tick", typeof tick.claimed === "boolean", tick.message ?? "");

const failed = results.filter(([, ok]) => !ok);
console.log(`\n${results.length - failed.length}/${results.length} PASS`);
process.exit(failed.length ? 1 : 0);
