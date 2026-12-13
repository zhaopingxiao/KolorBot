import type { AgentMessage } from 'kolorbot-agent-loop';
import type {
  ConversationStore,
  RoundSummary,
  StoredMessage,
} from 'kolorbot-conversation';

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
  const self = persona.trim();
  if (self === '') return [];
  return [
    {
      role: 'user',
      content: ['<system-memory>', '## AI self (AI.md)', '', self, '</system-memory>'].join('\n'),
    },
  ];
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
 * Build the model context.
 *
 * Before any wake/good-morning boundary: AI persona + all retained summaries
 * + the latest ten full rounds.
 *
 * After a boundary: AI persona + the latest ten full rounds from the boundary
 * onward, with no summaries at all. Hidden history remains available through
 * search-do and read-round.
 */
export function buildLongContext(
  store: ConversationStore,
  persona: string,
  _now: Date = new Date(),
): AgentMessage[] {
  const start = visibleStartRound(store);
  if (start !== undefined) {
    const fullRounds = visibleRounds(store).slice(-MAX_FULL_ROUNDS);
    const prompt = buildPersonaContext(persona);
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

  const prompt: AgentMessage[] = [];
  const self = persona.trim();
  const summaryText = summaryLines(summaries).join('\n');
  if (self !== '' || summaryText !== '') {
    const sections = ['<system-memory>'];
    if (self !== '') sections.push('## AI self (AI.md)', '', self);
    if (summaryText !== '') {
      if (sections.length > 1) sections.push('');
      sections.push('## Compressed summaries', '', summaryText);
    }
    sections.push('</system-memory>');
    prompt.push({ role: 'user', content: sections.join('\n') });
  }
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

/** One round summary prompt. */
export function buildRoundSummaryPrompt(
  roundIndex: number,
  messages: readonly AgentMessage[],
): string {
  const transcript = messages
    .map((message) => {
      if (message.role === 'user') return `用户：${message.content}`;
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
    '用第三人称中文写 1 到 3 句，必须包含：用户想做什么、采用的方法或关键工具、最终结果或产物路径、未完成或阻塞。',
    '不要标题、不要评价、不要寒暄、不要复制大段原文。',
    '示例：用户让我制作自我介绍视频，我通过下载 Node 库的方式，结合系统提示词和 AI 人设，制作了一个 Remotion 视频，成品在 out/introduceself.mp4。',
    '',
    '这一轮的完整记录：',
    transcript,
  ].join('\n');
}
