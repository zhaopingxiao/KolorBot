import type { AgentMessage } from 'kolorbot-agent-loop';
import type {
  ConversationStore,
  RoundSummary,
  StoredMessage,
} from 'kolorbot-conversation';
import { clipSelf } from 'kolorbot-memory';

export const MAX_FULL_ROUNDS = 10;
export const MAX_SUMMARY_COUNT = 70;
export const SUMMARY_KEEP = 20;

export interface ConversationRound {
  index: number;
  dayKey: string;
  messages: StoredMessage[];
}

export function localDayKey(date: Date): string {
  return date.toLocaleDateString('sv-SE');
}

export function yesterdayKey(now: Date = new Date()): string {
  const date = new Date(now);
  date.setDate(date.getDate() - 1);
  return localDayKey(date);
}

/** Split the linear message list into user-led rounds. */
export function splitRounds(messages: readonly StoredMessage[]): ConversationRound[] {
  const rounds: ConversationRound[] = [];
  for (const stored of messages) {
    if (stored.role === 'user' || rounds.length === 0) {
      rounds.push({
        index: rounds.length + 1,
        dayKey: localDayKey(new Date(stored.createdAt)),
        messages: [stored],
      });
    } else {
      rounds[rounds.length - 1]?.messages.push(stored);
    }
  }
  return rounds;
}

function summaryLines(summaries: readonly RoundSummary[]): string[] {
  return summaries.map(
    (summary) => `[第 ${summary.roundIndex} 轮 · ${summary.dayKey}] ${summary.summary}`,
  );
}

function roundOffset(store: ConversationStore): number {
  const base = Number(store.meta('clearBaseRound') ?? '0');
  return Number.isFinite(base) && base > 0 ? base : 0;
}

/**
 * First round of the current visible epoch. A wake/good-morning turn sets this
 * to its own round; messages and summaries before it stay in the database for
 * the search/read tools, but are hidden from the UI and the model context.
 */
export function visibleStartRound(store: ConversationStore): number | undefined {
  const value = Number(store.meta('visibleFromRound') ?? '0');
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : undefined;
}

/** Every stored round with its stable conversation round number. */
function indexedRounds(store: ConversationStore): ConversationRound[] {
  const offset = roundOffset(store);
  return splitRounds(store.listMessages()).map((round) => ({
    ...round,
    index: offset + round.index,
  }));
}

/** Rounds visible after the latest wake/good-morning boundary. */
export function visibleRounds(store: ConversationStore): ConversationRound[] {
  const start = visibleStartRound(store);
  const rounds = indexedRounds(store);
  return start === undefined ? rounds : rounds.filter((round) => round.index >= start);
}

/** Flat stored messages for the visible chat UI. */
export function visibleMessages(store: ConversationStore): StoredMessage[] {
  return visibleRounds(store).flatMap((round) => round.messages);
}

/** A persona-only memory block, with no summaries or earlier rounds. */
export function buildPersonaContext(persona: string): AgentMessage[] {
  return buildMemoryContext(persona, []);
}

/**
 * Build one `<system-memory>` message from the persona and summary lines.
 *
 * When `skillBlock` is supplied it is placed first in the same user message as
 * a separate `<system-skills>` envelope. Keeping both in one message avoids
 * introducing adjacent user messages on providers that expect alternation.
 */
function buildMemoryContext(
  persona: string,
  lines: readonly string[],
  skillBlock = '',
): AgentMessage[] {
  const self = clipSelf(persona.trim());
  const summaryText = lines.join('\n');
  const skills = skillBlock.trim();
  if (self === '' && summaryText === '' && skills === '') return [];
  const memorySections: string[] = [];
  if (self !== '' || summaryText !== '') {
    memorySections.push('<system-memory>');
    if (self !== '') memorySections.push('## AI self (AI.md)', '', self);
    if (summaryText !== '') {
      if (self !== '') memorySections.push('');
      memorySections.push('## Compressed summaries', '', summaryText);
    }
    memorySections.push('</system-memory>');
  }
  const sections: string[] = [];
  if (skills !== '') {
    sections.push(skills);
  }
  if (memorySections.length > 0) sections.push(memorySections.join('\n'));
  return [{ role: 'user', content: sections.join('\n\n') }];
}

/**
 * When more than 70 summaries are in the conversation, keep only the latest
 * 20. This replaces both the old "next day" and 1 MiB rules.
 */
export function trimSummariesIfNeeded(
  store: ConversationStore,
  maxCount = MAX_SUMMARY_COUNT,
  keep = SUMMARY_KEEP,
): boolean {
  const summaries = store.listRoundSummaries();
  if (summaries.length <= maxCount) return false;
  store.trimRoundSummaries(keep);
  return true;
}

/**
 * The permanent first summary of an epoch: the boundary assistant's recall of
 * what happened before the wake/good-morning notice. It is never evicted.
 */
function boundaryAnchor(
  store: ConversationStore,
  round: ConversationRound,
): string | undefined {
  const lastAssistant = [...round.messages]
    .reverse()
    .find((stored) => stored.message.role === 'assistant');
  if (
    lastAssistant?.message.role === 'assistant' &&
    lastAssistant.message.content.trim() !== ''
  ) {
    const text = lastAssistant.message.content.trim();
    return `[边界回顾 · 第 ${round.index} 轮 · ${round.dayKey}] ${
      text.length > 12_000 ? `${text.slice(0, 12_000)}\n…（边界回顾过长，已截断）` : text
    }`;
  }
  const summary = store.roundSummary(round.index);
  return summary === undefined
    ? undefined
    : `[边界概括 · 第 ${summary.roundIndex} 轮 · ${summary.dayKey}] ${summary.summary}`;
}

/**
 * Build the model context.
 *
 * Before any wake/good-morning boundary: AI persona + all retained summaries
 * + the latest ten full rounds.
 *
 * After a boundary: AI persona + a permanent boundary summary (the first
 * item), the latest ten full rounds *after* the boundary, and summaries for
 * full rounds evicted by that ten-round window. The boundary round itself is
 * represented only by its permanent recap. Pre-boundary history remains
 * available through search-do and read-round.
 */
export function buildLongContext(
  store: ConversationStore,
  persona: string,
  _now: Date = new Date(),
  skillBlock = '',
): AgentMessage[] {
  const start = visibleStartRound(store);
  if (start !== undefined) {
    const rounds = visibleRounds(store);
    const boundary = rounds.find((round) => round.index === start);
    const postBoundary = rounds.filter((round) => round.index > start);
    const fullRounds = postBoundary.slice(-MAX_FULL_ROUNDS);
    const evicted =
      postBoundary.length > MAX_FULL_ROUNDS
        ? postBoundary.slice(0, postBoundary.length - MAX_FULL_ROUNDS)
        : [];
    const lines: string[] = [];
    const anchor = boundary === undefined ? undefined : boundaryAnchor(store, boundary);
    if (anchor !== undefined) lines.push(anchor);
    for (const round of evicted) {
      const summary = store.roundSummary(round.index);
      if (summary !== undefined) lines.push(...summaryLines([summary]));
    }

    const prompt = buildMemoryContext(persona, lines, skillBlock);
    for (const round of fullRounds) {
      for (const stored of round.messages) {
        const message = stored.message;
        prompt.push(
          message.role === 'user'
            ? { role: 'user', content: message.content }
            : message,
        );
      }
    }
    return prompt;
  }

  trimSummariesIfNeeded(store);
  const rounds = visibleRounds(store);
  const summaries = store.listRoundSummaries();
  const fullRounds = rounds.slice(-MAX_FULL_ROUNDS);

  const prompt = buildMemoryContext(persona, summaryLines(summaries), skillBlock);
  for (const round of fullRounds) {
    for (const stored of round.messages) {
      const message = stored.message;
      // Categories are application metadata and are not part of the model
      // wire format; keep the context prefix stable for delta detection.
      prompt.push(
        message.role === 'user'
          ? { role: 'user', content: message.content }
          : message,
      );
    }
  }
  return prompt;
}

/** Full stored messages for one round number (undefined when cleared/unknown). */
export function roundByNumber(
  store: ConversationStore,
  roundIndex: number,
): ConversationRound | undefined {
  const offset = roundOffset(store);
  const local = Math.trunc(roundIndex) - offset;
  if (!Number.isFinite(roundIndex) || local < 1) return undefined;
  const rounds = splitRounds(store.listMessages());
  const round = rounds[local - 1];
  if (round === undefined) return undefined;
  return { ...round, index: offset + round.index };
}

/** Mark every round older than the last `keep` full rounds as compressed. */
export function compressOldRounds(store: ConversationStore, keep = MAX_FULL_ROUNDS): number[] {
  const total = splitRounds(store.listMessages()).length;
  const offset = roundOffset(store);
  const marked: number[] = [];
  for (let local = 1; local <= total - keep; local += 1) {
    const index = offset + local;
    if (store.roundSummary(index) !== undefined) {
      store.markRoundCompressed(index);
      marked.push(index);
    }
  }
  return marked;
}

/** Messages produced by the current turn, excluding the supplied context. */
export function newTurnMessages(
  exported: readonly AgentMessage[],
  initialContext: readonly AgentMessage[],
): AgentMessage[] {
  const prefix = JSON.stringify(initialContext);
  const prefixLength = initialContext.length;
  if (exported.length < prefixLength) return [];
  // The agent normally preserves the context prefix exactly; verify before
  // slicing so an import/repair cannot silently drop a turn.
  if (JSON.stringify(exported.slice(0, prefixLength)) !== prefix) return [];
  return exported.slice(prefixLength);
}

/** Parse a notice JSON payload stored in a user-role message. */
function noticeContent(
  content: unknown,
): { name: string; about: string } | undefined {
  if (typeof content !== 'string') return undefined;
  const raw = content.trim();
  if (!raw.startsWith('{')) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    if (value === null || typeof value !== 'object') return undefined;
    const record = value as Record<string, unknown>;
    if (
      record.type === 'notice' &&
      typeof record.name === 'string' &&
      typeof record.about === 'string'
    ) {
      return { name: record.name, about: record.about };
    }
  } catch {
    // A normal user message that starts with `{` is not a notice.
  }
  return undefined;
}

/** One round summary prompt. */
export function buildRoundSummaryPrompt(
  roundIndex: number,
  messages: readonly AgentMessage[],
): string {
  const transcript = messages
    .map((message) => {
      if (message.role === 'user') {
        const notice = noticeContent(message.content);
        return notice === undefined
          ? `用户：${message.content}`
          : `系统通知（由系统发出，不是用户）[${notice.name}]：${notice.about}`;
      }
      if (message.role === 'assistant') {
        const calls =
          message.toolCalls === undefined
            ? ''
            : `\n工具调用：${message.toolCalls.map((call) => call.name).join(', ')}`;
        return `AI：${message.content}${calls}`;
      }
      const content =
        typeof message.content === 'string' ? message.content : JSON.stringify(message.content);
      return `工具结果：${content.slice(0, 2000)}`;
    })
    .join('\n\n')
    .slice(0, 24_000);
  return [
    `请概括第 ${roundIndex} 轮对话。`,
    '用第三人称中文写 1 到 3 句，必须包含：本轮由用户还是系统通知触发、用户想做什么（仅限用户轮次）、采用的方法或关键工具、最终结果或产物路径、未完成或阻塞。',
    '如果记录中出现“系统通知（由系统发出，不是用户）”，那表示通知由系统运行时自动发出，绝对不是用户发出的消息。必须写成“系统通知”“系统触发”或“系统发出”，不能写成“用户要求”“用户发送”“用户说”等，也不要给系统通知编造用户需求。',
    '不要标题、不要评价、不要寒暄、不要复制大段原文。',
    '示例：用户让我制作自我介绍视频，我通过下载 Node 库的方式，结合系统提示词和 AI 人设，制作了一个 Remotion 视频，成品在 out/introduceself.mp4。',
    '',
    '这一轮的完整记录：',
    transcript,
  ].join('\n');
}
