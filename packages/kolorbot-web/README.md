# kolorbot-web

KolorBot 的本地 Web 服务与前端：**单条长对话 + 每轮摘要 + 可见 epoch + 新定时触发 + 技能 Do + 模型提供商**。当前 `main`（`a8e9e95`，2026-12-19）已经不是旧的多会话/话题日历/MCP 面板版本；完整语义、数据结构和 API 以仓库根 [README.md](../../README.md) 与 [HANDOFF.md](../../HANDOFF.md) 为准。

## 启动

```powershell
cd D:\code\kolorbot
pnpm install
pnpm build
pnpm test
npm run web                 # tsx 直接跑源码（无需先 build）
npm run web:dist            # 构建后跑 dist
npm run web -- --host 127.0.0.1 --port 8080
```

- 默认监听 `127.0.0.1:3399`，无鉴权。`--host 0.0.0.0` 会暴露到所有网卡。
- 无 CLI `--port` 且 `KOLOR_WEB_PORT` 为空时端口回退 `3399 -> 3420 -> 随机空闲端口`；显式端口不回退，`--port 0` 由 OS 选。CLI 参数优先于环境变量。CLI 只支持 `run web`（裸 `--host/--port` 为简写）。
- 没有内置默认模型。启动后打开 Web，在侧栏「模型」添加提供商；或者显式设置三项环境变量 `KOLOR_API_URL` + `KOLOR_API_MODEL` + key 才出现「环境变量 · 模型」回退。
- `restart.cmd` / `scripts/restart.ps1` 默认绑 Tailscale 地址 `100.87.104.6:3399`（不是 127.0.0.1），未给 `-Port` 时按 3399→3420→随机选，用 tsx 跑源码，日志 `logs/kolorbot-web.log`；成功启动后把实际端口写入 `logs/kolorbot-web.state.json`，status/stop/restart 可找到随机端口实例。参数见根 README。

### 关键环境变量

| 变量 | 默认 / 行为 |
| --- | --- |
| `KOLOR_HOME` | `~/.kolorbot`。 |
| `KOLOR_WEB_HOST` / `KOLOR_WEB_PORT` | `127.0.0.1` / `3399`。 |
| `KOLOR_CONVERSATION_DB` | `<home>/agent/conversation-long.db`（不是 conversation.db）。 |
| `KOLOR_USER_SKILLS_DIR` | `<agentRoot>/skills`（默认 `~/.kolorbot/agent/skills`）。 |
| `KOLOR_BUILTIN_SKILLS_DIR` | 仓库 `inner/skills`；发布版 `runtime/inner/skills`。 |
| `KOLOR_FRAME_ROOT` | 只覆盖工具工作区；默认 `<home>/agent/workspace`，不会移动 agentRoot、数据库、技能或人设。 |
| `KOLOR_API_URL` / `KOLOR_API_MODEL` / `KOLOR_API_KEY` / `DEEPSEEK_API_KEY` | 默认空。`KOLOR_API_KEY` 优先；URL+模型+key 三项全齐才有 env 回退。 |
| `BROWSERUSE_VIEW_PORT` / `BROWSERUSE_HEADLESS` | `9223` / `true`。 |

`KOLOR_SKILLS_DIR`、`KOLOR_KOLORBOT_SKILLS_DIR` 不再是 Web 配置字段（`KOLOR_SKILLS_DIR` 只是 `kolorbot-skills` 库默认根）。`KOLOR_WEB_PORT` 接受 0–65535（0=随机），无效值打印 warning 后回退。

## 当前运行形态

- **只有一条对话**（id 固定 `main`）。主聊天 `handleChat` 每次调用 `long-context.ts` 的 `buildLongContext`：`AI.md` 人设 + 轮次摘要（一条 role:user 的 `<system-memory>`）+ 最近 10 轮全文。超过 70 条摘要且无 epoch 边界时裁到最新 20 条。旧逐消息话题判定、话题记忆/日记/心跳/项目工具没有接入主流程。
- **每轮摘要**：独立的 `summaryPool` 调用当前模型，将本轮生成 1–3 句中文摘要写入 `round_summaries`；失败不重试。`compressed_at` 只标历史页，不删全文。
- **技能注入**：每轮普通主上下文把 `skillsRegistry.list()` 生成的 `<system-skills>` 放在首个 user 消息最前面，随后是 `<system-memory>`；不持久化，recall/摘要请求不注入。
- **epoch**：`wake`（服务启动一次，仅有历史时）和 `good_morning`（服务器本地每天 09:00）用只有 `search-do`/`read-round` 的 `recallPool` 开新的可见 epoch（`conversation_meta.visibleFromRound`）。之前的消息/摘要不进普通上下文，但仍可搜/读。`task` 不切 epoch。
- **通知**：对话内的结构化 notice 存成 user role JSON（`task`、`task_done`、`next_do`、`wake`、`good_morning`...）；通知页的 `send_notification` Markdown 是另一张 `notifications` 表。
- **新定时**：`schedule-store.ts` / `schedule-tools.ts` / `trigger-scheduler.ts` / `code-task-runner.ts`；`scheduled_tasks` 在同一个 SQLite 文件。四种 `once|chain|frequency|code`，到期只发 `task` notice 到主对话，忙时跳过。主池工具 `schedule_create/list/get/update/complete/delete`。
- **旧遗留**：`topic-classifier.ts`、`diary-*`、`heartbeat.ts`、`task-scheduler.ts`、`topic-projects.ts`、`buildTopicMessage`、旧 pools 仍在但不启用；`/api/topics*`、`/api/diary*`、`/api/calendar`、`/api/days*`、`/api/heartbeat`、`/api/projects*`、`/api/scheduled*` 等前置统一 `404 "not available in long-conversation mode"`。旧表、旧 helper 与单测残留不代表功能生效。

## 文件导览

| 文件 | 作用 |
| --- | --- |
| `src/server.ts` | 组合根：HTTP/SSE、路由、`handleChat`、`driveTurn`、摘要调度、wake/good_morning、通知；**2778 行，含大量不可达旧 handler**。 |
| `src/long-context.ts` | 分轮、上下文组拼、摘要提示、压缩、可见 epoch、`roundByNumber`。 |
| `src/search-tool.ts` | `search-do`、`read-round`。 |
| `src/conversation-session.ts` / `src/agent-pool.ts` / `src/runs.ts` | `main` 兼容门面 / Agent 池 / RunBroker。 |
| `src/schedule-*.ts`、`trigger-scheduler.ts`、`code-task-runner.ts` | 新定时。 |
| `src/providers.ts`、`model-catalog.ts` | 提供商存储/发现/active，19 个厂商预置、唯一 LLM 类，OpenAI + Anthropic。 |
| `src/do-skills.ts` | 加载技能目录的 `do.mjs`，生成 `<skill_id>_do` 与设置页。 |
| `src/config.ts`、`main.ts`、`commands.ts`、`port.ts` | 配置、CLI、端口。 |
| `src/heartbeat.ts`、`task-scheduler.ts`、`topic-projects.ts`、`diary-tools.ts`、`diary-idle.ts`、`topic-classifier.ts` | 遗留/停用模块。 |
| `public/index.html`、`app.js`、`styles.css` | 当前 UI。`app.js` 仍有很多旧话题/项目/旧日程死函数，无 DOM/无调用。 |

## 当前 UI

侧栏：品牌 → agent 卡片（点击/Enter/Space 打开对话）→ 历史 → 定时 → 通知 → 技能 → 模型。无独立「对话」按钮、无项目页、无 Agent 设定页、无日历历史；`#/agent` 会被改成 `#/chat`，未知 hash 回落 chat。

| 页面 | hash | 说明 |
| --- | --- | --- |
| 对话 | `#/chat` | 显示 `/api/conversation.messages` 的当前可见 epoch 全部消息（不按今天过滤）；流式 Markdown、折叠工具卡、停止/重连/单槽排队、自动跟随滚动；标题固定「对话」。 |
| 历史 | `#/tasks` | 调 `/api/tasks`：**轮次摘要列表**（最新在前，第 N 轮、user/time、dayKey、「压缩概括」徽标），不是日历；不能从 UI 点开全文。 |
| 定时 | `#/schedule` | 新 trigger 列表/状态/次数/冷却；刷新、暂停/继续、删除。**无创建/编辑表单**，只让 AI 调 `schedule_*`。 |
| 通知 | `#/notifications` | Markdown 通知列表；刷新/单删/清空。当前 source=chat。 |
| 技能 | `#/skills` | 一个 Agent Skill 组（用户 + 内置）；Do 徽标、SKILL.md 详情、设置齿轮。 |
| 模型 | `#/models` | 协议（厂商集成/OpenAI v1/代码接入）、厂商、URL、key、代码文本框；提供商列表、刷新/删除、模型 chips；仅 LLM。 |

- 输入 `/` 补全当前只有 `/clear`、`/self-md-update`、`/self-md-tell`。`/clear` 是前端拦截 `POST /api/clear`，不送给模型；其他客户端直接发 `/clear` 当普通消息。`/update-daily-memory` 已不在补全，server 也不再解析。
- 插件 API `window.KolorBot`：`getConversation/getMessages/getModels/selectModel/getPersona/getAvatar/getState/subscribe/on/sendMessage/navigate/openPage/closePage/addStyle/addScript/setGlobal`，`version:'1.0'`。详见根 README。
- 移动端 ≤900px：左侧抽屉、汉堡/遮罩/Esc 关闭、16px 输入框。
- **静态资源必须加入 `server.ts` 的 `STATIC_FILES`/`CONTENT_TYPES` 白名单**；`public/icons/computer.svg` 存在但未在白名单。`/skill-code/:id/*` 是动态技能文件分支。

## 主要 HTTP API（完整见根 README）

- 对话/运行：`GET /api/config`、`GET /api/conversation`、`POST /api/chat`（`{text}` 或 `{notice:{type:'notice',name,about}}`，`autoNext?`）、`POST /api/chat/cancel`、`POST /api/clear`、`POST /api/message`。
- 历史/摘要：`GET /api/tasks`（轮次摘要，不是定时任务）。
- 定时：`GET /api/schedules[?include_completed=1]`、`GET|DELETE /api/schedules/:id`、`POST /api/schedules/:id/{pause,resume}`。
- 通知：`GET|DELETE /api/notifications`、`DELETE /api/notifications/:id`。
- 模型：`GET|POST /api/providers`、`DELETE /api/providers/:id`、`POST /api/providers/:id/models`、`PUT /api/model`。
- 人设：`GET /api/agent`、`GET /api/agent/avatar`；旧记忆：`GET|PUT /api/memory`。
- 技能：`GET /api/skills`、`GET /api/skills/:id`、`GET /api/skills/:id/settings`、`POST /api/skills/:id/settings/:action`、`GET /api/skill-assets/:id/*`、`GET /api/skill-code`、`GET /skill-code/:id/*`。
- `main` 兼容：`GET|POST /api/sessions`、`GET|PATCH|DELETE /api/sessions/:id`、`GET /api/sessions/:id/{export,run,stream}`、`POST /api/sessions/import`、`POST /api/sessions/:id/reset`、`PUT /api/sessions/:id/context`、`PUT /api/sessions/:id/topic`（no-op）。
- **已 404 的旧路由**：`/api/topics*`、`/api/diary/*`、`/api/calendar`、`/api/days/*`、`/api/heartbeat`、`/api/projects*`、`/api/scheduled*`；源码里的旧 handler 不可达。

## 测试 / 开发注意事项

```bash
pnpm --filter kolorbot-web build
pnpm --filter kolorbot-web test     # 当前 95 个测试（19 文件）
```

- 本包 95 个测试包括：config 4、long-context 11、search-tool 5、schedule-tools 5、schedule.e2e 2、trigger-scheduler 8、providers 16、conversation.e2e 22 等；全部离线 mock，无浏览器自动化。
- 旧模块单测（heartbeat/task-scheduler/topic-projects/topic-classifier/diary-tools）仍绿，但主 server 不启动旧心跳/旧定时调度，旧 API 404；不要用它们证明旧架构在运行。
- `conversation.e2e` 的 `tempApp` 现在使用真实的分离布局（agentRoot=`<home>/agent`、frameRoot=`<agentRoot>/workspace`、AI.md 在 agentRoot），覆盖 `/self-md-*` 写真实 AI.md、技能注入、头像相对 agentRoot、无工具摘要；启动 wake / 09:00 定时器仍缺真实时间 e2e。
- 改 `public/app.js` 后至少手测：发送/流式、切页、刷新重连、取消、滚动、Markdown、导航、`/clear`、模型切换、技能设置、历史/定时/通知页。
- 已修复的 review 项与仍存限制（旧模块/旧 UI 死代码保留、docs 旧截图等）见根 [HANDOFF.md](../../HANDOFF.md) 第 6 节。
