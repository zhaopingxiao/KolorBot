# kolorharness-web

KolorHarness 的 Web 服务与 UI。包名 `kolorharness-web`，目录名保留 `kolorbot-web`。

## 入口与核心文件

`src/bin.ts` → `src/main.ts` → `src/core-server.ts` 的 `createKolorHarnessServer()`。

| 文件 | 内容 |
| --- | --- |
| `src/core-config.ts` / `src/home.ts` | 全局配置；默认 `~/.kolorharness`，首次默认启动迁移旧 `~/.kolorcode`/`~/.kolorcore`/`~/.kolorbot`，旧 `KOLORCODE_HOME`/`KOLORCORE_HOME`/`KOLOR_HOME` 仍兼容；**没有** workspace/frameRoot/conversationDbPath |
| `src/workspace-store.ts` | `WorkspaceRegistry`（`<home>/workspaces.json`，登记/改名/删除/去重）+ `WorkspaceChatStore`（`<workspace>/.kolorharness/chats.db`，迁移旧 `.kolorcode`/`.kolorcore`/`.kolorbot` 的 DB 与插件数据、会话/消息/压缩字段） |
| `src/plupins.ts` | 独立插件加载器（`~/.kolorharness/plupins` + `envir/plupins`），`<id>_plupin` 命令工具、原生 `api.tool`、`sidebar/page/route` 扩展、`httpError`、`host.workspaces/onEvent/deliverNotice`、设置/资源；不读取 skill 目录 |
| `src/core-server.ts` | 多工作区/多会话 HTTP + SSE、文件夹选择 API、按 chat 的 AgentPool/RunBroker、无工具 summaryPool、模型、技能、plupins 页面/路由/资源挂载、插件 host 事件与通知投递 |
| `public/index.html` / `app.js` / `styles.css` | 工作区选择/改昵称/删除，文件夹选择 dialog，会话行编辑/删除，`/compact` 摘要卡，技能与插件（两分页）/模型页；定时/通知等插件页与侧栏项从 `/api/plupin-ui` 动态挂载 |

## 数据

- 全局：`~/.kolorharness/workspaces.json`、`~/.kolorharness/agent/providers.json`、`~/.kolorharness/agent/skills/`、`~/.kolorharness/plupins/`；内置环境根 `envir/` 当前只包含 `envir/plupins/` 下的三个内置插件（`envir/skills/` 预留但没有内置技能）。
- 工作区：`<workspace>/.kolorharness/chats.db`。表 `chats`（含 `compacted_summary` / `compacted_through_rowid` / `compacted_at`）、`chat_messages`；定时插件把任务保存在 `<workspace>/.kolorharness/plupins/schedule/schedules.db`（旧 `chats.db.scheduled_tasks` 首次自动迁移一次），通知由内置通知插件保存到 `<workspace>/.kolorharness/plupins/notifications/notifications.json`。
- 没有 `round_summaries` / `archived_rounds` / `conversation_meta` / AI.md 注入；首次默认启动会把旧 `~/.kolorcode`/`~/.kolorcore`/`~/.kolorbot` home 迁移到 `~/.kolorharness`，首次打开工作区会把旧 `.kolorcode`/`.kolorcore`/`.kolorbot` 会话与插件数据迁移到 `.kolorharness`。

## 会话运行与 `/compact`

- 每个工作区 runtime：`WorkspaceChatStore` 与每 chat 的 `ChatRuntime`（`AgentPool`、`RunBroker`、`BackgroundBashManager`、`compacting` 锁）；调度器完全在内置定时插件内。
- `POST /api/chat?workspace&chat`：SSE（`text/delta`、`tool/*`、`session/saved`）；`GET /api/run`、`GET /api/stream`、`POST /api/chat/cancel`。
- 每轮上下文：动态技能块 + `<system-compacted-session>` 摘要（如有）+ 当前 chat 压缩边界之后的全部消息。没有自动摘要，只有用户 `/compact`。
- `POST /api/compact?workspace&chat`：无工具 `summaryPool` 把旧摘要 + 新消息顺序分块合并为累计摘要；`WorkspaceChatStore.compactChat` 只存摘要和 rowid 边界，原始 `chat_messages` 全部保留。前端 `/compact` 命令禁用输入并显示摘要卡；`/clear` 与 `/api/clear` 已删除。
- Agent 工具：plupin 的 `<id>_plupin` 命令工具及插件原生工具（通知插件 `send_notification`、定时插件 `schedule_*`）、KolorFrame（root=工作区路径，read/write/list/bash/skills/MCP）；**没有** `search-do` / `read-round`。技能只提供 `SKILL.md` 说明，不再含 do 功能；旧 `do.mjs` 被忽略。
- 技能与插件：`/api/skills*` 只返回技能信息（无 do/settings）；`/api/plupins` + `/api/plupins/:id/settings*` + `/api/plupin-assets/:id/*` 管理独立插件。设置齿轮的「技能与插件」页包含「技能」「插件」两个 tab；BrowserUse 运行时在 `envir/plupins/browseruse/`（`browseruse_plupin`）。
- 通知插件：`envir/plupins/notifications/` 的 `plupin.mjs` 通过 `api.sidebar` 在定时下加「通知」、`api.page` 加页面、`api.tool` 注册 `send_notification`、`api.route` 注册 `/api/plupin-app/notifications/notifications*`；`client.js` 用 `mount(context)` 渲染。核心已移除静态通知 HTML/JS/CSS、`notification-tools.ts` 和 `/api/notifications*`；旧 `chat_notifications` 表不迁移。
- 定时插件：`envir/plupins/schedule/` 的 `plupin.mjs` 用 `api.sidebar`/`api.page` 提供「定时」页，用 `api.tool` 注册 6 个 `schedule_*` 工具，用 `api.route` 提供 `/api/plupin-app/schedule/schedules*`；插件内部有 `ScheduleStore`/`TriggerScheduler`/code worker，通过 `api.host.workspaces()`、`onEvent` 与 `deliverNotice` 管理跨工作区调度。核心已移除 `schedule-*`/`code-task-runner` 源码、静态定时 HTML/JS/CSS 与 `/api/schedules*`。
- 通用插件 UI/路由：`GET /api/plupin-ui` 返回 sidebar/pages 清单；`/plupin-ui/<id>/*` 提供插件浏览器脚本/样式/图标；`/api/plupin-app/<id>/*` 分发 `api.route` 的 JSON handler；`api.host.workspace(id)` / `workspaceForChat(chatId)` / `workspaces()` / `onEvent()` / `deliverNotice()` 提供工作区定位、生命周期后台任务和 notice 投递；`api.httpError` 提供插件路由状态码。
- 系统通知保留 `task` / `next_do` / `task_done`；`wake` / `good_morning` 已不存在。

## 工作区/会话 UI

- `＋ 添加` → `GET /api/fs/directories?path=` 的服务端文件夹选择器（根盘/主目录/上一级/子目录列表/选择此文件夹），不再手输路径。
- `改昵称` → `PATCH /api/workspaces/:id {name}`；`删除工作区` → `DELETE`（只取消登记，不删目录/数据）。
- 会话行 `✎` → `PATCH .../chats/:id {name}`；`×` → `DELETE ...`（删消息和该 chat 的 schedule）；双击/右键仍保留。删除后自动选剩余 chat 或空状态。

## 已清理的旧模块

`src/server.ts`、`src/config.ts`、`src/conversation-session.ts`、`src/long-context.ts`、`src/search-tool.ts`、`src/task-scheduler.ts`、`src/topic-classifier.ts`、`src/topic-projects.ts`、`src/diary-idle.ts`、`src/diary-tools.ts`、`src/heartbeat.ts`、`src/notification-tools.ts` 以及旧包 `packages/kolorbot-conversation`、`packages/kolorbot-memory` 已删除；`src/schedule-store.ts`、`schedule-tools.ts`、`trigger-scheduler.ts`、`code-task-runner.ts` 已移为 `envir/plupins/schedule/` 插件模块，其单测在插件目录运行。`kolorharness-web` 包入口只导出新核心/活跃 API；通知/定时功能由内置插件与 `core.e2e.test.ts` 覆盖。

## 运行

```powershell
pnpm --filter kolorharness-web typecheck
pnpm --filter kolorharness-web test
pnpm web
```

完整 API、实现逻辑、插件开发与边界见根 [README.md](../../README.md) 与 [docs/CODER.md](../../docs/CODER.md)。
