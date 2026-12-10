import type { AgentMessage } from 'kolorbot-agent-loop';
import type {
  ConversationStore,
  RoundSummary,
  StoredMessage,
} from 'kolorbot-conversation';

export const MAX_FULL_ROUNDS = 10;
export const MAX_YESTERDAY_SUMMARIES = 20;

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

/** Merge summary groups in order, keeping one entry per round. */
function mergeSummaries(...groups: ReadonlyArray<readonly RoundSummary[]>): RoundSummary[] {
  const seen = new Set<number>();
  const merged: RoundSummary[] = [];
  for (const group of groups) {
    for (const summary of group) {
      if (seen.has(summary.roundIndex)) continue;
      seen.add(summary.roundIndex);
      merged.push(summary);
    }
  }
  return merged.sort((left, right) => left.roundIndex - right.roundIndex);
}

/**
 * Build the model context: AI persona + compressed summaries at the very top,
 * followed by the latest full rounds.
 *
 * On the first request of a new local day, full rounds and compressed
 * summaries are restricted to yesterday. During the day, recent rounds and
 * compressed summaries accumulate normally.
 */
export function buildLongContext(
  store: ConversationStore,
  persona: string,
  now: Date = new Date(),
): AgentMessage[] {
  const messages = store.listMessages();
  const clearBaseRound = Number(store.meta('clearBaseRound') ?? '0');
  const offset = Number.isFinite(clearBaseRound) && clearBaseRound > 0 ? clearBaseRound : 0;
  const rounds = splitRounds(messages).map((round) => ({
    ...round,
    index: offset + round.index,
  }));
  const summaries = store.listRoundSummaries();
  const today = localDayKey(now);
  const yesterday = yesterdayKey(now);
  const lastRoundDay = rounds.at(-1)?.dayKey;
  const firstRequestToday = lastRoundDay !== undefined && lastRoundDay < today;
  const clearedBaseline =
    offset > 0 ? summaries.filter((summary) => summary.roundIndex <= offset) : [];

  let dayStartRound = Number(store.meta('longContextStartRound') ?? '0');
  if (store.meta('longContextDay') !== today) {
    if (rounds.length === 0 || lastRoundDay === today) {
      dayStartRound = offset + 1;
    } else {
      const yesterdayRounds = rounds.filter((round) => round.dayKey === yesterday);
      dayStartRound =
        yesterdayRounds.length === 0
          ? rounds.length + offset + 1
          : Math.max(
              yesterdayRounds[0]?.index ?? offset + 1,
              (yesterdayRounds.at(-1)?.index ?? offset + 1) - (MAX_FULL_ROUNDS - 1),
            );
    }
    store.setMeta('longContextDay', today);
    store.setMeta('longContextStartRound', String(dayStartRound));
  }

  let fullRounds: ConversationRound[];
  let compressed: RoundSummary[];
  if (firstRequestToday) {
    fullRounds = rounds.filter((round) => round.dayKey === yesterday).slice(-MAX_FULL_ROUNDS);
    compressed = mergeSummaries(
      clearedBaseline,
      summaries
        .filter((summary) => summary.compressedAt !== undefined && summary.dayKey === yesterday)
        .slice(-MAX_YESTERDAY_SUMMARIES),
    );
  } else {
    fullRounds = rounds
      .filter((round) => round.index >= dayStartRound)
      .slice(-MAX_FULL_ROUNDS);
    const yesterdayCompressed = summaries
      .filter((summary) => summary.compressedAt !== undefined && summary.dayKey === yesterday)
      .slice(-MAX_YESTERDAY_SUMMARIES);
    const todayCompressed = summaries.filter(
      (summary) => summary.compressedAt !== undefined && summary.dayKey === today,
    );
    compressed = mergeSummaries(clearedBaseline, yesterdayCompressed, todayCompressed);
  }

  const prompt: AgentMessage[] = [];
  const self = persona.trim();
  const summaryText = summaryLines(compressed).join('\n');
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
    for (const stored of round.messages) prompt.push(stored.message);
  }
  return prompt;
}

/** Mark every round older than the last `keep` full rounds as compressed. */
export function compressOldRounds(store: ConversationStore, keep = MAX_FULL_ROUNDS): number[] {
  const total = splitRounds(store.listMessages()).length;
  const base = Number(store.meta('clearBaseRound') ?? '0');
  const offset = Number.isFinite(base) && base > 0 ? base : 0;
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
