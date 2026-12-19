# kolorbot-conversation

KolorBot 的本地 SQLite 存储层。当前 `main` 的 Web 默认数据库是 **`~/.kolorbot/agent/conversation-long.db`**（`KOLOR_HOME` / `KOLOR_CONVERSATION_DB` 可覆盖），由 `node:sqlite` 直接打开；它既保存长对话的逐轮消息、概括和归档，也保留旧话题/项目表与通知。

> 旧版本 README 描述的 `kolorbot-sessions`、`SessionStore`、`sessions/session_tasks`、`TaskSchedule` 和 `KOLOR_SESSIONS_DB` 都已不存在；请以当前源码为准。

## 表结构

`new ConversationStore()` 会创建/迁移以下 8 张表（WAL、busy_timeout 5000）：

| 表 | 关键列与用途 |
| --- | --- |
| `topics` | `slug PK, name, created_at, updated_at`。当前长模式只用默认 `general` topic 作兼容容器，不再自动按话题切换。 |
| `segments` | `id PK, topic_slug, topics_json, started_at, ended_at, memory_signature, memory_file, diary_at`。当前所有消息进一个当前 segment；旧字段供遗留代码。 |
| `messages` | `id PK, segment_id, topic_slug, role, data_json, created_at`；`data_json` 是完整 `AgentMessage`（toolCalls/tool 结果/可选 `category`，值为 `user` 或 `time`）。 |
| `round_summaries` | `round_index INTEGER PK, day_key, summary, user_category, created_at, compressed_at`；索引 `(day_key,round_index)`。 |
| `archived_rounds` | `round_index INTEGER PK, messages_json, created_at`；`/api/clear` 前归档的完整轮次。 |
| `conversation_meta` | `key PK, value`；`clearBaseRound`、`visibleFromRound`、`lastWakeAt`、`name` 等。 |
| `notifications` | `id PK, title, content, source, created_at`；通知页数据。 |
| `topic_tasks` | 旧 `followup/fixed/scheduled` 项目表；当前主流程禁用，只保留兼容。 |

Web 的新定时表 `scheduled_tasks` 由 `packages/kolorbot-web/src/schedule-store.ts` 在**同一个数据库文件**里另建连接创建，不属于本包。表总数（含 `scheduled_tasks`）为 9；当前 `main` 不再有 `sessions`/`session_tasks` 表。

## 默认路径

- `resolveKolorHome(env?)`：`KOLOR_HOME`（trim 非空）或 `~/.kolorbot`。
- `resolveConversationDbPath(env?)`：`KOLOR_CONVERSATION_DB` 或 `<home>/agent/conversation-long.db`。Web `resolveWebConfig` 用这个默认值。
- `new ConversationStore({path})`：优先显式 `path`；否则 `{home}` 用 `<home>/conversation.db`；都没有则用 `resolveConversationDbPath()`。
- 兼容导出 `conversationDbPath(home?)` 仍返回 `<home>/agent/conversation.db`（旧助手，**和当前 Web 默认不同**）。

## 用法

```ts
import { ConversationStore } from 'kolorbot-conversation';

const store = new ConversationStore({ path: 'D:/data/conversation-long.db' });

// 长对话：追加消息、写摘要、查询、清空
const topic = store.ensureTopic('默认话题', 'general');
const segment = store.startSegment(topic.slug);
store.appendMessages(segment.id, [
  { role: 'user', content: '你好' },
  { role: 'assistant', content: '你好！', toolCalls: [] },
]);
store.upsertRoundSummary({
  roundIndex: 1, dayKey: '2026-12-19', summary: '用户向 AI 打了招呼。', userCategory: 'user',
});
store.listRoundSummaries();                 // [{ roundIndex, dayKey, summary, userCategory?, createdAt, compressedAt? }]
store.roundSummary(1);
store.markRoundCompressed(1);               // 仅写 compressed_at，不删全文
store.trimRoundSummaries(20);               // 只删摘要
store.archiveRound(1, segmentMessages);     // 归档整轮 AgentMessage[]
store.archivedRound(1);
store.clearFullRoundsKeepSummaries(20);    // 留最新20摘要、删 messages/segments、延续轮号
store.clearMessages();                      // 全清消息+segments+摘要+归档+轮号 meta（旧 reset 用）
store.close();
```

### 主要方法

- 话题/段：`listTopics/topic/findTopicByName/ensureTopic/touchTopic`、`listSegments/currentSegment/startSegment/retopicSegment/deleteTopicIfUnused`、`setSegmentMemorySignature/setSegmentTopics/setSegmentMemoryFile`。`startSegment` 会先关闭所有未结束段。
- 消息：`appendMessages(segmentId, AgentMessage[])`（**不调用 `validateAgentContext`**；created_at 每条递增 1ms）、`segmentMessages(segmentId)` → `AgentMessage[]`、`listMessages()` 全库按时间、`messagesSince`、`lastMessageAt`、`lastTextMessages(segmentId,limit=10)`（只 user/assistant 文本并剥 `<system-...>` 信封；当前主路径不用）、`replaceSegmentMessages`、`messageCount`。
- 摘要：`upsertRoundSummary({roundIndex,dayKey,summary,userCategory?})`、`roundSummary`、`listRoundSummaries()`（轮号升序）、`setRoundSummaryCategory`、`markRoundCompressed`、`searchRoundSummaries(query,limit=200)`（SQL LIKE、不区分 ASCII 大小写、轮号倒序，limit 1–500）、`clearRoundSummaries`、`trimRoundSummaries(keep=20)`。
- 归档：`archiveRound(roundIndex, AgentMessage[])`（upsert）、`archivedRound`、`maxArchivedRound`。
- meta：`meta(key)`、`setMeta(key,value)`。
- 旧项目：`listTopicTasks({topicSlug?,kind?,includeDone?})`（默认隐藏 done/cancelled，按 position/rowid）、`topicTask`、`addTopicTask`、`updateTopicTask`、`deleteTopicTask`；`scheduled` 要求 `dueAt`，`followup` 要求 `followUpAt`。**这些只给遗留模块/单测用，当前 server 不启动旧调度/项目页。**
- 通知：`addNotification({title?,content,source})`、`listNotifications(limit=200)`（最新在前，上限 500）、`deleteNotification`、`clearNotifications`。`content` 必填 ≤50,000 字符，title ≤200；source 允许 `chat|heartbeat|scheduled|other`（当前活跃路径只写 `chat`）。
- `view()` 返回 `{topics,segments,messages}`（全量原始视图）；Web `/api/conversation` 会再把 messages 换成当前 epoch 的可见消息。

### `clearFullRoundsKeepSummaries(limit=20)` 的精确语义

保留按 `round_index` 最新的 `limit` 条摘要，删除其余摘要；删除全部 `messages` 和 `segments`；**不删除 `archived_rounds`**；设置 `clearBaseRound = max(保留摘要最后轮号, max(archived_rounds.round_index))`；删除 `visibleFromRound` 与旧 `longContextDay/longContextStartRound` meta。返回 `{kept, removed, baseRound}`。与 `clearMessages()`（会连摘要、归档一起删并清 `clearBaseRound/visibleFromRound/longContext*`）不同：当前 UI 的 `/clear` → `POST /api/clear` 会先归档再调用 `clearFullRoundsKeepSummaries(20)`；`POST /api/sessions/main/reset` 与 DELETE session 走 `clearMessages`。

## 兼容说明

- `ConversationStore` 不导入或调用 agent-loop 的上下文校验；一个 `AgentMessage` 是否合法由调用方（如 `KolorAgent.importContext`）检查。旧 README 的「写入/读取时校验」不成立。
- 长对话的轮次（round）不是表，由 `kolorbot-web/src/long-context.ts` 按 `messages` 中的每条 user 消息动态划分；本包提供摘要、归档与 meta 的底层存取。
- 测试：当前本包 11 个（旧文档写 9）。`pnpm --filter kolorbot-conversation test` 会先编译 `dist` 再用 `node --test` 运行，Node >=22.5。
