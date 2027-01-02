# kolorharness-agent-loop

> 包目录仍是 `packages/kolorbot-agent-loop`；npm 包名为 `kolorharness-agent-loop`。活跃库模块；新核心仍在使用。

KolorHarness 的智能体主循环：不依赖宿主框架的 Node.js 运行时，可单独作为库使用。当前 main（2026-12-19）已接入 OpenAI 兼容 Chat Completions 与 Anthropic Messages 两种线上协议。

- **模型客户端**：`OpenAiCompatibleClient` 与 `AnthropicClient`，手写 SSE 解析，支持 text / reasoning / tool-call 增量、usage、超时与 OpenAI 的非流式 JSON 兜底。常见厂商预设、模型发现、提供商存储与 active 选择在 `kolorbot-web`，不属于本包。
- **工具调度**：有界并行池、`exclusive` 独占屏障、按模型顺序提交结果、取消时给未派发调用补 `tool/skipped`；未知工具、非法参数、异常、超时都变 `isError` 结果。
- **内置 KolorFrame**：默认启用；文件读写、目录、bash、后台 bash、`skills`、`read_image` 共 8 个本地工具。
- **可选 MCP 客户端**：stdio、Streamable HTTP、旧 SSE（`mcpServers`）；工具名 `mcp__<server>__<tool>`，只接 tools。**Web 应用没有接线 MCP；这是库能力。**
- **完整事件流**：`turn/start`、`step/start`、`text/delta`、`reasoning/delta`、`assistant/message`、`tool/call`、`tool/result`、`tool/skipped`、`step/end`、`turn/end`、`agent/error`、`mcp/connected`、`mcp/error`。
- **上下文校验**：`validateAgentContext`；会话只在内存中。工作区/会话持久化、手动 `/compact` 压缩与摘要由 `kolorharness-web` 负责。

完整项目文档见根 [README.md](../../README.md) 与 [docs/CODER.md](../../docs/CODER.md)。

## 安装 / 测试

```bash
pnpm install
pnpm --filter kolorharness-agent-loop build
pnpm --filter kolorharness-agent-loop test
```

当前 **63 个测试**（12 个测试文件，全部离线）：主循环、SSE、OpenAI/Anthropic 客户端、并行/独占/取消/超时调度、上下文校验、Frame 8 工具（含 `allowedFiles` 精确白名单）、后台 bash、视觉附图请求/Anthropic image block 转换/拒图重试、真实 stdio/HTTP MCP 子进程端到端。

## 用法

```ts
import { KolorAgent, defineTool } from 'kolorharness-agent-loop';

const agent = await KolorAgent.create({
  apiUrl: 'https://api.deepseek.com',
  apiModelName: 'deepseek-chat',
  apiKey: process.env.DEEPSEEK_API_KEY!,
  // apiProtocol: 'anthropic' 可改用 Anthropic Messages API；
  // systemPrompt、maxSteps 等配置见下表。
});

for await (const event of agent.stream('这个项目是什么？')) {
  if (event.type === 'text/delta') process.stdout.write(event.text);
  if (event.type === 'tool/result') console.log(`[tool] ${event.name} -> ${event.content}`);
}

agent.on('tool/result', (event) => console.log(event));
await agent.dispose();
```

`KolorFrame` 默认注册（默认工作区 `process.cwd()`，默认技能根 `~/.agents/skills`）：

```ts
const agent = await KolorAgent.create(config, {
  kolorFrame: {
    root: process.cwd(),
    skillsRoot: '...',
    extraSkillRoots: ['...'],
    // 可选：精确允许 read_file/write_file 访问的工作区外文件（Web 用来访问 AI.md）
    allowedFiles: ['C:/Users/me/.kolorharness/agent/allowed.txt'],
  },
  // kolorFrame: false 可关闭全部本地工具
});
```

自定义工具：

```ts
const time = defineTool({
  name: 'get_time',
  description: 'Return the current time',
  inputSchema: { type: 'object', properties: {} },
  execute: () => new Date().toISOString(),
});

const agent = await KolorAgent.create(config, { tools: [time] });
```

MCP（可选）：

```ts
const agent = await KolorAgent.create({
  ...config,
  mcpServers: [
    { name: 'fs', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '.'] },
    { name: 'remote', transport: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer ...' } },
  ],
});
```

## 配置（实现默认值）

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `apiUrl` / `apiModelName` / `apiKey` | 必填 | 协议由 `apiProtocol` 选，默认 `openai`。实际只接入 openai 与 anthropic；`native` / `code` 构造时抛 `not wired`。 |
| `systemPrompt` | `DEFAULT_SYSTEM_PROMPT`（4 句） | 传 `''` 关闭 system message。Web 会追加自己的长对话提示。 |
| `maxSteps` | `80` | 单轮模型调用上限。 |
| `maxParallelToolCalls` | `10` | 并行工具上限。 |
| `toolTimeoutMs` | `120000` | 单工具默认超时；Frame `bash` 自带 10 分钟 timeout。 |
| `requestTimeoutMs` | `300000` | 单次模型请求超时。 |
| `maxToolResultChars` | `100000` | 进入会话前工具结果截断。 |
| `agentId` | `kolor-agent` | 事件/工具上下文中的标识。 |
| `mcpConnectTimeoutMs` | `20000` | MCP 握手超时。 |
| `mcpDefaultConcurrency` | `parallel` | MCP 工具默认并发模式。 |
| `temperature` / `maxTokens` | `undefined` | 可选。 |
| `mcpServers` | `[]` | stdio（command/args/env/cwd/enabled/concurrency/timeoutMs/connectTimeoutMs）、http（url/headers）、sse（url/headers）。 |

> 默认值以 `src/config.ts` 的 `DEFAULTS` 常量为准（80 / 300000 / 120000），JSDoc 已同步。

## KolorFrame 本地工具

| 工具 | 行为与限制 |
| --- | --- |
| `read_file` | UTF-8，`path` / `offset?` / `limit?`；默认 2000 行、最大 20000 行；文件上限 2 MiB。 |
| `write_file` | `path` / `content` / `append?`；自动建父目录；单次写入上限 8 MiB。 |
| `list_files` | `path?` / `depth?`（1–5，默认 2）；最多 1000 项；不跟随 symlink。 |
| `bash` | `command` / `cwd?` / `timeout_ms?` / `wait?`；实现默认与硬超时均 10 分钟（1 秒–10 分钟）；输出每流截 100k 字符、maxBuffer 8 MiB；**不沙箱**。`wait:true` 后台。 |
| `read_bash_output` | `taskName`；运行中追加 `(Running...)`；自然结束后返回完整缓冲并删除记录、抑制完成通知。需提供共享 `background`。 |
| `stop_bash` | `taskName`；停止后台进程，输出仍可读，不发完成通知。 |
| `skills` | `id`；在 `skillsRoot` → `extraSkillRoots` 中找第一个，返回完整 `SKILL.md` + 文件列表。 |
| `read_image` | `path`；工作区或技能根内 PNG/JPEG/GIF/WebP/BMP，上限 8 MiB；返回元数据并附原始 base64 图片给下一次模型请求（OpenAI 用 `image_url` part，Anthropic 转 base64/url `image` block）。 |

- `read_file` / `write_file` 默认限制在 `root` 内，还可用 `KolorFrameOptions.allowedFiles: string[]` 列出工作区外**精确可读写**的文件绝对路径（其他外部路径仍报错；`list_files` / `bash` cwd / `read_image` 不走该白名单）。这是词法边界、不解析 symlink；`bash` 不沙箱。
- 后台 bash：`BackgroundBashManager` 默认最多 8 个同时 running，任务名取首命令 token basename 并处理冲突 `_2`/`_3`；记录在内存，进程退出即失效。
- **视觉说明**：`read_image` 的图片以 OpenAI 风格 `image_url` content 附到下一次模型请求；OpenAI 兼容链路会按模型名启发式判断。`AnthropicClient` 会把 text/image_url parts 转为 Anthropic blocks：`data:image/(png|jpeg|gif|webp);base64,...` → `{type:'image',source:{type:'base64',media_type,data}}`，http(s) 图片 URL → `{type:'image',source:{type:'url',url}}`；不支持的 data 类型（如 BMP）会抛出含 image 的错误。两条链路在首次带图请求未出字就被拒且错误像「不支持图片」时都会丢掉图片重试一次纯文本。`packages/kolorbot-agent-loop/test/anthropic.test.ts` 覆盖转换。
- 来源/根目录、Web 的 `browseruse` 等技能属于 `kolorbot-web`，不在本包；本包不加载 `kolor.json`。

## 公开 API

| 导出 | 作用 |
| --- | --- |
| `KolorAgent` | `create()` / `run()` / `stream()` / `cancel()` / `dispose()` / `importContext()` / `exportContext()`，`on()` 订阅事件 |
| `defineTool`、`ToolRegistry`、`executeToolCalls` | 工具声明/注册表/调度器 |
| `OpenAiCompatibleClient`、`AnthropicClient`、`toAnthropicMessagesUrl`、`parseSseData` | 模型客户端与协议工具 |
| `McpManager`、`mcpToolName` | MCP 连接管理与命名 |
| `SessionLog`、`validateAgentContext` | 追加式内存会话与导出上下文校验 |
| `FRAME_TOOLS`、`callFrameTool`、`resolveFramePath`、`BackgroundBashManager` 等 | KolorFrame 工具实现与后台任务管理；内部另导出 `resolveFrameFilePath` 支持 `allowedFiles` |
| `resolveConfig`、`toChatCompletionsUrl`、`DEFAULT_SYSTEM_PROMPT` | 配置校验与 endpoint 规范化 |
| `KolorConfigError` / `KolorApiError` / `KolorStateError` / `KolorToolError` / `KolorAbortError` | 错误类型 |

`importContext(context, { mode?: 'replace' | 'append' })` 校验：只允许 user/assistant/tool；每个 assistant 的 `toolCalls` 必须恰好被对应 tool 结果全部回答一次，不能悬空/重复；`toolCall.id` 全局唯一；`arguments` 只校验是字符串（不验证其内部 JSON）；不接受 `system`。`KolorAgent` 自身不会把会话持久化到磁盘。

## 已知限制

- 会话只在内存中，不持久化、不自动摘要或压缩（Web 层的 round summaries 是产品实现，不是本包能力）。
- 同一 agent 同时只能跑一个 turn；没有 steering / followup 队列、自动重试、子代理。
- 实际仅接入 OpenAI Chat Completions 与 Anthropic Messages；`native` / `code` 协议未实现。Anthropic 图片已支持 PNG/JPEG/GIF/WebP 的 base64 data URL 与 http(s) URL，不支持 BMP（会触发降级）。
- MCP 只接 tools，未接 resources / prompts / sampling；stdio 子进程/HTTP 连接失败只记 `mcp/error` 不影响本地工具。
- `VERSION`（MCP 握手用）已与 package.json 对齐为 0.4.0。
