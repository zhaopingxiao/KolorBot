# KolorHarness 开发参考（CODER）

面向维护者和插件作者。本文记录当前代码的实际行为：架构入口、工作区与会话、Agent 主循环、手动压缩、定时、技能、plupin 插件、通知插件、模型提供商，以及**全部 HTTP / Agent 工具 / 扩展 API**。项目导读从根目录 [README](../README.md) 开始。

当前版本 **0.4.0**，Node.js **>= 22.5**（使用 `node:sqlite` 与 ESM），pnpm 10。默认只监听 `127.0.0.1:3399`，无认证。产品前名为 **KolorCode**（更早名 **KolorCore**）；当前包名、CLI、UI、默认数据目录与代码标识均为 `KolorHarness`/`kolorharness`。

## 1. 代码地图与启动

| 路径 | 职责 |
| --- | --- |
| `packages/kolorbot-web/src/bin.ts` → `main.ts` → `core-server.ts` | Web 入口、CLI、`createKolorHarnessServer()`、HTTP/SSE、运行时装配 |
| `packages/kolorbot-web/src/core-config.ts` / `home.ts` | 进程配置、默认根目录、旧 home 迁移 |
| `packages/kolorbot-web/src/workspace-store.ts` | `WorkspaceRegistry`、`WorkspaceChatStore`、`workspaceDbPath`、迁移 |
| `packages/kolorbot-web/src/agent-pool.ts` / `runs.ts` | 每会话 Agent 池、RunBroker（运行锁、事件缓冲、取消） |
| `envir/plupins/schedule/` | 内置定时插件：`plupin.mjs`、`schedule-store.mjs`、`schedule-tools.mjs`、`trigger-scheduler.mjs`、`code-task-runner.mjs`、`client.js`、`style.css`、图标与插件测试 |
| `packages/kolorbot-web/src/providers.ts` / `model-catalog.ts` | 提供商存储、协议/厂商预设、模型发现 |
| `packages/kolorbot-web/src/plupins.ts` | 独立 plupin 加载器与扩展 API |
| `packages/kolorbot-web/src/index.ts` | Web 包公开导出 |
| `packages/kolorbot-web/public/` | 无框架 Web UI：`index.html`、`app.js`、`styles.css`、静态图标 |
| `packages/kolorbot-agent-loop/` | 可独立使用的 Agent 库：模型客户端、工具、KolorFrame、MCP |
| `packages/kolorbot-skills/` | `SKILL.md` 解析与技能发现注册表 |
| `envir/` | 内置环境根：`plupins/` 放随程序提供的插件（`browseruse/`、`notifications/`、`schedule/`）；`skills/` 是预留内置技能根，当前没有内置技能 |
| `docs/` | 图片与本文档 |

启动顺序：

1. `runCli()` 解析 `run web [--host] [--port]`（也接受裸 `--host/--port`），用 `resolveCoreConfig` 取得配置；未显式指定端口时依次尝试 `3399`、`3420`，都不可用才让 OS 分配随机端口。
2. `createKolorHarnessServer(options)` 解析配置并创建 `home`、`stateDir`、用户技能目录、用户插件目录。
3. 创建 `WorkspaceRegistry`、`ProviderStore`、`SkillsRegistry`；随后创建 `runtimes` 空表和 `plupinHost`，再 `await Plupins.load({ roots: [user, builtin], host })`。
4. 创建全局无工具 `summaryPool`（只用于手动 `/compact`），创建 HTTP server。
5. 内置定时插件在 `activate(api)` 中通过 `api.host.workspaces()` 枚举已登记工作区，为每个工作区打开自己的 schedule SQLite 并启动 `TriggerScheduler`；之后通过 `api.host.onEvent` 响应工作区新增/删除/改名和会话删除。
6. 每个工作区首次使用时懒加载 `runtimeFor(id)`：`WorkspaceChatStore` 与 `chats` 空表（不再包含调度器）。
7. `server.listen(config.host, config.port)`。关闭时依次关闭所有工作区运行时（取消 run、停止后台 bash、关闭 AgentPool、store）、`await plupins.dispose()`（定时插件关闭全部 schedule store/scheduler）、`await summaryPool.close()`，再关闭 HTTP server。

`KolorHarnessServer` 返回 `server`、`url`、`port`、`config`、`registry`、`providers`、`skills`、`plupins`、`close()`。

## 2. 配置与环境变量

`resolveCoreConfig(overrides, env)` → `CoreConfig`：

| 字段 | 默认 / 环境变量 | 说明 |
| --- | --- | --- |
| `host` | `KOLOR_WEB_HOST` / `127.0.0.1` | 监听地址；`0.0.0.0` 会暴露到局域网（无认证） |
| `port` | `KOLOR_WEB_PORT` / `3399` | `0` 表示随机空闲端口 |
| `home` | `KOLORHARNESS_HOME`，向上兼容旧 `KOLORCODE_HOME` / `KOLORCORE_HOME` / `KOLOR_HOME`，默认 `~/.kolorharness` | 全局数据根 |
| `stateDir` | `<home>/agent` | 全局设置目录 |
| `workspaceRegistryPath` | `<home>/workspaces.json` | 工作区登记表 |
| `userSkillsDir` | `KOLOR_USER_SKILLS_DIR` / `<home>/agent/skills` | 用户技能根 |
| `builtinSkillsDir` | `KOLOR_BUILTIN_SKILLS_DIR` / 仓库 `envir/skills`（当前不存在，无内置技能） | 预留内置技能根 |
| `userPlupinsDir` | `KOLOR_PLUPINS_DIR` / `<home>/plupins` | 用户插件根 |
| `builtinPlupinsDir` | `KOLOR_BUILTIN_PLUPINS_DIR` / 仓库 `envir/plupins` | 内置插件根 |
| `apiUrl` / `apiModelName` | `KOLOR_API_URL` / `KOLOR_API_MODEL` | 无可用 provider 时的环境模型回退 |
| `apiKey` | `KOLOR_API_KEY`，否则 `DEEPSEEK_API_KEY` | 回退 API Key |

- `findBuiltinDirectory(name)` 按编译前后位置定位存在的 `envir/` 根目录（`../../../envir/`、`../../../../envir/`、`../../envir/`），再拼上 `name`；所以 `envir/skills` 不存在时仍会指向仓库正确的 `envir/skills` 预留路径。
- `home.ts::resolveKolorHome(env, homeDirectory?)`：新默认 `~/.kolorharness` 不存在时，按顺序找旧 `~/.kolorcode`（上一名称）、`~/.kolorcore`（更早名 KolorCore）、更早的 `~/.kolorbot`，尝试把整个旧目录 rename 到新目录；失败则 `cpSync` 递归复制；都失败返回旧路径。显式设置 `KOLORHARNESS_HOME`/`KOLORCODE_HOME`/`KOLORCORE_HOME`/`KOLOR_HOME` 时直接使用该路径不迁移。第二个参数仅用于测试隔离。
- `skills` 加载时使用的环境是 `{...process.env, DEEPSEEK_API_KEY, KOLOR_API_KEY}`（后两者来自 `config.apiKey`），插件 `api.env` 也拿到它。
- CLI：`kolorharness-web [--host h] [--port p]` 或 `kolorharness run web ...`；`--help/-h`。未知参数/非法端口报错。
- root scripts：`pnpm web`（tsx 跑源码）、`pnpm web:dist`（先 build 再跑 dist）、`pnpm build|typecheck|test`；`restart.cmd` 转调 `scripts/restart.ps1`。

## 3. 工作区与会话

### 3.1 工作区

`WorkspaceRegistry` 读写 `<home>/workspaces.json`：

```ts
interface WorkspaceInfo {
  id: string;            // ws_<12 hex>
  name: string;
  path: string;          // realpath，去重依据
  createdAt: string;
  lastOpenedAt: string;
}
```

- `add(inputPath, inputName?)`：去掉首尾引号、`resolve` + `realpathSync`、必须为目录；Windows 比较路径时忽略大小写。命中已有路径则 `touch` 并返回现有工作区；新路径会先创建/打开 `WorkspaceChatStore` 验证可写，再写入登记（默认名字为目录 basename）。
- `list()` 按 `lastOpenedAt` 倒序；`touch`、`rename`（trim 非空、≤80 字符）、`remove`（只删元数据）。
- 删除工作区由 `core-server` 先 `closeWorkspaceRuntime(id)` 再 `registry.remove(id)`：取消运行、停止后台任务、关闭聊天存储，**不删目录**；随后向插件发 `workspace-removed` 事件，定时插件关闭该工作区的 scheduler/store。
- 工作区根是每个会话 KolorFrame 的 `root`（文件、bash 边界）；`skillsRoot=config.userSkillsDir`、`extraSkillRoots=[config.builtinSkillsDir]` 也传入。

### 3.2 会话与 SQLite

`workspaceDbPath(workspace)` = `<workspace>/.kolorharness/chats.db`。`WorkspaceChatStore` 使用 `node:sqlite` `DatabaseSync`，WAL 模式。新库创建：

```sql
chats(id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      compacted_summary TEXT, compacted_through_rowid INTEGER, compacted_at TEXT);
chat_messages(id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, role TEXT NOT NULL,
              data_json TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX idx_chat_messages_chat ON chat_messages(chat_id, created_at);
```

- 构造器会幂等给旧 `chats` 补三个压缩列。核心不再在新库创建 `scheduled_tasks` 表；内置定时插件使用独立数据库 `<workspace>/.kolorharness/plupins/schedule/schedules.db`（见 §6）。
- `ChatInfo`：`{id,name,createdAt,updatedAt,messageCount,preview,compactedSummary?,compactedAt?,compactedMessageCount}`。`compactedMessageCount` 是边界之前的消息数（不是当前可见数）。
- `createChat(name='新会话')` 生成 `chat_<12hex>`；默认名 `新会话` 的空会话收到第一条用户消息时，`appendMessages` 用该消息前 32 字符（`Array.from` 计数，超出加 `…`）自动改标题。
- `listMessages(chatId)` 默认返回全部原始消息；`{sinceCompaction:true}` 仅返回 `rowid > compacted_through_rowid` 的边界后消息（未压缩时全部）。`latestMessageRowId` 用于 `/compact` 边界。
- `deleteChat` 事务删除该 chat 的 `chat_messages` 与 `chats` 行。`core-server` 删除 chat 时关闭该 chat runtime、删除消息/chat，并发出 `chat-deleted` 事件；定时插件收到后删掉该 chat 的任务并刷新调度器。**注意：内置通知插件的 JSON 数据不随会话删除而自动清理。**
- 工作区数据迁移：`migrateLegacyWorkspaceData(workspace)`（已从包入口导出）在新 `.kolorharness/chats.db` 不存在时按顺序检查旧 `.kolorcode`、更早的 `.kolorcore`、`.kolorbot`。若新目录不存在则尝试把整个旧目录 rename；否则把 `chats.db` + `-wal` + `-shm` 和缺失的 `plupins/` 插件数据复制进新目录；已有文件绝不覆盖。`WorkspaceRegistry.add` / `WorkspaceChatStore` 和 `host.workspaces()` 在定时插件启动扫描前都会触发它，保证旧数据先归位再打开新路径。
- `WorkspaceChatStore` 的公开方法：`listChats/chat/requireChat/createChat/renameChat/deleteChat/listMessages/latestMessageRowId/compactChat/appendMessages/close`。

### 3.3 运行时结构

```ts
WorkspaceRuntime { info, store, chats: Map<chatId, ChatRuntime> }
ChatRuntime { id, pool: AgentPool, runs: RunBroker, background: BackgroundBashManager,
              backgroundQueue: string[], compacting: boolean }
```

- runtime 按工作区 id 缓存在 `core-server` 的 `runtimes` Map；工作区的所有 chat 懒创建自己的 `ChatRuntime`。
- 每个 chat 一个 `AgentPool`：同一 session 只保留一个 `KolorAgent`；模型目标签名（协议/厂商/URL/model/key 的 SHA1）变化或手动 invalidate 时销毁重建，创建前用 `importContext(...,{mode:'replace'})` 同步上下文。
- `RunBroker`：每 session 最多一个 running turn；把事件缓存用于重放（上限 4 MiB，超出 `truncated`），finished view 保留 5 分钟；取消用 `AbortController` + `RunAbortReason`。
- 同一 chat 同时只允许一轮或一次 `/compact`；不同 chat、不同工作区可并行。关闭连接不会中止 run（除非显式 cancel/delete/shutdown）。

## 4. Agent 主循环（`kolorharness-agent-loop`）

- 入口类 `KolorAgent`：`create(config, options)`，`stream(input, options?)` / `run(input, options?)`，`importContext(value,{mode})` / `exportContext()`，`registerTool/unregisterTool`，`cancel(reason)`，`dispose()`，`restartMcpServer(name)`，`on(type|'*', listener)`。
- 默认配置：`maxSteps=80`、`maxParallelToolCalls=10`、`requestTimeoutMs=300000`、`toolTimeoutMs=120000`、`maxToolResultChars=100000`、`agentId='kolor-agent'`、`mcpConnectTimeoutMs=20000`。
- 模型：`OpenAiCompatibleClient`（`/chat/completions`，流式 SSE，含非流式 JSON 兜底）与 `AnthropicClient`（Messages 流式 SSE）。`toChatCompletionsUrl` 统一接受基础 URL、`/v1` 或完整 `/chat/completions`。
- 工具：`defineTool` / `ToolDefinition`（`name,description,inputSchema,concurrency?,timeoutMs?,execute(input,context)`）；本地工具与 MCP 共用。调度器有有界并行池和 `exclusive` 独占屏障，结果按模型调用顺序提交；未知工具、非法参数、异常、超时都转成 `isError` 结果。`ToolExecutionContext` 含 `callId,name,turn,step,signal,agent:{id,sessionId}`。在当前 Web 的 chat 里 `agent.id = chatId`，`agent.sessionId = "<chatId>-session"`，插件解析 chat 用 `agent.id`。
- KolorFrame 默认启用 8 个本地工具：`read_file`、`write_file`、`list_files`、`bash`、`read_bash_output`、`stop_bash`、`skills`、`read_image`。`bash wait:true` 交给 `BackgroundBashManager`，`read_bash_output`/`stop_bash` 管理；完成后通过 `task_done` notice 回送所属 chat。`FrameContext` 的 `root` 是工作区路径，`allowedFiles` 可给精确白名单，`skillsRoot/extraSkillRoots/background` 支持技能与后台工具。
- 上下文只存在内存中的 KolorAgent；工作区/会话持久化、系统 prompt、技能注入与 `/compact` 由 `kolorharness-web` 负责。
- MCP 是库能力（stdio / Streamable HTTP / 旧 SSE，工具名 `mcp__<server>__<tool>`），当前 Web 核心没有接 MCP。
- KolorEvent：`turn/start`、`step/start`、`text/delta`、`reasoning/delta`、`assistant/message`、`tool/call`、`tool/result`、`tool/skipped`、`step/end`、`turn/end`、`agent/error`、`mcp/connected`、`mcp/error`。Web 额外发 `ready`、`web/error`、`run/cancelled`、`session/saved`、`run/state`。

Web 每轮的上下文与执行：

- `coreSystemPrompt(workspacePath)` = `DEFAULT_SYSTEM_PROMPT` + 当前工作区路径与隔离说明 + 通用 notice JSON 约定 + 技能/插件使用说明 + `/compact` 摘要说明。核心不再硬编码任何 `schedule_*` 工具或定时规则；这些由定时插件的工具 description 与 `about` 文本携带。
- `buildContextFor(ws, chatId)`：从 DB 取压缩边界后消息；user 消息去掉内部 `category`；如果装有技能，会在最前面放一条 ephemeral user 消息 `<system-skills>...</system-skills>`，若有摘要再拼 `<system-compacted-session>summary</system-compacted-session>`。这个 envelope 不落库。
- `startUserTurn(ws, chat, text)`：必须存在可用模型；compacting 或已有 run 时 409；`runs.begin({kind:'chat',prompt:text})` 后 `driveTurn`。`driveTurn` 获取 AgentPool 的 agent，发布 `ready(tools,model)`，消费 `agent.stream(text,{signal})` 并逐事件发布，结束后（非 delete/reset、持久化开启时）把 `exportContext()` 相对本轮起始 context 的新增消息 `appendMessages`，再发 `session/saved`，`runs.finish`。若最终没有 assistant 文本、未取消且未显式禁用，则自动发 `next_do` notice 追加一轮；后台 bash 有完成通知时优先发 `task_done`。
- `POST /api/chat` 在启动 run 后把 SSE 连接 attach 到该 run；连接断开不影响 run。`/api/stream` 重放从 `from` 开始的已缓存事件；心跳每 15 秒一行注释。
- 核心仍负责后台 bash 完成通知与自动 `next_do`：这些自动轮由 `startNoticeTurn()` 以 `{type:'notice',name,about}` 的 user 消息发送，notice 不是用户手写内容。插件通过 `api.host.deliverNotice(...)` 使用同一条投递路径。

## 5. 手动 `/compact`

- 前端唯一斜杠命令 `/compact`：不写用户消息、不开普通聊天 run，改调 `POST /api/compact?workspace&chat`；期间 `state.compacting=true`、禁用输入/发送/模型选择，完成后重载会话并显示摘要卡。
- 服务端要求可用模型；chat run 中或已 compacting 返回 409；没有边界后的新消息（或没有最新 rowid）返回 400。
- 在 `ChatRuntime.compacting` 锁下，用全局 `summaryPool`（无工具、`kolorFrame:false`、独立 system prompt）调用 `summarizeCompaction`：把已有摘要 + 新消息按每条最多 24,000 字符（中间截断）和每批最多 60,000 字符分批，每批用一个新 `compact-<uuid>` agent 顺序合并摘要；空摘要/失败返回 502，且不改 DB。
- 成功用 `WorkspaceChatStore.compactChat(chatId, summary, latestMessageRowId)` 只更新 `compacted_summary / compacted_through_rowid / compacted_at / updated_at`。原始 `chat_messages` 全保留。
- `GET /api/conversation` 返回的 `conversation.messages` 是边界后的可见消息；`compactedSummary/compactedAt/compactedMessageCount` 供摘要卡使用。后续模型上下文用摘要替代边界前原文。
- 自动摘要不存在；`/clear`、`POST /api/clear`、`clearChat` 已移除。SQLite rowid 边界不要 VACUUM（会重排 rowid）。

## 6. 定时触发（内置 `envir/plupins/schedule` 插件）

核心的 `schedule-store.ts` / `schedule-tools.ts` / `trigger-scheduler.ts` / `code-task-runner.ts` 已移出并改写成插件目录下的普通 ESM：

```text
envir/plupins/schedule/
├── plupin.mjs              # activate(api)：工具/路由/侧栏/页面/生命周期
├── schedule-store.mjs      # SQLite ScheduleStore + 旧表迁移
├── schedule-tools.mjs      # 6 个 schedule_* 工具（原生 ToolDefinition）
├── trigger-scheduler.mjs   # 触发定时器
├── code-task-runner.mjs    # Worker 中执行 code 条件
├── client.js / style.css / schedule.svg
└── test/                   # schedule-tools / trigger-scheduler / migration 单测
```

**存储**：每个工作区的 `<workspace>/.kolorharness/plupins/schedule/schedules.db`（SQLite，WAL），`scheduled_tasks` 字段与旧表相同：

`id`, `chatId?`, `type(once|chain|frequency|code)`, `name`, `instruction`, `status(active|waiting|paused|missed|completed)`, `nextAt?`, `everyMinutes?`, `code?`, `method?`, `triggerCount`, `skipCount`, `lastTriggeredAt?`, `lastSkippedAt?`, `lastSkipReason?`, `waitReason?`, `codeFailures`, `codeTrueStreak`, `codeCooldownUntil?`, `lastCheckedAt?`, `lastResult?`, `lastError?`, `repairPending`, `repairRequestedAt?`, `repairDeliveredAt?`, `createdAt`, `updatedAt`。同库的 `schedule_meta(key,value)` 保存 `legacy-imported` 标记。

- **旧数据迁移**：`ScheduleStore.importLegacyFrom(<workspace>/.kolorharness/chats.db)` 在插件首次打开新库时读取旧 `scheduled_tasks` 表并 `INSERT OR IGNORE` 到插件库，然后写 `schedule_meta.legacy-imported`；旧表保留但核心不再写/读。标记保证即使以后删光任务也不会再次导入。旧 `chat_id`/`code_true_streak` 等缺列由构造器与列集合交集处理。
- **激活**：`plupin.mjs::activate(api)` 注册 `api.sidebar({id:'schedule',label:'定时',icon:'schedule.svg',page:'schedule',order:10})`（没有 `after`，填入核心留空的 `.sidebar-nav`，排在先加载的定时后，通知再 `after:'schedule'` 插在它后面）、`api.page({id:'schedule',title:'定时',subtitle:'四种触发 / 按会话投递',script:'client.js'})`，并注册 6 个原生工具。
- **工具与上下文**：`createScheduleTools({}, {})` 只提供 6 个模板的 description/inputSchema/concurrency；实际 `api.tool.execute(input, context)` 时用 `api.host.workspaceForChat(context.agent.id)` 找 chat 所在工作区，`ensureWorkspace(workspace)` 得 `runtime`，再用 `createScheduleTools(runtime.store,{chatId:context.agent.id,onChanged:()=>runtime.scheduler.refresh()})` 执行对应工具。因此工具名仍为 `schedule_create`、`schedule_list`、`schedule_get`、`schedule_update`、`schedule_complete`、`schedule_delete`，且只能看/改当前 chat 的任务。
- **服务生命周期**：插件构造 `runtime={workspace,store,scheduler}`；`TriggerScheduler({store,workspace:workspace.path,deliver})`；`start()` 开始计时。启动时用 `api.host.workspaces()` 给所有已登记工作区创建 runtime；`api.host.onEvent` 接收：`workspace-added` → ensure，`workspace-removed` → close scheduler/store，`workspace-renamed` → 更新 runtime.workspace，`chat-deleted` → `store.deleteForChat(chatId)` + `scheduler.refresh()`。`api.onDispose` 取消订阅并 close 全部 scheduler/store。
- **投递**：`deliver(task,about)` 用 `api.host.deliverNotice({workspaceId:runtime.workspace.id, chatId:task.chatId, name:'task', about})`。核心 host 的实现（`deliverPlupinNotice`）检查 workspace/chat/active model（缺失 -> `error`），chat 正在运行或 compacting -> `busy`（不排队、不抢占），否则用 `startNoticeTurn(...)` 在所属 chat 以 `{type:'notice',name:'task',about}` 发起普通 run -> `sent`；自动 `next_do` 默认 true。收件 chat 必须已有 chatId 归属；旧任务没有归属则投递失败。
- **时间语义**：`schedule_create`/`schedule_update` 接受 ISO 带偏移或本地 `YYYY-MM-DD HH:mm[:ss]`；`after_minutes` 是相对当前时间的分钟数；frequency `everyMinutes` 1–525600。`schedule_create` 只允许 once/chain/frequency/code 所需字段，禁止 name/instruction 超限、过去时间、完成状态更新等校验在 `schedule-tools.mjs`。
- **到点行为**：**once** 发送后 `completed`，busy 也标完成并记跳过；**chain** 发送后 `waiting`/`nextAt=null`，等待会话用 `schedule_update` 定下一次或 `schedule_complete`，busy 则 `missed`；**frequency** 发送后按原定下一次槽位推进，晚发送不漂移（`nextFrequencyAt`），busy 仍推进并记 skip；invalid schedule 变 `missed`。投递异常触发错误退避（默认 30 秒），不丢任务。
- **code 任务**：每分钟整点边界检查（`CODE_CHECK_INTERVAL_MS=60000`），`runCodeTask` 在 worker 线程里执行 CommonJS `code` 的 `method(context)`，context = `{taskId,name,instruction,now,workspace}`，可用 Node 内置模块/require/fetch，超时默认 40 秒，临时合成模块为 `<workspace>/.kolorharness-code-<taskId>.cjs`；只有严格 `true` 触发一次 `task` notice。连续 10 次 true（`CODE_TRUE_STREAK_LIMIT`）会冷却 10 分钟（`CODE_COOLDOWN_MS`）并设 `repairPending`，调度器空闲时向所属 chat 发修复通知；任何非 true 归零 streak。`lastResult` 为 `true|false|error|timeout`，错误文本存 `lastError`。更新 code/method 重置 streak/cooldown。
- **调度器**：`TriggerScheduler` 公开 `start/close/refresh/nextAt`；`nextAt()` 是当前估算下次唤醒时间。定时任务**不运行后台 AI**，只发 notice 给 chat。`runtime.scheduler` 由插件内部管理，不再在核心 WorkspaceRuntime 里。
- **HTTP/页面**：插件 `api.route`：
  - `GET /api/plupin-app/schedule/schedules?workspace=<ws>[&chat=<chat>&include_completed=1]` → `{now,nextAt,tasks}`；`chat` 过滤归属，缺省全部。
  - `GET /api/plupin-app/schedule/schedules/:id?workspace=<ws>` → `{task}`，未知 404。
  - `DELETE /api/plupin-app/schedule/schedules/:id?workspace=<ws>` → `{deleted:true,task}`，随后 `scheduler.refresh()`。
  - `POST /api/plupin-app/schedule/schedules/:id/pause|resume?workspace=<ws>` → `{task}`。pause 把非 paused 改 paused；resume 要求 paused 且非 code/waiting 有 nextAt（否则 409）；completed 409。这些错误由 `api.httpError(status,message)` 抛出，经核心转为对应 HTTP JSON。
  - 核心旧 `/api/schedules*` 已删除。创建/修改任务只通过 Agent 工具完成，不提供手工 POST create/update。
- **界面**：`client.js::mount(ctx)` 创建 page-lead、`.notice-toolbar`、`#schedule-list`，动态注入 `/plupin-ui/schedule/style.css`；`ctx.api` 调插件路由，`ctx.getChats()` 用会话名显示归属；暂停/继续/删除按钮会调对应插件路由并刷新。页面 id 仍为 `schedule`，`notifications` 插件的 side bar `after:'schedule'` 依赖该 id。
## 7. 技能（Skills）

目录格式（用户 `~/.kolorharness/agent/skills/<id>/`；内置根 `envir/skills/<id>/` 当前没有条目）：

```text
<id>/
├── SKILL.md             # 必需；frontmatter 的 name/description + 正文
├── references/...       # 可选
├── scripts/...          # 可选
└── code/index.js        # 可选：浏览器 skill-code 扩展，不属于 plupin
```

- 详细解析在 `packages/kolorbot-skills/src/frontmatter.ts`：手写 YAML 子集，首行 `---`，支持顶层标量、引号简单转义、`|` / `>` 块、缩进续行；不解析嵌套。`name` 回退 id，`description` 回退正文首段，都空时为 `(no description)`。
- `SkillsRegistry({roots, env})`：合并多根，按 id 去重，**数组顺序即优先级**。Web 固定 `[{source:'user',path:userSkillsDir},{source:'builtin',path:builtinSkillsDir}]`（同 id 用户覆盖内置）。`list()/get(id)/read(id)/codeSkills()/signature()/listSource(source)`；`signature()` 是 `v2:<sha1>`（id/description/source），仅变化指纹。`read` 返回完整 `SKILL.md` 和最多两层/100 条文件列表；`SkillError` 处理未知/坏条目。
- `codeSkills()`：含 `<skill>/code/index.js` 的技能返回 `{...summary, codeDir, entry}`；Web `/api/skill-code` 列出并用动态 `import(url?updated)` 读模块的 `default`/`activate(window.KolorHarness)` 启动浏览器扩展。`code/` 目录不参与 plupin，`do.mjs` 被忽略。
- Web 每轮把技能摘要（不含正文）通过 `formatSkillsBlock()` 放入 `<system-skills>id - description...</system-skills>`，技能可由 `skills(id)` 读全文；没有自动摘要、历史记忆或人设注入。
- HTTP：`GET /api/skills`、`GET /api/skills/:id`、`GET /api/skill-code`、`GET /skill-code/:id/*`（见 §11）。
- 旧技能内 `do.mjs` 无兼容加载：已被移除的 `DoSkills` 与所有技能设置/资产路由不再接受请求；插件体系见 §8。

### 技能 code 插件的浏览器桥（`window.KolorHarness`）

`code/index.js` 的 `activate(api)` / default 拿到冻结对象：

- `version`（当前 `'1.0'`）
- `getConversation()` → 当前 workspace/chat 的完整 conversation；`getMessages()` → 可见 messages；
- `getModels()` → `/api/providers` 数据；`selectModel(providerId,model)` → 切换全局 active；
- `getState()` → `{page,workspace,chats,conversation,running}` 快照；
- `subscribe(listener)` → 取消函数；`on(type,listener)` → 只收该事件类型；
- `sendMessage(text,{providerId?,model?,signal?,onEvent?})` → 在 active chat 发一轮，逐事件回调并返回 `{text,events,error}`；
- `navigate(hash)`、`openPage({id?,title?,hash?,onClose?,render?})` → `{root,close(),setTitle(value)}`；`closePage()`；
- `addStyle(css)`、`addScript(code)` → 清理函数；`setGlobal(name,value)` → 清理函数。
- 兼容别名：全局仍同时暴露 `window.KolorCode`、`window.KolorCore` 与 `window.KolorBot`，都指向同一个 `window.KolorHarness` 对象；`loadSkillCode` 传给新插件的参数是 `window.KolorHarness`。

## 8. 插件（plupin）

### 8.1 加载、优先级与目录

- 根：用户 `config.userPlupinsDir`（默认 `~/.kolorharness/plupins`），内置 `config.builtinPlupinsDir`（默认 `envir/plupins`）；顺序 user→builtin，同 id 用户覆盖内置（且不会 import 被覆盖的内置模块）。
- 每个 `<root>/<id>/plupin.mjs` 是一个插件；不扫描 `.` 开头的目录，缺入口文件的目录跳过；加载异常记 logger 并继续其他插件。
- 模块用 `pathToFileURL(entry).href + '?v=' + Date.now()` 动态 import。模块可导出 `name`(缺省 id)、`description`、`activate(api)`（或 default 函数）、`commands: {name: handler}`。需要 `commands/settings/tools/sidebar/pages/routes` 至少一项才注册成功。
- 用户插件/内置插件是受信任 Node 代码，无沙箱；装/改后重启。`Plupins` 的公开对象随 server 返回，可编程调用/测试。

### 8.2 服务器 `PlupinApi`（全部方法）

```ts
interface PlupinApi {
  readonly plupinId: string;
  readonly plupinDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly host: PlupinHost;
  command(name, handler, options?): void;
  registerCommand(name, handler, options?): void; // alias
  tool(definition: ToolDefinition): void;
  registerTool(definition: ToolDefinition): void; // alias
  sidebar(entry: PlupinSidebarEntry): void;
  page(entry: PlupinPageEntry): void;
  route(method, path, handler): void;
  httpError(status: number, message: string): PlupinHttpError;
  settings(settings: PlupinSettings): void;
  onDispose(handler: () => void | Promise<void>): void;
}
```

```ts
type PlupinHostEvent =
  | { type: 'workspace-added'; workspace: PlupinWorkspace }
  | { type: 'workspace-renamed'; workspace: PlupinWorkspace }
  | { type: 'workspace-removed'; workspace: PlupinWorkspace }
  | { type: 'chat-deleted'; workspaceId: string; chatId: string };

interface PlupinHost {
  workspace(id: string): PlupinWorkspace | undefined;
  workspaceForChat(chatId: string): PlupinWorkspace | undefined;
  workspaces(): PlupinWorkspace[];
  onEvent(listener: (event: PlupinHostEvent) => void): () => void;
  deliverNotice(input: {
    workspaceId: string; chatId: string; name: string; about: string; autoNext?: boolean;
  }): Promise<'sent' | 'busy' | 'error'>;
}

class PlupinHttpError extends Error { readonly status: number }
```

- `command` / `registerCommand(name, handler, {description?})`：handler 是 `(args: Record<string,unknown>) => unknown|Promise<unknown>`。合法名称 `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`、同插件不可重复；`tools()` 会为有命令的插件自动生成一个 `ToolDefinition`，工具名 **`<id>_plupin`**，输入 `{command: enum, args?: object}`，执行 `handler(args)`；结果字符串/`{content,isError?}` 归一化，其他值 `JSON.stringify`。这是命令工具，不是「每个命令一个工具」。
- `tool(definition)` / `registerTool`：直接注册 `kolorharness-agent-loop` 的原生 `ToolDefinition`；名称去空格非空、不可重复、不可与 `<id>_plupin` 冲突，必须实现 `execute(input, context)`。execute 第二参的 `context.agent.id` 是 chatId（`context.agent.sessionId` 是 `<chatId>-session`）。
- `settings(settings)`: `load?(): PlupinSettingsView|Promise`，`actions?: Record<string,(...)=> view|void|Promise>`。视图：`{title?,description?,text?,images?:[{url,label?}],links?:[{label,url,primary?}],actions?:[{id,label,confirm?,danger?}]}`；未写 title 时显示插件 name。设置按钮/弹窗由前端基于 manifest 渲染，动作由 `POST /api/plupins/:id/settings/:action` 调用并把返回设置重新渲染。资源图片 URL 用 `/api/plupin-assets/<id>/<path>`（只能解析到该插件目录）。
- `sidebar(entry)`：`{id,label,icon?,page?,after?,order?}`。`id` 为 `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`、label 非空；`page` 缺省 = id；`icon` 可为插件内相对路径或绝对 URL；`after` 为已有页面 id（插在该按钮后面）；`order` 默认 100，清单按 order 升序；同插件 id 不可重复。通知插件：`{id:'notifications', label:'通知', icon:'notice.svg', page:'notifications', after:'schedule', order:20}`。
- `page(entry)`：`{id,title,subtitle?,script}`，id 同上并全局以 `PAGES` 识别，script 是插件目录内浏览器 ES module 相对路径。会生成 section `#page-<id>.page.plupin-page`，动态 import `scriptUrl`，调用模块 `mount(context)`（或 default 函数）。新插件页面在 reload 后出现。
- `route(method, path, handler)`：method 大写、path 必须 `/` 开头且无 query（可含 `:name` 段），同插件 method+path 不可重复。路由通过 `api.host` 或 `context` 取得 workspace；返回 JSON-serializable 值（undefined/void 返回 `{ok:true}`）。见 §8.4 的请求上下文。
- `httpError(status, message)`：返回一个 `PlupinHttpError`（`Error` 子类，`status` 400–599）；在 route handler 里 `throw api.httpError(409, '...')`，核心会转成同状态码的 JSON `{error}`，否则普通异常统一 500。
- `onDispose(handler)`：server shutdown 时按插件顺序 await，异常忽略。
- `api.host`：
  - `workspace(id)` → registry 中的 `{id,name,path}|undefined`；`workspaceForChat(chatId)` 扫描已创建 runtime 的 store，按 chat 存在返回工作区（工具内用 `context.agent.id`）；`workspaces()` → 当前登记的全部 `{id,name,path}`。
  - `onEvent(listener)` → 退订函数。事件：`{type:'workspace-added',workspace}`、`{type:'workspace-renamed',workspace}`、`{type:'workspace-removed',workspace}`、`{type:'chat-deleted',workspaceId,chatId}`。核心在对应 HTTP mutation 后同步发事件，监听器异常被吞并记 logger。适用于后台服务按工作区持有自己的 store/scheduler；server shutdown 不逐一发 removed，插件用 `onDispose` 清理。
  - `deliverNotice({workspaceId,chatId,name,about,autoNext?})` → `Promise<'sent'|'busy'|'error'>`。核心通用投递：无工作区/chat/可用模型为 `error`，chat 运行中或 compacting 为 `busy`；否则在指定 chat 以 `{type:'notice',name,about}` 起一轮普通 run（`startNoticeTurn`；`autoNext` 默认 true，kind 'task'）。
  - 用户在通知插件存盘时自行 `join(workspace.path,'.kolorharness','plupins',api.plupinId,...)`；定时插件用 `api.host.workspaces()`/`onEvent` 实现跨工作区后台调度，不要求核心写死定时概念。
- 约束/校验：sidebar/page id 合法字符；route method `A-Z`；tool name trimmed；模块返回值等由 `Plupins.load` 捕获错误只跳过该插件；`api.tool` 可给并发 `concurrency:'exclusive'`、`timeoutMs` 等 ToolDefinition 字段。
- 服务端 `Plupins` 方法：`static load(options)`、`list()`（每个 `{id,name,description,source,commandNames,toolNames,hasSettings}`）、`has(id)`、`commandNames(id)`、`hasSettings(id)`、`settingsView(id)`、`runSettingsAction(id,action)`、`dir(id)`、`tools()`、`ui()`、`matchRoute(id,method,path)`、`dispose()`。

### 8.3 浏览器页面 `mount(context)` 与插件 UI

`GET /api/plupin-ui` 返回：

```ts
{
  sidebar: [{ ...PlupinSidebarEntry, pluginId, page, iconUrl? }],
  pages:   [{ ...PlupinPageEntry,  pluginId, scriptUrl }]
}
```

`scriptUrl`/`iconUrl` 由 `plupinAssetUrl()` 生成 `/plupin-ui/<pluginId>/<path>`；`/plupin-ui/<id>/*` 从插件目录读取（路径穿越防护、`cache-control:no-store`，仅 `STATIC_TYPES` 扩展名：html/js/mjs/css/json/svg/png/jpg/jpeg/webp/gif）。

前端 `app.js::loadPlupinUi()` 在 `init()` 最先（wire 之后、模型/工作区加载之前）调用：

- 遍历 `pages` 注册 `PAGES[page.id] = {title, subtitle}`、写入 `plupinPages` Map；若不存在则在前 `#page-models` 前创建 `<section id="page-<id>" class="page plupin-page hidden"><div class="page-inner"><div class="plupin-page-root"></div></div></section>`。
- 遍历 `sidebar` 创建 `.nav-item` 按钮（`data-page=pageId`、`data-plupin-sidebar="<pluginId>:<id>"`），按 `after` 插入、按 `order` 顺序（`lastPlaced`），点击 `showPage(pageId)`；无效或找不到 page 的 sidebar 会跳过。
- `showPage` 识别动态 PAGES；`showPlupinPage(pageId)` → `ensurePlupinController(pageId)` 首次 `import(page.scriptUrl)`，`mount(context)`，把非空 controller 缓存在 `plupinPageControllers`；之后每次进入/切换工作区调用 `controller.refresh()`（可异步）。加载失败把错误文本放进 root 并 console.error。
- `pageFromHash()` 动态识别任意 `PAGES` 键；`#/schedule`、`#/notifications` 也是插件在 manifest 中注册的动态页。`refreshWorkspacePage()` 对当前动态页调用其 controller.refresh()（核心不再有 schedule 特判）。
- `mount(context)` 的 `context`：

```ts
{
  root: HTMLElement,              // section 内的 .plupin-page-root
  pluginId: string,
  pageId: string,
  api(path, options?): Promise<any>, // 和核心页面相同的 fetch/JSON helper
  el(tag, className?, text?): HTMLElement,
  renderMarkdown(text): string,   // 核心 Markdown 渲染
  toast(message, type?): void,
  getWorkspaceId(): string|null,
  getChats(): ChatInfo[],         // 当前工作区会话列表（显示归属等）
}
```

`mount` 可返回 `{refresh?: () => void|Promise<void>}`；返回对象会缓存。插件应自行加载样式（如 client.js 里 append `<link rel="stylesheet" data-plupin-style href="/plupin-ui/notifications/style.css">`）。插件跨工作区状态要每次 `refresh` 用 `getWorkspaceId()` 重新取。

### 8.4 `api.route` 的 HTTP 分发

`api.route(method,path,handler)` 挂载在 `'/api/plupin-app/' + pluginId + path`：

- 路径参数 `:id` 等解析为 decoded `params`；`path` 是相对 plugin 的路由路径。未匹配 404。
- query 是 `URLSearchParams`；`?workspace=<ws>` 若给出则请 host 解析，未知工作区 404，无则 `workspaceId=''`/`workspace=undefined`；非 GET/HEAD 请求体用 `readJsonBody` 解析（空 body → undefined，非法 JSON 400）。
- handler 的 `PlupinRouteContext`：

```ts
{
  method: string; path: string; params: Record<string,string>;
  query: URLSearchParams; body: unknown;
  workspaceId: string; workspace?: { id:string; name:string; path:string };
}
```

- handler 返回值 JSON 200；`throw api.httpError(status,message)` 映射成对应状态码 JSON，其他异常为 500；`response.headersSent` 后不再二次写。没有额外的鉴权——与本机 Web 相同信任边界。
- 内置通知路由：`GET|DELETE /api/plupin-app/notifications/notifications[?workspace=ws]`、`DELETE /api/plupin-app/notifications/notifications/:id?workspace=ws`。

### 8.5 插件开发步骤

1. 在 `~/.kolorharness/plupins/<id>/` 建目录和 `plupin.mjs`（或放到 `envir/plupins/<id>/` 作为内置；测试时可用 `KOLOR_PLUPINS_DIR`/`config.userPlupinsDir` 指到临时根）。
2. `plupin.mjs` 导出 `name`/`description` 并实现 `activate(api)`。最小命令型插件：

```js
export const name = 'Hello';
export const description = '示例插件';
export function activate(api) {
  api.command('ping', ({ who }) => `pong ${who ?? ''}`, { description: 'Ping' });
  api.settings({ load: () => ({ title: 'Hello 设置', text: '设置正文' }) });
  api.onDispose(() => {});
}
```

3. 需要给 AI 直接调用就用 `api.tool({name,description,inputSchema,execute})`（遵守 Agent 的 ToolDefinition）；需要命令组就用 `api.command`，自动获得 `<id>_plupin` 工具。
4. 要加页面：增加 `client.js`（ES module 导出 `mount(ctx)`；可返回 `{refresh}`）并在 `activate` 调 `api.sidebar`/`api.page`；浏览器资源用 `/plupin-ui/<id>/...` 路径（同目录文件）。`api.page` 的 `id` 会变成 hash 页和 DOM id；静态保留 id 是 `chat/skills/models`，并避免占用其它插件已登记的 page id（当前 `schedule`、`notifications`）。
5. 要持久化：用 `api.host.workspaceForChat(context.agent.id)`（工具内）或 route 的 `context.workspace.path` 找工作区，在 `<workspace>/.kolorharness/plupins/<api.plupinId>/` 下自管文件/数据；用 `api.host.workspace(id)` 供 UI route 的工作区参数。需要跨工作区后台任务时用 `api.host.workspaces()` + `api.host.onEvent(...)`，用 `api.host.deliverNotice(...)` 唤醒会话。
6. 加 HTTP 路由用 `api.route`，测试可 `curl` `http://127.0.0.1:3399/api/plupin-app/<id>/<path>?workspace=<ws>`；新插件/改代码重启 server，而前端页面 manifest 在页面 reload 时重新读取。写单元测试时可单独 `await Plupins.load({ roots:[{source:'user',path:temp}], host })`，检查 `list()/ui()/tools()/matchRoute()`。Host 生命周期/通知 API 需由嵌入方实现或使用默认空实现（仅适合不依赖它们的插件）。
7. 安全边界：插件是受信任 Node 模块、页面脚本与核心同源；无沙箱、无签名、无权限隔离。不要把不受信代码放进 plupin 目录。

### 8.6 内置 BrowserUse 插件

- 位置 `envir/plupins/browseruse/`：`plupin.mjs`、`server.mjs`、`smoke.mjs`、`package*.json`、`.gitignore`、`node_modules/`（安装 `playwright-core`，忽略）、`shots/`（忽略）。BrowserUse **只作为插件保留**，没有对应的内置 `SKILL.md`；`envir/skills/` 当前没有内置技能。
- `plupin.mjs` 导出 name `BrowserUse`、description；`activate` 通过 `api.command` 注册 `open/snapshot/click/type/press/evaluate/webmcp_list/webmcp_call`，所以工具是 `browseruse_plupin({command,args})`；还注册 `api.settings`（截图资产 URL `/api/plupin-assets/browseruse/shots/...`、实时预览 link、clean）与 `api.onDispose(closeResources)`。
- 运行时位于插件目录内部（`server.mjs` 用自身目录的 `shots/`），使用系统 Edge `channel:'msedge'`，默认实时画面端口 `BROWSERUSE_VIEW_PORT=9223`；`BROWSERUSE_HEADLESS=false` 可显示真实窗口。BrowserUse 的功能全部由插件入口 `plupin.mjs` 与同目录运行时提供。

### 8.7 内置通知插件

`envir/plupins/notifications/`：

- `plupin.mjs`：`name='通知'`、`description`；`api.sidebar`（`after:'schedule'`, `order:20`）、`api.page`（`id:'notifications'`, `title:'通知'`, `subtitle:'工作区通知收件箱'`, `script:'client.js'`）、`api.tool` 原生 `send_notification`、`api.route` 列表/删除/清空。
- 通知 JSON：`<workspace>/.kolorharness/plupins/notifications/notifications.json` 是数组，元素 `{id:'notice_<12hex>', chatId, title?, content, source:'chat', createdAt}`；读取排序 createdAt 倒序并最多 200 条。`send_notification` 的 `inputSchema` 是 `{title?:string, content:string}`，执行时用 `api.host.workspaceForChat(context.agent.id)`，找不到工作区返回 isError。`content` 空校验；写入是 temp file + renameSync。
- 路由：`GET /api/plupin-app/notifications/notifications?workspace=<ws>` → `{notifications}`；同路径 `DELETE` → `{deleted:count}`；`DELETE .../notifications/:id?workspace=<ws>` → `{deleted:boolean}`。`requireWorkspace` 对缺 workspace 抛错（通用 500 JSON error）。
- `client.js`：mount 后创建 page-lead、`.notice-toolbar`（count/refresh/clear）、`.notice-list`，注入 `/plupin-ui/notifications/style.css`；用 `ctx.api` 调插件路由；卡片 Markdown 用 `ctx.renderMarkdown` 渲染；删除按钮调 DELETE 后 refresh；`window.confirm` 清空。没有工作区时显示“先添加并选择工作区”。`notice.svg` 是侧栏图标。`style.css` 含通知卡片和 `.notice-toolbar/.notice-count/.notice-actions`；核心 `styles.css` 只保留通用 `.page.plupin-page` 滚动规则。
- 核心不再有静态通知导航/`#page-notifications`、`loadNotifications`、`NOTIFY_SOURCE_LABELS` 或 `/api/notifications*`。旧 `chat_notifications` 表从新建库 schema 与 `WorkspaceChatStore` 移除；旧库已有该表不删除、不迁移、不展示。通知页与工具完全由插件加载。

### 8.8 内置定时插件

- 位置 `envir/plupins/schedule/`；`plupin.mjs` 用 `api.sidebar`（id/page `schedule`, order 10，填满核心空的 `.sidebar-nav`）、`api.page`（script `client.js`）、`api.tool` 注册 6 个 `schedule_*` 原生工具，并用 `api.route` 注册 `/api/plupin-app/schedule/schedules*`。
- 插件自己为每个工作区持有 `ScheduleStore`（`<workspace>/.kolorharness/plupins/schedule/schedules.db`）和 `TriggerScheduler`；启动时用 `api.host.workspaces()` 枚举，`api.host.onEvent` 响应新增/删除/改名/`chat-deleted`，到期用 `api.host.deliverNotice` 发 `task` notice；关闭用 `api.onDispose`。它使用 `api.httpError` 返回 404/409。
- 数据字段、迁移、四种触发语义、code worker、暂停/恢复和页面 route 详见 §6。核心不再导入 `ScheduleStore`/`createScheduleTools`/`TriggerScheduler`，不创建 `scheduled_tasks` 表，不提供 `/api/schedules*`；旧的 `chats.db.scheduled_tasks` 只作为迁移源。
- 前端 `index.html` 的 `<nav class="sidebar-nav">` 留空，由 plugin manifest 插入；原静态 `#page-schedule`、`loadTriggerSchedules`、`renderTriggerTask` 与旧任务 CSS 已移出 `app.js`/`styles.css`。定时插件的 `mount` 需要 `ctx.getChats()` 显示任务归属会话名。

## 9. 模型提供商

- `ProviderStore` 默认文件 `<home>/agent/providers.json`（`ProviderStoreOptions.path|home`）。记录字段：`id,name,kind:'llm',protocol:'openai'|'anthropic'|'vendor'|'code',vendor?,baseUrl,apiKey,models,code?,createdAt,updatedAt`。浏览器视图 `ProviderView` 只用 `hasKey/keyHint (••••末尾4位)/hasCode`，不返回明文 key。
- `ProviderStore`：`list/selection/resolve(defaults)/activeView(defaults)/add(input)/setModels/remove/setActive/get/record`。`resolve` 优先 active provider，其次显式环境回退 `{apiUrl,apiModelName,apiKey}`；没有则 undefined。
- `model-catalog.ts`：`MODEL_KINDS=[llm]`、`VENDORS`、`vendorOptions/findVendor/protocolsFor/effectiveProtocol/isChatProvider`。协议：openai、anthropic、vendor（厂商 preset → 实际协议）、code（预留）。`normalizeBaseUrl` 去掉尾部 `/chat/completions`、`/models` 等。
- 模型发现：`discoverModels({baseUrl,apiKey,fetchImpl?,headers?,timeoutMs?})` 尝试常见 OpenAI 风格 endpoints（`/models` 等），`discoverAnthropicModels` 用 Anthropic 头；`POST /api/providers` 自动发现，`POST /api/providers/:id/models` 手动刷新。`addProvider` 校验 protocol/vendor/baseUrl，发现不到模型（非 code/native）返回 400。
- `ProviderStore.setActive(providerId, model)` 持久化 active；`PUT /api/model`；`core-server.activeTarget` 给 AgentPool、compaction 和 `host.deliverNotice` 使用。没有模型时 `POST /api/chat` / compact 返回 400，插件通知投递返回 `error`。

## 10. Web UI 与静态路由

- 静态目录 `packages/kolorbot-web/public`：`/` → `index.html`；`/app.js`、`/styles.css`、`/favicon.svg`、`/icons/*` 等按扩展名 MIME 提供。
- `/skill-code/<id>/*`：`skills.codeSkills()` 的 `codeDir` 内安全静态文件，浏览器动态执行 `code/index.js` 的 `default/activate(window.KolorHarness)`。
- `/plupin-ui/<id>/*`：见 §8.3。
- UI 状态：`state.page` 是 chat/skills/models 或 plugin page id（当前插件页为 `schedule`、`notifications`）；`showPage` 负责切换 `.page`、sidebar active、hash、header 并按页刷新；设置滑出菜单 `#settings-menu` 只有「技能与插件」「模型」。`init()` 顺序：`wire()` → `loadPlupinUi()` → `loadProviders()` → `loadWorkspaces()` → `loadConversation()` → `showPage(pageFromHash(),false)` → attach live/skill code。
- 技能与插件页：`showPage('skills')` 后 `loadSkillsTab(state.skillsTab)`；两个 tab `#skills-tab-skills/#skills-tab-plupins`，对应 `#skills-pane-skills/#skills-pane-plupins`；`loadSkills()` 拉 `/api/skills`，`loadPlupins()` 拉 `/api/plupins`（展示 name/description/`toolNames`/commandNames/builtin badge/settings 按钮）。插件设置弹窗 id `#plupin-settings-modal`、`#plupin-settings-title`、`#plupin-settings-body`；`openPlupinSettings/renderPlupinSettings/runPlupinSettingsAction/closePlupinSettings`；CSS 类 `plupin-settings-*`。
- 会话页：消息/工具/通知卡片渲染、SSE client、`/compact` 命令（`state.compacting`）、输入禁用、运行重连；侧栏工作区添加/改名/删除 + 会话改名/删除 + 插件页（定时/通知等）。
- 浏览器插件 API（skill code）见 §7；plupin 页面用 §8.3 的 `mount(context)`，两者不是同一套 API，`window.KolorHarness` 不是 plupin 页面上下文。
- 浏览器本地偏好已改名为 `kolorharness.workspace` / `kolorharness.chat.<workspaceId>`；`readStoredValue()` 首次读取时会依次从旧 `kolorcode.*`、`kolocore.*` 键复制并删除旧键（删除工作区时也会清理所有旧键）。

## 11. HTTP API 全表

约定：除注明外请求/响应 `application/json`；错误体 `{error:string}`；未知路径 404、不支持 method 通常 405；`workspace`/`chat` 参数由 `queryContext` 校验，插件路由的 `workspace` 由通用分发器解析成 context.workspace（未知 404），找不到返回 404/400。`/api/chat`、`/api/stream` 是 SSE。静态 `/`、`/skill-code/*`、`/plupin-ui/*` 不属于 `/api`。所有 `/api` 均无认证。

### 11.1 全局、文件、工作区、会话、运行

| 方法与路径 | 输入 / query | 返回 / 说明 |
| --- | --- | --- |
| `GET /api/config` | — | `{version,apiUrl,apiModelName,hasApiKey,hasModel,activeModel,home,stateDir,workspaceRegistryPath,skillsDir,plupinsDir}` |
| `GET /api/plupin-ui` | — | `{sidebar,pages}`（见 §8.3） |
| `GET /api/fs/directories` | `path?`（绝对目录，缺省 `os.homedir()`） | `{path,name,parent,root,roots,directories:[{name,path}]}`；只列目录、按数字序；非法/不存在 400 |
| `GET /api/workspaces` | — | `{workspaces: WorkspaceInfo+exists}`（按 lastOpenedAt 倒序） |
| `POST /api/workspaces` | `{path,name?}` | 201 `{workspace}`；路径 realpath 校验、同路径去重、新路径创建 chats.db；成功后发 `workspace-added` 事件 |
| `GET /api/workspaces/:ws` | — | `{workspace}`；touch lastOpenedAt；未知 404 |
| `PATCH /api/workspaces/:ws` | `{name}` | `{workspace}`；空/none >80 字符 400；成功后发 `workspace-renamed` |
| `DELETE /api/workspaces/:ws` | — | `{deleted:true}`；关闭 runtime、取消 run、只移除登记，不删目录/数据；成功后发 `workspace-removed`（定时插件会关闭该工作区的 schedule runtime） |
| `GET /api/workspaces/:ws/chats` | — | `{workspace,chats: ChatInfo+{running}}`（updatedAt 倒序） |
| `POST /api/workspaces/:ws/chats` | `{name?}` | 201 `{chat}`；默认“新会话” |
| `PATCH /api/workspaces/:ws/chats/:chat` | `{name}` | `{chat}`；空 400 |
| `DELETE /api/workspaces/:ws/chats/:chat` | — | `{deleted:true}`；关闭该 chat runtime、删除消息与 chat 元数据（不删工作区）；发 `chat-deleted`（定时插件删除该 chat 的任务并刷新调度器） |
| `GET /api/conversation` | `workspace,chat` | `{conversation: ChatInfo + {messages: 边界后 StoredChatMessage[]},workspace}` |
| `POST /api/chat` | `workspace,chat`；body `{text}` | 启动 chat run，返回 SSE：`run/state`、`ready(tools,model)`、KolorEvent 序列、`web/error`、`run/cancelled`、`session/saved`；繁忙/compacting 409，无模型 400，空 text 400 |
| `POST /api/chat/cancel` | `workspace,chat` | `{cancelled:boolean}`；AbortController 中止 |
| `GET /api/run` | `workspace,chat` | `{running,run:RunView或null,events:string[]}`（active run 事件） |
| `GET /api/stream` | `workspace,chat,from?` | 重连当前 running run 的 SSE，重放 `from` 起事件（事件缓冲上限 4MiB，truncated 标记） |
| `POST /api/compact` | `workspace,chat` | 手动压缩；`{compacted:true,chat,summary,compactedMessageCount}`；无模型/无新消息 400、忙 409、模型失败 502 |

### 11.2 定时、通知（插件）

| 方法与路径 | 输入 / query | 返回 / 说明 |
| --- | --- | --- |
| `GET /api/plupin-app/schedule/schedules` | `workspace`；`chat?`；`include_completed=1?` | 插件 route：`{now,nextAt:string或null,tasks:ScheduleTask[]}`；将 `chat` 作为归属过滤（无 chat 返回全部） |
| `GET /api/plupin-app/schedule/schedules/:id` | `workspace` | 插件 route：`{task}`；未知 404 |
| `DELETE /api/plupin-app/schedule/schedules/:id` | `workspace` | 插件 route：`{deleted:true,task}`，随后 `scheduler.refresh()` |
| `POST /api/plupin-app/schedule/schedules/:id/pause` / `resume` | `workspace` | 插件 route：`{task}`；pause 把非 paused 改 paused；resume 要求 paused 且非 code/waiting 有 nextAt（否则 409）；completed 409 |
| `GET /api/plupin-app/notifications/notifications` | `workspace` | 插件 route：`{notifications: Notice[]}`（倒序最多 200） |
| `DELETE /api/plupin-app/notifications/notifications` | `workspace` | 插件 route：`{deleted:number}` 清空 |
| `DELETE /api/plupin-app/notifications/notifications/:id` | `workspace` | 插件 route：`{deleted:boolean}` |
| `ANY /api/plupin-app/:plupinId/<plugin path>` | 由插件 route 定义；JSON body 自动解析；`workspace` query 解析成 context.workspace | 插件 handler 返回值 JSON 200；未知插件/路由 404；未知 workspace 404；见 §8.4 |

### 11.3 提供商、技能、插件设置

| 方法与路径 | 输入 | 返回 / 说明 |
| --- | --- | --- |
| `GET /api/providers` | — | `{providers:ProviderView[],active:ActiveModelView,kinds:MODEL_KINDS,protocols:{llm:[...]},vendors:VENDORS,defaults:{apiUrl,apiModelName,hasApiKey,hasDefault}}` |
| `POST /api/providers` | `{name?,protocol?('openai' / 'anthropic' / 'vendor' / 'code'),vendor?,baseUrl?,apiKey?,code?}` | 201 `{provider:ProviderView,active,endpoint?}`；自动模型发现，失败 400；vendor 必须匹配 preset kind |
| `DELETE /api/providers/:id` | — | `{deleted:boolean,active}`；若删除 active 回退 |
| `POST /api/providers/:id/models` | — | 刷新模型列表：`{provider,active,endpoint}`；仅 openai/anthropic 支持发现，否则 400 |
| `PUT /api/model` | `{providerId,model?}` | `{active:ActiveModelView}`；空 provider 清除 active 并回退 env/default |
| `GET /api/skill-code` | — | `{skills:[{id,name,source,url:'/skill-code/<id>/index.js'}]}` |
| `GET /api/skills` | — | `{root,roots:[{source,label,path,count}],categories:[{id:'agent',label:'Agent Skill',sources:['user','builtin'],count,roots}],signature,skills: SkillSummary+hasCode[]}` |
| `GET /api/skills/:id` | — | `{skill: SkillDetails+hasCode}`（包含 raw `content` 与 `files`）；404 unknown |
| `GET /api/plupins` | — | `{root:userPlupinsDir,builtinRoot:builtinPlupinsDir,plupins:[{id,name,description,source,commandNames,toolNames,hasSettings}]}` |
| `GET /api/plupins/:id/settings` | — | `{settings:PlupinSettingsView}`；未知/无设置 404 |
| `POST /api/plupins/:id/settings/:action` | body 可空 | 执行 `settings.actions[action]()`，返回 `{settings: PlupinSettingsView}`（action 返回 view 则用其，否则重新 load） |
| `GET /api/plupin-assets/:id/*` | — | 插件目录内文件，防路径穿越，`no-store`；允许扩展名同静态类型 |
| `GET /skill-code/:id/*` | — | 技能 `code/` 目录内静态模块/CSS/图片。 |
| `GET /plupin-ui/:id/*` | — | 插件目录内浏览器脚本/样式/图标/HTML/图片。 |

未列出的旧路由已移除：`/api/clear`、`/api/notifications*`、`/api/schedules*`、`/api/skills/:id/settings*`、`/api/skill-assets/*`，以及旧 `server.ts` 的 legacy routes。静态 `/` 当前 HTML 不含静态通知/定时导航或页面。

## 12. Agent 工具全表

`core-server.createChatRuntime()` 的 `toolsForSession`：`...plupins.tools()`（所有插件注册的命令工具/原生工具，含内置定时 6 个 `schedule_*` 和通知 `send_notification`）+ KolorFrame 8 个工具（`kolorFrame` 配置 `root: workspace.path, skillsRoot:userSkillsDir, extraSkillRoots:[builtinSkillsDir], background`）。每个 chat 有独立池和 toolsForSession 闭包；模型每次 `ready` 可看到工具名。核心不再直接导入任何 schedule 工具工厂。

### KolorFrame 内置工具

| 工具 | 关键参数 | 行为 |
| --- | --- | --- |
| `read_file` | `path,offset?,limit?` | 读取工作区 UTF-8 文本，可给行范围 |
| `write_file` | `path,content,append?` | 写入/追加 UTF-8，自动创建父目录；路径必须工作区或 allowedFiles |
| `list_files` | `path?,depth?` | 列目录（深度 1–5，默认 2） |
| `bash` | `command,cwd?,timeout_ms?,wait?` | 工作区 cwd；非沙箱；默认超时 10 分钟；`wait:true` 启动后台任务并返回 taskName |
| `read_bash_output` | `taskName` | 读运行中/完成的后台任务；完成读取会删任务并抑制完成通知 |
| `stop_bash` | `taskName` | 停止后台任务，输出仍可读、不发完成通知 |
| `skills` | `id` | 返回技能完整 SKILL.md + 文件列表（与技能根一致） |
| `read_image` | `path` | 读工作区或技能区域内的图片（PNG/JPEG/GIF/WebP/BMP）；支持视觉的模型收到图片，总是返回格式/尺寸 |

### 定时工具（内置 schedule 插件通过 `api.tool` 注册；底层 `createScheduleTools(store,{chatId,onChanged})`）

| 工具 | 关键参数 / 用途 |
| --- | --- |
| `schedule_create` | `type`, `name`, `instruction`，once/chain 需 `at` 或 `after_minutes`，frequency 需 `every_minutes`（首个 `at` 可选），code 需 `code` + `method`；写入 chatId 并刷新 scheduler |
| `schedule_list` | `include_completed?`；返回当前 chat 的任务与当前本地时间 |
| `schedule_get` | `id`；含 code 任务的完整代码 |
| `schedule_update` | `id` + 可改 `name/instruction/at/after_minutes/every_minutes/code/method/status`；chain 用于设下一次；更新 code/method 重置失败/true streak/cooldown；completed 不可改 |
| `schedule_complete` | `id`；标完成（active 列表消失） |
| `schedule_delete` | `id`；彻底删除 |

### 插件提供的工具

- 任何 plupin 的 `api.command` 命令 → 一个 `<id>_plupin({command,args})` 工具；`api.tool` → 原生命名工具。无插件时这些工具不存在。
- 内置 BrowserUse：`browseruse_plupin({command,args})`，`command` ∈ `open,snapshot,click,type,press,evaluate,webmcp_list,webmcp_call`；说明与参数约束见 `envir/plupins/browseruse/plupin.mjs` 与插件命令描述（没有内置 BrowserUse 技能）。
- 内置通知：`send_notification({title?,content})` → 写当前工作区的通知插件 JSON，返回 `Notification sent [notice_xxx] (chat).`。
- 内置定时：`schedule_create`、`schedule_list`、`schedule_get`、`schedule_update`、`schedule_complete`、`schedule_delete` → 操作 `<workspace>/.kolorharness/plupins/schedule/schedules.db`，工具包装器按当前 chat 归属读写并刷新插件 scheduler。
- `ToolDefinition` 由 `kolorharness-agent-loop` 定义并调度（`defineTool`、`ToolRegistry`、`executeToolCalls`）；`context` 见 §4。

## 13. 代码级 API 与数据目录

### 13.1 包导出

- `kolorharness-web`（`packages/kolorbot-web/src/index.ts`）：`createKolorHarnessServer`、`runCli`、`resolveCoreConfig`、`resolveKolorHome`、`PlupinHttpError`、`Plupins`、`WorkspaceRegistry`、`WorkspaceChatStore`、`workspaceDbPath`、`migrateLegacyWorkspaceData`、`AgentPool`、`ProviderStore`、`discoverModels`、`modelsEndpoints`、`normalizeBaseUrl`、`CliError`、`cliUsage`、`parseCliArgs`、`commandUsage`、`parseCommandLine`、`VERSION` 及相应 TypeScript 类型（`KolorHarnessOptions/KolorHarnessServer/CoreConfig/Plupin*`（含 `PlupinHost/PlupinHostEvent/PlupinNoticeInput/PlupinNoticeResult`）、`WorkspaceInfo/ChatInfo/Provider*/ModelTarget/ActiveModelView/...`）。**`ScheduleStore/createScheduleTools/TriggerScheduler/runCodeTask` 等已不再从核心包导出**，它们属于 `envir/plupins/schedule/` 的插件实现。
- `kolorharness-skills`：`parseSkillMarkdown`、`SkillsRegistry`、`SkillError`、`formatSkillsBlock`、`resolveSkillsRoot`、`SKILL_SOURCE_LABELS` 及 `Skill*` 类型。
- `kolorharness-agent-loop`：`KolorAgent`、`KolorAgentOptions/KolorFrameOptions/RunOptions`、`validateAgentContext`、`DEFAULT_SYSTEM_PROMPT`、`resolveConfig`、`toChatCompletionsUrl`、`SessionLog`、`defineTool`、`mcpToolName`、`sanitizeToolName`、`ToolRegistry`、`executeToolCalls`、`OpenAiCompatibleClient`、`AnthropicClient`、`parseSseData`、`McpManager`、`BackgroundBashManager`、`FRAME_TOOLS`、`callFrameTool`、`resolveFramePath`、`taskBaseName`、`FrameError`、`BackgroundBashError`、`CLIENT_NAME`、`VERSION`；事件/工具/配置/Frame 类型完整从 `src/index.ts` 再导出。
- 旧 web 导出（`resolveWebConfig`、Memory/Conversation 等）和旧包 `kolocore-conversation`/`kolocore-memory` 已删除；`packages/kolorbot-*` 只是目录名，当前 npm 包名是 `kolorharness-*`。

### 13.2 数据文件

```text
~/.kolorharness/
├── workspaces.json                         # WorkspaceRegistry
├── agent/
│   ├── providers.json                      # ProviderStore
│   └── skills/<id>/SKILL.md                # 用户技能（+ 可选文件/code）
└── plupins/<id>/plupin.mjs                 # 用户插件
<workspace>/
└── .kolorharness/
    ├── chats.db                            # chats, chat_messages
    └── plupins/<pluginId>/...              # 插件自管工作区数据
        ├── schedule/schedules.db           # 内置定时的 scheduled_tasks + schedule_meta
        └── notifications/notifications.json
```

- `.kolorharness/`、旧 `.kolorcode/`、`.kolorcore/` 和 `.kolorbot/` 在仓库 `.gitignore` 中忽略；`logs/`、`dist/`、`node_modules/` 也忽略。
- 旧的 `chat_notifications` 表可能还存在于老 DB 中，但当前 schema/代码不再读写它；已验证当前用户旧通知数为 0。旧的 `chats.db.scheduled_tasks` 会在定时插件首次打开该工作区时一次性导入 `schedule/schedules.db`，之后核心不再读写旧表。

## 14. 验证、测试与已知边界

### 14.1 命令与测试

```powershell
pnpm build
pnpm typecheck
pnpm test
```

当前 **117/117** 测试：`kolorharness-skills` 9、`kolorharness-agent-loop` 63、`kolorharness-web` 45。Web 包含 `test/core.e2e.test.ts` 的 8 个端到端用例、`branding` 的 4 个迁移/环境变量/内置 envir 用例，以及 `plupins`（独立加载/命令工具/原生工具/sidebar/page/route/host/技能目录旧 do.mjs 忽略）、`providers`、CLI/port 等单测；`kolorharness-web` 的 `test` 脚本同时运行 `envir/plupins/schedule/test/*.test.mjs` 的 14 个插件单测（schedule-tools、trigger-scheduler、旧表迁移）。测试 helper 自动避开 `fetch` 禁用端口（6000/6566/6665-6669/6697/10080）；restart 测试也通过带重试的 `createTestCore` 选安全端口。

无头 Edge UI 冒烟（`logs/ui-smoke.mjs` 本地脚本，不提交）已验证：无工作区→文件夹选择→改工作区昵称→新会话/消息/重命名→`/compact` 摘要卡→新会话删除→侧栏顺序 `schedule, notifications`（两者均由 `/api/plupin-ui` 动态插入，核心 `<nav class="sidebar-nav">` 为空）→定时插件页动态 mount、显示 0 个任务→通知插件页动态 mount、显示/删除插件 JSON 通知→技能与插件 tabs→插件列表含 BrowserUse、通知（`send_notification`）、定时（6 个 `schedule_*` 工具）→模型页→删除工作区确认目录保留；无 pageerror/console error。

### 14.2 已知边界/注意

- `/compact` 是同步长请求，无进度 SSE/取消；大对话分批调用模型可能耗时；失败不改 DB。压缩边界是 SQLite rowid，不要 VACUUM 后仍用旧边界。
- 本地单用户信任模型：目录选择 API 暴露服务端目录列表，bash 无沙箱，插件/插件 UI 无沙箱、无签名、无鉴权；只在本机/可信网络运行。`.kolorharness` 位于工具工作区根内，bash 没有强制禁止读写自己的 DB（system prompt 只告知）。
- 若 `~/.kolorharness` 已存在，旧 home 不自动合并；只使用新目录。`branding.test.ts` 覆盖从 `.kolorcode`/`.kolorcore`/`.kolorbot` 迁移、环境变量优先级与已有 `.kolorharness` 时的 workspace DB/插件复制；`core.e2e` 覆盖三种旧 workspace 目录名迁移。
- 插件服务器模块在启动时扫描并 import `?v=Date.now()`；新装/修改需重启 server。插件 UI 清单在页面 init 时加载一次，新装页面需刷新浏览器。页面 manifest 的 script 动态 import 会缓存。
- 定时插件启动会为所有登记工作区打开 `schedule/schedules.db` 并启动计时器；这是与旧核心“打开工作区时才启动调度器”的有意差异，确保重启后未打开的 workspace 也能收到到期任务（前提是 workspace 目录仍存在且可读）。若工作区目录缺失，插件会记录错误并跳过该工作区；后续 `workspace-added`/`workspace-removed` 事件由核心发出。
- 旧 `chats.db.scheduled_tasks` 迁移只跑一次并保留旧表；如果两个进程同时初始化同一工作区，SQLite WAL/busy_timeout 与 `INSERT OR IGNORE` 防止重复行。新表 `schedule_meta` 的 `legacy-imported` 标记防止删光任务后重新导入。
- 旧技能 `do.mjs` 不自动转换（内置 BrowserUse 已迁移）。插件可手工从旧 do 迁移：入口改名 `plupin.mjs` 放 `~/.kolorharness/plupins/<id>/`，`api.skillId→api.plupinId`，`api.skillDir→api.plupinDir`，`<id>_do→<id>_plupin`，`/api/skill-assets/→/api/plupin-assets/`。
- `restart.ps1` 的默认 BindHost/日志文件沿用旧环境配置，不属于核心逻辑。
- 移除的旧功能：`wake`/`good_morning`、自动摘要、`AI.md` 人设、历史页、旧 conversation/memory 包、旧 static 通知页、`/clear` 与 `/api/clear`。系统 `task`/`next_do`/`task_done` notice 和后台 bash 完成通知仍保留。
- 后续设计候选（未实施）：工作区收件箱、会话可分支/回滚、显式任务状态机、用户可编程 attention 边界、工作区级权限、用户钉住的长期规则、跨会话交接卡。
