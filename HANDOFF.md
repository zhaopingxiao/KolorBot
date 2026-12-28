# KolorCore Handoff

更新时间：2026-12-27（第二轮：手动 `/compact`、文件夹选择器、工作区/会话管理、`.kolorcore`、旧模块清理）。

## 1. 当前架构

- 根包 `kolocore`，workspace 包 `kolocore-web` / `kolocore-agent-loop` / `kolocore-skills`（目录仍为 `packages/kolorbot-*` 以兼容路径引用）。
- 新入口：`packages/kolorbot-web/src/bin.ts` → `main.ts` → `createKolorCoreServer()`（`core-server.ts`）。
- 没有固定工作区、没有固定 `main` 会话。
- 全局数据目录默认 `~/.kolorcore`（`KOLORCORE_HOME`，旧 `KOLOR_HOME` 作为显式覆盖兼容）。
  - `~/.kolorcore/workspaces.json`
  - `~/.kolorcore/agent/providers.json`
  - `~/.kolorcore/agent/skills/`
- 工作区登记只存在 `workspaces.json`：`{ id, name, path, createdAt, lastOpenedAt }`。目录路径 realpath 去重；`PATCH` 改昵称；删除只取消登记，**不删目录和数据**。
- 每个工作区的会话数据库：`<workspace>/.kolorcore/chats.db`（不再是 `.kolorbot`）。
- 全局 home 和工作区数据目录均有一次性迁移：
  - `home.ts` 的 `resolveKolorHome`：默认路径 `~/.kolorcore` 不存在、旧 `~/.kolorbot` 存在时，先尝试 rename，失败再 `cpSync`。
  - `workspace-store.ts` 的 `migrateLegacyWorkspaceData`：`WorkspaceChatStore` 打开工作区前，如果 `.kolorcore/chats.db` 不存在而 `.kolorbot/chats.db` 存在，移动/复制整目录及 SQLite WAL/SHM 文件。
  - 测试覆盖工作区目录迁移；全局 home 迁移依赖 `os.homedir()`，没有自动测试。

## 2. 核心文件

| 文件 | 说明 |
| --- | --- |
| `src/core-config.ts` | 全局配置（host/port/home/stateDir/技能目录/API 回退），无 workspace/chat 固定字段 |
| `src/home.ts` | `resolveKolorHome`、默认 `.kolorcore` 与旧 home 迁移 |
| `src/workspace-store.ts` | `WorkspaceRegistry`、`WorkspaceChatStore`、`workspaceDbPath`、迁移与压缩字段/方法 |
| `src/core-server.ts` | 所有 `/api/*`、SSE、静态文件、文件夹选择、压缩模型池、调度/通知/模型/技能 |
| `src/schedule-store.ts` | `scheduled_tasks.chat_id` 可选归属；旧 DB 自动 `ALTER TABLE` 加列 |
| `src/schedule-tools.ts` | `chatId` 归属过滤；未传 `chatId` 的旧 API 保持兼容 |
| `src/trigger-scheduler.ts` | 交付回调由 core-server 按 task.chatId 选 chat runtime |
| `src/notification-tools.ts` | 本地 `NotificationSource` union + `NotificationWriter` 最小接口 + 可选 `chatId` |
| `src/agent-pool.ts` / `runs.ts` / `providers.ts` / `do-skills.ts` / `model-catalog.ts` / `http.ts` | 与上一版相同，服务新核心 |
| `public/index.html` / `app.js` / `styles.css` | 侧栏工作区选择/改昵称/删除、文件夹选择 dialog、会话行改昵称/删除、`/compact` 摘要卡 |

## 3. `.kolorcore/chats.db` 数据模型

```sql
chats(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  compacted_summary TEXT,            -- 最近一次手动 /compact 的累计摘要
  compacted_through_rowid INTEGER,   -- chat_messages 的 rowid 边界（旧消息保留）
  compacted_at TEXT
)
chat_messages(id TEXT PK, chat_id TEXT, role TEXT, data_json TEXT, created_at TEXT)
chat_notifications(id TEXT PK, chat_id TEXT NULL, title TEXT, content TEXT, source TEXT, created_at TEXT)
scheduled_tasks(... chat_id TEXT ...)   -- ScheduleStore 在同文件另开连接
```

`WorkspaceChatStore` 构造器对 `chats` 做幂等加列。`listMessages(chatId,{sinceCompaction:true})` 只返回 `rowid > compacted_through_rowid` 的消息（未压缩时全部）；默认 `listMessages(chatId)` 仍返回全部（压缩提示词和审计用）。

## 4. `/compact`（只手动触发，不恢复自动概括）

- 命令入口：前端 `packages/kolorbot-web/public/app.js` 的 `COMMAND_COMPLETIONS` 只有 `/compact`；`sendMessage()` 识别后清空输入框，不把 `/compact` 存为用户消息，不启动普通聊天 run，而是 `POST /api/compact?workspace=<ws>&chat=<chat>`。
- UI 期间 `state.compacting=true`、`syncBusy()` 禁用输入/发送/模型选择，header 显示“正在压缩会话…”；失败/完成后恢复。
- 服务端 `POST /api/compact`：
  - 需要 active model；否则 400。chat 正在跑或已在压缩 -> 409。没有新消息（`listMessages(...,{sinceCompaction:true})` 空或 `latestMessageRowId` undefined）-> 400。
  - 在 `ChatRuntime.compacting` 锁下调用 `summaryPool`（全局 `AgentPool`：system prompt `You compress conversation history for KolorCore...`，`toolsForSession:()=>[]`，`kolorFrame:false`）。
  - `summarizeCompaction(target, previousSummary, messages)` 把新增消息格式化成带角色标签的文本，按每条最多 24,000 字符（中间截断）和每批最多 60,000 字符切批；每批用新 `compact-<uuid>` agent 顺序调用，把上一份摘要 + 当前批合并为新累计摘要。模型失败/空摘要 -> 502，且不写入 DB。
  - 成功后 `WorkspaceChatStore.compactChat(chatId, summary, latestRowId)` 只更新 `chats` 三个压缩列 + `updated_at`；原始 `chat_messages` 全部保留。返回 `{compacted:true,chat,summary,compactedMessageCount}`。
- 后续普通轮 `buildContextFor`：
  - 读取 `listMessages(chatId,{sinceCompaction:true})` 的边界后消息（user 消息去掉 `category`）。
  - 把 `<system-skills>`（如有）与 `<system-compacted-session>摘要</system-compacted-session>` 合并为对话前的 ephemeral user 消息（不落库），然后接边界后的真实消息。
  - `coreSystemPrompt` 明确说明 `<system-compacted-session>` 是用户 `/compact` 产生的可信摘要，代表被省略的旧消息。
- `GET /api/conversation` 返回 `{...chat, compactedSummary?, compactedAt?, compactedMessageCount, messages: 边界后消息}`。前端在顶部渲染 `<details class="compaction-card">` 摘要卡，再显示后续消息；如果没有边界后消息只显示摘要卡。
- `/clear` 指令、`/api/clear` 路由、`WorkspaceChatStore.clearChat` 均已删除。`/compact` 是唯一会缩减模型上下文的用户指令；没有任何自动逐轮摘要/后台摘要调用。

## 5. 文件夹选择与工作区/会话管理

- `GET /api/fs/directories[?path=...]`：core-server 服务器本地目录浏览 API。
  - 无 path 时用 `os.homedir()`；path 经 `realpathSync`、必须是目录，否则 400。
  - 返回 `{path,name,parent,root,roots,directories:[{name,path}]}`；只列目录（不列文件），按名字 numeric 排序。
  - Windows 的 `roots` 是实际存在的 A:\..Z:\，POSIX 为 `/`。
  - 这是服务端目录而非浏览器本机目录（KolorCore 本来就是本地/可信网络运行的服务）。
- 前端 `#workspace-add` 不再 `prompt()`，而是打开 `#folder-dialog`：`#folder-roots` 切盘、`#folder-up` 上一级、`#folder-home` 主目录、目录列表单击进入、`#folder-choose` 调用 `createWorkspace(current.path)`。
- 工作区：`#workspace-rename` → `PATCH /api/workspaces/:id {name}`；`#workspace-delete` → 确认后 `DELETE`，并清本地保存的 chat 选择。删除后 UI 自动选下一个工作区/空状态。服务端 `WorkspaceRegistry.rename` 拒绝空昵称和 >80 字符。
- 会话列表每行现在是 `.chat-row` = 选择按钮 + 显式 `✎`（`renameChatPrompt` → PATCH chat）和 `×`（`deleteChatPrompt` → DELETE chat），双击/右键仍保留。删除当前 chat 会 `detachRun()`，再自动选剩余 chat；空会话列表显示提示。
- 侧栏导航整理：移除重复的“会话”导航项；工作区删除按钮下方依次是 `定时`、`通知`，再往下是 `＋ 新会话` 与会话列表。左下角是齿轮 `#settings-toggle`，点开后 `#settings-menu` 提供全局的 `技能` / `模型` 两页；`showPage()` 会关闭设置菜单并更新 active 状态。点击会话列表任何一行（包括当前会话）都会 `showPage('chat')` 回到会话，不再依赖“会话”导航按钮。
- 改昵称/删除工作区只是元数据操作：**不会删除工作区目录和 `.kolorcore` 数据**；删除会话会删该 chat 的消息和其定时任务（仍保留工作区目录）。
- 切换工作区/删除工作区后会刷新当前所在的 schedule/notifications 页面（`refreshWorkspacePage`）。

## 6. 本轮删除的旧模块/依赖

已删除并确认无活跃引用：

- 旧 Web 单会话/旧功能实现：`src/server.ts`、`src/config.ts`、`src/conversation-session.ts`、`src/long-context.ts`、`src/search-tool.ts`、`src/task-scheduler.ts`、`src/topic-classifier.ts`、`src/topic-projects.ts`、`src/diary-idle.ts`、`src/diary-tools.ts`、`src/heartbeat.ts`。
- 旧包：`packages/kolorbot-conversation/`（package `kolocore-conversation`）、`packages/kolorbot-memory/`（package `kolocore-memory`），及其源码、README、测试和 workspace 依赖。
- 对应旧测试：`config.test.ts`、`message-callback.test.ts`、`schedule.e2e.test.ts`、`task-scheduler.test.ts`、`topic-classifier.test.ts`、`topic-projects.test.ts`、`diary-tools.test.ts`、`heartbeat.test.ts`（以及上一轮已删的 `conversation.e2e`、`long-context`、`search-tool`）。
- `providers.test.ts` 只保留 ProviderStore/模型发现单元测试（删掉依赖旧 server 的 HTTP API 段落，新核心 API 由 core.e2e 覆盖基本 provider/skills 可用性）。
- `notification-tools.test.ts` 改用内存 `NotificationWriter` stub，不再依赖旧 ConversationStore。
- `index.ts` 删除旧 `resolveWebConfig`、MemoryStore/IdleDiary/`kolocore-memory` 导出；`package.json` 删除 `kolocore-memory`、`kolocore-conversation` 依赖；`tsconfig.dev.json` 删除它们路径别名；`pnpm-lock.yaml` 已重新生成。

**仍然保留**：`packages/kolorbot-agent-loop`、`packages/kolorbot-skills`、`packages/kolorbot-web`；Web 内 `agent-pool/do-skills/providers/schedule*/trigger-scheduler/runs/http/code-task-runner/model-catalog/port` 等活跃模块；技能、模型、定时、通知、后台 bash、CLI、restart 脚本。

## 7. API 摘要（本轮变化）

- 移除：`POST /api/clear`。
- 新增：`GET /api/fs/directories[?path=]`；`PATCH /api/workspaces/:ws`；`POST /api/compact?workspace&chat`。
- 修改：`GET /api/conversation` 返回压缩元数据 + 可见消息；`POST /api/chat` 上下文改为压缩感知；`POST /api/chat/cancel` 保持；`/api/config` 不变但字段路径已随 home 变化。
- 其他工作区/会话/定时/通知/技能/模型路由与上一版一致，见 README 表格。

## 8. 验证（2026-12-27 最终状态）

最终命令结果：

```powershell
pnpm typecheck
pnpm test
pnpm build
```

- `pnpm build` 通过（3 个活跃包：kolocore-skills / kolocore-agent-loop / kolocore-web）
- `pnpm typecheck` 通过
- `pnpm test` **109/109 通过**：kolocore-skills 9、kolocore-agent-loop 63、kolocore-web 37（`core.e2e.test.ts` 6 个端到端用例 + 活跃单测：do-skills、notification-tools、schedule-tools、trigger-scheduler、providers 单元、CLI/port）
- `git diff --check` 通过
- 真实工作区迁移已执行并确认：`D:/code/kolorbot/.kolorbot/chats.db`（用户上一轮试建的两条会话：`哈喽` 2 条消息、`新会话` 0 条）迁移到 `D:/code/kolorbot/.kolorcore/chats.db`，旧目录移除；`~/.kolorbot` 全局 home 迁移到 `~/.kolorcore`，registry 仍指向该工作区，providers.json 保留。
- 无头 Edge UI 冒烟通过：无工作区 → 点击添加打开文件夹 dialog → 进入临时工作区目录 → 选择文件夹 → 改工作区昵称 → 新建会话/发消息收到 mock 回复 → 会话行改昵称 → `/compact` 出现摘要卡（0 条可见消息，展开摘要）→ 新建并删除另一个会话 → 遍历会话/定时/通知/技能/模型页 → 删除工作区确认目录保留；无 `pageerror`/console error；确认 `.kolorcore/chats.db` 存在，旧 `.kolorbot` 不存在。

`core.e2e.test.ts` 的 6 个测试：branding/removed routes；工作区/会话隔离 + 文件夹 API + 改名/删除；legacy 工作区 `.kolorbot` → `.kolorcore` 迁移；chat 归属 schedule/通知；`/clear` 404 + `/compact` 压缩/边界/原文保留/无工具摘要模型；重启无 wake/自动 summary。

## 9. 已知边界 / 注意

- `/compact` 是手动同步长请求：前端 `api()` 等待完整 JSON，无 SSE 进度；大对话会按 6 万字符分批多次调用模型，可能耗时；没有取消按钮（等待期间 UI 禁用输入，可刷新页面；服务端继续完成或失败）。
- 压缩边界的 `compacted_through_rowid` 指向 SQLite rowid；`VACUUM` 可能重排 rowid（未做 VACUUM），需避免后续引入 vacuum 或在 vacuum 后重算边界。
- 压缩摘要完全由模型生成并视为可信工作摘要；没有人工编辑摘要 UI；旧 AImd/人设/自动 summary 仍不存在。
- 文件夹选择 API 暴露服务端目录列表，仅适合本机/可信网络（与现有无认证 Web 服务一致的信任边界）；没有创建目录、权限过滤或软盘/网络映射特殊处理。
- `.kolorcore` 位于工具工作区根内；bash/KolorFrame 没有强制禁止读写/删除自己的数据库（与上一轮相同，系统提示告知）。
- 全局 home 迁移没有自动测试；如果 `~/.kolorcore` 已存在而 `~/.kolorbot` 还在，不会合并旧目录，只是继续用新目录。
- `restart.ps1` 的默认 BindHost 和日志文件名保留为旧环境配置，不属于本次清理范围。

## 10. 后续 bot 原生设计建议（未实施）

见 README 同名列：工作区收件箱（文件触发）、会话可分支/回滚、显式任务状态机、用户可编程 attention 规则、工作区级权限（含 `.kolorcore` 保护）、用户钉住规则（非自动摘要）、跨会话交接卡。
