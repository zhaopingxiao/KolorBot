import type { AgentMessage } from 'kolorbot-agent-loop';
import type { ToolDefinition } from 'kolorbot-agent-loop';
import type { ConversationStore, StoredMessage } from 'kolorbot-conversation';
import { roundByNumber } from './long-context.js';

/** `search-do`: search every round summary by substring. */
export function createSearchTool(store: ConversationStore): ToolDefinition[] {
  return [
    {
      name: 'search-do',
      description:
        'Search all round summaries for a keyword or phrase. Use it when you do not remember an earlier event. Returns matching summaries, each with its round number and day; it never returns full chat messages. Pass that round number to read-round to see the full turn.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Text to find inside summaries' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      concurrency: 'parallel',
      execute: (input: unknown) => {
        const args = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
        const query = typeof args.query === 'string' ? args.query.trim() : '';
        if (query === '') return { content: 'query is required.', isError: true };
        const matches = store.searchRoundSummaries(query);
        if (matches.length === 0) return { content: `没有找到包含「${query}」的概括。` };
        return {
          content: matches
            .map(
              (summary) =>
                `[第 ${summary.roundIndex} 轮 · ${summary.dayKey}] ${summary.summary}`,
            )
            .join('\n\n'),
        };
      },
    },
  ];
}

function formatMessage(value: AgentMessage): string[] {
  if (value.role === 'user') return ['### 用户', '', value.content];
  if (value.role === 'assistant') {
    const lines = ['### 助手', '', value.content.trim() === '' ? '(无文本)' : value.content];
    for (const call of value.toolCalls ?? []) {
      lines.push('', `工具调用：${call.name}`, '```json', call.arguments, '```');
    }
    return lines;
  }
  return [
    '### 工具结果',
    '',
    `工具：${value.name}${value.isError ? '（失败）' : ''}`,
    '',
    '```text',
    value.content,
    '```',
  ];
}

function formatStored(message: StoredMessage): string[] {
  return formatMessage(message.message);
}

/** `read-round`: read the full stored dialogue of one round by number. */
export function createRoundReaderTool(store: ConversationStore): ToolDefinition[] {
  return [
    {
      name: 'read-round',
      description:
        'Read the complete stored dialogue of one round by its round number: user message, assistant text, tool calls and tool results. Use the round number returned by search-do. Rounds cleared by /clear only have a summary.',
      inputSchema: {
        type: 'object',
        properties: {
          round_index: { type: 'number', description: 'Round number, e.g. 12' },
        },
        required: ['round_index'],
        additionalProperties: false,
      },
      concurrency: 'parallel',
      execute: (input: unknown) => {
        const args = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
        const roundIndex = typeof args.round_index === 'number' ? Math.trunc(args.round_index) : NaN;
        if (!Number.isFinite(roundIndex) || roundIndex < 1) {
          return { content: 'round_index must be a positive integer.', isError: true };
        }
        const round = roundByNumber(store, roundIndex);
        if (round === undefined) {
          const archived = store.archivedRound(roundIndex);
          if (archived !== undefined && archived.length > 0) {
            const summary = store.roundSummary(roundIndex);
            const lines = [
              `## 第 ${roundIndex} 轮 · ${summary?.dayKey ?? '已归档'}`,
              '',
              '（该轮完整对话已在 /clear 时移出当前对话，以下为归档内容。）',
              '',
            ];
            for (const message of archived) lines.push(...formatMessage(message), '');
            const text = lines.join('\n');
            return {
              content:
                text.length > 100_000
                  ? `${text.slice(0, 100_000)}\n\n…（本轮内容过长，已截断）`
                  : text,
            };
          }
          const summary = store.roundSummary(roundIndex);
          if (summary !== undefined) {
            return {
              content: `第 ${roundIndex} 轮的完整对话已不在当前对话中，只保留概括：\n\n${summary.summary}`,
            };
          }
          return { content: `没有第 ${roundIndex} 轮。`, isError: true };
        }
        const lines = [`## 第 ${round.index} 轮 · ${round.dayKey}`, ''];
        for (const message of round.messages) lines.push(...formatStored(message), '');
        const text = lines.join('\n');
        return {
          content:
            text.length > 100_000
              ? `${text.slice(0, 100_000)}\n\n…（本轮内容过长，已截断）`
              : text,
        };
      },
    },
  ];
}
