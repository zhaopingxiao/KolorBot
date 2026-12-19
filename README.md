# KolorBot

<img src="packages/kolorbot-web/public/logo.png" width="76" alt="KolorBot logo" />

KolorBot 是一个本地运行的 Node.js 智能体（agent）运行时，带轻量 Web 聊天界面。**整个应用只有一条长对话**：每轮结束后自动生成中文概括，主模型上下文只带最近 10 轮全文和摘要（更早的全文留在数据库，可检索）；定时、后台任务和主动回忆都以可追溯的「系统通知」进入这条对话。

当前版本：**0.4.0**。本文按 **2026-12-19** 的 `main`（基于 `a8e9e95`，并包含本轮 review 修复）源码重写；更详细的交接信息、已验证基线和已知问题见 [HANDOFF.md](HANDOFF.md)。

> **先看这里：** 当前 `main` 已经是「单条长对话 + 轮次摘要 + epoch + 新定时触发」模式。旧文档里的逐消息话题判定、话题记忆整理、心跳跟进项目和 `project_schedule` 定时项目都只是保留在仓库里的遗留代码／数据，**不再是当前运行路径**。相关 API 会返回 404，旧调度器也没有启动。详见[从话题模式迁移后留下的遗留部分](#从话题模式迁移后留下的遗留部分)。

## 目录与包

```text
D:\code\kolorbot\
├── packages/
│   ├── kolorbot-agent-loop/      # 智能体主循环、OpenAI/Anthropic 客户端、Frame 本地工具、可选 MCP 库
│   ├── kolorbot-conversation/    # SQLite 存储：消息、轮次摘要、归档、旧 topics/segments、通知
│   ├── kolorbot-skills/          # SKILL.md 发现、读取与签名（支持多根目录）
│   ├── kolorbot-memory/          # AI.md 人设解析、旧话题/日记记忆与注入辅助（多数为遗留）
│   └── kolorbot-web/             # HTTP/SSE 服务、长上下文、定时触发、提供商、模型目录、Web UI
├── inner/skills/browseruse/      # 随程序发布的内置 do 技能：无头 Edge 浏览器
├── scripts/restart.ps1           # Windows 启停脚本；restart.cmd 是入口
├── docs/                         # 旧版 UI 截图（已不代表当前界面）
├── pnpm-workspace.yaml / pnpm-lock.yaml
├── tsconfig.base.json / tsconfig.dev.json
├── package.json                  # 根脚本；version 0.4.0，packageManager pnpm@10.33.0
└── LICENSE                       # MIT
```

- **`kolorbot-agent-loop`** — OpenAI Chat Completions 兼容客户端与 Anthropic Messages 客户端、手写 SSE、有界并行的工具调度、上下文校验、取消／超时、事件流；默认注册 KolorFrame 的 8 个文件/bash/技能/图片工具。MCP 客户端仍作为**库能力**保留（stdio / Streamable HTTP / 旧 SSE），但 Web 应用没有接入。
- **`kolorbot-conversation`** — `node:sqlite` 存储；当前长对话使用 `messages`、`round_summaries`、`archived_rounds`、`conversation_meta`，同时保留旧的 `topics / segments / topic_tasks / notifications` 表与兼容方法。
- **`kolorbot-skills`** — 读取 `<root>/<id>/SKILL.md`，支持多个根目录按顺序合并（同 id 先出现者胜出），提供 `code/index.js` 入口信息与稳定签名。
- **`kolorbot-memory`** — 解析 `AI.md` 固定头部、旧日记和话题记忆文件，构造旧 `<system-memory>` 等辅助；当前长对话只继续使用 AI.md 人设读取与 `/self-md-*` 提示。
- **`kolorbot-web`** — 服务、静态 UI、长上下文（`long-context.ts`）、轮次摘要用的独立 Agent、`search-do` / `read-round`、持久化定时触发（`schedule-store.ts` / `schedule-tools.ts` / `trigger-scheduler.ts` / `code-task-runner.ts`）、通知、技能设置、模型提供商与 `RunBroker`。

## 快速开始

要求 **Node.js >= 22.5**（使用内置 `node:sqlite`）和 pnpm 10。仓库根的 `packageManager` 是 `pnpm@10.33.0`。

```powershell
cd D:\code\kolorbot
pnpm install
pnpm build
pnpm test       # 189 个测试
npm run web     # tsx 直接跑源码；默认尝试 3399 -> 3420 -> 随机空闲端口
```

- `npm run web` 使用 `tsx --tsconfig tsconfig.dev.json packages/kolorbot-web/src/bin.ts run web`，不需要先构建。
- `npm run web:dist` 会先 `pnpm build`，再运行 `packages/kolorbot-web/dist/src/bin.js run web`。
- 也可以运行 `node packages/kolorbot-web/dist/src/bin.js run web [--host ...] [--port ...]`；CLI 只支持 `run web`（可省略 `run web` 直接写 `--host/--port`），选项支持 `--flag value` 与 `--flag=value`。
- `pnpm test` 会先为每个包跑 `tsc`，再执行 `node --test`。**基线（本轮修复后实测）：`pnpm build` 通过；`pnpm test` 189/189 通过** —— agent-loop 63、conversation 11、memory 11、skills 9、web 95。全部测试离线，不需要 API key。
- 仓库根 `package.json` 中的 `demo` / `demo:quickstart` 指向 `kolorbot-agent-loop` 的本地假模型示例；它们不是 Web 运行依赖。

### 端口、监听地址与启停脚本

- 默认监听 **`127.0.0.1:3399`**，Web UI **没有鉴权**。`--host 0.0.0.0` 或 `KOLOR_WEB_HOST=0.0.0.0` 会暴露到所有网卡，只适合可信网络。
- 仅在 **没有传 CLI `--port` 且 `KOLOR_WEB_PORT` 为空或无效** 时才回退：先试 `3399`，再试 `3420`，都不可用则让操作系统分配随机空闲端口。有效 `KOLOR_WEB_PORT` 为 0–65535 的整数（`0` 让操作系统选端口）；无效值会打印 warning 并按未设置处理。显式 `--port`（含 `--port 0`）不回退。
- CLI 的 `--host` / `--port` 优先于环境变量。`--host` 默认 `127.0.0.1`。

```powershell
npm run web -- --host 0.0.0.0
npm run web -- --host 127.0.0.1 --port 8080
.\restart.cmd                    # Windows：停旧实例并后台拉起源码服务
.\restart.cmd status             # 查看当前/最近启动端口的实例、版本与模型
.\restart.cmd stop               # 停止实例
.\restart.cmd start -Foreground  # 前台运行，方便看错误
```

`restart.cmd` / `scripts/restart.ps1` 的默认值**不同于**普通 CLI：

- 默认 `-BindHost 100.87.104.6`（本机 Tailscale 地址，不是 `127.0.0.1`），默认端口 `3399`；需要只听本机请显式加 `-BindHost 127.0.0.1`。
- 未显式传 `-Port` 时脚本自己按 `3399 -> 3420 -> 随机` 选择，再把选中的 `--host/--port` 传给 tsx。用 `tsx` 跑源码，日志在 `logs/kolorbot-web.log`（旧日志轮转到 `logs/kolorbot-web.prev.log`），PID 文件 `logs/kolorbot-web.pid` 记录的是 cmd launcher 的 PID。
- 脚本成功启动后把 `{host,port,url,pid,launcherPid,startedAt}` 写入 `logs/kolorbot-web.state.json`；未显式给 `-Port` 的 `status` / `stop` / `restart` 会优先读取该文件里的端口（若对应监听仍在），所以回退到随机端口的实例也能找到；找不到状态时回退探测 3399 / 3420。`pid` 是该端口实际监听进程，`launcherPid` 是后台启动的 cmd 包装进程。
- `stop` 还会结束命令行匹配 `kolorbot-web` 源码/构建入口的残留 node 进程（`taskkill /T /F`）。

### 环境变量

| 变量 | 默认值 / 实际行为 |
| --- | --- |
| `KOLOR_HOME` | `~/.kolorbot`；KolorBot 数据主目录。不再读取旧 `~/.kolor`。 |
| `KOLOR_WEB_HOST` / `KOLOR_WEB_PORT` | `127.0.0.1` / `3399`。CLI 参数优先；端口取 0–65535 整数，`0` 为系统随机；无效端口打印 warning 并回退；见上面规则。 |
| `KOLOR_CONVERSATION_DB` | `<agentRoot>/conversation-long.db`，默认 `~/.kolorbot/agent/conversation-long.db`。**不是旧 `conversation.db`。** |
| `KOLOR_USER_SKILLS_DIR` | `<agentRoot>/skills`，默认 `~/.kolorbot/agent/skills`；用户技能根。 |
| `KOLOR_BUILTIN_SKILLS_DIR` | 默认定位仓库的 `inner/skills`（tsx 与 dist 均可）；发布版指向解压出的 `runtime/inner/skills`。 |
| `KOLOR_FRAME_ROOT` | 只覆盖工具工作区；默认 `<agentRoot>/workspace`（正常 `~/.kolorbot/agent/workspace`）。不移动 `agentRoot`、数据库、技能或人设。 |
| `KOLOR_API_URL` | 空。只有环境变量模型回退使用；没有内置默认 endpoint。 |
| `KOLOR_API_MODEL` | 空。只有环境变量模型回退使用。 |
| `KOLOR_API_KEY` / `DEEPSEEK_API_KEY` | 空。`KOLOR_API_KEY` 优先，其次 `DEEPSEEK_API_KEY`。 |
| `BROWSERUSE_VIEW_PORT` | `9223`，browseruse 实时预览端口。 |
| `BROWSERUSE_HEADLESS` | `true`；只有值（忽略大小写与空白）为 `false` 才显示真实浏览器窗口。 |

> `agentRoot` 默认固定为 `<home>/agent`，`frameRoot` 默认是 `<agentRoot>/workspace`。程序化传入 `frameRoot` / `workspaceRoot` 也只会改变工作区；`KOLOR_SKILLS_DIR`、`KOLOR_KOLORBOT_SKILLS_DIR` 已不再被 Web 配置读取（`KOLOR_SKILLS_DIR` 仅保留为 `kolorbot-skills` 库的默认根）。当前 Web 只加载 `userSkillsDir` 与 `builtinSkillsDir` 两个根。

没有默认模型：只有显式设置 `KOLOR_API_URL` + `KOLOR_API_MODEL` + key **三项都非空**，才会出现「环境变量 · 模型」回退项；正常用法是在侧栏「模型」页添加提供商。

### 数据目录

默认布局（`KOLOR_HOME=~/.kolorbot`）：

```text
~/.kolorbot/
├── memory.json                      # 旧 MemoryStore 设置（默认 diary.autoAppend=false；当前 UI 不用）
└── agent/                           # agentRoot
    ├── AI.md                        # 人设；名字和头像头部由 /api/agent 解析
    ├── providers.json               # 提供商、active 模型、明文 API key
    ├── conversation-long.db         # 当前数据库；KOLOR_CONVERSATION_DB 可覆盖
    ├── skills/                      # 用户 Agent Skill（<id>/SKILL.md、do.mjs、code/index.js...）
    ├── workspace/                   # frameRoot：文件工具的根；bash 的默认 cwd
    ├── daily/                       # 旧日记目录；只剩 /api/memory 读取，当前对话不用
    └── memory/                      # 旧话题记忆；当前主对话不读取、不注入
        ├── <slug>.md
        └── segment/<YYYY-MM-DD-HH-mm>.md
```

`conversation-long.db` 中当前实际会用到的表：

- `messages`、`segments`、`topics`：消息与最小兼容结构；长模式不再自动按话题分 segment，全部消息落在当前段。
- `round_summaries(round_index, day_key, summary, user_category, created_at, compressed_at)`：每轮概括。
- `archived_rounds(round_index, messages_json, created_at)`：`/clear` 前归档的完整轮次。
- `conversation_meta(key, value)`：`clearBaseRound`、`visibleFromRound`、`lastWakeAt` 等。
- `scheduled_tasks`：新定时触发（见下）；由 `ScheduleStore` 与对话库共用同一个 SQLite 文件、独立连接。
- `notifications`：通知页数据；旧 `topic_tasks` 表也仍在。

---

## 当前核心：单条长对话

### 轮次（round）是什么

- 一条对话的消息按线性顺序分轮：**每条 `role:user` 消息开始新的一轮**；assistant / tool 消息归入上一条 user 轮。结构化系统通知也存成 `role:user`，所以也会开始一轮；若库中第一条消息不是 user，也会开启第 1 轮。
- 轮次不是单独的表：由 `messages` 的顺序动态分出来。**全局轮号**是 `clearBaseRound + 当前本地轮号`，`/clear` 后编号继续递增，不重用旧轮号。
- 生命周期：用户输入（或系统 notice）→ 模型流式调用工具/回答 → 将本轮新增消息写入当前 segment → 为本轮生成摘要 → 更新压缩标记 → 运行结束后可能触发自动 `next_do` 或后台完成通知。

### 主模型实际拿到的上下文

每次普通 `/api/chat` 都会重新调用 `buildLongContext()`（`long-context.ts`），不会使用旧的 `classifyTopic` 或 `buildTopicMessage`：

- **系统提示**：`DEFAULT_SYSTEM_PROMPT` + 长对话说明，明确告知「没有 topics / segments / diaries / projects / heartbeat queues / topic scheduled projects」，并解释各类 notice 与 `search-do` / `read-round` / schedule 工具。
- **没有 epoch 边界时**：
  - 一条 `role:user` 的 `<system-memory>` 消息，包含 `## AI self (AI.md)` 和 `## Compressed summaries`；每条摘要格式为 `[第 N 轮 · dayKey] summary`。人设与摘要都空时不产生该消息。
  - 随后是**全部当前消息的最后 10 轮完整原文**（user / assistant / tool 全保留；给模型时 user 的 `category` 等应用元数据会去掉）。
  - 普通模式下摘要列表**包含最近 10 轮在内的全部保留摘要**，同时最近 10 轮也会以全文出现。超过 70 条摘要时（严格 `> 70`，即第 71 条触发）裁到最新 20 条；这个裁剪只在这里和摘要写入后执行。
- **有 wake / good_morning 边界后**（`conversation_meta.visibleFromRound`）：
  - 边界轮（`index === visibleFromRound`，通常就是那条 wake / good_morning 通知轮）**不注入全文**。优先用该轮最后一个非空 assistant 文本作为「边界回顾」锚：`[边界回顾 · 第 N 轮 · dayKey] ...`，超过 12,000 字符截断；没有可用 assistant 文本时才回退到该轮的数据库摘要，写成「边界概括」。
  - 边界之后（`index > visibleFromRound`）的最后 10 轮注入全文；更早的边界后轮次属于被挤出窗口，只为其中有摘要的轮次注入 `[第 N 轮 · dayKey] summary`，缺摘要就静默缺失。
  - 边界之前的所有旧消息与旧摘要都不进上下文（边界锚除外）；边界轮自己不再另加摘要行。提示词把这称作永久边界回顾，实现上是每轮从边界轮存储内容动态取的。
  - **存在边界指针后，70→20 的摘要裁剪两处都被跳过**：epoch 内摘要数没有 70 条上限。
- 主聊天每轮会把当前已安装技能列表放进同一条 **user role** 的首个上下文消息：最前面是 `<system-skills>`（由 `formatSkillsBlock` 生成），其后是人设/摘要的 `<system-memory>`。两者都是注入文本、不写入数据库；摘要 Agent 和 `recallPool` 不注入技能列表。旧的话题 `<system-last-message>`、`## Topic`、`## Projects` 已不在现行路径。

> 摘要里的 `dayKey`、`createdAt` 和 `search-do` 的 `day` / `since` / `until` 都对应**摘要**：`dayKey` 是摘要生成时的本地日期（`toLocaleDateString('sv-SE')`），`createdAt` 是摘要写入时间，不是轮次开始日期。**不存在按日期自动切换上下文／强制分段的逻辑**（`long-context.test.ts` 里 “on a new day” 用例只是取最后 10 轮碰巧通过，不能证明有跨天机制）。

### 每轮摘要、压缩标记与失败语义

- 一轮自然结束并成功写库后，`summarizeCompletedRound()` 用独立的 `summaryPool`（新的临时 agent id、上下文为空、只给本轮 `delta`）生成中文概括，写入 `round_summaries`。提示词要求第三人称 1–3 句，说明由用户还是系统通知触发、用户目标（仅用户轮次）、关键工具/方法、结果/路径、未完成或阻塞；把系统通知明确标成「系统通知（由系统发出，不是用户）」，禁止归因给用户。整个 transcript 截到 24,000 字符，单条工具结果截到 2,000 字符。
- **只有非取消、非空 delta 的轮次才生成摘要**；摘要模型失败只写日志、不重试；该轮可能永远没有摘要。取消轮可保存已产生的消息，但不生成摘要。
- 摘要写入后调用 `compressOldRounds()`：把当前 `messages` 中倒数第 10 轮以前、已有摘要的轮次写上 `compressed_at`。**`compressedAt` 只是历史页的「压缩概括」标记，不删除任何全文，也不参与上下文选择或 `read-round`**；它按当前全文窗口计算，甚至可能标到边界前隐藏轮。真正让全文离开主上下文的是最后 10 轮窗口、epoch 边界和 `/clear`。
- 当前摘要生成后，用户可见的 `assistant` 最终答复已入库；下一轮开始时才会用新的摘要/窗口重建上下文。

### `search-do` 与 `read-round`

它们是给模型回忆隐藏历史的工具。主聊天池有；`recallPool`（wake / good_morning 专用）**只有**这两个工具且 `kolorFrame:false`。

| 工具 | 参数 | 行为 |
| --- | --- | --- |
| `search-do` | `query?`、`day?`、`since?`、`until?`，至少一个非空 | 只查 `round_summaries`，不按 epoch 过滤，不返回全文。返回 `[第 N 轮 · dayKey] summary`。`query` 不区分大小写；仅 `query` 时 SQLite `LIKE` 按轮号倒序最多 200 条；带 `day` / `since` / `until` 时在内存中过滤全部摘要（`day` 与 `dayKey` 精确相等；`since` / `until` 对摘要 `createdAt` 做含边界比较，升序返回）。 |
| `read-round` | `round_index`（1-based 全局轮号，number） | 先按当前 `messages` 找完整轮次（不按 epoch/压缩过滤，隐藏的边界前轮次也能读）；找不到再查 `archived_rounds`；再没有则若只有摘要就返回摘要说明。输出含用户原文、assistant 文本、每次工具调用名与原始 JSON 参数、工具结果；超过 100,000 字符截断。 |

只有摘要被 70→20 或 `/clear` 删除后才搜不到；全文仍在 `messages` 或归档中时仍可直接 `read-round`。UI 没有调用这两个工具的按钮，只有模型能用。

### 系统通知（notice）

结构化通知是一条存成 **`role:user`、content 为 JSON 字符串** 的消息：

```json
{"type":"notice","name":"next_do","about":"Please continue with the task you are currently working on..."}
```

它不是 provider 的 system role；系统提示与摘要提示都要求模型把它当作系统产生的事件，不能归因给用户。`POST /api/chat` 可传 `{"notice":{"type":"notice","name":"...","about":"..."}}` 或普通 `{"text":"..."}`，还可传 `autoNext`（默认 `true`）。UI 把 notice 渲染成可展开的 `<details>` 折叠块（标题是 name，展开是 about）。

| name | 触发 | 开新可见 epoch？ | `userCategory` |
| --- | --- | --- | --- |
| `wake` | 服务启动后一次（默认 `startupNotice=true`；仅当已有消息或摘要时）；也可手动 `POST /api/chat` notice | 是 | `time` |
| `good_morning` | 每天服务器本地 09:00（启动时安排下一次，到点后重排次日；不受 `startupNotice:false` 控制，也不检查有无历史） | 是 | `time` |
| `task` | 新 `TriggerScheduler` 发到主对话的定时触发通知 | 否 | `time` |
| `task_done` | 后台 bash 任务完成后，主对话空闲/到本轮边界时发送 | 否 | `user` |
| `next_do` | 自然结束但最后 assistant 为空或停在 tool 结果等情况下自动续跑 | 否 | `user` |
| 其他自定义 name | 调用 `/api/chat` 的 notice 入口 | 否 | `user` |

- `wake` / `good_morning` 不只普通主池处理：`handleChat` 会把它们的 about 替换成规范中文指令，用**仅 AI.md 人设**的上下文调用 `recallPool`（只有 `search-do` / `read-round`，不能改文件、发通知或继续任务），保存回答并把 `visibleFromRound` 推进到该通知轮。`wake` 的检索范围是 `lastWakeAt` 到 now（从未 wake 则从 1970-01-01 起），且 `lastWakeAt` 在开跑前就写入，即使该轮失败/取消也已推进；`good_morning` 不改它，固定查昨天（本地 `YYYY-MM-DD`），其 about 文案总是写「现在是 9:00」。两者都是 `autoNext:false`。自动通知因忙或错误失败只记日志，不重试。
- `visibleFromRound` 只影响「聊天 UI + 主模型上下文」：`/api/conversation.messages` 返回当前 epoch 的可见消息；**历史页的 `/api/tasks` 返回数据库里所有仍保留的摘要（含边界前），不做 epoch 过滤**。旧轮次仍在 `messages`，并未删除。
- `user | time` 只是元数据标签：`time` 对应 `wake` / `good_morning` / `task`，其余（包括 `next_do`、`task_done`、自定义）是 `user`。它只用于存储、历史页徽标与摘要标签，**不决定上下文、搜索或 epoch**。
- `next_do` 的自动续跑条件：非取消、非 reset/delete、普通 chat、`autoNext` 未关闭、无待发的后台任务通知、最后 assistant 为空或停在 tool/user；合成 `next_do` 自身带 `autoNext:false` 防递归。后台 bash 完成的 `task_done` 优先于同一边界的 `next_do`，二者只发一种；队列中下一次读取已消费的输出不会重复通知。
- `/self-md-update`、`/self-md-tell <内容>` 在 `POST /api/chat` 中会被解析成提示词任务消息，不生成摘要自动续跑；`/clear` 只在前端被拦截，直接发给 `/api/chat` 会被当普通消息。

### `/clear`、归档与 reset 的区别

- 输入框输入**精确** `/clear`（trim 后全等）并发送，或 `POST /api/clear`。它不是发给模型的消息，也没有单独的按钮。
- `POST /api/clear`：主对话 `main` 正在运行则 `409`；否则把当前 `messages` 里**所有轮次（包括 epoch 前隐藏轮）**按全局轮号归档到 `archived_rounds`（upsert），删除全部 `messages` 与 `segments`，只保留按轮号最新的 **20 条摘要**，设 `clearBaseRound = max(保留摘要的最后轮号, 归档最大轮号)`，清掉 `visibleFromRound`，最后 dispose 主 `main` agent。返回 `{cleared:true, kept, removed, baseRound}`。不清 `archived_rounds`、`lastWakeAt`、topics、notifications、scheduled_tasks。
- 清后聊天 UI 为空，下一次普通上下文只有 AI.md + 保留的摘要（≤20 条），**没有全文轮**；新轮从 `clearBaseRound + 1` 继续编号。旧全文可由 `read-round` 从归档读取；被删的旧摘要不可再搜到。若摘要非空，重启后仍可能因 `lastConversationAt` 发 startup wake。
- **不要混淆旧 reset：** `POST /api/sessions/main/reset` 调用 `clearMessages()`，会连 `round_summaries`、`archived_rounds` 和轮号 meta 一起删掉并重开轮号，UI 不使用它。`DELETE /api/sessions/main` 也走清空路径。
- 前端现在允许在运行中输入 `/clear` 分支：先清空输入框、直接 POST，若 409 只 toast，不排队也不取消当前轮。

### 后台 bash 与自动续写

- `bash({ wait: true })` 启动后台任务并立即返回任务名（首命令参数 + `_2`/`_3` 消歧），最多同时 8 个，进程重启不保留；`read_bash_output` 读取（运行中给当前输出并追加 `(Running...)`；结束后读取完整输出并删除记录），`stop_bash` 停止（输出仍可读，不发完成通知）。
- 完成时通过 `BackgroundBashManager.onComplete` 入队并尝试 `dispatchBackgroundNotification()`：空闲就立即发 `task_done` 系统通知走普通主对话；主对话忙则等到本轮结束、优先级高于 `next_do`；主对话派发新通知时同一时刻只有一个合成通知在飞。`task_done` 不是用户消息，也不是「通知页」里的 Markdown 通知。

---

## Web UI

当前界面由 `packages/kolorbot-web/public/index.html`、`app.js`、`styles.css` 提供，白色极简风。**`docs/` 里的截图拍摄于 2026-11 初，已落后多个 UI 版本，不能作为当前布局依据。**

- **侧栏顺序**：品牌 → **agent 卡片**（头像 + 名字；整张可点，鼠标或 Enter/Space 打开对话）→ **历史**（`data-page="tasks"`，hash `#/tasks`）→ **定时**（`#/schedule`）→ **通知**（`#/notifications`）→ **技能**（`#/skills`）→ **模型**（`#/models`）。没有独立「对话」导航、没有「项目」页、没有独立 Agent/设定页、没有设备页；`#/agent` 会被 `init()` 替换成 `#/chat`，未知 hash 也回落到 chat。
- **对话页**（`#/chat`，点 agent 卡片进入）：标题固定「对话」，副标题是相对时间；空状态「今天有什么可以帮到你？」。**聊天区显示 `/api/conversation` 返回的当前 epoch 全部消息，不再按「今天」过滤**；`todayMessages` 现在只用于 header 的计数/相对时间。标题不显示话题名，也没有话题分割线；消息中的 notice 以折叠块显示。
- **流式与运行**：文本流式渲染 Markdown、工具调用卡片默认折叠（点开参数/结果/状态）、思考时三个点、停止按钮；同一 `main` 同时只允许一个 turn。一轮在服务端 `RunBroker` 中运行，断开页面只移除监听；2 秒轮询发现运行中会 attach 回 `/api/sessions/main/stream`，缓冲回放上限 4 MiB（字符），超过后 `truncated:true`；最近结束的 run 视图保留 5 分钟。运行中继续按 Enter 只把**最后一条**排队（客户端 `state.queued` 一个槽），本轮自然结束后自动发出。
- **跟随滚动**：只有离底部约一行以内才跟随新内容；重建消息列表保留滚动位置。
- **历史页**：请求 `GET /api/tasks`（表示**轮次摘要**，不是调度任务），最新在前显示：`第 N 轮`、`user` / `time` 徽标、`dayKey`、有 `compressedAt` 时的「压缩概括」、摘要正文。没有旧的全月份日历、按日聊天记录、话题记忆页面；也不能从历史页点开全文（全文只存在 DB/工具侧）。
- **定时页**：列出 AI 创建的 once/chain/frequency/code 触发及其状态、下次时间、周期、方法、指令、触发/跳过次数、连续 true/未触发、上次结果、冷却到何时、等待原因；提供刷新、暂停/继续、删除（确认）。**没有网页新建/编辑表单**；要新建或改期/改代码，直接告诉主 AI 调 `schedule_*` 工具。
- **通知页**：`send_notification` 写入的 Markdown 通知列表（最新在前），支持刷新、单条删除、清空；来源标签仍兼容 `heartbeat`（心跳）、`scheduled`（定时项目）、`chat`（对话）、`other`，但当前活跃路径只注册 `source: 'chat'`。它与对话里折叠显示的系统 `task` 等 notice 是两套数据。
- **技能页**：只有一个「Agent Skill」分组，包含用户技能与内置技能；有 `do.mjs` 显示 **Do** 徽标，点开看 `SKILL.md`；有设置页的显示齿轮（例如内置 browseruse）。
- **模型页**：协议下拉（厂商集成 / OpenAI v1 / 代码接入）、厂商、名称、接口地址、API key、代码接入文本框；提供商列表显示脱敏 key、模型 chips、刷新/删除；输入框上方还有全局模型下拉（运行中禁用）。只支持大语言模型。
- **指令补全**：输入 `/` 后无空格无换行时按前缀匹配，当前恰为三项，顺序：`/clear`（清空对话，只保留最新 20 条概括）、`/self-md-update`（按当前对话更新设定）、`/self-md-tell`（按后面的内容更新设定，选中后补空格）。`/update-daily-memory` 已不在补全也不被服务端拦截。
- **移动端 ≤900px**：侧栏变左侧抽屉，汉堡按钮/遮罩/Esc 关闭，桌面宽度自动关闭，输入框字号 16px。
- skill code 插件页是覆盖全屏的独立层（默认 hash `#/plugin/<id>`，浏览器 Back 可关）。

---

## 主聊天可用的工具

主池由 `AgentPool` 创建，`KolorFrame` 默认启用（工作区 `frameRoot`，用户技能根 + 内置技能根，共享后台 bash 管理器），再叠加 do 技能和内置工具。**主池没有 `get-topic-*`、`write_topic*`、`project_*`。** `recallPool` 只有 `search-do` / `read-round`，没有任何文件、bash、通知或调度工具。

### KolorFrame 内置工具

| 工具 | 说明 |
| --- | --- |
| `read_file` | 读工作区内 UTF-8 文本，可按 `offset` / `limit` 取行；单文件读取上限 2 MiB。 |
| `write_file` | 写/覆盖（`append:true` 追加）UTF-8 文本，自动建父目录；写入上限 8 MiB。 |
| `list_files` | 递归列工作区目录，`depth` 1–5（默认 2），最多 1,000 条。 |
| `bash` | 在工作区执行 shell；`cwd` 相对；默认超时 10 分钟，`timeout_ms` 可在 1 秒–10 分钟内调（工具描述里的 `Default 60000` 是过时文案；实现与注册层硬超时都是 10 分钟）；`wait:true` 后台运行。**不沙箱**。 |
| `read_bash_output` / `stop_bash` | 按后台任务名读取/停止；语义见上文。 |
| `skills(id)` | 读取某个技能完整 `SKILL.md` 与文件列表；先查用户根再查额外（内置）根。 |
| `read_image` | 读工作区或技能根内的 PNG/JPEG/GIF/WebP/BMP，返回格式、字节数、尺寸；文件上限 8 MiB。OpenAI 兼容请求使用 `image_url` content part；Anthropic Messages 会把它转换成 `image` block（本地 base64 data URL → base64 source，http(s) URL → url source）。支持视觉的模型会在下一次请求收到图片；拒绝图片的模型/提供商在首次带图请求未出字即被拒时会丢弃图片重试一次纯文本（Anthropic 不支持的 BMP 等格式也会触发该降级）。 |

`read_file` / `write_file` 的路径限制在 `frameRoot` 内，另有一个精确白名单 `allowedFiles`：Web 主池只放行 `<agentRoot>/AI.md` 这一个路径，用于读取/更新人设；`list_files` 和 `bash` 的 cwd 仍不能越出 `frameRoot`。`read_image` 额外允许技能目录；`bash` 与 do 技能不受此限制，只适合本地可信环境。

### KolorBot Web 追加给主对话的工具

| 工具 | 说明 |
| --- | --- |
| `search-do` / `read-round` | 摘要检索与完整轮次读取，见上文。 |
| `send_notification({ title?, content })` | `content` 必填非空 Markdown，写入通知页；主池固定 `source:"chat"`。 |
| `schedule_create` | 创建 once / chain / frequency / code 任务。参数 `type,name,instruction` 必填；`at` 或 `after_minutes` 二选一；frequency 要 `every_minutes`；code 要 `code`（CommonJS 源码）和 `method`（导出函数名）。 |
| `schedule_list` | 返回当前本地时间、UTC ISO 时间、服务器时区与任务列表（snake_case）；默认隐藏 completed，`include_completed:true` 可带；不返回 code。 |
| `schedule_get({ id })` | 读单个任务全部字段，包括 code，用于修复代码。 |
| `schedule_update` | 改 `name` / `instruction`；`at` / `after_minutes` 改下次时间（只能用于非 code 且必须未来）；`every_minutes` 只用于 frequency；`code` / `method` 只用于 code 并重置失败、连续 true、冷却、维修标记与 lastError；`status` 只接受 active/paused。completed 不能更新。 |
| `schedule_complete({ id })` | 标记 completed，清 nextAt，永不再触发；已完成时幂等。 |
| `schedule_delete({ id })` | 从数据库硬删除，任意状态可删。 |
| `<skill_id>_do({ command, args })` | 每个成功加载的 do 技能一个工具；见下文。 |

### 技能列表注入

每次普通主对话重建上下文时，Web 读取 `skillsRegistry.list()`（用户 + 内置，动态读取磁盘），生成 `<system-skills>` 列表并放在首个 user 上下文消息最前面，随后才是 `<system-memory>`；该消息不写入数据库，也不会出现在 `recallPool` 或摘要请求里。主系统提示明确告诉模型「Installed Agent Skills are listed in the `<system-skills>` envelope ... Call `skills(id)` for full SKILL.md」。新增/修改 `SKILL.md` 下一轮即可见；新增/修改 `do.mjs` 仍需重启。

---

## 定时触发（新，与旧项目无关）

当前「定时」由 `scheduled_tasks` 表、`ScheduleStore`、六 个 `schedule_*` 工具、`TriggerScheduler` 和界面「定时」页组成，最新提交 `a8e9e95` 加入。**它只把系统 `task` 通知送进主对话，由主对话当轮决定是否执行；从不启动独立后台 Agent。** 只有 code 条件的求值在 worker thread 中进行。

- 只有主聊天池注册这六个工具（普通/自动通知/task 触发的 turn 都是主池）；回忆、摘要、旧 diary/heartbeat/scheduled 池没有。
- 触发时机的 `at` 接受 ISO 8601（建议带 offset/Z）或本地 `YYYY-MM-DD HH:mm[:ss]`；本地格式按**服务器时区**解释，`after_minutes` 相对服务器 now；工具创建/改期要求严格未来。`every_minutes` 为 1–525600 的整数。入库全转 UTC ISO；列表页按浏览器本地时间显示。
- 主对话忙（`runs.isRunning('main')`、外部回调占用、正在派发后台通知或已有合成 notice 在飞）时**本次触发被跳过、不排队**。
- 定时器 unref 且最长 24h 分段重排；请求变更、HTTP 操作后会 refresh。服务器离线期间到期的 active 任务在重启后的 tick 会被取到（`missed` 不是离线过期状态）。
- 任务名 ≤200 字符、instruction ≤8000 字符、code ≤100000 字符；`status ∈ active | waiting | paused | missed | completed`。

### 四种类型的精确行为

| type | 创建要求 | 到点/结果 |
| --- | --- | --- |
| `once` 单次 | `at` 或 `after_minutes`，必须未来 | `sent` → `completed`、`triggerCount+1`、清 nextAt；`busy` → 同样 `completed` 且 `skipCount+1`，**一次性机会消耗、不补发**；投递异常 → 任务不变，30 秒后重试。 |
| `chain` 连续 | 同上，必须未来 | `sent` → `waiting`、清 nextAt、`triggerCount+1`，等 AI 处理后在主对话调 `schedule_update` 给新的未来时间（waiting 会自动恢复 active）或 `schedule_complete`。`busy` → `missed`、清 nextAt、`skipCount+1`，不会自动重试；之后只能 `schedule_update` 给时间（自动 active）或完成/删除。waiting 没有超时。 |
| `frequency` 频率 | `every_minutes` 必须；可选 `at`/`after_minutes` 作为首次，否则首次 `now + every_minutes` | 每次从**原定发生时间的固定网格**推进，不按实际投递时间漂移；错过的格直接跳过并跳到下一个未来格，不补发积压。`sent` → `active`、新 nextAt、`triggerCount+1`；`busy` → 仍 `active`、仍推进新 nextAt、`skipCount+1`；投递异常 → 不变，30 秒后重试。 |
| `code` 代码 | `code`（CommonJS 源码）+ `method`（合法标识符）必须；不接受时间参数 | 每个 Unix 分钟边界检查 active 的 code 任务（不是从创建起每 60 秒）；同一任务不重入，冷却期内跳过。只有导出方法 `await` 后**严格 `=== true`** 才触发 `task` 通知。 |

补充状态细节：

- `paused` 只由 `schedule_update status:"paused"` 或 HTTP pause 产生；调度器不会因默认冷却改状态。HTTP pause 可暂停任意非 completed 状态（含 waiting/missed），并把 waitReason 清空；resume 要求当前是 paused，once/chain/frequency 还必须已有 nextAt，只设 active 并清 waitReason（不修正过期时间、不清冷却），code 可 resume。
- `schedule_complete` 对任何类型置 completed、nextAt=null、waitReason=`由 AI 标记完成。`、repairPending=false；completed 默认不出现在列表，但 `schedule_delete` 仍可硬删除。`GET /api/schedules?include_completed=1` 可包含。
- 投递类 error（不是 code 的 `lastResult:error`）会进入全局 30 秒退避重试；退避期间跳过时间任务和维修通知，但 code 的每分钟条件检查照常进行。
- 没有 HTTP 创建/编辑/完成接口，只有列出、读单条、暂停、继续、删除。

### code 条件运行器

`code` 字段是类似 CommonJS 模块的源码，在 Node `worker_threads` 里通过 `vm.runInThisContext` 包装成 async 函数执行；`module.exports = { check }` 或 `exports.check = ...` 均可，可 async：

```js
module.exports = {
  check: async (context) => {
    // context = { taskId, name, instruction, now: ISOString, workspace }
    // 只有严格布尔 true 才触发；false / 异常 / 超时都不触发
    const res = await fetch('http://127.0.0.1:9000/health');
    return res.status >= 500;
  },
};
```

- `method` 是导出函数名；每次返回 `{ triggered: true }` 会发普通 `task` 通知，且 `triggerCount` 仅在投递成功时 +1；条件为 true 但主对话忙/投递失败仍计入连续 true 并 `skipCount+1`。
- 连续 **10 次 true**（期间无任何非 true）时，第 10 次本身的 task 通知照发，同时把 `codeTrueStreak` 复位为 0、设 `codeCooldownUntil = now + 10 分钟`、`repairPending=true`，并向主对话投递一条独立「请修复代码」的系统通知（busy 保持 pending 下一 tick/下一分钟再试，error 等 30 秒）。冷却期间该 task 的检查被跳过但 status 仍是 active，到期自动恢复。更换 `code`/`method`、`schedule_complete`、删除会清维修状态。
- 非 true 结果（`false` / 抛错 / 缺方法 / 超时）算连续未触发：`codeFailures+1`，`codeTrueStreak=0`，写 `lastResult`（`false|error|timeout`）与 `lastError`，**不会**仅因失败暂停或发通知。
- 默认单次硬超时 **40,000 ms**（到点 terminate worker）；worker 资源限制为 old 256 MB / young 64 MB。code 可 `require` Node 内置模块、工作区相对文件、`fetch`；`require('./helper.js')` 相对 `frameRoot`。**这不是安全沙箱，只是 worker 隔离 + 超时**，AI 生成的代码有普通 Node 权限，只应在可信环境使用。

### 定时 API 与页面

- `GET /api/schedules[?include_completed=1]` → `{ now, nextAt, tasks }`。`nextAt` 是调度器下一次唤醒时间（可能是 code 的分钟边界或 error 重试，不等于某条任务的 `nextAt`）。`tasks` 是原始对象（含完整 code），completed 默认隐藏。
- `GET /api/schedules/:id` → `{ task }`；`DELETE /api/schedules/:id` → `{deleted:true, task}`。
- `POST /api/schedules/:id/pause` / `POST /api/schedules/:id/resume` → `{ task }`；语义与 409 条件见上。没有 POST 创建/编辑。
- Web 页 `#/schedule` 只调用 GET 与控制接口，展示状态、次数、冷却等；不显示已完成筛选入口。

### 与旧心跳/项目/定时项目的关系

- 旧「项目」`topic_tasks`、`project_list/add/update/schedule`、`HeartbeatScheduler`、旧 `ScheduledTaskScheduler`、`scheduledPool`、`runScheduledTask`、diary 独立 Agent 仍是仓库里的**休眠实现**：`createKolorWebServer` 只 `new` 了旧 heartbeat 与旧 scheduled scheduler，**从未 `.start()` 或 `noteActivity()`**；旧 `/api/heartbeat`、`/api/projects*`、`/api/diary/*`、`/api/topics*`、`/api/calendar`、`/api/days*`、`/api/scheduled*` 在路由入口统一 `404 {"error":"not available in long-conversation mode"}`。
- 主池不注册 `createProjectTools`，普通聊天拿不到 `project_schedule`；即使旧 diary/heartbeat/scheduled 池构造时带 project 工具也没有触发入口。新 `schedule_*` 与旧 `project_*` 不是同一套表，互不读写。
- 50 分钟心跳、项目自动整理、topic 记忆文件、自动日记都不再随当前 server 运行；旧数据和代码保留是为了兼容/回退资料，不要把模块单测通过当作主服务启用了它们。

---

## 模型提供商

模型只来自「模型」页添加的提供商或显式环境变量回退，**没有内置默认模型**；只支持大语言模型（`kind: "llm"`），没有语音/图片/视频。

- 界面协议为三种：**厂商集成**（`vendor`，从 19 个预设里选）、**OpenAI v1**（`openai`）、**代码接入**（`code`）。后端添加接口还接受 `protocol:"anthropic"`；界面里 Anthropic 通过「厂商集成 → Anthropic」选择。`vendor` 的预设实际解析为 `openai` 或 `anthropic`；当前没有 `native` 预置。
- 厂商预置：Anthropic、OpenAI、MiniMax、DeepSeek、Moonshot / Kimi、智谱 GLM、通义千问、xAI Grok、Google Gemini（OpenAI 兼容入口）、火山方舟 / 豆包、腾讯混元、百川智能、SiliconFlow、OpenRouter、Groq、Mistral、Together AI、Cohere（OpenAI 兼容入口）、Ollama（本机）。除 Anthropic 走 Messages API 外，其余都复用 OpenAI Chat Completions 客户端；预置只填接口地址，不写专用适配。
- OpenAI v1 / Anthropic（以及解析为它们的厂商集成）添加时自动请求 `/models`（Anthropic 用 `x-api-key` + anthropic-version）识别模型；没有识别到模型会拒绝保存（400）。`POST /api/providers/:id/models` 可刷新；不支持其它已存协议。`DELETE /api/providers/:id` 删除。
- 第一个被添加、有模型的聊天提供商自动设为 active；`PUT /api/model` 的 `{providerId, model?}` 切换全局模型；`providerId:""` 清空 active 以回到环境变量回退。切换是全局的，下一轮生效，运行中的轮次使用启动时的目标模型；运行中界面禁用模型下拉。
- **代码接入**：表单只保存 `code` 字段与空模型列表（重载会把无模型 provider 规范成 `models:['code']` 以展示）；`isChatProvider()` 只认同 openai/anthropic，因此代码接入不能被选为聊天模型，运行时也不会执行（agent-loop 对 native/code 直接报 not wired）。接口约定仍是 `async function generate(input, context)`，但仅作未来接口保留。
- 存储：`<agentRoot>/providers.json`，含 `version:1`、`active`、`providers[]`（id/name/kind/protocol/vendor/baseUrl/apiKey/models/code/createdAt/updatedAt）。写入是临时文件 + rename，尝试 chmod 0600。**API key 明文只存在此文件**；`/api/providers` 返回 `hasKey` 与 `••••`+后四位，`/api/config` 只给布尔 `hasApiKey`，不写进会话 DB。
- 地址归一化：粘贴 `.../chat/completions` 或 `.../models` 会去掉后缀；模型发现先试 `<base>/models` 再重试 `<base>/v1/models`。
- 无 active 可用提供商时回退到三项齐全的环境变量，所以**没有内置默认 endpoint 或模型**；没有任何可用模型时 `/api/chat`、`/api/message` 返回 400。`/api/model` 的设置无效或环境项已不存在时，回退/报错由 `ProviderStore` 校验。
- **给 do 技能的 `api.env`**：`{...process.env}` 再把 `config.apiKey`（仅上述环境变量回退得到的 key）覆写到 `DEEPSEEK_API_KEY` 与 `KOLOR_API_KEY`；**不会把 `providers.json` 里当前提供商的 key 注入技能环境**。技能仍可直接读进程环境（这是旧 README 的又一处过时点）。

---

## 技能（Agent Skill）与 Do

### 目录与加载

- 当前 Web 只注册两个根：**用户根** `config.userSkillsDir`（`KOLOR_USER_SKILLS_DIR`，默认 `<agentRoot>/skills`，正常 `~/.kolorbot/agent/skills`）→ **内置根** `config.builtinSkillsDir`（默认仓库 `inner/skills`）。同 id 按用户优先，只出现一次。
- 每个技能一个目录 `<id>/SKILL.md`，目录名是 id。Claude frontmatter 的 `name`（缺省 id）与 `description`（缺省正文首段）会被解析；`.agents`、`<home>/skills` 等旧根不再由 Web 加载。`SkillsRegistry` 作为库仍可用单根/自定义 roots。
- `/api/skills` 现在只返回一个 category `agent`（label `Agent Skill`，sources `user` + `builtin`），`roots` 数组列出两根与计数；每项带 `hasCode/hasDo/hasSettings/doCommands`。侧栏「技能」页只显示这一组。
- 当前主上下文**不再自动注入技能列表**（见上文提醒）。`skills(id)` 工具仍按用户根 → 内置根依次查找并返回完整 SKILL.md + 文件列表（最多 100 项、深度约 3 层）。
- 内置 [`inner/skills/browseruse`](inner/skills/browseruse) 是真实存在并自动加载的 do 技能（不是网页 `code/index.js` 插件）：`do.mjs` 注册 `browseruse_do`，有 `BROWSERUSE_VIEW_PORT`（默认 9223）实时预览页与 `BROWSERUSE_HEADLESS`；依赖 `playwright-core`、复用系统 Edge、无头运行；命令 open / snapshot / click / type / press / evaluate / webmcp_list / webmcp_call。不需要手动复制到用户技能目录；可在技能页看到 Do 徽标与设置齿轮（查看截图/清空/打开实时预览）。WebMCP 需要支持该特性的 Chrome，当前系统 Edge 尚不支持。

### `do.mjs` 与 `api`

技能目录内放 `do.mjs`，启动时加载一次（`DoSkills.load`），`import()` 后取 `activate(api)` 或 default 函数调用（也兼容导出 `commands` 对象）。文件改动/新增 `do.mjs` 需要重启服务。

```text
~/.kolorbot/agent/skills/my-skill/
├── SKILL.md
└── do.mjs
```

```js
export async function activate(api) {
  api.command('search', async (args) => `query: ${args.query}`, {
    description: 'Search the web',
  });
  // api.registerCommand(...) 是别名
  // api.settings({ load, actions }) 会启用技能条右侧的设置齿轮
  // api.onDispose(fn) 在服务关闭时清理
}
```

| `api` 字段 | 说明 |
| --- | --- |
| `api.command(name, handler, { description })` / `api.registerCommand` | 注册命令；命令名正则 `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`，禁止重名。`handler(args)` 可同步/异步，返回字符串或 `{ content, isError? }`；其它值 JSON 化。 |
| `api.env` | 合并后的进程环境（含环境变量回退 key；不含 providers.json 中当前 key）。 |
| `api.skillId` / `api.skillDir` | 当前技能 id 与绝对目录。 |
| `api.settings({ load, actions })` | 注册设置页数据/动作。`load` 返回 `title/description/text/images[{url,label}]/links[{label,url,primary}]/actions[{id,label,confirm,danger}]`；动作 POST 后若返回 undefined 自动重新 `load()`。 |
| `api.onDispose(fn)` | 应用关闭/配置 dispose 时清理浏览器、连接等。 |

- 每个加载后至少有一个命令或 settings 的技能生成**一个**工具 `<skill_id>_do({ command, args? })`：`command` 是枚举值，`args` 原样作为 JSON 对象传 handler；非法/未知命令与 handler 异常返回 `isError` 文本。命令执行并发标记为 `exclusive`。
- 技能在服务进程内运行，属于本地可信代码，无沙箱；`api.env` 只是便利，进程环境本身对它可见。
- 相关 API：`GET /api/skills/:id/settings`、`POST /api/skills/:id/settings/:action`、`GET /api/skill-assets/:id/*`（仅头像式图片扩展名，带路径前缀检查）。

### Skill code 网页插件

技能目录里的 `code/index.js` 是浏览器 ES module 入口；页面加载后请求 `GET /api/skill-code`，逐个动态 `import(url?v=...)`，取 `default ?? activate` 并调用 `activate(window.KolorBot)`。没有入口就不会加载。入口可以用相对 import 引用 `code/` 下文件（`.js/.mjs/.css/.json/.svg/.png/.jpg/.jpeg/.webp` 可被 `/skill-code/<id>/<file>` 读取，服务端对 `codeDir` 做前缀穿越检查）。不再有「专属 → 兼容 → 内置」三组排序；现在就是合并后的根顺序（用户 → 内置）。

`window.KolorBot`（`version: "1.0"`，页面 `app.js` 末尾硬编码）当前实际导出：

| API | 说明 |
| --- | --- |
| `getConversation()` / `getMessages()` | `GET /api/conversation`；`conversation.messages` 只含当前可见 epoch，`getMessages` 返回该扁平数组，最新在后。`conversation` 仍带 topics/segments 旧形状。 |
| `getModels()` / `selectModel(providerId?, model?)` | 读 `/api/providers`；`selectModel` 调 `PUT /api/model` 后刷新页面模型状态，切换的是**全局** active。 |
| `getPersona()` | `GET /api/agent` → `{name, headImage, avatarUrl}`（name 回退 `KolorBot`，avatarUrl 为空或远程 http URL 或 `/api/agent/avatar`）。 |
| `getAvatar()` | 读取 avatarUrl 的 Blob；空或失败返回 null；远程头像也可取。 |
| `getState()` | 当前页面的 `{page, currentTopic, conversation, running}` 快照（不是响应式引用）。 |
| `sendMessage(text, options?)` | 直接 `POST /api/chat`；`options.signal` 可取消请求，`options.onEvent(event)` 收原始 SSE；如给 `providerId`/`model` 会先调 `selectModel`。返回 `{text, events, error}`（`error` 为 `web/error`/`agent/error` 文本或 null；HTTP 错误 throw）。 |
| `subscribe(listener)` / `on(type, listener)` | 监听页面看到的运行事件，返回移除函数；回调额外带 `sessionId`、`source: 'web' \| 'plugin'`、`at`。刷新会丢订阅。 |
| `openPage(options)` / `closePage()` | 打开/关闭全屏插件页（`{id?, title?, hash?, render(root), onClose?}`；默认 `#/plugin/<id>`，Back 可关，同一时刻一个页；返回 `{root, close, setTitle}`）。 |
| `navigate(hash)` | 设置 `location.hash`（必须以 `#` 开头），如 `#/chat`。 |
| `addStyle(css)` / `addScript(code)` / `setGlobal(name, value)` | 注入并返回移除函数；`setGlobal` 名称须合法 JS 标识符。 |

`sendMessage.onEvent`/`subscribe` 可见的事件包括：服务端的 `ready`（本轮接入后的 tools/model）、`run/state`、`turn/start`、`step/start`、`text/delta`、`reasoning/delta`、`assistant/message`、`tool/call`、`tool/result`、`tool/skipped`、`step/end`、`turn/end`、`agent/error`、`mcp/connected`/`mcp/error`（Web 未接 MCP 故不会出现）、`web/error`、`run/cancelled`、`session/saved`，以及未运行 attach 时可能的重放结束。详情以 `kolorbot-agent-loop/src/events.ts` 与 `server.ts` 的 `serializeEvent` 为准；插件不应假设不存在的旧 `topic/switch`、`topic/applied` 事件。

插件运行在页面同源环境，无额外沙箱，不要安装不可信技能。

---

## 外部消息 + 回调

`POST /api/message`（字段也接受 `text` 与 `callback` 作为别名）：

```http
POST /api/message
Content-Type: application/json

{
  "message": "帮我看一下工作区",
  "callbackUrl": "http://127.0.0.1:9000/hook"
}
```

- 成功受理返回 `202 { "accepted": true, "callbackUrl": "...", "message": "..." }`；消息或 callback 缺失/非法 400；`callbackUrl` 只接受 `http:`/`https:`；没有可用模型 400；主对话 `runs.isRunning('main')` 或另一个外部回调轮占用时 **409，不排队**。
- 内部调用本机 `POST /api/chat`，因此走当前长上下文（AI.md + 摘要 + 最近 10 轮全文），不是旧话题分类/记忆注入。回调轮本身不生成源为 scheduled 等通知，它就是主对话的普通 turn。
- 按顺序向 `callbackUrl` POST（10 秒超时，失败写日志、不中断 AI）：
  - `context`：每次 assistant 文本段被工具调用、`turn/end`、取消或错误切开时发送 `{type:"context", last:false, context, text, sequence, at}`；`last:false`。
  - 终态 `done`：`{type:"done", last:true, status:"done"|"cancelled", text, contexts, at}`（取消时 status 为 cancelled）。
  - 终态 `error` `{type:"error", last:true, error, text, contexts, at}`；内层竞态 409 发 `{type:"busy", last:true, error, at}`（无 contexts 字段）。
- 回调没有 SSRF 防护，只适合可信环境。
- 测试覆盖：受理与 context 回调、忙时 409。

---

## HTTP API（当前可达）

静态文件只认 `STATIC_FILES` 白名单：`/`、`/index.html`、`/app.js`、`/styles.css`、`/logo.png`、`/favicon.svg`、`/icons/{chat,topics,history,skills,task,schedule,models,memory,setting,notice}.svg`；另有 `/skill-code/:id/*` 动态技能文件。`public/icons/computer.svg` 存在但不在白名单。所有响应 `cache-control:no-store`（静态）。无鉴权。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/config` | 版本、环境模型配置（不返 key）、active 模型、hasModel、home/agentRoot/frameRoot/workspaceRoot/skillsDir/conversationDbPath。 |
| GET | `/api/conversation` | `{conversation:{topics,segments,messages}, current:{topic,segment}}`；messages 仅当前 epoch 可见消息。 |
| POST | `/api/chat` | SSE。body 至少 `text` 或 `notice`；`notice:{type:"notice",name,about}`；`autoNext?` 默认 true；无模型 400，main 忙 409；支持 `/self-md-*` 改写。 |
| POST | `/api/chat/cancel` | `{sessionId}` 取消当前 main turn，返回 `{cancelled}`。 |
| POST | `/api/clear` | main 运行中 409；归档当前所有完整轮次、清消息，只保留最新 20 条摘要并延续轮号。 |
| GET | `/api/tasks` | **轮次摘要**：`{summaries:[{roundIndex,dayKey,summary,userCategory?,createdAt,compressedAt?}]}`；`userCategory` 缺省补 `user`；不过滤 epoch。 |
| GET | `/api/schedules` | `?include_completed=1`；`{now,nextAt,tasks}`；任务为原始对象含 code。 |
| GET / DELETE | `/api/schedules/:id` | 单条 / 删除并刷新调度。 |
| POST | `/api/schedules/:id/pause`、`/resume` | 暂停/继续，返回 `{task}`；completed 409，resume 需 paused 且有下次时间（code 除外）。 |
| GET / DELETE | `/api/notifications` | 通知列表（最新在前，最多 200）/ 清空。 |
| DELETE | `/api/notifications/:id` | 删除单条，不存在 404。 |
| GET | `/api/agent`、`/api/agent/avatar` | AI.md 解析出的名字、headImage、avatarUrl；本地头像文件读取（png/jpg/jpeg/webp/gif/svg，缺文件 404）。 |
| GET / POST | `/api/providers` | 脱敏 provider 列表 + active + kinds/protocols.llm/vendors/defaults / 添加并发现模型（201）。 |
| DELETE | `/api/providers/:id` | 删除提供商并按规则回退 active。 |
| POST | `/api/providers/:id/models` | 重新发现模型（仅 openai/anthropic 有效协议）；空列表报错。 |
| PUT | `/api/model` | 切换全局模型；`{providerId:"", model?:""}` 清空选择回退环境变量。 |
| GET / PUT | `/api/memory` | 旧 MemoryStore 载荷：`{settings,diaryIdleMinutes,self,today}`；PUT `{diary:{autoAppend:boolean}}` 只切旧开关，当前 UI 不用。 |
| GET | `/api/skills` | 合并技能列表、signature、roots、唯一 categories=`agent`；每项附 hasCode/hasDo/hasSettings/doCommands。 |
| GET | `/api/skills/:id` | 技能详情（SKILL.md 原文 + files + 标记）。 |
| GET / POST | `/api/skills/:id/settings`、`/api/skills/:id/settings/:action` | do 技能设置页数据 / 执行动作。 |
| GET | `/api/skill-assets/:id/*` | 技能设置页图片（只允许图片扩展名，带路径检查）。 |
| GET | `/api/skill-code` | 有 `code/index.js` 的浏览器插件列表 `{skills:[{id,name,source,url}]}`。 |
| GET | `/skill-code/:id/<file>` | 读取合并技能 `code/` 下的文件；非 `/api` 静态分支。 |
| POST | `/api/message` | 外部消息 + callbackUrl；202/400/409；见上节。 |
| GET | `/api/sessions`、`/api/sessions/:id` | 单对话 `main` 的旧兼容外壳；id 只支持 `main`。 |
| GET | `/api/sessions/:id/run`、`/api/sessions/:id/stream?from=N` | 当前/刚结束 run 状态与缓冲 / SSE 回放 + 实时 attach（客户端回连用）。 |
| GET | `/api/sessions/:id/export` | 兼容导出 JSON（当前段 `context`，不含轮次摘要）。 |
| POST | `/api/sessions/import` | body `{json:"...",name?}` 或裸对象；要求 context 数组，清空旧消息并导入为 `imported` 新段（旧兼容，不建新会话）。 |
| POST | `/api/sessions/:id/reset` | 彻底清空消息/摘要/归档/轮号 meta（**不是 `/clear`**），保留 topics/通知等。 |
| PUT | `/api/sessions/:id/context` | 旧兼容：用给定 `{context}` 替换当前 segment 消息。 |
| PUT | `/api/sessions/:id/topic` | 旧兼容 **no-op**，返回 200 但不持久化。 |
| GET / PATCH / DELETE | `/api/sessions/:id` | 读 session+running / 改 meta 名称 / 清空（同 reset 清空范围）并取消运行。 |
| GET / POST | `/api/sessions` | GET 一个 `main` 摘要 + running；POST 接受参数但**不会新建**，返回同一个会话。 |

**永远到不了的旧路由**：`/api/calendar`、`/api/days/:date`、`/api/topics`、`/api/topics/:slug`、`/api/topics/:slug/days/:date`、`/api/topics/:slug/days/:date/diary`、`/api/topics/:slug/projects`、`/api/heartbeat`、`/api/projects`、`/api/projects/:id`、`/api/diary/organize`、`/api/scheduled*` 等，请求会在 `handleApi` 开头直接返回 **404 `not available in long-conversation mode`**（对应 handler 仍留在源码里，不要写进现行 API）。

---

## 作为库使用 `kolorbot-agent-loop`

```ts
import { KolorAgent, defineTool } from 'kolorbot-agent-loop';

const agent = await KolorAgent.create({
  apiUrl: 'https://api.deepseek.com',
  apiModelName: 'deepseek-chat',
  apiKey: process.env.DEEPSEEK_API_KEY!,
  // apiProtocol: 'anthropic' 也可；默认 'openai'
});

for await (const event of agent.stream('列出当前目录并总结')) {
  if (event.type === 'text/delta') process.stdout.write(event.text);
  if (event.type === 'tool/result') console.log(`\n[tool] ${event.name} → ${event.content}`);
}
```

- 一个 `KolorAgent` 同时只跑一个 turn；`run()` 返回 `TurnResult`，`stream()` 是异步事件流；`cancel()` 取消，`dispose()` 清理。`agent.importContext(context, {mode?:'replace'|'append'})` / `exportContext()` 可往返；创建时也可传 `context`，都会校验 toolCalls 与 tool result 配对。上下文只在内存会话里，**持久化由 Web/存储层负责**。
- 核心本身**没有自动摘要/上下文压缩**；摘要、epoch、归档是 `kolorbot-web` 的 `long-context.ts` + server 实现的。核心没有自动重试、steering/followup 队列或子代理。Anthropic 与 OpenAI 两种线上协议均已实现；`provider protocol native/code is not wired`。
- 工具：`defineTool` 声明 `name/description/inputSchema/execute`，可选 `concurrency:'parallel'|'exclusive'`、`timeoutMs`、`concludeTurn`。调度器有界并行、独占屏障、按模型顺序提交结果；取消会给未执行调用补 `tool/skipped` 结果。工具异常/参数非法/未知工具/超时变 `isError`，在 `context.signal` 下可协作取消，硬超时仍会竞速。
- KolorFrame 默认启用：`KolorAgent.create(config,{kolorFrame:{root,skillsRoot?,extraSkillRoots?,background?}})`；传 `kolorFrame:false` 关闭。共享 `BackgroundBashManager` 用于跨 agent 的后台 bash 任务与完成回调。

| `KolorConfig` 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `apiUrl` / `apiModelName` / `apiKey` | 必填 | 协议由 `apiProtocol` 选择（默认 `openai`）；`apiUrl` 对 OpenAI 规范化为 chat completions 地址，Anthropic 用 messages 地址。 |
| `systemPrompt` | `DEFAULT_SYSTEM_PROMPT` | 传 `''` 可关闭 system message；Web 会追加自己的长对话规则。 |
| `maxSteps` | `80` | 单轮模型调用上限。 |
| `maxParallelToolCalls` | `10` | 并行工具上限。 |
| `toolTimeoutMs` | `120000` | 单工具默认超时；bash 定义超时 10 分钟。 |
| `requestTimeoutMs` | `300000` | 单次模型请求超时。 |
| `maxToolResultChars` | `100000` | 工具结果进入会话前的截断阈值。 |
| `agentId` | `kolor-agent` | 事件/工具上下文标识；可被 options.id 覆盖实例 id。 |
| `mcpServers` | `[]` | **库能力**：stdio（command/args/env/cwd/enabled/concurrency/timeoutMs/connectTimeoutMs）、Streamable HTTP（transport:'http', url, headers...）、旧 SSE（transport:'sse'）；工具名 `mcp__<server>__<tool>`，连接事件 `mcp/connected` / `mcp/error`。默认 `mcpDefaultConcurrency:'parallel'`、`mcpConnectTimeoutMs:20000`。Web 不读取 `kolor.json`、没有 MCP 页/API，也不向 AgentPool 传 mcpServers。 |

> 各包 README 与 `package.json` description 已于 2026-12-19 按当前源码同步（`kolorbot-agent-loop` 现在明确写了 Anthropic、63 个测试和仅库可用的 MCP）。本根 README 的架构与限制说明是总览；`docs/` 截图仍是旧 UI 截图。
>
> 旧 `kolorbot-memory` 的日记和话题注入 helper 仍保留供遗留模块/单测使用，但不是当前主上下文路径；`clipSelf` 现在也由当前长上下文复用。该包没有独立 README 的情况已补上 `packages/kolorbot-memory/README.md`。

---

## 从话题模式迁移后留下的遗留部分

当前 `main` 包含 `experiment/long-conversation` 系列提交（`53daa7e` 起）与新的主线提交 `a8e9e95`。旧话题模式代码并未彻底删除，以下极易误判：

| 模块/路径 | 状态 |
| --- | --- |
| `long-context.ts`、`search-tool.ts`、`round_summaries/archived_rounds/conversation_meta` | **现行**。 |
| `schedule-store.ts`、`schedule-tools.ts`、`trigger-scheduler.ts`、`code-task-runner.ts`、`scheduled_tasks` | **现行**。 |
| `topic-classifier.ts`（`classifyTopic` / `looksLikeNewTask`）、server 里 `resolveTopicDecision` / `buildTopicMessage` | 遗留未调用；每条消息**不再**做分类。相应单测仍通过，仅说明函数还在。 |
| `topics/segments` 表、`SingleConversation.context`、旧 `topic/switch` 注释 | 仅作兼容 facade；主模型上下文不用，全部消息进当前 segment。 |
| `diary-tools.ts`、`diary-idle.ts`、`heartbeat.ts`、`task-scheduler.ts`、`topic-projects.ts`、旧 `diaryPool`/`heartbeatPool`/`scheduledPool` | 代码与模块测试仍在；server 构造但未启动心跳/旧定时调度，diary/backfill 触发入口被 404 拦截，主池不注册其工具。 |
| `MemoryStore` 的日记/话题文件、`buildTopicDiaryMessage`、`formatTopicMemoryBlock` 等 | 库/遗留辅助；主上下文不读 `memory/` 或日记；`/api/memory` 仍可读旧 diary 与 AI.md。 |
| `public/app.js` 中 `routeTopics` / `routeProjects` / 旧 `openSchedule/addTask` 等 | 无调用且引用已移除的 DOM，属于死代码；不要据此写 UI 文档。 |
| `docs/` 旧截图 | 仍是 2026-11 初界面；根 README 已不再嵌入它们作为当前界面依据。`package.json` description 已更新。 |

### 人设 AI.md 与头像

- 位置 `<agentRoot>/AI.md`（默认 `~/.kolorbot/agent/AI.md`），不要求文件存在。名字取首个非空行 `# 名字`；头像取 `## head-image` 后首个非空 `>` 行，可带引号；缺失时 `/api/agent` 回退 name `KolorBot`、空头像。解析不要求头部严格相邻。
- 头像路径：`http(s)` 直接交给 `<img>`；`file://` 转本地路径；本地相对路径现在相对 **`agentRoot`**（AI.md 所在目录）解析且必须在该根内（本轮修复；之前误按 frameRoot）；绝对路径只检查存在，扩展名限 png/jpg/jpeg/webp/gif/svg；`/api/agent/avatar` 每次 no-store 读取。
- AI.md 进入普通上下文的人设块及 wake/good_morning 的 persona-only 上下文时，当前 `buildMemoryContext` 与旧 formatter 共用一个 **`clipSelf`：UTF-8 字节超过 1 MiB 会截断并附 `AI.md truncated at 1 MiB` 标记**（本轮修复）。提示词仍要求模型保持小文件；`MemoryStore.self()` 的 `overLimit` 只做报告。
- `/self-md-update`（按当前对话更新）与 `/self-md-tell <信息>`（空信息 400）由 server 改写成英文任务消息，提示中带上真实 `memory.selfPath`（默认 `<agentRoot>/AI.md` 的绝对路径），并说明用 `write_file` 写该文件。主池的 Frame 传入 `allowedFiles:[memory.selfPath]`，因此 `read_file` / `write_file` 可以精确访问这个工作区外的 AI.md，其他外部路径仍被拒绝。已有端到端测试：模型通过 `write_file` 写该路径后 `/api/agent` 读到新名字（本轮修复）。
- 当前没有 Agent 设定页；头像/名字显示在侧栏卡片，页面改由直接编辑或模型工具完成。

---

## 测试与已知限制

**2026-12-19 本轮修复后实测**：

```text
pnpm build  ✅
pnpm test   ✅ 189/189
  kolorbot-agent-loop  63  （12 文件）
  kolorbot-conversation 11
  kolorbot-memory       11
  kolorbot-skills        9
  kolorbot-web          95  （19 文件；新增 config、技能注入、人设写入、图片转换等回归测试）
```

测试全部用本地 HTTP mock provider/假模型，无需外网/真实 key。**UI 没有自动化浏览器/DOM 测试**；静态 HTML 断言、模块单测不能代替手测。旧话题模块的单测（heartbeat/task-scheduler/topic-projects/topic-classifier/diary-tools）仍然绿，不代表它们在当前组合根启用。

已知限制与设计缺口（本轮已修复的 review 项在本节末尾列出）：

1. 单用户、无鉴权、无 HTTPS/权限隔离；`bash`、do 技能、code 条件任务都是本地可信执行；code 只是 worker 超时隔离，不是安全沙箱。
2. 只有一条对话；没有会话列表/搜索/新建；历史页只看摘要，不能在 UI 点开完整轮次；隐藏/归档全文只可由模型的 `search-do`/`read-round` 读取。
3. 摘要生成失败不重试、无补偿；多数旧摘要会在 70→20 或 `/clear` 保留 20 时永久删除（归档只保存被 `/clear` 时的完整消息）；epoch 存在时不做 70→20 裁剪，长跑可能摘要越积越多。
4. 旧话题/日记/心跳/旧项目模块、server 内不可达旧 handler、`app.js` 旧路由函数仍作为遗留代码留在仓库里（不再接入主流程）；本轮没有大规模删除这些代码，详见 HANDOFF。
5. `docs/` 截图仍是旧 UI；外部 Windows release 的源码未在本次重新打包，发布目录的 README 已单独同步为当前模式（见 HANDOFF），未做 release 的 UI 端到端验证。

**本轮已修复的 review 代码问题**（均有回归测试）：`/self-md-*` 现在能写真实 AI.md（Frame `allowedFiles` 精确白名单 + 提示词带绝对路径）；主上下文恢复 `<system-skills>` 注入；摘要池 `kolorFrame:false` 真正无工具；AI.md 现行上下文 1 MiB 截断；头像相对 `agentRoot`；`KOLOR_FRAME_ROOT` 不再移动 `agentRoot`/DB/技能；Anthropic Messages 转换 `image_url` 为 image block（base64 与 URL）并支持拒图降级；无效 `KOLOR_WEB_PORT` 不再阻止回退、`KOLOR_WEB_PORT=0` 随机端口可用；`restart.ps1` 用 `logs/kolorbot-web.state.json` 让随机端口实例的 status/stop/restart 可定位；同时修正过期 JSDoc、bash 超时描述、测试命名、包描述、builtin 标签与版本常量，删除了无消费者的旧技能配置字段。

## License

[MIT](LICENSE)
