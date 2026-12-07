# KolorBot 项目交接

> 项目路径：`D:\code\kolorbot`
>
> 最后更新：2026-11-21
>
> 当前版本：**0.4.0**
>
> 代码仓库：https://github.com/zhaopingxiao/KolorBot.git（origin/main）
>
> 代码基线：当前 `origin/main`（具体提交见 `git log`）
>
> 当前状态：`pnpm build` / `pnpm test` 全部通过（145 个测试），单对话 + 话题驱动；Windows 单文件 release 已更新。

## 1. 这个项目是什么

KolorBot 是一个本地运行的 Node.js 智能体运行时，配一个轻量 Web 聊天界面。

- 只使用用户在「模型」页添加的语言模型，可自动发现模型；没有内置默认模型。
- 整个应用只有一条对话，按话题划分为 `topics` / `segments` / `messages`。
- 模型消息先做话题判定；切换话题会新开 segment，模型上下文只取当前 segment。
- 技能遵循 Claude `SKILL.md`，支持三组技能目录；带 `do.mjs` 的技能会注册 `<skill_id>_do({ command, args })` 工具。
- 记忆由 `AI.md`、`agent/memory/<slug>.md` 话题主文件和 `agent/memory/segment/<YYYY-MM-DD-HH-mm>.md` segment 文件组成。
- Web UI 白色极简风，支持桌面和移动端抽屉。
- 有 Windows 单文件发布版，内置 Node/runtime，空目录可运行。

不是多用户服务器：没有鉴权，默认只监听本机；`bash` 工具不沙箱，只适合本机可信环境。

## 2. 目录与包

```text
D:\code\kolorbot\
├── packages/
│   ├── kolorbot-agent-loop/     # 主循环 + frame/ 本地工具
│   ├── kolorbot-conversation/   # topics / segments / messages
│   ├── kolorbot-skills/         # SKILL.md / do.mjs 发现
│   ├── kolorbot-memory/         # AI.md、时间戳话题记忆、注入块
│   └── kolorbot-web/            # Web 服务、SSE、AgentPool、话题判定、前端、CLI
├── scripts/restart.ps1          # 启停脚本（restart.cmd 调用）
├── restart.cmd
├── inner/skills/browseruse/     # 内置浏览器 do 技能
├── docs/                        # UI 截图
├── README.md
├── HANDOFF.md
├── pnpm-workspace.yaml / pnpm-lock.yaml
├── tsconfig.base.json / tsconfig.dev.json
├── LICENSE                      # MIT
```

Electron 桌面端原在仓库外 `D:\code\kolorbot_windows_desktop`，已按要求删除，暂停使用。

- 数据目录默认 `~/.kolorbot`（`KOLOR_HOME` 可覆盖）；环境变量仍是 `KOLOR_*`，类名仍是 `KolorAgent` / `KolorFrame`。包名已是 `kolorbot-*`，不要随意改回。

## 3. 当前架构

### 3.1 Agent loop（`kolorbot-agent-loop`）

- OpenAI 兼容流式客户端，手写 SSE 解析，支持 text / reasoning / tool-call 增量。
- 工具调度：有界并行池、独占屏障、按模型顺序提交结果、取消时补齐未执行调用。
- 上下文校验：每个 assistant `toolCalls` 必须有对应 tool 结果。
- 本地工具与 do 技能工具；不再连接 MCP。
- 事件流、取消、超时、`concludeTurn`、上下文导入导出。
- 本地工具：文件读写、bash、后台 bash、技能读取、`read_image`。`read_image` 会把图片附到下一次模型请求；不支持视觉的模型自动降级。
- 后台 bash：`bash({ wait: true })` 立即返回任务名（首个命令参数 + `_2`/`_3`），后台输出由 `read_bash_output` 读取，`stop_bash` 停止；最多 8 个同时运行，重启不保留。完成时通过 Web 会话通知 AI。
- `KOLOR_SYSTEM_PROMPT` 描述：话题组织、`get-topic-list` / `get-day-do` / `get-topic-do` 可读、`write_topic_note` 等写入只在整理任务启用；普通聊天不要写话题记忆。

### 3.2 单对话与话题（`kolorbot-conversation`）

- SQLite `node:sqlite`，默认 `~/.kolorbot/agent/conversation.db`（`KOLOR_CONVERSATION_DB` 可覆盖）。
- 表：`topics` / `segments` / `messages`。
- 整个应用只有一条对话；切换话题开新 segment，UI 在 segment 之间显示话题分割线。
- `messages.data_json` 保存完整 `AgentMessage`（含 toolCalls / tool 结果），UI 与模型共用同一份数据。
- `SingleConversation` 适配层把单对话包装成旧 session 形状，id 固定 `main`，供 `RunBroker` / `AgentPool` 兼容使用。

### 3.3 话题判定与上下文

- 每条普通用户消息调用一次 `classifyTopic()`：`continue` / `switch` / `new`；失败一律 continue。
- 明确任务指令（`looksLikeNewTask`）会把当前话题和长历史从判定输入中隐藏，强制按消息本身选择 new/switch；`继续/刚才/这个/再` 等 follow-up 保留上下文。
- 新话题创建/复用 topic，开始新 segment，`pool.disposeSession('main')`。
- 模型上下文只包含当前 segment；切回旧话题也开新 segment，不恢复该话题旧消息。
- 新 segment 第一条注入：
  - `<system-memory>`：AI.md + `agent/memory/<slug>.md` 话题主文件；
  - `<system-last-message>`：上一 segment 最后 10 条 user/assistant 文本。
- 同一 segment 内只有 AI.md 变化才重新注入记忆。
- 重置 `/api/sessions/main/reset` 清空消息/segment，保留话题与记忆文件。

### 3.4 记忆（`kolorbot-memory`）

#### AI.md 固定格式

`<agent>/AI.md`，默认 `~/.kolorbot/agent/AI.md`。固定头部：

```markdown
# 名字
## head-image
> 头像路径
```

- 第一行 `#` 后是名字。
- `## head-image` 下一行 `>` 后是头像路径。
- 相对路径按 agent 解析，也支持绝对路径 / `file://`；远程 `http(s)` 头像由 UI 直接加载。
- 下面继续写性格、自我认知等；整个文件上限 1 MiB，超过会截断注入。
- `parsePersona()` 解析出 `name` / `headImage`；`MemoryStore.self()` 返回这两个字段。
- 当前主实例没有 AI.md，所以 agent 卡片显示回退名 `KolorBot`、无头像。
- `/self-md-update`、`/self-md-tell ...` 的提示词已要求按这个固定头部写入。

#### 话题记忆文件

- 话题主文件：`agent/memory/<slug>.md`。
  - 只放可复用事实、状态、决定、待办；`<system-memory>` 使用主要话题的这个文件。
  - `write_topic` 写这个文件；`write_topic_note` 会同时更新所有涉及话题的主文件。
- Segment 文件：`agent/memory/segment/<YYYY-MM-DD-HH-mm>.md`。
  - 每个 segment 一条，文件名时间是该 segment 最后一条消息的完成时间，不是整理时间。
  - 只写“做了什么、结果、进展”，不写关键事实，不写 `# 日期` / `## 话题` / `### HH:mm`。
  - 同一天多个片段在话题页按 `### 片段 N · HH:mm` + `---` 分隔显示。
  - 旧 `agent/daily` 日记格式不再使用。
- 新 segment 的 conversation 元数据有 `topics`：主要话题在第一项，后面是整理时识别出的所有涉及话题；UI 分割线仍只显示主要话题。
- `get-day-do({ date? })`：读取当天所有 segment 文件，按时间排序。
- `get-topic-do({ slug })`：读取指定话题主文件和最近 10 个涉及该话题的 segment 文件。
- `get-topic-list()`：列出所有话题，标记当前 segment 的主要话题。

#### 整理任务

- **切换话题自动整理（2026-11-18）**：上一 segment 关闭后，将其对话记录交给独立的整理 Agent（`diary-<uuid>`，独立 `AgentPool`，`context = []`），不占用主对话、不复用主 Agent 上下文。
- **跨天强制分段**：同一话题跨本地日期时，第二天第一条普通消息会强制新开 segment；上一天 segment 被关闭并进入整理队列。
- 整理工具是 `write_topic_note({ content, topics })`：`content` 写 segment 文件，`topics` 是 `{ slug, main }` 数组，包含主要话题和所有涉及话题的完整新主文件。
- 每个 segment 单独整理；服务端绑定当前 segment、主要话题和最后消息时间。
- 整理 Agent 先调用 `get-topic-do`，再更新所有涉及话题；segment 的 `topics` 写入数据库。
- 任务完成后上下文丢弃，只保留 segment 文件、话题主文件和 `diary_at`。
- 10 分钟静默仍作为兜底；主对话每轮结束后还会扫描除当前 segment 外的 pending segment，补做切换时漏掉的整理。
- 历史页补写、UI `/update-daily-memory` 也走独立整理 Agent（`/api/diary/organize`）。

### 3.4.1 心跳

- 默认周期：上一次心跳或用户任务完成后 **50 分钟**；每轮普通 `/api/chat` 在 finally 里调用 `heartbeat.noteActivity()` 重排。
- 状态持久化在 `conversation.db` 的 `conversation_meta`，key 为 `heartbeat`；重启后继续。
- 心跳使用独立的 `heartbeatPool`，上下文为空，不写主对话；只保留文件/工作区改动和任务表变化。
- 每次心跳：
  1. 读取 `checkedAt`（上一轮心跳开始时间；没有则退回 `lastAt` 或 50 分钟前）到现在的所有新用户/助手消息，按原话题整理成 delta；
  2. 需要持续跟进的事项用 `heartbeat_task_add` 加到对应话题的 `topic_tasks`；一次性问答、已完成事项不加；
  3. 用 `heartbeat_tasks` 重新读取**所有话题**的任务列表，按 `position` 顺序跟进；
  4. `heartbeat_task_update` 标记 `in_progress` / `done` / `blocked` / `cancelled`；done 必须有验证结果，blocked 必须写具体阻塞；
  5. 成功后才把 `checkedAt` 推到本轮开始时间；失败不推进，下轮重试。
- 任务状态：`pending`、`in_progress`、`done`、`blocked`、`cancelled`。`pending`/`in_progress` 是活动队列，`blocked` 单列，不自动重试；`done`/`cancelled` 默认不显示。
- 旧的 `heartbeat_time` / `heartbeat_break` 和“把离目标最近的一次心跳移到目标时间”的逻辑已移除；不再读取 `~/.kolorbot/agent/HEARTBEAT.md`。

### 3.4.2 定时任务

- `topic_tasks.kind = 'scheduled'`，`due_at` 保存一次性本地时间对应的 ISO；普通跟进任务是 `kind = 'followup'`。
- AI 用 `heartbeat_task_schedule({ topic, title, detail, date?, time })` 创建；`date` 省略时今天，时间已过则明天。
- `ScheduledTaskScheduler` 独立定时器，到点把任务标 `in_progress`，用 `scheduledPool` 只执行该任务；agent 必须回写 `done` / `blocked`，没回写则自动标 blocked。
- 与普通心跳冲突时定时任务优先：心跳在 `hasDueTask(60s)` 或定时任务 `isRunning()` 时直接让路；定时任务发现心跳在跑则 1 分钟后重试。
- 服务重启时把残留的 `in_progress` 定时任务标 blocked，避免永久卡住。
- 任务页「任务」按话题列出所有任务（含 done/cancelled），点话题看全部任务，可手动删除；删除会刷新定时器。

### 3.5 技能与 Do（`kolorbot-skills`）

只保留 Agent Skill：

| 组 | 目录 | 说明 |
| --- | --- | --- |
| Agent Skill | `<home>/agent/skills`（`KOLOR_USER_SKILLS_DIR`） | 侧栏「技能」唯一展示区 |

- `SkillsRegistry` 只注册 `user` 根；`KolorFrame` 的 `skillsRoot` 也指向 `<home>/agent/skills`，不再读取 `<home>/skills`、`<repo>/inner/skills`、`~/.agents/skills`。
- Web 技能页（侧栏「技能」）只显示 Agent Skill；Kolorbot Skill / 通用 Agent Skills 两组已从页面和 API category 移除。
- 按 `<目录>/<id>/SKILL.md` 读取；技能目录的 `do.mjs` 导出 `activate(api)`，AI 得到 `<skill_id>_do({ command, args })`。
- Web 技能页的 Do 技能显示 **Do** 标识；详情显示 SKILL.md。
- `api.settings({ load, actions })` 注册设置页；注册后技能条右侧出现 `icons/setting.svg` 齿轮。`load` 返回 images/links/actions，POST 动作后刷新。
- BrowserUse/DeepSeek 等设置页只在对应技能放进 `agent/skills` 后出现。
- MCP 功能已移除：不再读取 `kolor.json`，不再有 MCP 页面/API/工具。

### 3.6 提供商与模型

- Web「模型」页：选择协议（厂商集成 / OpenAI v1 / 代码接入）。
- 当前只支持大语言模型。
- 厂商集成来自 `model-catalog.ts` 的预置表（Anthropic、MiniMax、DeepSeek、Moonshot、智谱、通义、xAI、Gemini、火山、混元等）；兼容 OpenAI v1 的厂商只预填 endpoint，不写专用适配。
- 在厂商集成中选择 Anthropic 后走 `llm/anthropic.ts` 的 Messages API：system 顶层化、tool_use/tool_result 转换、SSE 增量与 usage 解析。
- 代码接入保存 `code` 字段，接口约定见 README；运行时尚未执行。
- 存储 `~/.kolorbot/agent/providers.json`，key 只存在本地文件，API 只返回 `hasKey` + 末四位。
- 选择模型是全局的；切换后下一轮生效，运行中的 turn 不受影响。
- 没有内置默认模型；只有显式设置 `KOLOR_API_URL` + `KOLOR_API_MODEL` + key 才出现环境变量回退项。

### 3.7 运行中的 turn（`RunBroker`）

- turn 在服务端 `RunBroker` 里跑，`/api/chat` 只是接线 + SSE 镜像。
- 断开页面/刷新只移除监听，回来通过 `/api/sessions/main/stream?from=N` 回放。
- 同一 `main` 同时只允许一个 turn；重复 POST 返回 409，客户端自动 attach 正在运行的轮次。
- 取消走 `/api/chat/cancel`，服务端发 `run/cancelled` 后正常结束。
- 回放缓冲上限 4MB，超出后 `truncated: true`。
- 重置/删除会丢弃运行中的 turn，不写回旧上下文。

### 3.7.1 外部消息 + 回调（2026-11-17）

`POST /api/message` 给外部系统用：

```json
{
  "message": "需要 AI 处理的消息",
  "callbackUrl": "http://127.0.0.1:9000/hook"
}
```

- 成功启动返回 202，AI 忙（Web 轮次/整理任务/另一个外部消息）返回 409，不排队。
- 内部调用本机 `/api/chat`，所以话题判定、记忆注入、历史落库都照常。
- `callbackTurnBusy` 在发响应前同步置位，避免两个 `/api/message` 在内部 run 注册前同时通过。
- 回调事件：
  - `context`：每个 assistant 文本段，字段 `context`/`text`/`sequence`/`at`/`last: false`；
  - `done`：`last: true`/`status`/`text`/`contexts`/`at`（取消时 `status: "cancelled"`）；
  - `error` / `busy`：终态回调，同样带 `last: true`。
- 回调按顺序 POST，10 秒超时；失败只记日志，不中断 AI。
- 只接受 `http:`/`https:` callback；没有 SSRF 防护，只适合可信环境。

### 3.8 Web UI（当前）

`packages/kolorbot-web/public/` 是纯静态 HTML/CSS/JS。

- 侧栏：
  - 顶部 KolorBot logo；
  - 一条分割线：上方 **对话、本机**；下方 **agent 卡片、模型、任务、历史、技能**；
  - **agent 卡片**在分割线下、模型上方：左侧圆形头像（来自 AI.md `head-image`，缺失显示名字首字），右侧名字；整张卡片可点击进入 Agent 页；
- Agent 识别：
  - 名字来自 AI.md 第一行 `# 名字`；
  - 头像通过 `/api/agent` + `/api/agent/avatar` 提供；
  - 没有 AI.md / 没有名字时回退 `KolorBot`。
- 顶部标题：
  - 历史入口在侧栏「历史」；对话页标题不再显示历史图标；
  - 技能 / 模型 / Agent 页不显示这个图标。
- 对话页：
  - 标题显示当前话题显示名；显示名也用于聊天/历史分割线；
  - 只渲染本地日期为今天的消息，历史记录看「历史」页；
  - AI 自然结束、非手动停止，且最后一条 assistant 内容为空或停在 tool 结果后没有最终 assistant 时，自动以用户消息发送 `Next.`；自动请求本身不再次触发；
  - 后台任务完成时，空闲立即发送 `<任务名> has done.`，AI 运行中则排队到本轮结束；完成通知优先于同一边界的 `Next.`；
  - 右侧不再显示「N 条消息 · 时间」或话题 pill，标题下只显示相对时间；
  - 空对话显示大标题「今天有什么可以帮到你？」；
  - 输入框大圆角、白色卡片、阴影，发送按钮为蓝色圆形 `↑`；
  - 输入 `/` 弹出指令补全：`/self-md-update`、`/self-md-tell`、`/update-daily-memory`，点击自动填充；`/self-md-tell` 会补空格；
  - 2 秒轮询只在会话签名变化时重建消息列表，重建时保留当前滚动位置；外部 `/api/message` 启动的轮次也会在 2 秒内被 Web 接上；
  - 只有离底部一行以内才自动跟随新内容。
- 历史页（原话题页）：
  - 标题和图标改为「历史」+ `icons/history.svg`（日历）；
  - 不再显示话题列表，直接显示所有话题合并后的全部月份日历；
  - 点日期进入当天全部话题的聊天记录 + 当天记忆；
  - 聊天片段分隔线显示圆角话题名徽标和加深的时间徽标（如 `打招呼` + `08:27`）；
  - 日历日期来自对话 segment；日期切换时重置滚动位置。
- Agent 页（`#/agent`，点击侧栏 agent 卡片进入）：
  - 顶部「设定」只显示名字、AI.md 大小和 `/self-md-update` / `/self-md-tell` 提示；
  - 不再显示 AI.md 预览、路径、固定格式或刷新；
  - 下方「运行在」只有本机一项，名字为主机名；
  - 「连接的设备」「连接的 Agent」暂时留空，作为后续入口。
- 模型页：提供商列表、添加、刷新模型、删除、当前模型选择。
- 技能页：只显示 Agent Skill；Do 标识、技能详情。
- 本机页：设备信息（主机名/系统/架构/CPU/内存/运行时间/版本/数据目录/模型配置）+ 连接的 Agent 列表（仅本机）。
- 移动端 ≤900px：左侧抽屉、遮罩、Esc 关闭、输入框 16px 字号。

### 3.9 Windows release

- 单文件：`D:\code\kolorbot_windows_release\KolorBotMain.exe`。
- 内置 packages + Node + npm + public + inner；首次运行解压 `runtime/`、创建 `logs/`。
- 打包脚本：`D:\code\kolorbot_release_build\build.mjs`。
- 打包前需要把源码 `packages/kolorbot-web/public` 和 `inner/` 复制到 `staging/`；当前构建脚本会读取 `staging/public`。
- 当前 release：
  - 版本 0.4.0
  - 大小 136,422,912 bytes
  - SHA256 `8FB4CDF6A2D5AF22371582AA2BCF3DC3B66E15DB6732325538CB66E4F7A5B366`
- 运行中的 `KolorBotMain.exe` 会锁住输出文件；打包前先关闭旧进程，或先改名旧 exe 再构建。
- 未显式指定端口时，CLI、release 和 `restart.cmd` 都按 **3399 → 3420 → 随机** 选择；显式 `--port` / `KOLOR_WEB_PORT` 不回退。

### 3.10 Electron 桌面端（已删除，暂停使用）

- 原路径：`D:\code\kolorbot_windows_desktop`；2026-11-22 已按要求删除，需要时再重建。
- 原行为：启动 release、3399 → 3420 → 随机、关闭到托盘。当前不再维护。

### 3.11 Skill code 网页插件

- 技能目录下 `code/index.js` 是浏览器 ES module 入口；可以相对 import `code/` 内其他文件。
- Web 加载页面时请求 `GET /api/skill-code`，动态 import 每个入口并调用 `export default function activate(kb)`。
- 服务端 `GET /skill-code/<skill-id>/<file>` 只读 skill 的 `code/` 目录，做了路径穿越检查。
- 浏览器 API：`window.KolorBot`，含 `getConversation`、`getMessages`、`sendMessage`、`subscribe`、`on`、`openPage`、`navigate`、`addStyle`、`addScript`、`setGlobal`。
- `sendMessage` 直接走 `/api/chat` SSE，插件页面可实时显示 text/tool/turn 事件。
- 示例插件已删除，不再内置；安装方式仍是 skill 目录下放 `code/index.js`。
- 技能代码属于本地可信代码；不要安装不可信 skill。

## 4. 数据文件

```text
~/.kolorbot/
├── memory.json           # 自动整理开关
└── agent/
    ├── providers.json    # 模型提供商 / active 模型 / key
    ├── conversation.db   # topics / segments / messages / topic_tasks
    ├── skills/           # Agent Skill
    ├── AI.md             # 固定头部 + 性格/自我认知
    ├── memory/
    │   ├── <slug>.md                  # 话题主文件
    │   └── segment/<YYYY-MM-DD-HH-mm>.md
    └── workspace/        # 文件/bash 工具根；assets/、projects/ 等
```

- `KOLOR_FRAME_ROOT` 可改 agent 的 workspace 根目录。
- AI.md、memory/ 里的 Markdown 都是普通文件，可直接编辑/备份。
- 2026-11-17 起默认数据目录从 `~/.kolor` 改为 `~/.kolorbot`；现有数据已迁移，旧目录备份在 `C:\Users\jiayi\.kolor.backup-20261117-190135`。应用不再读取旧目录。
- 2026-11-28 起 `workspace/` 改名为 `agent/`；`assets/`、`projects/` 等移入 `agent/workspace/`，`AI.md`、`conversation.db` 留在 `agent/`。技能现在只读取 `agent/skills`；旧的 `~/.kolorbot/skills`、`~/.agents/skills` 和内置技能目录不再加载。代码不再做自动目录迁移；以后只改读取路径。
- 2026-12-03 起 `agent/topic/<slug>/` 改为 `agent/memory/<slug>.md` + `agent/memory/segment/`；旧数据已手动迁移并备份。
- 用户曾手动清空数据：数据库缺数据、话题 404、记忆为空都不是 bug。

## 5. HTTP API 概览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/config` | 配置、当前模型、状态 |
| GET/POST | `/api/providers` | 提供商列表 / 添加并识别模型 |
| DELETE | `/api/providers/:id` | 删除提供商 |
| POST | `/api/providers/:id/models` | 重新识别模型 |
| PUT | `/api/model` | 切换当前模型 |
| GET | `/api/conversation` | 当前单对话的 topics / segments / messages |
| GET/PUT | `/api/memory` | AI.md + 旧日记兼容数据；PUT 切换自动整理（UI 已不用） |
| GET | `/api/heartbeat` | 心跳 nextAt / lastAt / checkedAt / scheduledNextAt / 活动任务 |
| GET | `/api/tasks` | 有任务的话题及任务计数 |
| GET | `/api/topics/:slug/tasks` | 某话题的全部任务 |
| DELETE | `/api/tasks/:id` | 手动删除一条任务（并刷新定时器） |
| GET | `/api/agent` | Agent 名字、头像路径、`avatarUrl` |
| GET | `/api/local` | 本机设备信息 + 本机 Agent 列表 |
| GET | `/api/agent/avatar` | 读取 AI.md 指向的本地头像文件 |
| GET | `/api/calendar` | 所有话题合并后的对话日历 |
| GET | `/api/days/:date` | 某天所有话题的聊天片段和记忆 |
| GET | `/api/topics` | 话题列表 |
| GET | `/api/topics/:slug` | 话题记忆 + 日历 |
| GET | `/api/topics/:slug/days/:date` | 某天该话题的聊天/记忆 |
| POST | `/api/topics/:slug/days/:date/diary` | 补写某天记忆 |
| POST | `/api/diary/organize` | 所有未整理片段交给独立记忆 Agent（202） |
| GET | `/api/sessions/:id/run` | 运行中/刚结束 turn 状态 + 缓冲 |
| GET | `/api/sessions/:id/stream?from=N` | SSE 回放 + 实时事件 |
| POST | `/api/sessions/:id/reset` | 重置上下文 |
| GET | `/api/sessions/:id/export` | 导出 JSON |
| POST | `/api/sessions/import` | 导入 |
| GET | `/api/skills` | 技能列表 + 分组/categories + 签名 + hasDo/doCommands |
| GET | `/api/skills/:id` | 技能详情 |
| GET | `/api/skills/:id/settings` | do 技能设置页数据 |
| POST | `/api/skills/:id/settings/:action` | 执行设置动作 |
| GET | `/api/skill-assets/:id/*` | 技能设置页图片 |


| POST | `/api/chat` | SSE 聊天；turn 在 broker 里跑 |
| POST | `/api/chat/cancel` | 取消当前轮次 |
| POST | `/api/message` | 外部消息 + callbackUrl；202/409；AI context 回调 |

静态资源白名单在 `server.ts` 的 `STATIC_FILES`；新增 public 文件（例如图标）必须同时加路由和 MIME，否则打包后会 404。

## 6. 运行与测试

要求 Node.js >= 22.5（`node:sqlite`）、pnpm 10。

```powershell
cd D:\code\kolorbot
pnpm install
pnpm build
pnpm test
npm run web       # 默认尝试 3399 -> 3420 -> 随机
```

重启主服务：

```powershell
.\restart.cmd
```

当前测试：

```text
pnpm test  ✅ 145/145
  kolorbot-agent-loop 61
  kolorbot-conversation 8
  kolorbot-skills     9
  kolorbot-memory     11
  kolorbot-web        56
```

UI 没有自动化浏览器测试。改 `public/app.js` 后至少手测：发送/流式、话题切换、刷新重连、取消、滚动、Markdown、agent 卡片、指令补全、设定页。

## 7. 关键约束 / 容易踩的坑

1. **工具调用与结果必须成对**，否则 `validateAgentContext` 拒绝。
2. **本地工具名无前缀**（`read_file` 等），do 技能工具名是 `<skill_id>_do`。
3. **每条普通消息都会话题判定**；切换话题新开 segment，旧消息不进模型上下文但 UI 保留。
4. **记忆写入有门禁**：`write_topic_note` 只在整理任务启用；普通聊天不要写。
5. **跨本地日期强制新 segment**：第二天第一条普通消息会关闭前一天 segment 并触发整理。
6. **AI.md 头部固定**：`# 名字` → `## head-image` → `> 头像路径`；改格式会导致名字/头像解析不到。
7. **头像服务只读本地图片**：路径相对 agent 或绝对路径；扩展名限 png/jpg/jpeg/webp/gif/svg；`http(s)` 直接交给 `<img>`。
8. **agent 卡片和 Agent 页依赖 `/api/agent` + `/api/memory` + `/api/local`**；没有 AI.md 时显示回退名 `KolorBot`，不是错误。
9. **历史入口只在侧栏「历史」**；对话标题不再显示历史图标。
10. **对话轮询不能强制滚底**：`loadConversation` 用签名跳过无变化重建；有变化时 `renderMessages(false)` 保留位置。
11. **`/api/memory` 仍保留旧日记后端**，但 Agent 页不再展示日记；自动整理开关目前只能通过 API/`memory.json` 修改。
12. **Agent 页面 key/hash 是 `agent`（`#/agent`）**；旧 `memory` 页面已移除，不要因为看到 `/api/memory` 就加回旧设定 UI。
13. **没有内置默认模型**；`/api/chat` 缺 provider 会 400。环境变量回退需要 URL + model + key 三个都齐。
14. **run 不在请求里**：SSE 断开不停 turn；要停只能 `/api/chat/cancel`；同一 main 同时只有一个 turn。
15. **reset/delete 会丢弃运行中的 turn**，不会写回旧上下文。
16. **`bash` 不沙箱**；文件工具限制在 `frameRoot`。
17. **`--host 0.0.0.0` 会暴露无鉴权 UI**。
18. **静态资源必须进 `STATIC_FILES`**；只放 public 不会自动可访问。
19. **打包前关掉运行中的 exe**，否则 copyfile EBUSY。
20. **测试数不要写回旧值**：当前 145（conversation 8；memory 11；agent-loop 61；web 56）。

## 8. 已知限制 / 可以继续做

- 话题判定每条消息一次额外模型请求；分类失败默认继续。
- 切回旧话题不恢复旧消息，只靠话题记忆文件。
- 没有多用户、鉴权、HTTPS、权限隔离。
- 记忆没有事实库、用户画像、向量检索。
- 自动整理保留 10 分钟静默兜底；Agent 页移除旧日记 UI 后，没有前端开关。
- 记忆整理依赖模型按提示词调用 `write_topic_note`；服务端不兜底生成正文。
- 切换/跨天/补写的整理 Agent 不占用主对话；UI `/update-daily-memory` 走 `/api/diary/organize`。
- AI.md/头像没有在线编辑器；Agent 页只显示名字和大小，更新走 `/self-md-*` 或手动编辑。
- 头像没有裁剪、上传、缓存失效策略；`/api/agent/avatar` 每次 `no-store` 读取。
- 没有会话列表/搜索/新建；只有一条对话。
- 定时任务功能已彻底移除。

## 9. 新对话怎么开始

把下面这段直接贴到新对话：

```text
项目在 D:\code\kolorbot。请先读 D:\code\kolorbot\HANDOFF.md 和 README.md。
包名是 kolorbot-*，不要改回 kolor-*；数据目录默认 ~/.kolorbot，KOLOR_* 保留旧名。

基线：
cd D:\code\kolorbot
pnpm install
pnpm build
pnpm test

当前状态（2026-11-21）：
- 单对话 + 话题驱动，只有一条 conversation.db；没有 scheduler/定时任务。
- 模型只来自「模型」页的 OpenAI Chat Completions 提供商；没有内置默认模型。
- 侧栏是 对话 / 本机 | agent 卡片 / 模型 / 任务 / 历史 / 技能，中间一条分割线；agent 卡片整张可点击，不再有 ⋯ 菜单。
- 任务页按话题列出有任务的话题，点进去看全部任务并手动删除；定时任务在列表里带 dueAt。
- 对话页标题不再显示历史图标；历史从侧栏「历史」进入。
- 对话轮询不会强制滚到底；标题下只显示相对时间。
- Agent 页只显示设定（名字 + AI.md 大小）和运行环境占位；不再有 AI.md 预览。页面 key/hash 是 `agent`。
- 输入框输入 / 弹出三条指令补全：/self-md-update、/self-md-tell、/update-daily-memory。
- AI.md 固定格式：# 名字 → ## head-image → > 头像路径。
- 新记忆文件：agent/memory/<slug>.md 话题主文件 + memory/segment/<YYYY-MM-DD-HH-mm>.md 记录；write_topic_note 只在整理任务启用。
- 默认端口：3399 → 3420 → 随机；显式 --port / KOLOR_WEB_PORT 不回退。
- Electron 桌面端已删除，暂停使用。
- 测试 145/145；release SHA256 8FB4CDF6A2D5AF22371582AA2BCF3DC3B66E15DB6732325538CB66E4F7A5B366。
- 代码已推送到 https://github.com/zhaopingxiao/KolorBot.git。
```

## 10. 重要文件

| 文件 | 作用 |
| --- | --- |
| `packages/kolorbot-agent-loop/src/agent.ts` | `KolorAgent` 主循环、工具注册 |
| `packages/kolorbot-agent-loop/src/config.ts` | 模型配置 / 系统提示词 |
| `packages/kolorbot-conversation/src/store.ts` | 单对话 SQLite：topics/segments/messages/topic_tasks |
| `packages/kolorbot-skills/src/skills.ts` | 技能发现、签名、注入 |
| `packages/kolorbot-web/src/do-skills.ts` | `do.mjs` 加载、命令注册、`<skill_id>_do` 工具 |
| `packages/kolorbot-web/src/heartbeat.ts` | 持久化 50 分钟心跳调度、checkedAt 游标 |
| `packages/kolorbot-web/src/heartbeat-tasks.ts` | 话题任务列表、增量对话格式化、任务增改工具 |
| `packages/kolorbot-web/src/task-scheduler.ts` | 定时任务独立定时器、与心跳的优先级协调 |
| `packages/kolorbot-memory/src/memory.ts` | AI.md 解析、时间戳话题记忆、注入块、设定命令 |
| `packages/kolorbot-web/src/server.ts` | HTTP/SSE/API、AgentPool、RunBroker、静态资源、avatar |
| `packages/kolorbot-web/src/port.ts` | 端口可用性探测与回退 |
| `packages/kolorbot-web/src/diary-tools.ts` | list/read 今日记忆、旧日记、write_topic_note 记忆工具 + 写入门禁 |
| `packages/kolorbot-web/src/providers.ts` | 提供商存储、模型发现、active 模型 |
| `packages/kolorbot-web/src/runs.ts` | `RunBroker` turn 生命周期/回放/取消 |
| `packages/kolorbot-web/src/agent-pool.ts` | 每会话 agent、模型指纹重建 |
| `packages/kolorbot-web/src/topic-classifier.ts` | 话题判定 |
| `packages/kolorbot-web/public/index.html` | UI 结构：侧栏 / agent 卡片 / 页面 / 输入框 |
| `packages/kolorbot-web/public/styles.css` | 白色主题、agent 卡片、指令补全、移动端 |
| `packages/kolorbot-web/public/app.js` | 页面路由、对话/话题/Agent/本机、流式/滚动、agent 卡片、指令补全 |
| `packages/kolorbot-web/public/icons/` | 侧栏/话题/设置 SVG 图标 |
| `restart.cmd` + `scripts/restart.ps1` | 启停脚本，日志 `logs/kolorbot-web.log` |
| `inner/skills/browseruse/` | 内置无头浏览器技能 |
| `docs/` | UI 截图 |

## 11. 最近提交 / 版本

```text
826ee40 feat(heartbeat): follow per-topic follow-up tasks
cde795e feat(skills): move the user skills directory to the data root
f09dd83 feat(api): add external message callback endpoint
73b6ef2 feat: move user data to ~/.kolorbot
85dce26 feat(web): settings page and slash command completion
6907eb9 feat(web): add agent card and fixed AI.md identity header
b8eaeec feat(web): move topics entry into the chat header
7df96ab feat(web): polish chat layout and stop polling scroll jumps
9d4f9df feat(web): add icons to sidebar navigation
737f94d fix(diary): only allow diary and topic writes during diary turns
8e36b50 feat(diary): current-topic tools, strict headings and topic memory UI
```

0.4.0 核心变化：单对话 + 话题驱动、话题记忆/日记、Windows release、侧栏导航与分割线、可点击 agent 卡片、本机页、Agent 页、指令补全。更早的 0.1/0.2/0.3 历史和详细截图可查 README 与 git log。
