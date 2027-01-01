# 独立版完整复刻对照表（3.0）

来源：Agent命运共同体空间目前最新版（2027-01-01 14:50 前端 / 服务端 actions），
备份 `backups/agent-fate-latest-20270101-155813`，复刻前哈希比对一致。
原则：前端零重构、服务端逻辑原样下沉本地，绝不近似替代。

## 复制方式

| 部分 | 方式 | 差异 |
|---|---|---|
| `server/actions.ts`（5920 行，36 actions） | 逐字复制，仅 2 行 import 路径改本地 shim（diff 已验证） | 无 |
| `server/schema.ts`（8 表） | 逐字复制，仅 1 行 import 改 shim | 无 |
| `src/App.tsx`（7914 行） | 复制 + 3 处改动：SDK import 路径、第三页签「API 配置」、滑动边界 0..2 | 见下 |
| `src/theme.css` / `src/components/liquid-glass/**` | 逐字复制 | 无 |
| 引用资产 33 个 webp（3 场景×6 尺寸、3 Matte、6 形象×2） | 原文件复制，构建时 base64 嵌入 bundle | 无 |
| `@ui-sdk/core+react`（Apache-2.0） | vendor 实际引用子集 220 文件 | 未引用组件未带 |
| `@hatch/space-sdk` | 本地 shim：defineAction+zod 原 schema 校验、SafeAreaTopScrim、actionFields 空 props | 平台托管 chrome 不存在，安全区用 env inset |
| Drizzle/SQLite | 本地假 drizzle（select/insert/update/delete/eq/ne/and/inArray/asc/desc/count/onConflict/returning）+ IndexedDB 持久化，写队列串行化保 CAS 原子 | 数据存本机，与空间不互通 |
| `ctx.agent.spawnTask`（桥 agent） | App 内执行器：解析领取令牌→直调用户在「API 配置」填的免费 API→recordToolCall 记账→bridge_complete/fail 写回；探活同理 reportProbeResult | $un 席自填模型顶替（无 Muse 通道） |
| bridge_tick 调度 | App 内每 15 秒 tick（30 秒探活纪律在 actions 内强制）+ 建卡即时触发 | App 关闭时不跑（空间版靠平台 cron） |

## 36 actions 覆盖清单（100%）

getOffice ✓ setMemberStatus ✓ setMemberBubble ✓ createTask ✓ updateTask ✓
moveTask ✓ deleteTask ✓ checkDispatch ✓ dispatchTask ✓ updateTaskProgress ✓
bridge_tick ✓ reportProbeResult ✓ bridge_complete ✓ bridge_fail ✓
getStatusLog ✓ setTaskUrgent ✓ reviewTask ✓ setAcceptanceItem ✓
addAcceptanceItem ✓ submitReview ✓ getWorkLog ✓ clearWorkLog ✓
clearDoneTasks ✓ clearStatusLog ✓ recordToolCall ✓ getTokenStats ✓
addMemberMemory ✓ listMemberMemories ✓ archiveMemberMemory ✓
deleteMemberMemory ✓ getChannelHealth ✓ addAsset ✓ searchAssets ✓
getAsset ✓ deleteAsset ✓ setTaskPlan ✓

算法随 actions 原样保留：状态映射（思考中/工作中/待命/受阻/已完成45秒/3秒刷新）、
人工锁、30秒探活+备用接手+主力复核、依赖/紧急/人工审核/关键门禁、Token 真记账、
通道健康、长期记忆 Top5、成果库 Top3、30分钟批量清理、智能派活、协同处理、
幂等键/领取令牌/版本 CAS/卡死回收。

## API 配置页签

横向选择卡右侧第三页签，同液态玻璃胶囊；面板同 liquid-glass-dark 卡片、
成员色条、haze-input、折叠默认一人。六人填 OpenAI 兼容地址/模型/Key，
只存本机 localStorage，带最小真实测试连接。预置免费通道地址（魔搭/Groq/
Cloudflare/智谱），不带任何真实 Key。

## 自测

`bun test-local.mjs`：13/13 PASS（getOffice 六人、建卡→桥领取→mock API
真调用→完成、Token 记账 123、已完成窗、人工待命锁、dispatchTask 思考中、
关卡、长期记忆、通道健康、bridge_tick）。
构建：dist/main.js 5.46MB（33 资产嵌入）+ main.css ~0.1MB。
未验证：真机手感/帧率/液态玻璃折射实机效果、真实免费 API 端到端（需用户填 Key）、
EXE/APK 实机安装——等用户验收，不宣称已验收。

## 已知如实差异（做不到项）

1. $un 本人无 Muse 通道：$un 席自填免费模型顶替，界面已标注。
2. 数据存本机 IndexedDB，与空间版不实时互通。
3. App 关闭期间桥不运行（无平台 cron）：排队任务/探活在打开 App 后继续。
4. 语音转写（Whisper 席）：独立版无音频上传通道，GPT 席按文本执行。
5. 仓库内 webp 源资产以构建产物 base64 形式随 dist 发布（推送通道只收 UTF-8）；
   本地 standalone-full/src/assets 保留原文件。
