# kolorcode-skills

> 包目录仍是 `packages/kolorbot-skills`；npm 包名为 `kolorcode-skills`。活跃库模块；新核心仍在使用。

KolorCode 的技能发现模块：读取符合 **Claude `SKILL.md` 标准** 的技能目录，支持多根目录合并、详情、文件列表、浏览器插件入口和稳定签名。没有 `kolor.json`、MCP 配置解析或旧的三组技能目录；旧 `dist/src/mcp.*` 是过期构建残留，当前 `src/` 没有对应实现。

## 技能目录格式

每个技能一个目录，目录名是 id，里面至少有 `SKILL.md`（文件名大小写不敏感）：

```text
<skills-root>/
└── pdf/
    ├── SKILL.md
    ├── code/index.js     # 可选：kolorbot-web 的浏览器 code 插件入口
    └── scripts/、references/ ...
```

```md
---
name: PDF 处理
description: 提取、合并、拆分 PDF，填写表单，扫描件 OCR。
---

# PDF 处理

正文……
```

- frontmatter 是手写 YAML 子集：首行必须是 `---`，支持顶层标量、引号简单转义、`|` / `>` 块与缩进续行；不解析嵌套映射/数组。其他字段忽略。
- `name`：frontmatter 的 name（trim 后）否则目录 id。
- `description`：frontmatter 的 description（空白折叠）否则正文首段；都空时为 `(no description)`。
- `get/read` 返回完整 `SKILL.md`（含 frontmatter）与相对文件列表：忽略 dot 文件、目录最多两层、最多 100 条。

## API

```ts
import { SkillsRegistry, formatSkillsBlock } from 'kolorcode-skills';

// 单根库用法：$KOLOR_SKILLS_DIR -> ~/.agents/skills
const single = new SkillsRegistry();

// 多根合并：数组顺序即优先级，同 id 先出现者胜出；结果再按 id 排序
const registry = new SkillsRegistry({
  roots: [
    { source: 'user', path: 'C:/Users/me/.kolorcode/agent/skills' },
    { source: 'builtin', path: 'D:/code/kolorbot/inner/skills' },
  ],
  env,
});

registry.roots;            // [{source,path}, ...]
registry.root;             // 第一个根 path（兼容旧单根调用）
registry.list();           // SkillSummary[]: {id,name,description,path,source}
registry.listSource('user'); // 只看某个 source 的根，不跨根合并
registry.get('pdf');       // SkillDetails | undefined: + content, files
registry.read('pdf');      // 同上，未知 id 抛 SkillError
registry.codeSkills();     // 含 code/index.js 的条目: + codeDir, entry（已按合并规则去重）
registry.signature();      // "v2:<sha1>"
formatSkillsBlock(registry.list()); // <system-skills>id - description...</system-skills>
```

- `SkillSource` 类型仍是 `'agents' | 'user' | 'builtin' | 'kolorbot'`；`SKILL_SOURCE_LABELS` 给 user/builtin/kolorbot 都标 `Agent Skill`，agents 标 `通用 Agent Skills`（内置已统一到 Agent Skill 展示）。`listSource(source)` 只查 roots 中该 source 的第一个根。当前 Web 只用 `user` 与 `builtin`。
- 构造参数：`{roots?: SkillRoot[], root?: string, home?: string, env?: NodeJS.ProcessEnv}`。不传 `roots` 时：显式 `root` 优先；否则有 `home` 用 `<home>/skills`；否则 `resolveSkillsRoot(env)`（`KOLOR_SKILLS_DIR` → `~/.agents/skills`），该单根的 `source` 固定 `agents`。**`KOLOR_HOME` 不作用于库的默认技能路径，Web 才按 `config.userSkillsDir` 传根。**
- **签名 `v2:<sha1>`**：对合并排序后的 `id\0description\0source\1` 求 SHA-1；包含 `source`，不包含 name、正文或文件列表。它仅是变化指纹，当前 Web `/api/skills` 回传，但主聊天不再靠它注入技能列表。
- `formatSkillsBlock` 也被当前 Web 长对话主路径使用：每轮把合并后的技能列表放在首个 user 上下文消息最前面（`<system-skills>` 后接 `<system-memory>`），不写入数据库；回忆/摘要 Agent 不注入。

## 当前 Web 实际如何加载

- 只构建两个根：**user** = `<stateDir>/skills`（`KOLOR_USER_SKILLS_DIR` 可覆盖，默认 `~/.kolorcode/agent/skills`）；**builtin** = 仓库 `inner/skills`（`KOLOR_BUILTIN_SKILLS_DIR` 可覆盖；发布版是 `runtime/inner/skills`）。同 id 用户技能覆盖内置。
- 不再加载 `~/.agents/skills`、`<home>/skills`（旧的“Kolorbot Skill”区）或 `kolor.json` MCP；旧 `config.skillsDir`、`config.kolorbotSkillsDir` 字段与 `KOLOR_KOLORBOT_SKILLS_DIR` 读取已删除，server 只注册 user + builtin 两个根。
- `/api/skills` 只返回一个显示 category：`{id:'agent',label:'Agent Skill',sources:['user','builtin']}`，列出两个 roots 及合并后的 count。
- 本包只负责技能说明的发现/解析；服务器端的 do 能力已从技能中拆分并改名为 **plupin**，由 `kolorcode-web` 的 `src/plupins.ts` 独立从 `~/.kolorcode/plupins` 加载。技能目录中的旧 `do.mjs` 不再被读取，也不出现在技能详情/设置中。
- 内置 [`inner/skills/browseruse`](../../inner/skills/browseruse) 现在只剩 `SKILL.md` 使用说明；其可执行插件位于 [`inner/plupins/browseruse`](../../inner/plupins/browseruse)，工具名 `browseruse_plupin`，设置页/资源由 plupin 体系提供。

## 测试

```bash
pnpm --filter kolorcode-skills test
```

当前 9 个测试：frontmatter 标量/块、按 id 排序、描述回退、多根合并与优先级、v2 签名（正文变化不改、source 等变化会改）、详情/文件列表、未知 id/缺失根、`formatSkillsBlock`、环境根解析。Node >=20.10。
