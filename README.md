# KolorHarness

KolorHarness（前名 KolorCode，更早名 KolorCore）是一个本地运行的个人 Agent 工作台：把本机目录登记为**工作区**，在每个工作区里创建互不干扰的**会话**。会话中的 Agent 可以读写文件、运行 bash、管理定时任务，并通过**技能**与**插件（plupin）**扩展能力；模型由全局的模型提供商配置决定。

当前版本为 **0.4.0**，运行时要求 **Node.js >= 22.5**，包管理使用 **pnpm 10**。活跃工作区包为 `kolorharness-web`、`kolorharness-agent-loop`、`kolorharness-skills`（源码目录仍叫 `packages/kolorbot-*`）；默认全局数据目录为 `~/.kolorharness`，可用 `KOLORHARNESS_HOME` 覆盖。

> KolorHarness 默认是本地单用户服务，Web 与插件路由没有身份认证；只应在可信环境中使用。本 README 只做概念导读，**实现逻辑、完整 API 与插件开发方法见 [docs/CODER.md](docs/CODER.md)**。

## 快速开始

### 环境与启动

```powershell
pnpm install
pnpm web
```

打开终端里打印的地址，默认是 <http://127.0.0.1:3399>。默认端口被占用时会依次尝试 `3420` 和系统分配的随机空闲端口。也可以显式指定监听地址与端口：

```powershell
pnpm web -- --host 127.0.0.1 --port 3399
# Windows 上也可以用启停脚本
.\restart.cmd restart -BindHost 127.0.0.1
```

首次使用：

1. 在侧栏点 **＋ 添加**，用文件夹选择器登记一个本机目录作为工作区。
2. 在左下角齿轮 → **模型** 添加模型提供商并选择模型；或通过环境变量提供回退模型（`KOLOR_API_URL`、`KOLOR_API_MODEL`、`KOLOR_API_KEY`，也接受 `DEEPSEEK_API_KEY`）。
3. 新建一个会话并发送消息。会话里的文件与 bash 工具以当前工作区目录为根。

全局数据默认放在 `~/.kolorharness`（`KOLORHARNESS_HOME` 可覆盖；旧 `KOLORCODE_HOME` / `KOLORCORE_HOME` / `KOLOR_HOME` 仍兼容；首次默认启动会迁移旧 `~/.kolorcode`、更早的 `~/.kolorcore` 或 `~/.kolorbot`）：

| 路径 | 内容 |
| --- | --- |
| `~/.kolorharness/workspaces.json` | 已登记的工作区 |
| `~/.kolorharness/agent/providers.json` | 模型提供商与当前选择 |
| `~/.kolorharness/agent/skills/` | 用户技能 |
| `~/.kolorharness/plupins/` | 用户插件 |

其他常用命令：

| 命令 | 作用 |
| --- | --- |
| `pnpm typecheck` | 全部活跃包 TypeScript 类型检查 |
| `pnpm test` | 运行全部测试 |
| `pnpm build` | 构建全部活跃包到 `dist/` |
| `pnpm web:dist` | 构建后用编译产物启动 Web |
| `pnpm demo` / `pnpm demo:quickstart` | 独立的 `kolorharness-agent-loop` 示例 |

完整环境变量、测试覆盖与配置说明见 [docs/CODER.md](docs/CODER.md)。

## 工作区与会话

### 工作区（Workspace）

- 工作区是你登记在 KolorHarness 里的本机目录；**没有默认工作区**。可通过侧栏的 **＋ 添加** 用文件夹选择器登记，也可以调用工作区 API。
- 登记信息保存在 `~/.kolorharness/workspaces.json`，只包含目录路径、昵称和时间等元数据；不会移动或复制目录。同一目录（解析真实路径、Windows 下忽略大小写）重复登记会返回原工作区。
- 工作区根目录就是 Agent 的文件与 bash 工具边界：`read_file`、`write_file`、`list_files`、`bash` 等工具都在当前工作区里工作。
- 工作区可以**改昵称**或**删除工作区**。删除只取消登记，不删除目录和其中的数据；工作区里的会话与消息保存在 `<workspace>/.kolorharness/chats.db`。
- 旧版工作区的 `.kolorcode/chats.db`、更早的 `.kolorcore/chats.db` 或 `.kolorbot/chats.db` 会在首次打开时迁移到 `.kolorharness/chats.db`（插件数据一并保留）。

### 会话（Chat）

- 每个工作区可以有任意多个会话；没有固定的 `main` 会话。会话 id 形如 `chat_<12 位>`，工作区 id 形如 `ws_<12 位>`。
- 不同会话的模型上下文完全隔离：切换会话不会把另一会话的消息装进上下文，也不会跨会话共享摘要或人设。
- 会话列表展示名称、消息数和预览，第一轮用户消息会自动成为标题（首条消息去空白后的前 32 个字符）。每个会话可以改昵称或删除；删除会话会删除它的消息和属于它的定时任务，但保留工作区目录。
- 侧栏顺序为：工作区操作 → **定时** → **通知** → **＋ 新会话** → 会话列表 → 左下角齿轮。左下角齿轮里有全局的 **技能与插件** / **模型** 两个入口；**定时**和**通知**都来自内置插件，由插件通过 `api.sidebar` / `api.page` 动态挂载，核心只保留插件承载页。
- 会话支持运行中的实时输出（SSE）、取消、断线后重放当前运行事件；**每个会话同时只运行一轮**，不同会话可以并行。
- 输入 **`/compact`** 会手动压缩当前会话：隔离的无工具模型把旧摘要与新增消息合并为累计摘要，更新压缩边界；原始消息仍保留在数据库里供审计，但不再发送给模型。**`/clear` 已移除**，不会自动逐轮压缩。

会话数据表：`chats`（含手动压缩摘要与边界）、`chat_messages`。内置定时插件把任务保存在 `<workspace>/.kolorharness/plupins/schedule/schedules.db`（首次启动会从旧 `chats.db` 的 `scheduled_tasks` 表迁移一次）；内置通知插件的收件箱保存在 `<workspace>/.kolorharness/plupins/notifications/notifications.json`。

### 主要组成

| 组成 | 位置 | 职责 |
| --- | --- | --- |
| 进程入口与 HTTP 服务 | `packages/kolorbot-web/src/core-server.ts`、`main.ts` | 配置解析、API、SSE、工作区运行时、工具装配、静态页面 |
| 工作区与会话存储 | `packages/kolorbot-web/src/workspace-store.ts` | 登记表 `workspaces.json`、`chats.db`、消息/压缩字段与迁移 |
| 会话运行 | `packages/kolorbot-web/src/agent-pool.ts`、`runs.ts` | 每个会话的 Agent 池、运行锁、事件缓冲与取消 |
| 定时触发（内置插件） | `envir/plupins/schedule/` | 四种任务类型、独立 SQLite、六个 `schedule_*` 工具、调度器与代码条件检查 |
| 模型与提供商 | `providers.ts`、`model-catalog.ts` | 提供商存储、协议、模型发现与 active 选择 |
| Agent 主循环 | `packages/kolorbot-agent-loop/` | 模型客户端、工具调度、上下文、KolorFrame、后台 bash、MCP |
| Web 界面 | `packages/kolorbot-web/public/` | 工作区/会话、聊天、技能与插件、模型；定时/通知等页面动态挂载自插件清单 |
| 技能与插件 | `packages/kolorbot-skills/`、`packages/kolorbot-web/src/plupins.ts`、`envir/` | SKILL.md 发现、独立 plupin 运行时与内置内容 |

## 技能与插件

### 技能（Skill）

- **技能是说明文档**，不是可执行插件：用户技能放在 `~/.kolorharness/agent/skills/<id>/SKILL.md`；内置环境为仓库 `envir/`，其中 `envir/skills/` 是预留的内置技能根（当前没有内置技能）。技能目录名是 id，同 id 时用户技能覆盖内置技能。
- `SKILL.md` 使用 Claude Skills 风格的 frontmatter（至少包含 `name` 和 `description`），正文是给 Agent 的完整说明；可以有参考文件、脚本等辅助文件。支持 YAML 子集：顶层标量、引号简单转义、`|` / `>` 块和缩进续行。
- 技能列表会以 `<system-skills>` 注入会话上下文（每轮有效，不写入数据库），Agent 还可通过内置 `skills` 工具按 id 读取完整 `SKILL.md` 和文件列表。默认没有内置 PDF 等知识包；当前也没有任何内置技能，BrowserUse 只以内置插件形式提供。
- **技能不再包含 do 能力**：旧技能目录下的 `do.mjs` 会被忽略，不会出现在 `/api/skills`，也不会被工具加载。技能可以有可选的 `code/index.js` 浏览器 UI 扩展（由 Web 的 `/api/skill-code` 读取，仍属于技能体系）。
- 设置齿轮 → **技能与插件** → **技能** 分页只列出 `SKILL.md` 技能及其详情，不再显示 Do 徽标或设置齿轮。

### 插件（plupin）

- 服务器端插件叫 **plupin**（原来的 do 的替代者），它和技能完全独立：用户插件在 `~/.kolorharness/plupins/<id>/plupin.mjs`，内置插件在 `envir/plupins/<id>/plupin.mjs`；同 id 时用户插件覆盖内置插件。技能目录不会被扫描为插件。
- 每个插件目录是一个受信任的 Node.js 模块，可导出 `name`、`description` 和 `activate(api)`；也可以导出 `commands` map 或 default 导入函数。`api` 可以：
  - 用 `command` / `registerCommand` 注册命令，自动获得 `<id>_plupin({command,args})` 工具；
  - 用 `tool` / `registerTool` 注册原生命名的工具（例如通知插件的 `send_notification`，BrowserUse 使用命令型 `browseruse_plupin`）；
  - 用 `settings` 提供设置页数据与操作，用 `sidebar` / `page` / `route` 注册侧栏项、浏览器页面和 JSON HTTP 路由；
  - 用 `host.workspace(id)` / `host.workspaceForChat(chatId)` 定位工作区，用 `host.workspaces()` 与 `host.onEvent(...)` 管理跨工作区后台任务，用 `host.deliverNotice(...)` 向会话投递系统通知，用 `api.httpError(status, message)` 从插件路由返回 4xx/5xx；用 `onDispose` 清理资源。
- 插件可以带自己的 `client.js`（导出 `mount(context)` 的浏览器 ES 模块）、CSS、图标和文件，通过 `/plupin-ui/<id>/*` 提供；前端从 `GET /api/plupin-ui` 取得 sidebar/pages 清单后动态挂载。通知插件正是这样把「通知」加到定时下面并显示自己的工作区通知收件箱。
- 内置插件：
  - **BrowserUse** — [`envir/plupins/browseruse/`](envir/plupins/browseruse/plupin.mjs)：无头 Edge 真实浏览器、实时画面、快照、点击、输入、JS、WebMCP；工具 `browseruse_plupin`。BrowserUse 仅作为插件保留，不再是内置技能。
  - **定时** — [`envir/plupins/schedule/`](envir/plupins/schedule/plupin.mjs)：通过插件 API 注册「定时」侧栏/页面、`schedule_create/list/get/update/complete/delete` 原生工具和 `/api/plupin-app/schedule/schedules*` 路由；调度器在插件内为每个工作区运行，到期用 `host.deliverNotice` 把 `task` 通知送回所属会话。数据在插件自己的 SQLite 中，旧内置表会一次性迁移。
  - **通知** — [`envir/plupins/notifications/`](envir/plupins/notifications/plupin.mjs)：注册原生 `send_notification` 工具、通知页面及 `/api/plupin-app/notifications/notifications*` 路由，通知保存在工作区插件 JSON 中。
- 设置齿轮 → **技能与插件** → **插件** 分页列出已加载插件、命令、原生工具、内置标记与设置齿轮。全局 **模型** 页在齿轮菜单的另一项。
- 插件是本地受信任代码，没有沙箱或签名校验；新装/修改插件需要重启服务，新插件页面需要刷新页面。

### 插件开发与完整 API

插件目录约定、`PlupinApi` 全部方法、浏览器 `mount(context)` 接口、插件路由 API、所有 HTTP 端点、Agent 工具列表、定时/上下文/压缩/存储等核心实现细节，都集中在 **[docs/CODER.md](docs/CODER.md)**。

项目要求与验证入口：

```powershell
pnpm typecheck
pnpm test
pnpm build
```
