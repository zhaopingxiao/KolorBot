# KolorCore

KolorCore 是一个本地运行的个人 Agent 工作台：用户把本机目录登记为**工作区**，每个工作区下面可以开多个互不干扰的**会话**。Agent 的文件与 bash 工具以当前工作区为根目录，会话本身保存在该工作区的 `.kolorcore/chats.db` 中。

> 内部 npm 包名已改为 `kolocore-*`，`packages/` 目录名暂时还叫 `kolorbot-*` 以避免无谓的路径 churn。默认全局数据目录为 `~/.kolorcore`；首次默认启动会把旧的 `~/.kolorbot` 目录平滑迁移过来，旧 `KOLOR_HOME` 环境变量仍作为显式覆盖兼容。

## 核心模型

### 工作区（Workspace）

- 没有默认工作区。侧栏点 **＋ 添加** 打开服务端文件夹选择器：可浏览根盘、主目录和各级子目录，点选目录后再按「选择此文件夹」登记，不再手输绝对路径。
- 登记表在 `<KOLORCORE_HOME>/workspaces.json`（默认 `~/.kolorcore/workspaces.json`）。只保存目录路径和昵称，不移动、不复制目录。
- 同一目录重复登记会返回原工作区；工作区可在侧栏 **改昵称** 或 **删除工作区**。删除只取消登记、隐藏该工作区，不会删目录，也不会删目录里的 `.kolorcore` 数据。
- 工作区根目录直接作为 Agent 的 `read_file` / `write_file` / `list_files` / `bash` 根目录；不再存在全局固定的 `frameRoot`。
- 从旧版升级时，某个工作区里的 `.kolorbot/chats.db` 会在第一次打开该工作区时整体迁移到 `.kolorcore/chats.db`（已有 `.kolorcore` 时不会覆盖）。

### 会话（Chat）

- 每个工作区可以有任意多个会话；会话列表、消息、通知收件箱和定时任务都由该工作区的 SQLite 文件保存：

  ```
  <workspace>/.kolorcore/chats.db
  ```

- 表：`chats`（含手动压缩摘要、压缩边界）、`chat_messages`、`chat_notifications`、`scheduled_tasks`。
- 不同会话上下文完全隔离；切换会话不会把另一会话的消息装进模型上下文，也不会在会话之间自动共享总结或人设。
- 没有 `main` 这个固定会话。会话 id 是 `chat_<12 位>`；工作区 id 是 `ws_<12 位>`。
- 会话第一条用户消息会自动成为会话标题（前 32 字符）。每个会话行都有明确的改昵称（✎）和删除（×）按钮，双击/右键仍然可用；删除会话会删它的消息和它拥有的定时任务，但不删工作区目录。
- 侧栏顺序：工作区操作下面是 **定时 / 通知**（工作区级），再下面是 **＋ 新会话** 和会话列表；左下角齿轮里是全局的 **技能 / 模型** 两个设置页。没有独立的“会话”导航项，点击会话列表中的任意会话直接回到该会话；技能/模型页面不依赖当前会话。

### `/compact`：手动压缩会话

- 侧栏输入框或消息框发送 **`/compact`** 会触发一次显式压缩，仅作用于当前会话。
- 压缩请求由一个**无工具**的隔离模型调用完成：把上一份压缩摘要（如果有）+ 压缩边界之后的新增消息合并成一份累计摘要；超长对话会按字符预算分块顺序折叠，每块都调用同一摘要模型。
- 新摘要和压缩边界写入当前会话行。之后的新轮次上下文 = `<system-skills>`（如有）+ `<system-compacted-session>` 摘要 + 压缩边界之后的完整消息。**自动/逐轮摘要依然不存在**；只有用户手动 `/compact` 才会产生摘要。
- 原始 `chat_messages` 永远保留在工作区数据库中用于审计；UI 和模型上下文只显示/发送压缩后的摘要卡 + 边界之后的新消息。会话 API 返回 `compactedSummary`、`compactedAt`、`compactedMessageCount` 与可见的 `messages`。
- `/compact` 在会话正在运行或正在压缩时返回 409；空闲时也支持再次压缩（把新增消息并入旧摘要；没有新增消息则 400）。压缩失败（模型调用异常/空摘要）不会改动原会话。
- **`/clear` 指令和 `/api/clear` 已移除**；需要缩短上下文请使用 `/compact`。

### 全局设置（不属于任何工作区）

- 模型提供商：`~/.kolorcore/agent/providers.json`
- 用户技能：`~/.kolorcore/agent/skills/`
- 内置技能：仓库 `inner/skills/`
- 进程配置：host/port、模型环境变量回退、技能目录等；见 `packages/kolorbot-web/src/core-config.ts` 与 `home.ts`。

## 本版明确移除 / 清理

- `wake` / `good_morning` 事件、自动轮次摘要/压缩摘要、AI 设定（`AI.md`、`/self-md-*`、动态头像/名字）、历史页、固定 workspace / conversation 均不再存在于当前入口和 UI。
- `/clear` 指令与 `/api/clear` 路由已移除，替换为手动 `/compact`。
- 已删除不再被调用的旧模块：Web 的 `server.ts`（旧单会话 server）、`config.ts`、`conversation-session.ts`、`long-context.ts`、`search-tool.ts`、`task-scheduler.ts`、`topic-classifier.ts`、`topic-projects.ts`、`diary-idle.ts`、`diary-tools.ts`、`heartbeat.ts`，以及旧包 `packages/kolorbot-conversation`、`packages/kolorbot-memory` 及其依赖和对应旧测试。`kolocore-web` 的包入口现在只导出新核心及相关活跃 API。

**保留的活跃功能**：会话聊天与工具调用、定时触发（once/chain/frequency/code）、通知收件箱、技能系统（do/code 扩展、设置页）、模型提供商管理与选择、后台 bash 任务、技能 code 插件。

## 包结构

| 目录 | 包名 | 作用 |
| --- | --- | --- |
| `packages/kolorbot-web` | `kolocore-web` | KolorCore HTTP API、SSE、工作区注册表、会话存储与 `/compact`、定时触发、通知、技能与模型设置、Web UI |
| `packages/kolorbot-agent-loop` | `kolocore-agent-loop` | Agent 循环、模型客户端、工具调度、KolorFrame 本地工具、MCP |
| `packages/kolorbot-skills` | `kolocore-skills` | SKILL.md 发现、根目录合并、技能摘要与 do/code 入口 |

## 新核心实现（`packages/kolorbot-web/src`）

- `core-config.ts` / `home.ts`：无工作区/会话参数的进程配置；`~/.kolorcore` 默认 home 与旧 home 迁移。
- `workspace-store.ts`：`WorkspaceRegistry`（登记、昵称、删除）、`WorkspaceChatStore`（`chats.db`、消息、压缩边界/摘要、通知）及数据迁移。
- `core-server.ts`：`createKolorCoreServer`，所有 `/api/*` 路由、文件选择 API、按工作区缓存的运行时、按会话缓存的 AgentPool/RunBroker/后台任务管理器、无工具压缩模型池。
- `schedule-store.ts` / `schedule-tools.ts` / `trigger-scheduler.ts`：定时任务 `chatId` 归属；工具只能查看和管理当前会话的任务，到期通知送回所属会话。
- `notification-tools.ts`：最小 `NotificationWriter` 接口 + 可选 `chatId`，会话通知写入工作区通知表。
- `public/index.html`, `public/app.js`, `public/styles.css`：文件夹选择弹窗、工作区/会话管理按钮、`/compact` 摘要卡、聊天、定时、通知、技能、模型页面。

## HTTP API 速查

### 工作区 / 会话 / 文件夹

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/workspaces` | 列出登记的工作区；初始为空数组 |
| `POST /api/workspaces` `{path,name?}` | 登记一个已存在的本机目录；重复路径返回同一个工作区；不存在/非目录返回 400 |
| `PATCH /api/workspaces/:ws` `{name}` | 改工作区昵称 |
| `GET /api/workspaces/:ws` / `DELETE /api/workspaces/:ws` | 读取 / 删除工作区登记（不删目录） |
| `GET /api/fs/directories[?path=<absolute>]` | 服务端文件夹选择器数据：`path,name,parent,root,roots,directories`；供 UI 浏览和选择目录 |
| `GET /api/workspaces/:ws/chats` | 该工作区的会话列表（含消息数、预览、压缩信息、running） |
| `POST /api/workspaces/:ws/chats` `{name?}` | 新建会话；默认名“新会话” |
| `PATCH /api/workspaces/:ws/chats/:chat` `{name}` / `DELETE ...` | 改会话昵称 / 删除会话及其消息和定时任务 |
| `GET /api/conversation?workspace=<ws>&chat=<chat>` | 会话信息 + 可见消息（压缩边界之后）+ 压缩摘要元数据 |

### 会话运行与压缩

| 方法与路径 | 说明 |
| --- | --- |
| `POST /api/chat?workspace=<ws>&chat=<chat>` `{text}` | 开启一轮会话，响应 SSE 事件流（`text/delta`、`tool/*`、`session/saved` 等） |
| `POST /api/chat/cancel?workspace=<ws>&chat=<chat>` | 取消该会话当前运行 |
| `GET /api/run?workspace=<ws>&chat=<chat>` | `{running, run, events}`：轮询状态 |
| `GET /api/stream?workspace=<ws>&chat=<chat>&from=0` | 重连并重放正在运行的事件 |
| `POST /api/compact?workspace=<ws>&chat=<chat>` | 手动压缩当前会话；返回 `{compacted,chat,summary,compactedMessageCount}`。忙碌/正在压缩 409，无新消息 400，模型失败 502 |

每个会话有独立 AgentPool / RunBroker；同一会话同时只能跑一轮（或一次压缩），不同会话可并行。工作区路径变化时工具根随之变化。

### 定时、通知、技能、模型

- `GET /api/schedules?workspace=<ws>[&chat=<chat>&include_completed=1]`；`GET|DELETE /api/schedules/:id?workspace=<ws>`；`POST /api/schedules/:id/(pause|resume)?workspace=<ws>`。`POST` 创建由会话里的 `schedule_create` 等工具完成；每个任务自动带 `chatId`。
- `GET|DELETE /api/notifications?workspace=<ws>[&chat=<chat>]`；`DELETE /api/notifications/:id?workspace=<ws>`。
- 全局：`/api/config`、`/api/providers`（GET/POST/DELETE/模型发现）、`PUT /api/model`、`/api/skill-code`、`/api/skills`、技能详情/设置/资源，以及 `/skill-code/*` 插件脚本。

## 运行与验证

```powershell
pnpm install
pnpm typecheck
pnpm test
pnpm build
pnpm web -- --host 127.0.0.1 --port 3399
# 或者（PowerShell 启停脚本，默认 100.87.104.6:3399；按机器环境改参数）
.\restart.cmd restart -BindHost 127.0.0.1
```

环境变量：`KOLORCORE_HOME`（默认 `~/.kolorcore`，旧的 `KOLOR_HOME` 仍可显式覆盖）、`KOLOR_WEB_HOST`、`KOLOR_WEB_PORT`；模型回退 `KOLOR_API_URL` / `KOLOR_API_MODEL` / `KOLOR_API_KEY`（也接受 `DEEPSEEK_API_KEY`）；`KOLOR_USER_SKILLS_DIR`、`KOLOR_BUILTIN_SKILLS_DIR`。旧 `KOLOR_FRAME_ROOT`、`KOLOR_CONVERSATION_DB` 已无任何新核心消费者。

开发/测试注意：`createKolorCoreServer` 的 `port: 0` 会让 OS 选端口；测试 helper 会自动避开 Node `fetch` 禁止的若干端口。`test/core.e2e.test.ts` 覆盖：品牌与已移除路由、显式工作区/会话、文件夹选择 API、工作区改名/删除、`.kolorcore/chats.db` 路径与隔离、旧 `.kolorbot` 迁移、文件工具根目录、定时任务归属与交付、通知工具、`/clear` 已移除、`/compact` 压缩与上下文边界/原文保留、重启不产生唤醒或自动概括模型调用。

## Bot 原生的下一步设计候选（还未实现）

工作区和会话只是底座；下面这些更贴近 Agent 的“长期主体性”，建议按需讨论后再做：

1. **工作区收件箱**：`<workspace>/.kolorcore/inbox/` 作为人和外部程序投递文件/任务的入口；新文件触发对应会话，AI 在处理完后把产物、结论和未决问题写回收件条目。让工作区本身成为可对话的“活目录”。
2. **会话可分支/回滚**：把一轮对话当作可 fork 的检查点；尝试不同方案不会污染主线，失败分支可保留为“我试过什么”，比单纯清空更符合 Agent 工作习惯。
3. **明确的任务状态而不是聊天记录**：每个会话维护 `intent / doing / blocked / done / next check` 小型状态机；人看状态而不是翻长对话，AI 恢复会话时先读状态再读原始消息。
4. **注意力和主动边界**：给 AI 一个 `attention` 配置，声明允许在什么事件、什么频率、什么静默时段主动通知；没有命中条件就只记录不打扰。这样“主动推送”变成用户可编程的行为，而不是随机打扰。
5. **工作区级权限与信任**：登记目录时选择读/写、允许执行命令、允许访问网络等能力；会话继承工作区权限，敏感目录显式加入拒绝列表（包括 `.kolorcore` 自身数据库）。
6. **能力/记忆分层**：用户把偏好、长期规则显式钉在“常驻指令”里（用户可控），其余只作为可搜索的原始记录；避免模型自动概括悄悄改写事实。
7. **会话交接卡**：跨天或换会话时生成结构化交接（目标、已确认事实、未决问题、下一步），由用户决定是否带入；比隐式长期记忆更透明。

详见 [HANDOFF.md](HANDOFF.md)。
