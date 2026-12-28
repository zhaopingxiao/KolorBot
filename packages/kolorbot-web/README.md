# kolocore-web

KolorCore 的 Web 服务与 UI。包名 `kolocore-web`，目录名保留 `kolorbot-web`。

## 入口与核心文件

`src/bin.ts` → `src/main.ts` → `src/core-server.ts` 的 `createKolorCoreServer()`。

| 文件 | 内容 |
| --- | --- |
| `src/core-config.ts` / `src/home.ts` | 全局配置；默认 `~/.kolorcore`，首次默认启动迁移旧 `~/.kolorbot`；**没有** workspace/frameRoot/conversationDbPath |
| `src/workspace-store.ts` | `WorkspaceRegistry`（`<home>/workspaces.json`，登记/改名/删除/去重）+ `WorkspaceChatStore`（`<workspace>/.kolorcore/chats.db`，迁移旧 `.kolorbot`、会话/消息/通知/压缩字段） |
| `src/core-server.ts` | 多工作区/多会话 HTTP + SSE、文件夹选择 API、按 chat 的 AgentPool/RunBroker、无工具 summaryPool、定时交付、通知、模型、技能、skills code 插件 |
| `src/schedule-store.ts` | `scheduled_tasks` 带 `chat_id`，旧 DB 幂等加列 |
| `src/schedule-tools.ts` | 按 chat 归属/过滤 schedule_* |
| `src/trigger-scheduler.ts` | deliver 由 core-server 按 task.chatId 送进所属 chat |
| `src/notification-tools.ts` | 本地 `NotificationSource` union + 最小 `NotificationWriter` 接口 + 可选 chatId |
| `public/index.html` / `app.js` / `styles.css` | 工作区选择/改昵称/删除，文件夹选择 dialog，会话行编辑/删除，`/compact` 摘要卡，定时/通知/技能/模型页 |

## 数据

- 全局：`~/.kolorcore/workspaces.json`、`~/.kolorcore/agent/providers.json`、`~/.kolorcore/agent/skills/`；内置技能在仓库 `inner/skills/`。
- 工作区：`<workspace>/.kolorcore/chats.db`。表 `chats`（含 `compacted_summary` / `compacted_through_rowid` / `compacted_at`）、`chat_messages`、`chat_notifications`、`scheduled_tasks`。
- 没有 `round_summaries` / `archived_rounds` / `conversation_meta` / AI.md 注入；旧 `~/.kolorcore` 首次启动迁移旧 home 与旧工作区 `.kolorbot/chats.db`。

## 会话运行与 `/compact`

- 每个工作区 runtime：`WorkspaceChatStore`、`ScheduleStore`、`TriggerScheduler`、每 chat 的 `ChatRuntime`（`AgentPool`、`RunBroker`、`BackgroundBashManager`、`compacting` 锁）。
- `POST /api/chat?workspace&chat`：SSE（`text/delta`、`tool/*`、`session/saved`）；`GET /api/run`、`GET /api/stream`、`POST /api/chat/cancel`。
- 每轮上下文：动态技能块 + `<system-compacted-session>` 摘要（如有）+ 当前 chat 压缩边界之后的全部消息。没有自动摘要，只有用户 `/compact`。
- `POST /api/compact?workspace&chat`：无工具 `summaryPool` 把旧摘要 + 新消息顺序分块合并为累计摘要；`WorkspaceChatStore.compactChat` 只存摘要和 rowid 边界，原始 `chat_messages` 全部保留。前端 `/compact` 命令禁用输入并显示摘要卡；`/clear` 与 `/api/clear` 已删除。
- Agent 工具：do-skills、`send_notification`、`schedule_*`、KolorFrame（root=工作区路径，read/write/list/bash/skills/MCP）；**没有** `search-do` / `read-round`。
- 系统通知保留 `task` / `next_do` / `task_done`；`wake` / `good_morning` 已不存在。

## 工作区/会话 UI

- `＋ 添加` → `GET /api/fs/directories?path=` 的服务端文件夹选择器（根盘/主目录/上一级/子目录列表/选择此文件夹），不再手输路径。
- `改昵称` → `PATCH /api/workspaces/:id {name}`；`删除工作区` → `DELETE`（只取消登记，不删目录/数据）。
- 会话行 `✎` → `PATCH .../chats/:id {name}`；`×` → `DELETE ...`（删消息和该 chat 的 schedule）；双击/右键仍保留。删除后自动选剩余 chat 或空状态。

## 已清理的旧模块

`src/server.ts`、`src/config.ts`、`src/conversation-session.ts`、`src/long-context.ts`、`src/search-tool.ts`、`src/task-scheduler.ts`、`src/topic-classifier.ts`、`src/topic-projects.ts`、`src/diary-idle.ts`、`src/diary-tools.ts`、`src/heartbeat.ts` 以及旧包 `packages/kolorbot-conversation`、`packages/kolorbot-memory` 已删除；`kolocore-web` 包入口只导出新核心/活跃 API。旧测试随对应模块删除，provider 测试只保留 ProviderStore 单元测试，notification-tools 测试改用内存 stub。

## 运行

```powershell
pnpm --filter kolocore-web typecheck
pnpm --filter kolocore-web test
pnpm web
```

完整 API、验证与边界见根 [README.md](../../README.md) 与 [HANDOFF.md](../../HANDOFF.md)。
