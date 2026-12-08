import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ToolDefinition } from 'kolorbot-agent-loop';
import type { ConversationStore, Segment, Topic } from 'kolorbot-conversation';
import {
  diaryDateKey,
  readSegmentMemoryFiles,
  readSegmentMemoryFilesForDate,
  readTopicMemory,
  segmentMemoryDirectory,
  writeSegmentMemoryFile,
  writeTopicMainMemory,
} from 'kolorbot-memory';
import { formatTopicProjectsForMemory } from './topic-projects.js';

export interface DiaryToolsOptions {
  store: ConversationStore;
  /** Agent root; memory files live under `memory/`. */
  workspace: string;
  /** Slug of the primary topic of the current segment. */
  currentTopicSlug: () => string;
  /** Segment being organized; falls back to the current segment. */
  currentSegmentId?: () => string | undefined;
  /** Writes are only legal inside a diary turn. */
  writeEnabled?: () => boolean;
  /** Timestamp used for the segment filename (segment completion time). */
  writeAt?: () => Date | undefined;
  now?: () => Date;
}

interface TopicUpdate {
  slug: string;
  main: string;
}

function currentTopic(options: DiaryToolsOptions): Topic | undefined {
  return options.store.topic(options.currentTopicSlug());
}

function currentSegment(options: DiaryToolsOptions): Segment | undefined {
  const id = options.currentSegmentId?.();
  return id === undefined ? options.store.currentSegment() : options.store.segment(id);
}

function unknownSlug(slug: string): { content: string; isError: true } {
  return {
    content: `Unknown topic slug "${slug}". Call get-topic-list to see the available slugs.`,
    isError: true,
  };
}

function segmentFileContent(workspace: string, segment: Segment): string | undefined {
  if (segment.memoryFile === undefined) return undefined;
  const path = join(segmentMemoryDirectory(workspace), segment.memoryFile);
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
}

function topicList(options: DiaryToolsOptions): Topic[] {
  return options.store.listTopics();
}

/**
 * Memory tools for the new flat layout:
 *
 *   memory/<topic-slug>.md
 *   memory/segment/<YYYY-MM-DD-HH-mm>.md
 */
export function createDiaryTools(options: DiaryToolsOptions): ToolDefinition[] {
  const now = options.now ?? (() => new Date());
  const writeEnabled = options.writeEnabled ?? (() => true);

  return [
    {
      name: 'get-day-do',
      description:
        "Read every segment memory file for today (or the local date passed as date). Segment files live in agent/memory/segment/<YYYY-MM-DD-HH-mm>.md.",
      inputSchema: {
        type: 'object',
        properties: {
          date: {
            type: 'string',
            description: 'Local date YYYY-MM-DD; omit for today',
          },
        },
        additionalProperties: false,
      },
      concurrency: 'parallel',
      execute: (input: unknown) => {
        const args = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
        const requested = typeof args.date === 'string' ? args.date.trim() : '';
        const date = requested === '' ? diaryDateKey(now()) : requested;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          return { content: 'date must be YYYY-MM-DD.', isError: true };
        }
        const files = readSegmentMemoryFilesForDate(options.workspace, date);
        if (files.length === 0) return { content: `No segment memory files for ${date}.` };
        const byFile = new Map(
          options.store
            .listSegments()
            .filter((segment) => segment.memoryFile !== undefined)
            .map((segment) => [segment.memoryFile as string, segment]),
        );
        return {
          content: files
            .map((file) => {
              const segment = byFile.get(`${file.name}.md`);
              const label = segment === undefined ? file.name : `${segment.topicSlug}-${file.time.replace(':', '-')}`;
              return `--------${label}--------\n${file.content.trim()}`;
            })
            .join('\n\n'),
        };
      },
    },
    {
      name: 'get-topic-do',
      description:
        'Read one topic main file (agent/memory/<slug>.md), its projects, and the ten latest segment files involving that topic or having it as the primary topic. Requires the topic slug.',
      inputSchema: {
        type: 'object',
        properties: {
          slug: {
            type: 'string',
            description: 'Topic slug (for example: greeting)',
          },
        },
        required: ['slug'],
        additionalProperties: false,
      },
      execute: (input: unknown) => {
        const args = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
        const slug = typeof args.slug === 'string' ? args.slug.trim() : '';
        if (slug === '') return { content: 'slug is required.', isError: true };
        const topic = options.store.topic(slug);
        if (topic === undefined) return unknownSlug(slug);
        const main = readTopicMemory(options.workspace, slug).trim();
        const segments = options.store
          .listSegments()
          .filter((segment) => segment.topicSlug === slug || segment.topics.includes(slug))
          .sort((left, right) => right.startedAt.localeCompare(left.startedAt))
          .slice(0, 10);
        const lines = [`## Topic: ${topic.name} (${topic.slug})`, '', main === '' ? '(no main file)' : main];
        const projects = formatTopicProjectsForMemory(options.store, slug);
        lines.push('', '## Projects', '', projects === '' ? 'No projects.' : projects);
        const found = segments
          .map((segment) => ({ segment, content: segmentFileContent(options.workspace, segment) }))
          .filter((entry): entry is { segment: Segment; content: string } => entry.content !== undefined);
        if (found.length > 0) {
          lines.push('', '## Recent segment files');
          for (const { segment, content } of found) {
            lines.push(
              '',
              `### ${segment.memoryFile ?? segment.id} · primary ${segment.topicSlug}`,
              '',
              content.trim(),
            );
          }
        }
        return { content: lines.join('\n') };
      },
    },
    {
      name: 'get-topic-list',
      description:
        'List every conversation topic slug and name. The primary topic of the current segment is marked "(current)".',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      execute: () => {
        const topics = topicList(options);
        if (topics.length === 0) return { content: 'No topics yet.' };
        const current = options.currentTopicSlug();
        return {
          content: topics
            .map((topic) => `- ${topic.slug} — ${topic.name}${topic.slug === current ? ' (current)' : ''}`)
            .join('\n'),
        };
      },
    },
    {
      name: 'write_topic_note',
      description:
        'Write one segment record and update the main file of every topic the segment touches. `topics` must include the primary topic; each entry is { slug, main } with the FULL updated main file. The server writes memory/segment/<timestamp>.md and records all topics on the segment.',
      inputSchema: {
        type: 'object',
        properties: {
          content: {
            type: 'string',
            description: 'Segment activity record in markdown; no heading is added.',
          },
          topics: {
            type: 'array',
            description: 'Every topic touched, including the primary topic, with its full updated main file.',
            items: {
              type: 'object',
              properties: {
                slug: { type: 'string' },
                main: { type: 'string' },
              },
              required: ['slug', 'main'],
              additionalProperties: false,
            },
          },
          main: {
            type: 'string',
            description: 'Legacy single-topic main file; use topics instead.',
          },
        },
        required: ['content'],
        additionalProperties: false,
      },
      concurrency: 'exclusive',
      execute: (input: unknown) => {
        if (!writeEnabled()) {
          return {
            content: 'Segment memory writing is only available during a memory turn.',
            isError: true,
          };
        }
        const args = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
        const content = typeof args.content === 'string' ? args.content.trim() : '';
        if (content === '') return { content: 'content must not be empty.', isError: true };
        const primary = currentTopic(options);
        if (primary === undefined) return { content: 'No current topic.', isError: true };
        const segment = currentSegment(options);
        if (segment === undefined) return { content: 'No current segment.', isError: true };

        const updates = parseTopicUpdates(args, primary);
        if ('error' in updates) return { content: updates.error, isError: true };
        if (!updates.some((update) => update.slug === primary.slug)) {
          return {
            content: `topics must include the primary topic "${primary.slug}".`,
            isError: true,
          };
        }
        for (const update of updates) {
          if (options.store.topic(update.slug) === undefined) return unknownSlug(update.slug);
          if (update.main.trim() === '') {
            return { content: `main for "${update.slug}" must not be empty.`, isError: true };
          }
        }

        const at = options.writeAt?.() ?? now();
        try {
          let name: string;
          let relativePath: string;
          if (segment.memoryFile !== undefined) {
            name = segment.memoryFile;
            const dir = segmentMemoryDirectory(options.workspace);
            mkdirSync(dir, { recursive: true });
            writeFileSync(join(dir, name), `${content}\n`, 'utf8');
            relativePath = join('memory', 'segment', name);
          } else {
            const written = writeSegmentMemoryFile(options.workspace, at, content);
            name = written.name;
            relativePath = written.relativePath;
          }
          const writtenTopics: string[] = [];
          for (const update of updates) {
            const topic = options.store.topic(update.slug) as Topic;
            const body = /^#\s+/m.test(update.main) ? update.main : `# ${topic.name}\n\n${update.main}`;
            writeTopicMainMemory(options.workspace, update.slug, body);
            writtenTopics.push(update.slug);
          }
          options.store.setSegmentTopics(segment.id, writtenTopics);
          options.store.setSegmentMemoryFile(segment.id, name);
          return {
            content: `Wrote ${relativePath} and updated ${writtenTopics
              .map((slug) => `memory/${slug}.md`)
              .join(', ')}. Primary topic: ${primary.slug}.`,
          };
        } catch (error) {
          return {
            content: `Could not write segment memory: ${error instanceof Error ? error.message : String(error)}`,
            isError: true,
          };
        }
      },
    },
    {
      name: 'write_topic',
      description:
        'Create or replace the primary topic main file (agent/memory/<slug>.md). This only updates the main file, not a segment.',
      inputSchema: {
        type: 'object',
        properties: {
          content: {
            type: 'string',
            description: 'Full topic main memory in markdown.',
          },
        },
        required: ['content'],
        additionalProperties: false,
      },
      concurrency: 'exclusive',
      execute: (input: unknown) => {
        if (!writeEnabled()) {
          return {
            content: 'Topic memory writing is only available during a memory turn.',
            isError: true,
          };
        }
        const args = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
        const content = typeof args.content === 'string' ? args.content.trim() : '';
        const topic = currentTopic(options);
        if (topic === undefined) return { content: 'No current topic.', isError: true };
        if (content === '') return { content: 'content must not be empty.', isError: true };
        const body = /^#\s+/m.test(content) ? content : `# ${topic.name}\n\n${content}`;
        try {
          const written = writeTopicMainMemory(options.workspace, topic.slug, body);
          return { content: `Wrote topic main ${written.relativePath}.` };
        } catch (error) {
          return {
            content: `Could not write topic memory: ${error instanceof Error ? error.message : String(error)}`,
            isError: true,
          };
        }
      },
    },
  ];
}

function parseTopicUpdates(
  args: Record<string, unknown>,
  primary: Topic,
): TopicUpdate[] | { error: string } {
  const raw = args.topics;
  if (raw !== undefined) {
    if (!Array.isArray(raw)) return { error: 'topics must be an array of { slug, main }.' };
    const updates: TopicUpdate[] = [];
    for (const entry of raw) {
      if (entry === null || typeof entry !== 'object') {
        return { error: 'each topics entry must be { slug, main }.' };
      }
      const record = entry as Record<string, unknown>;
      const slug = typeof record.slug === 'string' ? record.slug.trim() : '';
      const main = typeof record.main === 'string' ? record.main.trim() : '';
      if (slug === '' || main === '') {
        return { error: 'each topics entry needs a non-empty slug and main.' };
      }
      if (!updates.some((update) => update.slug === slug)) updates.push({ slug, main });
    }
    if (updates.length === 0) return { error: 'topics must contain at least the primary topic.' };
    return updates;
  }
  const main = typeof args.main === 'string' ? args.main.trim() : '';
  if (main === '') {
    return { error: `topics is required; include the primary topic "${primary.slug}".` };
  }
  return [{ slug: primary.slug, main }];
}
