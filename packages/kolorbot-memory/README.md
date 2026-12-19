# kolorbot-memory

KolorBot 的人设与旧记忆辅助模块。**当前 `main` 的长对话模式**只继续使用其中一部分：

- `parsePersona` / `MemoryStore.self()` 读取 `<agentRoot>/AI.md` 的名字和头像路径，供 `/api/agent` 与普通上下文的人设块使用；
- `isSelfUpdateCommand` / `selfTellInfo` / `buildSelfUpdateMessage` / `buildSelfTellMessage`：Web 把 `/self-md-update`、`/self-md-tell` 改写成任务消息；
- `/api/memory` 仍可用 `MemoryStore.settings()/setDiaryAutoAppend()/diary()` 读旧日记与开关，但当前 UI 不用，主上下文也不读这些日记/话题记忆文件。
- 其它 `formatMemoryBlock`、`formatTopicMemoryBlock`、`formatLastMessageBlock`、`buildTopicDiaryMessage`、话题/segment 文件读写与旧整理工具链仍是 exported legacy API，模块单测仍覆盖，**当前长对话主路径不调用它们**。`isDiaryCommand` 仍导出，但当前 Web server 不再解析 `/update-daily-memory`。

> 旧根 README 的“话题记忆注入、`<system-last-message>`、按 segment 重发”等描述对应这里的旧 helper，不是现行长对话上下文；现行上下文见根 [README.md](../../README.md) 的「单条长对话」。AI.md 的 `clipSelf` 截断现在由当前长上下文与本包旧 formatter 共用。

## AI.md

位置由 Web 显式传 `<agentRoot>/AI.md`（默认 `~/.kolorbot/agent/AI.md`）；`MemoryStore` 的默认 `selfPath` 是 `dirname(diaryDir)/AI.md`。格式：

```markdown
# 名字
## head-image
> 头像路径
```

- 去 BOM；取**首个非空行**，匹配 `# 名字`；在任意行找大小写不敏感的 `## head-image`，之后第一个非空行必须是 `> path`，去掉首尾引号/反引号。解析失败得到空 name/headImage，不抛错。
- `MemoryStore.self(): SelfSnapshot` 返回 `{path,relativePath:'AI.md',exists,content,sizeBytes,limitBytes:1MiB,overLimit,name,headImage}`；`self()` 只报告大小，不修改文件、不截断。
- `parsePersona(content)` 返回 `{name, headImage}`。
- `clipSelf(content)` 已从本包导出：UTF-8 字节超过 1 MiB 时截到 1 MiB 并附 `AI.md truncated at 1 MiB` 标记。现在 `kolorbot-web/long-context.ts` 的 `buildMemoryContext` 也调用它（之前只用 trim），`MemoryStore` 旧 formatter 同样使用。
- `/self-md-update` / `/self-md-tell <信息>` 的提示词接受第二个/第一个可选 `aiMdPath` 参数（默认旧值 `agent/AI.md`）；Web server 传真实绝对路径 `memory.selfPath`（默认 `<agentRoot>/AI.md`）并让 `write_file` 通过 Frame `allowedFiles` 白名单访问该精确文件。默认布局下的路径错位已修复并有 e2e 覆盖。

## 设置与旧日记

- `new MemoryStore({home, diaryDir, selfPath?, now?})`：设置文件 `<home>/memory.json`；默认 `{version:1, diary:{autoAppend:false}}`。`settings()`、`setDiaryAutoAppend(boolean)`。
- `diary(at?)` 读取 `<diaryDir>/YYYY-MM-DD.md` 的旧日记快照（含 exists/content/signature/path），`append(...)` 为旧日记写入（当前 server 不调用）；`diaryDateKey`, `diaryTimeKey`, `diarySignature`。
- 旧话题记忆（文件辅助仍在）：
  - `memoryDirectory(agentRoot)` → `<agentRoot>/memory`
  - `topicMemoryPath(agentRoot, slug)` → `memory/<slug>.md`；`readTopicMemory`、`writeTopicMainMemory(agentRoot, slug, content)`
  - `segmentMemoryDirectory(agentRoot)` → `memory/segment`；`segmentMemoryFileName(at)` → `YYYY-MM-DD-HH-mm.md`
  - `readSegmentMemoryFiles(agentRoot)`、`readSegmentMemoryFilesForDate(agentRoot, 'YYYY-MM-DD')`、`writeSegmentMemoryFile(...)`
- 旧注入辅助：`formatMemoryBlock(selfContent, diaryContent)`、`formatTopicMemoryBlock({persona, topicName, topicContent?, projects?})`、`formatLastMessageBlock(messages)`、`memorySignature`、`personaSignature`。
- 旧整理提示：`buildDiaryTaskMessage`、`buildTopicDiaryMessage`、`isDiaryCommand`、`isSelfUpdateCommand`、`selfTellInfo`、`buildSelfUpdateMessage`、`buildSelfTellMessage`。
- 旧日记兼容解析：`parseDiarySections`、`appendDiaryEntry`、`readDiaryEntries`、`readDiaryTopicSection`、`findLatestDiarySection` 等。当前 server 仍读旧 `daily/YYYY-MM-DD.md` 给 `/api/memory.today`，但不生成/不注入。

## 当前长对话实际用的人设块

`kolorbot-web/src/long-context.ts` 的 `buildMemoryContext(persona, summaryLines)` 产生一条 **role:user** 消息：

```text
<system-memory>
## AI self (AI.md)

（AI.md 原文，仅 trim）

## Compressed summaries

[第 N 轮 · YYYY-MM-DD] 摘要...
</system-memory>
```

人设与摘要都空则人设块不产生；主聊天上下文还会在同一 user 消息最前面加 `<system-skills>`（由 web 调用 `formatSkillsBlock` 拼接，不属于本函数）。`buildPersonaContext(persona)` 是 `wake` / `good_morning` 回忆轮只用的人设版本（没有 summaries，也没有技能列表）。旧 `formatMemoryBlock`/`formatTopicMemoryBlock` 产生的 `<system-memory>` 不再被当前主聊天调用；现行由 `long-context.ts` 复用 `clipSelf` 后自行拼装。

## 测试

```bash
pnpm --filter kolorbot-memory test
```

当前 11 个测试（旧格式 formatter、签名、legacy 1 MiB 截断、self 命令提示含自定义路径、话题记忆/最后消息块、话题日记、旧 diary 查找/追加/读取索引、AI.md 固定头部解析等）。当前主聊天调用 `parsePersona`/`MemoryStore.self`、`clipSelf`、`/self-md-*` 提示与路径等子集；现行上下文另有 web 的 2 个新增测试覆盖技能前缀与 1 MiB 截断。Node >=22.5。
