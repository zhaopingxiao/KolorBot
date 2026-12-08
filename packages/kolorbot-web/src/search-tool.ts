import type { ToolDefinition } from 'kolorbot-agent-loop';
import type { ConversationStore } from 'kolorbot-conversation';

/** `search-do`: search every round summary by substring. */
export function createSearchTool(store: ConversationStore): ToolDefinition[] {
  return [
    {
      name: 'search-do',
      description:
        'Search all round summaries for a keyword or phrase. Use it when you do not remember an earlier event. Returns matching summaries with round number and day; it never returns full chat messages.',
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
