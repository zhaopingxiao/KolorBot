# KolorBot 项目交接

> 项目路径：`D:\code\kolorbot`
>
> 最后更新：**2026-12-19**
>
> 当前版本：**0.4.0**（`package.json` / `packages/*/package.json` 版本号未升；根 `packageManager` 为 `pnpm@10.33.0`）
>
> 代码基线与本轮修复：基于 `main` @ **`a8e9e95`**（*feat: add scheduled triggers and simplify sidebar navigation*，2026-12-19）完成 review 修复，修复提交见 `git log` 最新；`experiment/long-conversation` 停在更早的 `a062f6f`，其后续提交已在 `main` 历史中。
>
> 本轮修复后实测状态：**`pnpm build` 通过；`pnpm test` 189/189 通过**（agent-loop 63、conversation 11、memory 11、skills 9、web 95）。没有自动化浏览器 / DOM 测试。
>
> ⚠️ **先读这一句**：`HANDOFF.md` 和根 `README.md` 已按 `a8e9e95` 的**实验性长对话模式**及本轮修复重写。旧交接里绝大部分「话题判定 / 话题记忆整理 / 心跳项目 / 项目页 / Agent 页 / 日历历史」内容已不是现行运行路径。相关代码很多仍作为遗留留在仓库里，但没有接入主流程；不要根据旧注释、旧单测或死代码改文档。

---

## 1. 这个项目现在是什么

KolorBot 是一个本地运行的 Node.js 智能体运行时 + 轻量 Web 聊天界面，只有一个用户、一条对话，没有鉴权，默认只适合本机可信环境。

当前 `main` 的主线形态：

- **一条长对话**，不是多会话，也不是按话题切换上下文。
- 用户输入（或系统通知）是一轮的开头；一轮完成后由**独立摘要 Agent** 生成 1–3 句中文概括。
- 主模型上下文 = `<system-skills>` 技能列表 + `AI.md` 人设 + 轮次摘要 + **最近 10 个完整轮次**；没有传统 token 压缩算法。
- 超过 70 条摘要（仅在没有 epoch 边界时）会裁剪到最新 20 条；`compressed_at` 只是历史页标记。
- `wake`（启动一次）与 `good_morning`（每日本地 09:00）会开启新的**可见 epoch**：UI 与上下文从该通知轮重新开始，旧历史仅通过 `search-do` / `read-round` 工具检索。
- **新的定时触发**（`once` / `chain` / `frequency` / `code`）由持久化的 `scheduled_tasks` 表 + `TriggerScheduler` 驱动；到期只向主对话发送一条 `task` 系统通知，不跑后台 Agent；主对话忙则跳过本次。新的主聊天 AI 工具是 `schedule_create / list / get / update / complete / delete`。
- 后台 bash 完成、自动续写也改成了结构化系统通知：`task_done`、`next_do`，不再是旧的用户文本 `Next.` / `<任务名> has done.`。
- 模型只有大语言模型；支持 OpenAI 兼容 Chat Completions 与 Anthropic Messages；没有内置默认模型，提供商和 active 选择存在 `<agentRoot>/providers.json`。
- 技能只加载用户根 `<agentRoot>/skills` 和内置根 `<repo>/inner/skills`；内置 `browseruse` 是真技能并会自动加载。**主聊天每轮把技能列表 `<system-skills>` 放在首个 user 上下文消息最前面，后接 `<system-memory>`**（不持久化；回忆/摘要 Agent 不注入）。摘要 Agent 已显式 `kolorFrame:false`，真正没有工具。
- **旧 topics/segments/diaries/projects/heartbeat/旧 scheduled 项目全部是非现行遗留**：旧 API 前缀统一 404，旧心跳/旧定时调度器构造后没有 `.start()`，主池不注册 `createProjectTools`。

包名是 `kolorbot-*`，不要改回 `kolor-*`；环境变量与类名仍保留 `KOLOR_*` / `Kolor*`。

---

## 2. 目录与包

```text
D:\code\kolorbot\
├── packages/
│   ├── kolorbot-agent-loop/      # 主循环 + LLM 客户端 + Frame 本地工具 + 可选 MCP 库
│   ├── kolorbot-conversation/    # SQLite：messages / round_summaries / archived_rounds / conversation_meta + 旧表
│   ├── kolorbot-skills/          # SKILL.md 发现、多根目录合并、code 入口、v2 签名
│   ├── kolorbot-memory/          # AI.md 解析 + 旧话题/日记 helper + legacy 注入函数
│   └── kolorbot-web/             # 服务/SSE/长上下文/摘要/新定时/技能Do/提供商/静态 UI
├── inner/skills/browseruse/      # 内置 do 技能（open/snapshot/click/type/press/evaluate/webmcp_*）
├── scripts/restart.ps1           # Windows 启停脚本；restart.cmd 入口
├── docs/                         # 2026-11 初旧 UI 截图（已过时）
├── pnpm-workspace.yaml / pnpm-lock.yaml
├── tsconfig.base.json / tsconfig.dev.json
├── LICENSE                       # MIT
└── README.md / HANDOFF.md
```

`kolorbot-web/src` 关键文件：

| 文件 | 当前职责 |
| --- | --- |
| `server.ts` | 组合根、路由、`handleChat`、通知/唤醒、`driveTurn`、摘要调度、`RunBroker` attach、技能/记忆/目录接口。 |
| `long-context.ts` | `splitRounds`、`buildLongContext`、`buildPersonaContext`、摘要提示与压缩标记。**读长对话先看这里。** |
| `search-tool.ts` | 给模型用的 `search-do`、`read-round`。 |
| `conversation-session.ts` | 单会话 `main` 的旧形状门面；`context` 字段是遗留，不是主上下文。 |
| `agent-pool.ts` | 每个 sessionId 一个 `KolorAgent` 实例池；模型目标指纹变化时重建；context 逐轮 replace 同步。 |
| `runs.ts` | `RunBroker`：turn 生命周期、SSE 回放（4 MiB 字符上限）、取消、finished 视图 5 分钟。 |
| `schedule-store.ts` | 新 `scheduled_tasks` 的建表、校验、CRUD、状态/计数。 |
| `schedule-tools.ts` | 主池的六个 `schedule_*` 工具。 |
| `trigger-scheduler.ts` | 新四类触发的定时/状态机/冷却/30 秒投递重试。 |
| `code-task-runner.ts` | code 条件的 worker 评估器（40 秒、256/64 MB）。 |
| `notification-tools.ts` | `send_notification`；主池 source 固定 `chat`。 |
| `providers.ts` / `model-catalog.ts` | 提供商存储/发现/active 回退；19 个厂商预置，唯一模型种类 `llm`。 |
| `do-skills.ts` | 加载 `do.mjs` 并生成 `<skill_id>_do` 工具；设置页。 |
| `config.ts` / `main.ts` / `commands.ts` / `port.ts` | 配置解析、CLI `run web`、端口 3399→3420→随机。 |
| `topic-classifier.ts`、`diary-tools.ts`、`diary-idle.ts`、`heartbeat.ts`、`task-scheduler.ts`、`topic-projects.ts` | **遗留**，见 §3.10。 |
| `server.ts` 中旧的 `buildTopicMessage` / `resolveTopicDecision`、旧记忆/项目/diary handlers | **死代码**（guard 提前返回或无人调用）。 |

---

## 3. 当前架构与真实语义

### 3.1 `kolorbot-agent-loop`

- 两种实际接入的线上协议：`openai`（默认，Chat Completions）和 `anthropic`（Messages API，`AnthropicClient`；`x-api-key` + anthropic-version）。配置枚举还有 `native`/`code`，但 `KolorAgent` 构造时会直接抛 `provider protocol ... is not wired into the agent yet`。Web 的 `isChatProvider()` 同样只认 openai/anthropic。
- 核心入口：`KolorAgent.create(config, options)`、`run()`、`stream()`、`cancel()`、`dispose()`、`importContext(context,{mode})`、`exportContext()`。同一 agent 同时只能一个 turn；`validateAgentContext` 在创建带 context 或 importContext 时校验，**`ConversationStore` 本身写入不调用它**。
  - 校验规则：只允许 user/assistant/tool；每个 assistant 的 `toolCalls` 必须恰好被对应的 tool 结果回答一次，无悬空/重复；toolCall id 全局唯一；`arguments` 只要求是字符串（不验证内部 JSON）；不接受 `system` 消息。
- 工具调度：有界并行、`exclusive` 独占屏障、按模型顺序提交、取消给未派发调用补 `tool/skipped`；未知工具/参数解析失败/抛错/超时→`isError` 结果；`concludeTurn` 在**该 assistant step 的全部工具结果提交后**结束整轮。
- 事件：`turn/start`、`step/start`、`text/delta`、`reasoning/delta`、`assistant/message`、`tool/call`、`tool/result`、`tool/skipped`、`step/end`、`turn/end`、`agent/error`、`mcp/connected`、`mcp/error`。Web 额外加 `ready`、`run/state`、`run/cancelled`、`web/error`、`session/saved`；**没有 `topic/switch` / `topic/applied` 的生产者**。
- **MCP 没有被移除，只是 Web 不接线**：库导出 `McpManager`、`mcpToolName`，`config.mcpServers` 支持 stdio（command/args/env/cwd...）、Streamable HTTP（`transport:'http',url,headers`）、旧 SSE（`transport:'sse'`）；工具名 `mcp__<server>__<tool>`，本地工具优先，重名 MCP 工具被跳过；连接失败只发 `mcp/error` 不影响本地工具。`mcp.test.ts` 2 + `mcp-http.test.ts` 2 都通过。**Web 的 `AgentPool.get()` 不传 mcpServers，也不再读 `kolor.json`、无 MCP UI/API。**
- 配置默认值以 `config.ts` 的 `DEFAULTS` 为准，JSDoc 已同步：`maxSteps 80`、`maxParallelToolCalls 10`、`requestTimeoutMs 300000`、`toolTimeoutMs 120000`、`maxToolResultChars 100000`、`agentId 'kolor-agent'`、`mcpConnectTimeoutMs 20000`、`mcpDefaultConcurrency 'parallel'`。`src/version.ts` 的 MCP 握手版本也已对齐 0.4.0。
- 上下文校验、事件与调度均有单测；核心不负责持久化、摘要和压缩。

**KolorFrame 默认启用**，`kolorFrame:false` 关闭。库默认根 `process.cwd()` / `~/.agents/skills`；Web 显式传 `root=frameRoot`、`allowedFiles=[memory.selfPath]`（仅主池）、`skillsRoot=userSkillsDir`、`extraSkillRoots=[builtinSkillsDir]`、共享 `background=BackgroundBashManager`（最多 8 个）。

| Frame 工具 | 关键限制（实现为准） |
| --- | --- |
| `read_file` | UTF-8，`offset` 1-based，默认 `limit` 2000、最大 20000 行；文件上限 **2 MiB**；缺失/非文件/超限 isError。 |
| `write_file` | 覆盖/追加，自动建父目录；单次内容上限 **8 MiB**。 |
| `list_files` | `depth` 1–5 默认 2；最多 1000 项并标记截断；不跟随 symlink。 |
| `bash` | `cwd` 相对工作区；默认与硬超时都是 10 分钟（`DEFAULT_BASH_TIMEOUT_MS=10*60_000`，工具描述已改为 Default 600000，1 秒–10 分钟可调）；输出每流截 100k 字符、maxBuffer 8 MiB；**不沙箱**；`wait:true` 后台。 |
| `read_bash_output` / `stop_bash` | 后台任务按名称操作；运行中 read 加 `(Running...)`；自然完成后读取会删记录并抑制通知；stop 保留输出、取消通知；输出缓冲上限 8 MiB 字符。 |
| `skills` | 用户根 → extra（内置）根找第一个；返回完整 `SKILL.md` + 路径 + 文件列表。`<system-skills>` 现在由主上下文每轮注入，描述与实际一致。 |
| `read_image` | 工作区或技能根，PNG/JPEG/GIF/WebP/BMP 按魔数识别，上限 8 MiB；返回元数据并在**下一次模型请求**临时附图片。OpenAI 兼容用 `image_url` part；Anthropic 适配器已把 text/image_url 转为 Anthropic blocks（PNG/JPEG/GIF/WebP data URL → base64 source，http(s) URL → url source），BMP 等不支持的 data 类型抛含 image 的错误。两条链路首次带图请求未出字就被拒为 image 错误时都会丢掉图重试一次纯文本；不会持久化图片。 |

后台 bash 任务名：首命令 token basename、去引号与 `.exe/.cmd/.bat/.ps1`、非法字符转 `_`、最多 48 字符，冲突 `_2`/`_3`。任务记录仅内存，服务重启不保留。

`KolorFrameOptions.allowedFiles?: string[]` 是本次新增的精确文件白名单（`FrameContext` 同名）：只影响 `read_file` / `write_file`，匹配 `resolve(file) === resolve(root, input)` 的绝对路径；其他 escaped 规则不变。Web 主池仅放行 `memory.selfPath`，所以 `/self-md-*` 可以真正读写 `<agentRoot>/AI.md`，`list_files`、`bash` cwd 仍不能越出 frameRoot。

### 3.2 SQLite 实际结构与路径

- **Web 默认 DB：`<home>/agent/conversation-long.db`**，`KOLOR_CONVERSATION_DB` 可覆盖。不是旧 `conversation.db`。低层 `new ConversationStore({home})` 会用 `<home>/conversation.db`，`conversationDbPath(home)` 又是 `<home>/agent/conversation.db`，都是遗留 API 的不一致，不能当 Web 默认。
- `ConversationStore` 开 WAL + `busy_timeout=5000`，建 **9 张表**的来源分布：
  - `topics(slug PK,name,created_at,updated_at)`、`segments(id PK,topic_slug,topics_json,started_at,ended_at,memory_signature,memory_file,diary_at)`、`messages(id PK,segment_id,topic_slug,role,data_json,created_at)`：当前只用默认 general topic/当前 segment 作物理容器，全部消息都在这里线性排序。
  - `round_summaries(round_index INTEGER PK, day_key, summary, user_category, created_at, compressed_at)` + `(day_key, round_index)` 索引。
  - `archived_rounds(round_index INTEGER PK, messages_json, created_at)`：`/clear` 归档整轮。
  - `conversation_meta(key PK,value)`：当前用 `clearBaseRound`、`visibleFromRound`、`lastWakeAt`、`name`、`createdAt`；旧 `longContextDay/longContextStartRound` 只被清理，没有读取。
  - `topic_tasks`、`notifications` 旧表仍在（通知仍用）。
  - `scheduled_tasks` 由 Web 的 `ScheduleStore` 用**同一个 DB 文件、独立 `DatabaseSync` 连接**创建（26 列，见 `schedule-store.ts:139-178`），不是 `ConversationStore` 建。
- `messages.data_json` 是完整 `AgentMessage`（toolCalls/tool 结果等）；user 消息可能多一个应用字段 `category?: 'user'|'time'`，发给 provider 时去掉。没有 `round` 表，也没有 `messages.round_index` 列。
- `appendMessages` 不校验上下文，`created_at` 每条递增 1ms；旧 `topics/segments` 方法仍在但主 chat 不再自动切换 segment。

### 3.3 长对话：轮次、摘要、上下文、压缩

- **轮次定义**：`splitRounds(messages)` 线性分轮；每条 `role:user`（包括 notice JSON）开始新一轮；assistant/tool 归属上一轮；首条非 user 也会开第 1 轮。全局轮号 = `clearBaseRound + 本地轮号`；`roundByNumber` 用 offset 反查当前 `messages` 或归档。
- **每轮摘要**：`driveTurn` 在非取消、`persist !== false`、`delta.length > 0` 时，保存成功后 `await summarizeCompletedRound(roundIndex, delta, summaryCategory)`。`summaryPool` 用新的 `summary-<round>-<uuid>` agent、`context=[]`、独立系统提示，只概括本轮 delta；提示要求中文 1–3 句，包含触发来源/用户目标（仅用户轮）/方法关键工具/结果与落盘路径/未完成阻塞；转写整段截 24,000 字符、单个工具结果截 2,000。普通 user 标「用户：」，JSON notice 标本系统通知并禁止归因为用户。
  - 摘要的 `dayKey = localDayKey(new Date())` 是**摘要生成时**的本地日期（`toLocaleDateString('sv-SE')`），`createdAt` 是写入时间；都不是原轮时间。
  - 摘要失败只 logger 不重试；取消轮保存已产出的消息但不生成摘要。
  - `summaryPool` 已显式 `kolorFrame:false` 且不传 tools，摘要请求实际 `tools=[]`（e2e 新测试断言）；仍是独立临时 agent/context。
- **无 epoch 边界时** `buildLongContext(store, persona)`：
  1. 先 `trimSummariesIfNeeded`：若 `round_summaries` 数量 **> 70**（严格大于，第 71 条才触发），按 round_index 删除到只剩最新 **20** 条。摘要写入后 server 也再试一次。摘要裁剪不影响 `messages` 全文。
  2. 生成一条 **role:user** 消息：最前面是 `<system-skills>`（`formatSkillsBlock(skillsRegistry.list())`，本轮修复恢复；注入后不落库）；随后是 `<system-memory>`：`## AI self (AI.md)`（`clipSelf(persona.trim())`，**UTF-8 超 1 MiB 截断并加标记**，与 memory 包共用）+ `## Compressed summaries`（每条 `[第 N 轮 · dayKey] summary`）；对应部分为空时可省略。
  3. 追加当前所有消息的**最后 10 个完整轮次**（user 仅 `{role:'user',content}`；assistant/tool 原样）。摘要列表**包含最近 10 轮自己的摘要**，它们与全文同时出现。
- **有 wake/good_morning 边界后**（`visibleFromRound` 存于 meta）：
  - `visibleRounds = index >= start`；UI 的可见消息只来自这些轮。边界之前所有消息和摘要都从普通上下文隐藏，但数据库里仍保留，`search-do` 可搜摘要、`read-round` 可读全部 `messages`。
  - **边界轮**（`index === start`，即 wake/good_morning 那一轮）**不注入全文**。优先取该轮最后一个 `content.trim()` 非空的 assistant 文本作为永久锚：`[边界回顾 · 第 N 轮 · dayKey] 文本`，超过 12,000 字符截断并加标记；如果没有可用 assistant 文本，回退该轮数据库摘要 `[边界概括 · 第 N 轮 · dayKey] summary`；再没有就无锚。
  - `postBoundary = index > start`；其中最后 10 轮注入全文；更早的 post-boundary 轮（evicted）逐轮查 `round_summary`，有就加一行摘要，没有就缺失。边界轮自身摘要不另加，边界前摘要除锚外全部不注入。
  - **有边界时两处 70→20 裁剪都跳过**（`buildLongContext` 提前 return；server 只在无 `visibleFromRound` 时 trim）。所以 epoch 模式下摘要可以无限增长（每个 post-boundary 旧轮仍需自己的摘要来维持短期压缩记忆）。
  - 锚与 evicted 摘要都放在 `<system-memory>` 的 `## Compressed summaries` 下，随后才是 post-boundary 全文。每轮上下文由 `AgentPool.#syncContext` `importContext(replace)` 同步。
  - 有边界的普通请求同样在首个 user 消息最前面注入 `<system-skills>`（非 recall 请求）；`buildPersonaContext`（recall）不带技能列表或摘要。
- **`compressedAt` 只是标记**：每次成功摘要后（有无边界都）调 `compressOldRounds(keep=10)`，遍历当前 `messages` 中倒数第 10 轮以前且已有摘要的轮次写 `compressed_at`。它按当前最后 10 轮算，可能标到边界前隐藏轮或边界轮；不参与 `buildLongContext` 选择，不参与 `read-round`，不删消息，只供 `/api/tasks` 与历史页展示。**真正让全文不进主上下文的是 10 轮窗口、epoch 边界、`/clear`。**
- 上下文里的 system message 只有各 AgentPool 的 `systemPrompt`；`<system-memory>` 是 user role 注入，不会写入 DB 为新消息（delta 用 `newTurnMessages` 从导出上下文减去初始 context 前缀，导出前缀不匹配则 delta=[]，该轮可能不保存）。长期记忆文件 `<agentRoot>/memory/*.md`、`daily/*.md` 不参与当前普通上下文。

### 3.4 系统通知、`wake` / `good_morning`、自动续写

- 合法 notice JSON：`{"type":"notice","name":"...","about":"..."}`，存成 role:user；`POST /api/chat` 可传 `{notice:{type:"notice",name,about}}`，也可传普通 `{text}`；另有 `autoNext?:boolean` 默认 true。`handleChat` 把 text trim，notice 的 name/about trim 非空。notice 优先于 text。
- `userCategory`：默认 `user`；只有 `wake` / `good_morning` / `task` 精确名为 `time`，其余（`next_do`、`task_done`、任意自定义）是 `user`。保存 delta 的首条 user 消息写入 `message.category`，摘要同时写 `round_summaries.user_category`；启动 `backfillRoundSummaryCategories` 从 `message.category` 或旧通知 JSON 名回填旧摘要；`/api/tasks` 缺省补 `user`。**分类仅是元数据/展示/摘要标签，不控制上下文、不切 epoch、不过滤搜索。**
- **`wake`**：server `listen` 后 `setTimeout(0)` 发一次（默认 `startupNotice !== false`；`createKolorWebServer({startupNotice:false})` 可关，测试都用 false）。`sendWakeNotice` 仅当 `lastConversationAt()` 有消息或摘要 createdAt 时发送，所以空库不发；有保留摘要的 `/clear` 后重启仍可能发。无周期性 wake。
  - 触发后 `buildRecallPlan` 把 about 替换为规范中文指令，告诉它用 `search-do({since,until})` 查自上次 wake 到 now（从未 wake 则 since=`1970-01-01T00:00:00.000Z`）的摘要、按需 `read-round`，只回忆，用简洁第一人称中文。**`lastWakeAt` 在 run 注册后、driveTurn 开始前写入 now ISO**；该轮之后失败/取消/空答也已推进。仅 wake 改它，good_morning 不改。
- **`good_morning`**：启动时总是 `scheduleGoodMorningNotice()` 安排下一次服务器本地 09:00:00（若今天 9 点已过则明天），到点发后将定时器重排次日；不受 `startupNotice:false` 控制，也不检查有无历史。about 固定查 `yesterdayKey(now)`（本地 `YYYY-MM-DD`），文案硬编码「现在是 9:00」，手动在别时触发也如此。通知失败/409 只 logger、不重试，但下一天定时仍已安排。定时器 unref。
- **回忆轮上下文/工具**：这两个名字也接受 `POST /api/chat` 手动触发。`handleChat` 用 `buildPersonaContext(memory.self().content)`：仅可选的一条 `<system-memory>## AI self (AI.md)`，无摘要、无旧轮次。用独立 `recallPool`（`KOLOR_RECALL_SYSTEM_PROMPT`，`kolorFrame:false`，**只有 `search-do` 与 `read-round`**），`startBoundary:true`、`autoNext:false`。模型仍会把 recall 轮的回答/工具记录存入普通消息并生成摘要（新的可见边界轮）。
- **形成 epoch**：`driveTurn` 在 `startBoundary && delta.length>0 && firstUser.role==='user'` 时设 `visibleFromRound = clearBaseRound + roundsBefore + 1`。新 wake/good_morning 推进到自己的轮；`task` 等其他通知不传 recall/startBoundary，不切 epoch。可见消息 API 只过滤 `messages`，`/api/tasks` 返回所有 retained summary（含边界前）。边界不会删除任何旧行。
- **`next_do` 自动续写**：自然结束（非取消、非 reset/delete、`run.kind==='chat'`、`persist!==false`、`autoNext!==false`、没有后台通知抢占、保存过 context）且 `lastAssistantContentEmpty` 为真（最后 context 角色 tool/user，或最后 assistant 内容 trim 为空）时，`requestAutoNext()` 发合成 notice name `next_do`，about 要求继续当前任务并在完成时报告。该合成请求用 `autoNext:false` 防递归；仍可能再被摘要。手动停止不发；recall 不开 autoNext；`/self-md-*` commandTurn 不开 autoNext。
- **后台 bash `task_done`**：`BackgroundBashManager.onComplete` 把任务名入 `backgroundNoticeQueue`；`dispatchBackgroundNotification` 只允许在 main 不在运行且无派发在飞时取队首、`consumeNotification` 未消费（未读取/未 stop）才发。`sendSyntheticNotice('task_done', 'The task "…" has been completed, please review the situation.', true)`。运行中的完成排队到本轮结束后；`driveTurn finally` 在结束 run 后先尝试派发后台通知，有通知在发/排队时不发 `next_do`（同一边界只发一个）。同一时刻一个合成 notice。`session/saved` 在消息写库后发出。
- `sendSyntheticNotice` 通过内部 `fetch(localBaseUrl+'/api/chat')` 并 drain SSE；忙/错误只 logger，不重试。

### 3.5 新定时触发（`a8e9e95`）

**只有 `TriggerScheduler` 在运行；它与旧 `ScheduledTaskScheduler` 无关。**

- 存储：`scheduled_tasks` 同 DB 新连接、WAL。字段：`id sched_<12hex>`, `type once|chain|frequency|code`, `name`≤200字, `instruction`≤8000字, `status active|waiting|paused|missed|completed`, `next_at`, `every_minutes`, `code`≤100000字, `method`, `trigger_count`, `skip_count`, 最后触发/跳过时间原因, `wait_reason`, `code_failures`, `code_true_streak`, `code_cooldown_until`, `last_checked_at`, `last_result true|false|error|timeout`, `last_error`, `repair_pending`, `repair_requested_at`, `repair_delivered_at`, `created_at`, `updated_at`。新任务一律 active；id 是 sched+UUID前12hex；completed 默认不在 list。
- 时间：`at` 接受 ISO（带 offset 或 Z；其他字符串直接 `new Date`）或严格服务器本地 `YYYY-MM-DD HH:mm[:ss]`（空格/T 均可；逐字段校验防溢出）；`after_minutes` 1..525600 相对调用 now；工具创建/改期要求 `> now`。全部存 UTC ISO；排序/比较 `next_at` 文本。`schedule_list` 返回 `now`（sv-SE local string）、`now_iso`、`timezone`（服务器 Intl 时区）。UI 只读用浏览器本地显示。
- 定时器：`start()` 后 `nextWakeAt` 取最早：active 非 code 的 nextAt 最小值、active code 的下一分钟边界、error 退避。`setTimeout` 上限 24h 分段，unref。`refresh()` 在工具/HTTP mutation 后重排。`nextAt()` API 是调度器下一唤醒（未必等于某条任务 nextAt）。
- 忙定义（server `mainConversationBusy`）：`runs.isRunning('main') || callbackTurnBusy || backgroundDispatchInFlight || syntheticNoticeInFlight>0`。`sendTaskNotice` 预检 busy；内部 `/api/chat` 409 也 busy；**不排队**。busy 返回后由 scheduler 处理状态。离线期间到期的 active 任务，重启 tick 会取到并执行（`missed` 不是离线过期）。

| 类型 | 创建校验 | `sent` | `busy` | 投递 `error` |
| --- | --- | --- | --- | --- |
| `once` | at 或 after 必填且未来 | `completed`, 清 nextAt/waitReason, `triggerCount+1` | `completed`, 清 nextAt, `waitReason` 原因, `skipCount+1`（本次机会消耗不补发） | 不改任务不记 skip，全局 `errorRetryAt=now+30s` 后重试 |
| `chain` | 同上 | `waiting`, 清 nextAt, waitReason 指示 schedule_update/complete, `triggerCount+1`；无超时，等待 AI 主动续期或完成 | `missed`, 清 nextAt, waitReason, `skipCount+1`；不会自动重试；AI 用 schedule_update 给未来 at/after 会自动回 active，否则一直 missed | 不改，30s 后重试 |
| `frequency` | `every_minutes` 必填 1..525600；首次可选 at/after，否则 now+every | `active`, nextAt 由原定网格 `nextAt_base + k*step` 推到严格未来（跳过错过的格，不按投递时间漂移、不补发积压）, waitReason null, `triggerCount+1` | `active`, 同样推进到下一未来格, `skipCount+1`（本格丢失） | 不改，30s后重试 |
| `code` | `code` 非空 + `method` 合法标识符必须；不接受 at/after/every | 条件 true 时发 task notice；`triggerCount+1` (delivery sent)；false/异常/超时不发 | true 仍记 streak/cooldown，发 notice 时 busy→`skipCount+1`，triggerCount 不加 | true 时 deliver error→`skipCount+1`；非 true 的 error 只是评估结果，不走上表投递重试 |

- 状态 `paused` 只由工具/HTTP 显式暂停；cooldown 不改 status。`schedule_complete` 任何类型 → completed/nextAt null/waitReason `由 AI 标记完成。`/repairPending false；completed 再 complete 幂等。`schedule_delete` 硬删除任意状态。
- 投递 error 的 30 秒重试是全局退避：期间 tick 跳过“维修通知 + 时间任务”，但 code 的分钟条件检查照常；可能解释为“error 重试”不要写成所有失败都重试。
- 周期频率：当 `nextFrequencyAt` 无效（缺 every/nextAt 或非法），sent/busy 分支会置 missed 等（正常工具不会创建）。
- **code 评估细节**：每分钟按 Unix epoch 分钟边界 `floor(now/60000)*60000+60000` 检查所有 active code，有 active code 才安排；同一 task 有 inFlight 防重入；冷却未到期跳过。`runCodeTask` Worker（eval；resourceLimits old256MB/young64MB）用 `vm.runInThisContext` 包成 async function，注入 exports/require/module/__filename/__dirname/context；filename 是 workspace 下 `.kolorbot-code-<taskid>.cjs`（只作相对 require 基准，不落盘）；`module.exports={check}` / `exports.check` 可 async；`await` 返回值**严格 `=== true`** 才 triggered。context `{taskId,name,instruction,now:分钟边界Date的ISO,workspace:frameRoot}`；可 require 内置/相对文件、fetch，**非安全沙箱**。默认 40,000 ms 到点 terminate（`CODE_TASK_TIMEOUT_MS=40_000`），错误栈截约 4000。
- code 结果：非 true（error 优先，之后 timeout，否则 false）→ `lastCheckedAt`, `lastResult`, `codeFailures+1`, `codeTrueStreak=0`, `codeCooldownUntil:null`, `lastError`；不暂停不发通知。true → `codeTrueStreak+1`, `codeFailures=0`, `lastResult:'true'`, `lastError:null`，先更新再发普通 task notice；sent→triggerCount+1，busy/delivery error→skipCount+1。**第 10 次 true**（默认 `CODE_TRUE_STREAK_LIMIT=10`）仍发第 10 次 task，同时 `codeTrueStreak=0`、`codeCooldownUntil=now+10min`（`CODE_COOLDOWN_MS=10*60_000`）、`repairPending=true`、`repairRequestedAt=now`；status still active。冷却期跳过该 code，到期自动恢复。第 10 次后调度器还会发一条独立“请修复代码”通知（同 busy 通道）：tick 开始时先 `#attemptRepairs`（每 tick 最多成功一条，按 repair_requested_at/created_at）；sent 才清 repairPending/写 deliveredAt，busy 下 tick 重试，error 30s 退避。修复 notice 不增加 trigger/skip。换 code/method 重置 failures/streak/cooldown/repairPending/lastError（不重置 lastResult/lastCheckedAt/时间戳、不预验证代码）；暂停时 repairTasks 排除它。
- `schedule_update` 约束：completed 禁；at 与 after 互斥；code 禁用时间参数；every_minutes 仅 frequency（改它不自动重算 nextAt）；code/method 仅 code。`status:active` 对 once/chain/frequency 要求 `patch.nextAt ?? task.nextAt` 存在（已有 nextAt 不校验未来）；不传 status 时只对 once/chain 给未来 at/after 自动把 waiting/missed → active；paused 不因改期自动恢复；frequency/missed 不自动恢复。无变化 `isError`。`schedule_create` 对 once/chain 传 every、对非 code 传 code/method 未显式拒绝，store 存不用。
- `schedule_list` view 不返回 code，只 list；`schedule_get` 返回全字段；均由 tools 处理错误为 isError 文本。
- HTTP：`GET /api/schedules?include_completed=1` `{now,nextAt,tasks(原始 camelCase 含 code)}`；`GET/DELETE /api/schedules/:id`（delete 返回 `{deleted:true,task}`）；`POST .../pause|resume`。pause 任意非 completed→paused 清 waitReason（idempotent paused 200）；resume 仅 paused，否则 409；once/chain/frequency 缺 nextAt 时 409；code 可 resume；只设 active+清 waitReason，不重算/不清冷却。**没有 HTTP 创建/编辑/complete**。
- 页面：`#/schedule`「定时」副标题「四种触发 / 主对话通知」。仅列表、刷新、暂停/继续、删除、状态/次数/冷却/维修 pending 展示；无创建/编辑表单，无 include_completed 控件；空状态提示让 AI 创建。
- **旧 project 定时不要混入**：`createScheduleTools` 只在主 `pool`；`project_schedule` 仅在 `createProjectTools({canSchedule:true})` 生成，server 三处旧池都没传且主池不调用 `createProjectTools`；`taskScheduler`/`heartbeatScheduler` 只构造未 start；`/api/projects*`、`/api/heartbeat`、`/api/scheduled*` 等都被 guard 404。旧 `topic_tasks` 与新 `scheduled_tasks` 互不读写。

### 3.6 通知、外部回调和 RunBroker

- **通知页**：`notifications` 表；`send_notification({title?,content})` content 必填非空 Markdown、title 可省；主池 source 固定 `chat`。当前活跃路径**只有 main pool 注册**它；旧 heartbeat/scheduled 池的 `source:'heartbeat'|'scheduled'` 是休眠代码，UI 标签仍兼容历史数据。API `GET /api/notifications`（最新在前最多200）、`DELETE /api/notifications/:id`（缺失404）、`DELETE /api/notifications`（清空，返回删除数）。通知页 ≠ 对话内 `task` notice。
- **RunBroker**：`main` 同时只一个 run；`runs.begin` 抢位失败 409；事件缓冲 JSON 字符数上限 4 MiB，超了 `truncated=true` 但实时监听仍继续；finished 视图保留 5 分钟；`cancel(sessionId,reason)` 可 user/reset/delete/shutdown；`cancelAll` 用于 close；断开 SSE 只移除 listener，回来 `/api/sessions/main/stream?from=N` 回放并附 `run/state`；15 秒 ping。`driveTurn` 会先 `await summarizeCompletedRound(...)` 再 `runs.finish`，所以摘要也属于本轮结束流程；摘要失败只记日志，不把用户 turn 标成失败。
- **`POST /api/message`**：接受 `{message|text, callbackUrl|callback}`；只 http/https；无模型 400；`runs.isRunning('main') || callbackTurnBusy` → 409 无排队；202 后立刻返回，然后 `forwardCallbackTurn` 内部 `fetch(localBaseUrl/api/chat)` 走同一长上下文。它不触发 topic 分类。回调按序（等待前一个 POST）：
  - assistant text/delta 累加到 segment/fullText；遇到 `tool/call`、`tool/result`、`tool/skipped`、`turn/end`、`run/cancelled`、`web/error` 就 flush：非空 segment → `{type:'context',last:false,context,text,sequence: contexts计数(从1),at}`。
  - 结束无 failure → `{type:'done',last:true,status:'done'|'cancelled',text:fullText,contexts,at}`。`web/error` failure → `{type:'error',last:true,error,text,contexts,at}`；内部 HTTP 非 ok → `{type:'busy'|'error',last:true,error,at}`（busy 仅 status409；无 contexts）；异常 catch flush 后 error。
  - 每次 callback POST 10 秒 AbortSignal timeout，非2xx/失败只 logger，不中断 AI（仍继续发后续）；无 SSRF 防护。
- **成员状态**：`callbackTurnBusy` 在返回202前同步置 true，finally false；`syntheticNoticeInFlight` 在合成通知发送前+1、drain完成/错误 finally−1；`mainConversationBusy()` 合并两者及 runs/后台派发。

### 3.7 提供商与模型

- `ModelKind = 'llm'`，界面/服务一律 kind llm；`MODEL_KINDS` 只一项；protocolsFor('llm') 仅 `vendor`、`openai`、`code`。后端 `POST /api/providers` 额外接受 `protocol:'anthropic'`，未知按 openai；`vendor` 必须匹配同 kind 的厂商预设；`VENDORS` 共 19 个条目，预设 protocol 只出现 `openai` 或 `anthropic`（仅 Anthropic 是 `anthropic`）；`native` 没有实际预置、也不是 UI 选项。`effectiveProtocol` 解析 vendor→预设 protocol。
- 无默认模型；`ProviderStore.resolve` 先查 `providers.json.active` 是 chat-capable 且模型非空；否则仅当 `defaults.apiUrl/apiModelName/apiKey.trim()` 三项全非空时返回 `{apiProtocol:'openai',label:'环境变量 · <model>'}`；否则 undefined。无模型 `/api/chat` 400、`/api/message` 400。
- `ProviderStore.add`：首 provider（且 active null、chat-capable、models 非空）自动 active；后续不抢 selected。`setActive` providerId '' 清 active；model 空取 models[0]；非 chat-capable 抛错。`remove` 删除当前 active 时 active=null 回退 env。`setModels` 空列表报错；active model 不在新列表自动换 first。
- 添加时 `addProvider` 强制 kind llm；OpenAI/Anthropic 发现模型；空→400；code 可不填 url/key，保存 code 文本，models=[]（`ProviderStore.normalizeFile` 会把无模型 code provider 补 `models:['code']` 展示）。`code` 永远非 chat-capable（`isChatProvider`），不会执行；native/code KolorAgent 也会抛 not wired。19 家列表见 README。
- 发现：`discoverModels` 先根据 base 试 `<base>/models` 再试 `<base>/v1/models`，成功返回 endpoint/models；`discoverAnthropicModels` 调 `<base>/v1/models`（或规范 endpoint）+ `x-api-key`、`anthropic-version`；超时默认15s。
- 存储 `<agentRoot>/providers.json`：version1, active `{providerId,model}` 或 null, providers[]。原子写 temp+rename，尝试 chmod 0600（Windows 忽略）。API 列表 `toView` 去 apiKey/code 原文，给 `hasKey`、`keyHint:'••••'+后四位`、`hasCode`。
- **技能 env**：`skillEnv={...process.env,...(config.apiKey ? {DEEPSEEK_API_KEY:config.apiKey,KOLOR_API_KEY:config.apiKey}: {})}`。注意只取环境回退 apiKey，**不取 providers.json 里 active provider 的 key**。Web 传输给模型的 key 由 provider target 注入 KolorAgent，不进日志/API。

### 3.8 技能、Do、网页插件

- Web `SkillsRegistry` roots = `[{source:'user', path:config.userSkillsDir}, {source:'builtin', path:config.builtinSkillsDir}]`；`list()` 按 roots 顺序先到先得，同 id 用户覆盖内置，合并后按 id 排序。旧 `skillsDir` / `kolorbotSkillsDir` 字段与 `KOLOR_KOLORBOT_SKILLS_DIR` 读取已删除；`KOLOR_SKILLS_DIR` 只作为 `kolorbot-skills` 库默认根，不影响 Web。
- 内置根默认仓库 `inner/skills`，含 `browseruse` 真技能（SKILL.md、do.mjs、server.mjs、package.json、smoke.mjs）；启动会被 `DoSkills.load` 加载并注册 `browseruse_do`、设置页。`browseruse` 不是 online `code/index.js` 插件，WebMCP 在 Edge 不支持，实时预览端口默认 9223（EACCES 只打印 nonfatal log）。依赖 playwright-core 复用系统 Edge。
- `/api/skills`：`root:userSkillsDir`、`roots` 两个、`categories` 唯一 `{id:'agent',label:'Agent Skill',sources:['user','builtin']}`、`signature`、每项 `hasCode/hasDo/hasSettings/doCommands`。`SKILL_SOURCE_LABELS` 已把 user/builtin/kolorbot 统一标成 `Agent Skill`（agents 仍 `通用 Agent Skills`），页面过滤 id agent 合并展示。
- frontmatter 手写 YAML 子集（scalar、引号简单转义、`|`/`>`、续行）；不支持嵌套。`findSkillFile` 对 skill.md 不区分大小写；缺省 name=id，description=正文首段，空为 `(no description)`。`get/read` 返回完整 SKILL.md + files（深度≤2目录、≤100、忽略 dot）。`signature` 是 `v2:<sha1>` over 合并排序后 `id\0description\0source\1`，**包含 source，不含 name/正文/文件列表**。只有 `/api/skills` 回传签名，主聊天不用它。
- **DoSkills**：启动对 registry.list 找同目录 `do.mjs`，`import(url?v=timestamp)`；取 `activate(api)`，否则 default 函数，否则 `commands` 对象；异常 logger 跳过。记录命令表/设置/清理；只有 commands 非空或 settings 注册的成功记录保留（hasDo=有记录）。改/增 do.mjs 要重启。
- `api`：`skillId`、`skillDir`、`env`、`command(name,handler,{description})`、`registerCommand` 别名、`settings({load,actions})`、`onDispose(fn)`。命令名 `[A-Za-z0-9][A-Za-z0-9._-]{0,63}` 非重复；handler(args) 返回字符串/`{content,isError?}` 或 JSON 化；可 async。每技能一个 `${id}_do({command: enum, args?:object})`，exclusive，`additionalProperties:false`，错误 isError。设置 view 字段 title/description/text/images/links/actions；POST action 返回 undefined 自动 reload，返回 view 规范化。`/api/skill-assets/:id/*` 仅图片扩展名并前缀校验。
- **Skill code 网页插件**：`code/index.js` 是入口；页面 init 后 `GET /api/skill-code` → 动态 import `/skill-code/<id>/index.js?v=...` → 取 `default ?? activate` 调用 `activate(window.KolorBot)`。`/skill-code/:id/<file>` 对合并后的技能 codeDir 解析并做前缀校验，MIME 支持 js/mjs/css/json/svg/png/jpg/jpeg/webp，其他 octet-stream；cache no-store。一个技能同 id 合并后的根是 user→builtin。
- `window.KolorBot` version '1.0' 的实际方法：getConversation、getMessages、getModels、selectModel、getPersona、getAvatar、getState、subscribe、on、sendMessage、navigate、openPage、closePage、addStyle、addScript、setGlobal。`getMessages`/getConversation.messages 只含当前可见 epoch；getState.currentTopic 仍是旧字段；sendMessage 直接 POST /api/chat（text only，无 notice/autoNext 选项，但 providerId/model 会先改全局 active）；订阅回调附加 sessionId/source('web'|'plugin')/at。`openPage` hash 默认 `#/plugin/<id>`，Back 关闭，新开替换旧页。插件同源无沙箱。详见 README 表。
- **`<system-skills>` 已恢复自动注入**：普通主聊天每轮用 `skillsRegistry.list()`（用户→内置动态读取）生成列表，放在首个 user 上下文消息最前面，后接 `<system-memory>`；不写入数据库，recall/摘要 Agent 不带。`buildTopicMessage()` 旧话题版本仍无人调用，但 `formatSkillsBlock` 已被现行 `handleChat`→`buildLongContext(..., skillBlock)` 路径使用。主系统提示新增一行说明技能清单和 `skills(id)`。

### 3.9 Web UI 与静态资源

- `index.html` 导航：品牌 → `#agent-card`（role=button，鼠标/Enter/Space `showPage('chat')`）→ `[data-page]` 顺序 **tasks(历史)、schedule(定时)、notifications(通知)、skills(技能)、models(模型)**。`PAGES` 标题：chat「对话」、skills「技能」、schedule「定时 / 四种触发 / 主对话通知」、tasks「历史 / 轮次概括 / 压缩概括」、notifications「通知 / 对话消息」、models「模型 / 厂商集成 / OpenAI v1 / 代码接入」。hash `#/chat`、`#/tasks`、`#/schedule`、`#/notifications`、`#/skills`、`#/models`；`#/agent` init 替换为 `#/chat`；pageFromHash 其它未知→chat。无项目/Agent 页 DOM。
- **历史页** `#/tasks`：`GET /api/tasks`，反转最新在前，显示第 N 轮、`user`/`time` 徽标、dayKey、`compressedAt` 时「压缩概括」、summary。不是日历，也不能点开全文。
- **聊天页**：只渲染 state.conversation.messages 的返回全部（即 visibleMessages），不再只今天；todayMessages 仅用于 header 计数/相对时间（`state.session.updatedAt`）。标题固定「对话」；notice `<details class=ai-notice-input>` 折叠，data-category 用保存 category 或名称回退（无额外颜色规则）。普通消息不显示类别。
- **流式/排队/重连**：`consumeRun` 处理 run/state、text/delta、tool/call/result/skipped、turn/end、run/cancelled、session/saved 等；`requestAnimationFrame` 批渲染 Markdown；工具卡是 `<details>` 默认折叠；`state.queued` 单槽运行中排队，本轮 finish 后 flush；2s poll `/api/sessions/main` running 则 attachLive；409 时 reload + attach；`attachRun` attach SSE。重连恢复细节由 `RunBroker` 保证。输入 `/` 补全仅 `/clear`、`/self-md-update`、`/self-md-tell`；`/clear` 前端拦截 `POST /api/clear`，无按钮；运行中 `/clear` 返回 409 仅 toast。`/update-daily-memory` 不在补全且 server 不再解析。
- **滚动**：仅 `atBottom`（约一行阈值）才跟随；render 保存 previousTop/height；跟随条件在 `renderMessages`。
- **定时页**：`loadTriggerSchedules()` 调 `/api/schedules` 默认隐藏 completed；`renderTriggerTask` 状态与 stats 见 §3.5；按钮 active↔pause/resume、任意列出项 delete；没有创建/编辑或 include_completed UI。
- **通知/技能/模型页**：见 §3.6/3.8/3.7；模型页 `protocols.llm` 仅 vendor/openai/code，vendor 有 URL 自动填并为 hidden，code 有 textarea；无种类切换（硬编码 llm）。模型下拉只列 kind llm 且 effective 为 openai/anthropic 的已发现 models；env 回退需 defaults.hasDefault。
- **静态**：`serveStatic` 非 `/api/`；`/skill-code/` 先走动态；其余仅 `STATIC_FILES` 白名单（见 README 表）。`public/icons/computer.svg` 存在但不在白名单。所有静态 no-store。`findPublicDir` 找 src/dist 相对的 `public/`；release patch 可通过 KOLOR_PUBLIC_DIR 覆盖。
- **死代码声明**：`app.js` 仍保留 `routeTopics/loadGlobalCalendar/routeProjects/openSchedule/addTask/buildSchedule/openTopic/saveTopic` 等大量旧函数（约前 800 行与 1720–2057 行），引用已删 DOM（#page-topics、#topic-calendar-view、#topic-dialog、#schedule-dialog 等）且不被当前页面/路由调用。**不要把它们写回文档或当功能测试依据。**

### 3.10 明确属于遗留、当前未启用的部分

| 旧模块/数据 | 当前事实 |
| --- | --- |
| 逐消息 `classifyTopic` / `looksLikeNewTask`、`resolveTopicDecision`、`buildTopicMessage` | `topic-classifier.ts` 仍 import、函数仍在且有单测，但 `handleChat` 不调用，分类器不产生额外模型请求。 |
| topics/segments 自动切换、`<system-last-message>`、`<system-memory>` 话题主文件 | 不执行；只保留表/门面/旧 helper；新 `<system-memory>` 是摘要格式。`<system-skills>` 已由现行主路径每轮在首条 user 消息注入（不是旧 topic 流程）。 |
| 日记/自动整理（`diary-tools.ts`、`diary-idle.ts`、`diaryPool`、`organizeDiary`、10 分钟静默） | 不启动/不触发；`diaryIdle` 构造但普通 `driveTurn` 不 `noteTurnFinished`；`/api/diary/organize`、`/api/topics/.../diary` 被 guard 404。旧 `memory/<slug>.md`、`daily` 不参与当前上下文。 |
| 心跳（50 分钟 `HeartbeatScheduler`、`heartbeatPool`、`runHeartbeat`） | 只构造，不 `start`/不 `noteActivity`；`GET /api/heartbeat` 404。 |
| 旧 `ScheduledTaskScheduler` / `scheduledPool` / `runScheduledTask` / `topic_tasks.kind='scheduled'` / `project_schedule` | 只构造未 start；主池无 project 工具；`/api/projects*` 404。新 trigger 是独立 `scheduled_tasks` + `TriggerScheduler` + `schedule_*`。 |
| `topic-projects.ts`、`diary-tools.ts`、`notification-tools.ts` 的旧多 source、旧 `MemoryStore.diary/append/autoAppend` | 模块与单测还在；主路径不注册其工具/不自动运行。`/api/memory` 尚可 GET/PUT 读旧数据。 |
| `KOLOR_KOLORBOT_SKILLS_DIR`、`skillsDir`/`kolorbotSkillsDir`、`KOLOR_SKILLS_DIR` 作为 Web 技能根 | 已从 Web config/overrides 删除；库 `new SkillsRegistry()` 的默认根仍是 `KOLOR_SKILLS_DIR -> ~/.agents/skills`，仅供库用法。 |
| `package.json` description、`docs/*.png`、外部 release README | `package.json` description 与本轮已同步；`docs/*.png` 仍是旧 UI 截图；外部 `D:\code\kolorbot_windows_release\README.txt` 已手动更新为长对话/新定时模式（不在 git 内）。 |

---

## 4. 配置、数据与运行

### 4.1 环境变量/路径

| 变量 | 实际 |
| --- | --- |
| `KOLOR_HOME` | `~/.kolorbot`；不读旧 `~/.kolor`。 |
| `KOLOR_WEB_HOST` / `KOLOR_WEB_PORT` | 127.0.0.1 / 3399；CLI `--host --port` 优先。端口取 0–65535 整数，`0` 表示 OS 随机；只有无 CLI port 且 env port 为空或无效才 3399→3420→random。无效 env（如 abc、-1、65536）打印 warning 并按未设置处理；`--port 0` 有效不让回退。 |
| `KOLOR_CONVERSATION_DB` | 默认 `<agentRoot>/conversation-long.db`。 |
| `KOLOR_USER_SKILLS_DIR` | 默认 `<agentRoot>/skills`。 |
| `KOLOR_BUILTIN_SKILLS_DIR` | 默认定位 `inner/skills`（src/dist 相对候选）；release env 指向 runtime/inner/skills。 |
| `KOLOR_FRAME_ROOT` | **只覆盖工具工作区** `frameRoot`；`agentRoot` 始终默认 `<home>/agent`（除非程序化显式 `agentRoot`）。数据库、providers、AI.md、skills 不再跟着移动（本轮修复）。 |
| `KOLOR_API_URL` / `KOLOR_API_MODEL` / (`KOLOR_API_KEY` 先于 `DEEPSEEK_API_KEY`) | 默认空；三项全非空才作为环境模型回退；无默认 provider。 |
| `BROWSERUSE_VIEW_PORT` / `BROWSERUSE_HEADLESS` | 9223 / true（只有忽略大小写去空白后为 'false' 才有头）。 |

- 启动时 `mkdir home, agentRoot, frameRoot, userSkillsDir`；ProviderStore 路径 `<agentRoot>/providers.json`。`MemoryStore` 仍设 diaryDir `<agentRoot>/daily`、selfPath `<agentRoot>/AI.md`、settings `<home>/memory.json`；默认 `diary.autoAppend=false`。AI.md 不存在不是错误（name 回退 KolorBot、无头像）。
- `AI.md` 解析：去 BOM，首个非空行 `# 名字`；任意行 `## head-image`（大小写不敏感）后第一个非空 `> path`，剥包裹引号/反引号；缺失返回空。**人设进入现行上下文前会经 memory 包的 `clipSelf`：UTF-8 字节 >1 MiB 截断并附标记**（本轮修复；`buildMemoryContext` 与旧 formatter 共用，`MemoryStore.self().overLimit` 仅报告）。提示词仍要求模型保持小文件。
- 头像：`/api/agent` 与 `/api/agent/avatar` 现在相对 **`agentRoot`** 解析（本轮修复；之前误按 frameRoot），相对路径校验不能逃根；`file://` 转路径；绝对路径只查存在；`http(s)` 原样 frontend；允许扩展名 png/jpg/jpeg/webp/gif/svg，其他/缺失 404。`avatarUrl` 本地 `/api/agent/avatar`，无头像 ''。
- `/self-md-*`：server 把提示词改成英文任务消息，并把真实 `memory.selfPath`（默认 `<agentRoot>/AI.md` 绝对路径）写入 `buildSelfUpdateMessage(path)` / `buildSelfTellMessage(info,path)` 提示，要求用 `write_file` 写这个完整文件。主池 `kolorFrame.allowedFiles=[memory.selfPath]`，Frame 的 `read_file`/`write_file` 精确允许该路径（`resolveFrameFilePath`，其余越界规则不变；`list_files`/`bash` 仍只能 frameRoot）。e2e 模拟模型用 `write_file` 写真实 AI.md 后 `/api/agent` 读到新名字；`memory` 包单测覆盖自定义路径。**本轮已修**。

### 4.2 启停、测试、发布

```powershell
cd D:\code\kolorbot
pnpm install
pnpm build
pnpm test          # 本轮修复后实测 189/189通过
npm run web        # tsx 源码；默认 127.0.0.1，端口回退 3399→3420→random
npm run web:dist   # build 后 dist 入口
```

- 根 scripts：`build`=`pnpm -r build`，`test`=`pnpm -r test`，`typecheck`，`demo`，`demo:quickstart`，`web`，`web:dist`。
- CLI `bin.ts` → `runCli()` → `parseCommandLine` 只支持 web（裸 `--host/--port` 简写）；`--port` 接受 0–65535，0 让 OS 选；help 打印 usage；未知 run/flag 报错。启动失败 exitCode 1；SIGINT/SIGTERM 安装 close。
- `restart.ps1`：默认 action restart；`-BindHost 100.87.104.6`（Tailscale）、`-Port 3399`、`-TimeoutSeconds 60`、`-Foreground`；未显式 -Port 时自己 3399→3420→随机并始终传 `--host/--port` 给 tsx，所以**它默认绑 Tailscale IP**；日志 `logs/kolorbot-web.log`，prev 轮转，`launch.cmd` 隐藏启动 cmd，PID 文件是 launcher PID；Wait GET /api/config 打印 version/model；**成功启动后写 `logs/kolorbot-web.state.json`（host/port/url/pid(监听进程)/launcherPid/startedAt）**，未显式 -Port 的 status/stop/restart 的 `Get-ActivePort` 会优先读 state 中该 host 的 port 且确认监听存在，否则才探测 3399/3420；停成功清 state；`pid` 字段是实际监听 PID（若无则 launcher）。stop 还会 taskkill 匹配源码/dist 入口的 node 残留；`-Foreground` 不写日志不轮转、Ctrl+C 退出。**随机端口 status/stop 不认的问题本轮已修；未在真实桌面跑完整启停 e2e，只做了脚本语法/代码检查**。
- 本轮 review 开始时工作树已有一个未跟踪文件 `packages/kolorbot-web/hello.txt`（内容 hi，非本轮创建，保持未动，不纳入提交）；不要误提交 `hello.txt`。本轮修复/文档改动将统一提交并推送 `main`。
- **Windows release on disk**（`D:\code\kolorbot_windows_release`）：`KolorBotMain.exe` 最后写入 2026-12-19 19:17，大小 **136,522,752 bytes**，SHA256 **`BD539D52439DE8E715A290DA5A85CF89A3389BE062A375F9F8D5DD8089AB5584`**；`runtime/` 已解压（解压时间 19:18），抽样 `runtime/public/index.html`、`app.js`、`styles.css`、`icons/schedule.svg` 与源码 hash 相同且包含新导航/定时页。构建脚本 `D:\code\kolorbot_release_build\build.mjs`（external），staging 中的 public/inner 也是当前内容。**这是修复前的 exe；本次没有重新打包 release，也没有用 release 跑端到端 UI 验证**；其 `README.txt` 已更新为当前长对话/新定时模式（不在 git 内），但 exe/runtime 仍是修复前代码。要发布修复需重新同步 staging 的 public/inner、build 并复验。
- Electron 桌面端 `D:\code\kolorbot_windows_desktop` 已不存在（旧文档记录 2026-11-22 按要求删除），暂停使用。

### 4.3 测试口径（实测 2026-12-19）

```text
pnpm build ✅
pnpm test  ✅ 189/189
  kolorbot-agent-loop     63（12 文件）
  kolorbot-conversation   11（旧文写9）
  kolorbot-memory         11
  kolorbot-skills          9
  kolorbot-web            95（19 文件；旧文写55）
```

- 测试全部离线，本地 mock HTTP provider/假模型；Node 24.13；无 API key 需求。`pnpm test` 内部先 tsc 编译再 node --test。
- Web 主要覆盖：HTTP/静态/单对话、config 4 项（路径分离/覆盖）、长上下文 11 项（10/70/20/边界锚/clear/编号/category、**技能前缀、现行 1 MiB 截断**）、search/read-round、notice/next_do/task_done、通知、providers 16 项、技能 Do、外部回调、CLI/port、旧模块单测、新 schedule tools/e2e/trigger scheduler/code runner；conversation.e2e 22 项新增 **`/self-md-update` 写真实 AI.md** 与 **技能注入/摘要 `tools=[]`** 测试，`/api/memory` 测试改用真实分离布局和 agentRoot 头像。
- **测试通过不代表旧模块在主 server 启用**：heartbeat 3、task-scheduler 4、topic-projects 2、topic-classifier 1、diary-tools 3 是独立 helper 单测；旧 e2e mock 里也有 `route a single conversation into topics` 响应分支，但正常 `handleChat` 不再调用分类器。
- 覆盖缺口：没有浏览器/Playwright 自动化；导航/历史页/补全/排队/UI 冷却显示未自动测；没有启动 wake/9点定时/忙丢通知/no-history guard 的真实定时器 e2e（e2e mock 都 `startupNotice:false`，wake/good_morning 靠手动 POST）；没有断言旧 API 404；`long-context.test.ts` 原 “on a new day…” 已重命名为“按日期不切换上下文、只取最后十轮”（`_now` 仍未用、算法确实不看日期）；没有 clear 忙 409、边界中 clear、锚回退/截断边界等测试；`/api/schedules` HTTP 404/409/include_completed 测得不全；`restart.ps1` 的 state 逻辑仅做语法检查，无自动化集成测试。agent-loop 63 = 原61 + `allowedFiles` 白名单测试 + Anthropic 图片块转换测试。

---

## 5. 关键约束 / 容易踩的坑

1. **当前不是话题架构**。主聊天不调用 `classifyTopic`，不使用 `ConversationRecord.context`；上下文由 `buildLongContext` 每次重建。旧话题相关 API 404，旧调度器未启动，`topic_tasks` 与新 `scheduled_tasks` 无关。
2. **默认 DB 名是 `conversation-long.db`**；`KOLOR_CONVERSATION_DB` 覆盖。旧 `conversation.db`/`sessions.db` 只是旧数据，当前不读（除非你自行指定）。`/api/tasks` 是**轮次摘要**，不是调度任务。
3. **上下文数字**：最近 10 个完整轮次；普通模式 >70 摘要→最新20（严格）；有 epoch 后不做 70→20。`compressedAt` 仅标记不删全文，不决定上下文；`/clear` 归档全文、留最新 20 条摘要并延续轮号（清 visibleFromRound、清 segments/messages），`reset` 清摘要、归档和编号。
4. **`<system-memory>` 是 user role**；notice 也是 role:user 的 JSON 字符串，不是 system role。主 prompt/摘要提示要求把 notice 视为系统事件，不得归因用户。不要写「notice 是 system role」。`user/time` 仅标签，`task` 是 time 但不切 epoch；`next_do/task_done` 是 user 但不切。
5. **wake 启动一次 / good_morning 本地09:00 / 手动 notice**：wake 只在已有消息或摘要时发；lastWakeAt 提前推进不回滚；good_morning 不受 startupNotice:false 控且查昨日不改 lastWakeAt；recallPool 只有 search-do/read-round，无 frame/通知/调度工具；当前没有周期性 wake/心跳。
6. **摘要每轮都会额外调一次模型**：失败不重试；取消/空 delta 无摘要；摘要 `dayKey` 是生成时本地日期，`createdAt` 是写入时间；search 的 day/since/until 针对摘要是这两者，非轮开始时间。`summaryPool` 现在显式 `kolorFrame:false`，无任何工具（e2e 断言请求 `tools=[]`）。摘要上下文不是模型流式最终答复的重复：最终答复已入库，下一轮重建。
7. **技能只有 user+builtin，两者都自动加载；同名 user 优先**；内置 browseruse 会自动出现 `browseruse_do`，不需要手动复制。旧 `.agents/skills`/`<home>/skills`/`kolor.json` MCP 不被 Web 加载。MCP 仅 agent-loop 库能力，Web 不接线。**主上下文每轮在首个 user 消息最前面注入 `<system-skills>`（然后才是 `<system-memory>`），不落库；recall/摘要 Agent 不注入。** 常规 `SKILL.md` 变更下一轮生效，`do.mjs` 改动要重启。
8. **do 技能 env 不拿 providers.json 当前 key**，只拿环境回退的 config.apiKey（覆写 DEEPSEEK/KOLOR 两键）；要技能用模型厂商 key 请另放进程 env 或以后改。Anthropic 与 OpenAI 兼容链路都能传 `read_image` 的图片：Anthropic 转 base64/URL image block，BMP 等不支持类型会触发降级重试；模型名启发式仍沿用，`image_url` 也已不再被丢弃。
9. **新定时触发忙则丢**：once 忙也 completed+skip；chain 忙 missed；frequency 忙推进下一格；code 仍计数 true streak；投递类 error 全局30秒重试但 code 非true 的 error 是评估结果不算投递失败。frequency 按原网格不漂移不补发。code 有普通 Node 权限非沙箱；10连true→10分钟冷却+维修notice，冷却不改 status。UI 定时页只读控制，无创建/编辑/完成按钮。
10. **`/self-md-*` 的默认路径错位已修**：提示带真实 `memory.selfPath` 绝对路径，Frame `allowedFiles` 精确放行读写；**AI.md 现行上下文也经 `clipSelf` 做 1 MiB 截断**；**头像相对路径按 agentRoot**。测试用真实分离布局覆盖这些路径。
11. **`KOLOR_FRAME_ROOT` 已只覆盖 frameRoot**，不再移动 agentRoot/DB/技能/人设；`KOLOR_KOLORBOT_SKILLS_DIR` 与 `skillsDir/kolorbotSkillsDir` 字段已删除。`package.json` description、各包 README 已同步；`docs/` 截图仍是旧 UI；静态文件必须加 `STATIC_FILES` + MIME 白名单；`public/icons/computer.svg` 不在白名单。
12. **没有鉴权**；`bash`、do 技能、code 条件都是本地可信代码无沙箱；`POST /api/message` callback 无 SSRF 防护；`0.0.0.0`/`restart.cmd` 默认 Tailscale 地址会暴露无鉴权 UI；`providers.json` 明文 key。
13. **运行中行为**：main 同时一个 turn，重复 `/api/chat` 409；`/clear` 同样 409 且 UI 不排队；`reset/delete` 取消 run 会丢弃不写回；SSE 断开不停 run；回放4MiB字符截断；finished 5min；wait:true 后台任务最多8，重启丢失；后台完成 task_done 优先 next_do。
14. **测试数不要写回旧值**：189 = 63+11+11+9+95。所有旧单测仍绿不是启用证据；无 UI 自动化测试。新增回归主要在 `packages/kolorbot-agent-loop/test/{frame,anthropic}.test.ts`、`packages/kolorbot-web/test/{config,long-context,conversation.e2e}.test.ts`。
15. **文件编辑卫生**：不要删除原有未跟踪 `packages/kolorbot-web/hello.txt`；不要把旧话题/旧命令补全/旧页面的内容从 git 历史粘回来。

---

## 6. 本轮 review 修复记录与仍存限制

### 6.1 本轮已修复（代码 + 回归测试）

- **`/self-md-*` 写不到真正 AI.md → 已修**：`FrameContext` / `KolorFrameOptions` 新增 `allowedFiles?: string[]`；`resolveFrameFilePath` 仅对 `read_file` / `write_file` 精确放行白名单绝对路径，其他路径仍走 `resolveFramePath` 越界检查（`list_files`、`bash` cwd、`read_image` 不走白名单）。Web 主池传 `allowedFiles:[memory.selfPath]`。`buildSelfUpdateMessage(aiMdPath?)` / `buildSelfTellMessage(info, aiMdPath?)` 增加可选路径参数（默认旧 `agent/AI.md` 供库兼容），server 传真实 `memory.selfPath` 绝对路径并在提示中要求 `write_file` 写该文件。e2e 用模拟模型工具调用验证 `write_file` 写到 `<agentRoot>/AI.md` 且 `/api/agent` 读到新名字；frame 单测验证白名单只允许该精确文件、其他路径仍拒绝。
- **主上下文没有技能列表注入 → 已修**：`buildLongContext(store, persona, now?, skillBlock?)` / `buildMemoryContext` 接受技能块；server 普通聊天（有/无 epoch 均为普通分支）每轮从 `skillsRegistry.list()` 生成 `formatSkillsBlock` 并放在首个 user 上下文消息最前面、`<system-memory>` 之前，存在/无技能时保持原有格式；`buildPersonaContext`（wake/good_morning）和 `summaryPool` 不带。主 `KOLOR_SYSTEM_PROMPT` 新增一行说明 `<system-skills>` 与 `skills(id)`。e2e 用临时用户技能断言主请求首个 user 消息含 `<system-skills>` 和描述、注入不写入 DB；long-context 单测覆盖同消息组合。
- **摘要池不是真无工具 → 已修**：`summaryPool` 构造显式 `kolorFrame:false`；e2e 捕获摘要请求断言 `tools=[]`。
- **AI.md 现行上下文没有 1 MiB 截断 → 已修**：`kolorbot-memory` 导出原生 `clipSelf`；`long-context.ts` 的 `buildMemoryContext` 用它处理 persona（旧 formatter 本来就用）；normal 与 persona-only（recall）都生效。long-context 新测试用 >1 MiB persona 断言截断标记与体积。
- **头像相对根目录错位 → 已修**：`/api/agent`、`/api/agent/avatar` 的相对路径改按 `config.agentRoot` 解析（绝对路径/`file://`/http(s) 规则不变）；e2e 的真实分离布局把 `avatar.png` 放 agentRoot 并断言可读。
- **`KOLOR_FRAME_ROOT` 连带移动 agentRoot → 已修**：`resolveWebConfig` 现在 `agentRoot = overrides.agentRoot ?? <home>/agent`，`frameRoot = overrides.workspaceRoot ?? overrides.frameRoot ?? env.KOLOR_FRAME_ROOT ?? <agentRoot>/workspace`；环境变量/程序化别名都只覆盖工作区，DB/providers/AI.md/skills 留在 agentRoot。新增 `config.test.ts` 4 项覆盖默认/环境覆盖/程序化覆盖/遗留字段与端口。
- **Anthropic 丢图片 → 已修**：`AnthropicClient` 的 user content 转换改为 `anthropicUserBlocks`：text → text block；`data:image/(png|jpeg|gif|webp);base64,...` → `{type:'image', source:{type:'base64', media_type, data}}`；http(s) → `{type:'image', source:{type:'url', url}}`；不支持的 data 类型抛含 image 的 `KolorApiError`，可走 agent 的拒图降级重试（首次输出前 image 错误）。新增 anthropic 测试断言请求体 blocks/source；OpenAI 路径原有 3 个视觉测试仍绿。
- **运行/配置细节 → 已修**：`KOLOR_WEB_PORT` 0 现在有效（OS 随机），非法值打印 warning 并正常走 3399→3420→random 回退（`main.ts` 用导出的 `parsePort`；`config.ts` 允许 0–65535）。`scripts/restart.ps1` 成功启动后写 `logs/kolorbot-web.state.json`（含实际监听 PID），`Get-ActivePort` 默认读取该 host 的 state 并验证监听，找不到才探测 3399/3420；成功停止清 state。`package.json` 各包 description 已改准确；`agent-loop/src/version.ts` 0.1.0→0.4.0；过期默认值 JSDoc 与 `bash timeout_ms` 描述（60000→600000）已修；`skills.ts` 的 builtin/kolorbot label 统一 `Agent Skill`；删除无消费者的 `skillsDir`/`kolorbotSkillsDir` 配置字段与 `KOLOR_KOLORBOT_SKILLS_DIR` 读取；`long-context.test.ts` “on a new day” 重命名为不按日期切换；测试夹具 `tempApp` 改为真实分离布局，并新增技能/人设写入回归；外部 release README.txt 文案已同步。

### 6.2 仍存限制 / 未做

- **旧死代码未大规模删除**：`server.ts` 里 guard 后的旧 handler、旧 pools/diary/heartbeat 函数，`app.js` 的旧 routeTopics/project/旧日程表单函数，以及旧模块文件与单测仍在仓库中；它们不在当前主流程。保留是为了历史数据/迁移/兼容测试。后续若要彻底清理，需同时审慎处理旧表、旧导出与相关测试；不要在修复功能时顺手删除，容易破坏兼容。
- **`docs/` 的截图仍是旧界面**（2026-11 初），本轮没有重新截图；根 README 已明确标注且不再内嵌为当前依据。
- **Windows release exe 没有重打包**：磁盘 exe 仍是修复前版本；只有外部 release README.txt 已更新文案。要发布本轮修复，需先按构建流程更新 `staging/public` 和 `staging/inner`，关旧进程、重新 build 并做 release GUI 验证。
- 原有产品限制不变：单用户无鉴权；`bash`/do/code 非安全沙箱；摘要失败不重试；单对话无 session 列表；历史页只看摘要；epoch 存在时摘要无70上限；`restart.ps1` state 逻辑无自动化 PowerShell 集成测试（只做语法检查）；UI 无自动化浏览器测试。

---

## 7. 最近提交 / 版本脉络

```text
a8e9e95 2026-12-19 feat: add scheduled triggers and simplify sidebar navigation
12842c7 2026-12-13 docs(experiment): treat notices as system messages in summaries
7ecdca7 2026-12-13 docs(experiment): clarify that notices are system-originated
a2e500e 2026-12-13 fix(experiment): inject boundary and evicted round summaries
8d63aaa 2026-12-13 feat(experiment): start a new visible epoch at wake notices
3f80c0d 2026-12-13 feat(experiment): restrict wake recall and label summary categories
1905e25 2026-12-12 feat(experiment): categorize user messages
6d1acaf 2026-12-12 feat(experiment): send wake and good-morning notices
3a1630b 2026-12-12 feat(experiment): add structured system notices
a062f6f 2026-12-10 feat(experiment): trim summaries at 70 and archive cleared rounds
e608c74 2026-12-10 feat(experiment): size-trim summaries and add read-round tool
fd0b453 2026-12-10 fix(experiment): continue summary numbering after clear
eda72ba 2026-12-09 feat(experiment): add /clear with summary-only context
f4751ba 2026-12-09 fix(experiment): include builtin skills in agent skills
53daa7e 2026-12-08 feat(experiment): switch to a long conversation with round summaries
```

更早的 `dc72b34`（通知）、`5282288`（旧项目发现/心跳）、`4333fb9`（旧 scheduled tasks）等是旧架构阶段；在 `main` 历史里但已被后续长对话模式停用/取代对应 UI/入口。`experiment/long-conversation` 分支仍停在 `a062f6f`，不是当前 HEAD；不要在该分支状态上做交接。

---

## 8. 新对话怎么开始

可直接把下面这段贴给新对话/新 agent：

```text
项目在 D:\code\kolorbot，先读 README.md 和 HANDOFF.md。以当前 main（基于 a8e9e95 的本轮修复提交，见 git log）为准：
- 现在是单条长对话 + 每轮中文摘要 + 最近10轮全文；默认 DB 是 ~/.kolorbot/agent/conversation-long.db。
- 话题分类/话题记忆整理/心跳/旧项目调度是遗留死路径（相关旧 API 404、旧 scheduler 未 start）；请勿按旧话题架构改代码或写文档。
- 新定时是 TriggerScheduler + scheduled_tasks + 主池工具 schedule_create/list/get/update/complete/delete（once/chain/frequency/code），只向主对话发 task 系统通知，忙则跳过。
- 主上下文每轮在首个 user 消息最前面注入 <system-skills>，随后 <system-memory>；技能根是 <home>/agent/skills + 内置 inner/skills（browseruse 会自动加载）；MCP 只是 agent-loop 库能力，Web 不接线；summaryPool kolorFrame:false 无工具。
- 默认模型为空，仅 LLM；OpenAI 兼容 + Anthropic Messages 可用；代码接入不执行；Anthropic 现在把 read_image 的 image_url 转成 base64/url image block。
- /self-md-* 已能写真实 <agentRoot>/AI.md（Frame allowedFiles 精确白名单）；AI.md 现行上下文有 1MiB 截断；头像相对 agentRoot；KOLOR_FRAME_ROOT 只覆盖工作区。
- 基线：pnpm build 通过，pnpm test 189/189（63/11/11/9/95）。UI 无自动化浏览器测试。
- 仍存：旧模块/旧 UI 函数未删除、docs 旧截图、release exe 未重打包；以 HANDOFF 第6节为准。
```
