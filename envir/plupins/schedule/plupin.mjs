import { join } from 'node:path';
import { ScheduleStore } from './schedule-store.mjs';
import { createScheduleTools } from './schedule-tools.mjs';
import { TriggerScheduler } from './trigger-scheduler.mjs';

export const name = '定时';
export const description = '定时触发插件：单次、连续、频率和代码条件任务，到期向所属会话发送 task 通知。';

export function activate(api) {
  const runtimes = new Map();
  const templates = createScheduleTools({}, {});

  function ensureWorkspace(workspace) {
    let runtime = runtimes.get(workspace.id);
    if (runtime !== undefined) return runtime;
    const store = new ScheduleStore(
      join(workspace.path, '.kolorharness', 'plupins', api.plupinId, 'schedules.db'),
    );
    try {
      store.importLegacyFrom(join(workspace.path, '.kolorharness', 'chats.db'));
    } catch (error) {
      store.close();
      throw error;
    }
    const scheduler = new TriggerScheduler({
      store,
      workspace: workspace.path,
      deliver: (task, about) => {
        if (task.chatId === undefined || task.chatId === '') {
          return Promise.resolve('error');
        }
        return api.host.deliverNotice({
          workspaceId: workspace.id,
          chatId: task.chatId,
          name: 'task',
          about,
        });
      },
    });
    runtime = { workspace, store, scheduler };
    runtimes.set(workspace.id, runtime);
    scheduler.start();
    return runtime;
  }

  function closeRuntime(workspaceId) {
    const runtime = runtimes.get(workspaceId);
    if (runtime === undefined) return;
    runtimes.delete(workspaceId);
    runtime.scheduler.close();
    runtime.store.close();
  }

  const unsubscribe = api.host.onEvent((event) => {
    try {
      if (event.type === 'workspace-added') {
        ensureWorkspace(event.workspace);
      } else if (event.type === 'workspace-removed') {
        closeRuntime(event.workspace.id);
      } else if (event.type === 'workspace-renamed') {
        const runtime = runtimes.get(event.workspace.id);
        if (runtime !== undefined) runtime.workspace = event.workspace;
      } else if (event.type === 'chat-deleted') {
        const runtime = runtimes.get(event.workspaceId);
        if (runtime !== undefined) {
          runtime.store.deleteForChat(event.chatId);
          runtime.scheduler.refresh();
        }
      }
    } catch (error) {
      console.error(`[schedule plupin] workspace event failed: ${event.type}`, error);
    }
  });

  for (const workspace of api.host.workspaces()) {
    try {
      ensureWorkspace(workspace);
    } catch (error) {
      console.error(`[schedule plupin] could not start workspace ${workspace.id}`, error);
    }
  }

  function executeTool(toolName, input, context) {
    const chatId = context.agent.id;
    const workspace = api.host.workspaceForChat(chatId);
    if (workspace === undefined) {
      return Promise.resolve({
        content: 'Cannot find the workspace for this chat.',
        isError: true,
      });
    }
    let runtime;
    try {
      runtime = ensureWorkspace(workspace);
    } catch (error) {
      return Promise.resolve({
        content: error instanceof Error ? error.message : String(error),
        isError: true,
      });
    }
    const tool = createScheduleTools(runtime.store, {
      chatId,
      onChanged: () => runtime.scheduler.refresh(),
    }).find((entry) => entry.name === toolName);
    if (tool === undefined) {
      return Promise.resolve({ content: `Unknown schedule tool "${toolName}".`, isError: true });
    }
    return tool.execute(input, context);
  }

  for (const template of templates) {
    api.tool({
      name: template.name,
      description: template.description,
      inputSchema: template.inputSchema,
      ...(template.concurrency === undefined ? {} : { concurrency: template.concurrency }),
      ...(template.timeoutMs === undefined ? {} : { timeoutMs: template.timeoutMs }),
      execute: (input, context) => executeTool(template.name, input, context),
    });
  }

  api.sidebar({
    id: 'schedule',
    label: '定时',
    icon: 'schedule.svg',
    page: 'schedule',
    order: 10,
  });
  api.page({
    id: 'schedule',
    title: '定时',
    subtitle: '四种触发 / 按会话投递',
    script: 'client.js',
  });

  function requireWorkspace(context) {
    if (context.workspace === undefined) {
      throw api.httpError(400, 'workspace query parameter is required');
    }
    return ensureWorkspace(context.workspace);
  }

  function requireTask(runtime, id) {
    const task = runtime.store.task(id);
    if (task === undefined) throw api.httpError(404, 'unknown schedule');
    return task;
  }

  api.route('GET', '/schedules', (context) => {
    const runtime = requireWorkspace(context);
    const includeCompleted = context.query.get('include_completed') === '1';
    const chatId = context.query.get('chat')?.trim() ?? '';
    return {
      now: new Date().toISOString(),
      nextAt: runtime.scheduler.nextAt() ?? null,
      tasks: runtime.store.list({
        includeCompleted,
        ...(chatId === '' ? {} : { chatId }),
      }),
    };
  });

  api.route('GET', '/schedules/:id', (context) => {
    const runtime = requireWorkspace(context);
    return { task: requireTask(runtime, context.params.id) };
  });

  api.route('DELETE', '/schedules/:id', (context) => {
    const runtime = requireWorkspace(context);
    const task = requireTask(runtime, context.params.id);
    runtime.store.delete(task.id);
    runtime.scheduler.refresh();
    return { deleted: true, task };
  });

  function changeStatus(context, action) {
    const runtime = requireWorkspace(context);
    const task = requireTask(runtime, context.params.id);
    if (task.status === 'completed') {
      throw api.httpError(409, 'schedule is completed');
    }
    if (action === 'pause') {
      if (task.status !== 'paused') {
        runtime.store.update(task.id, { status: 'paused', waitReason: null });
        runtime.scheduler.refresh();
      }
    } else {
      if (task.status !== 'paused') throw api.httpError(409, 'schedule is not paused');
      if (
        (task.type === 'once' || task.type === 'chain' || task.type === 'frequency') &&
        task.nextAt === undefined
      ) {
        throw api.httpError(409, 'schedule has no next trigger time');
      }
      runtime.store.update(task.id, { status: 'active', waitReason: null });
      runtime.scheduler.refresh();
    }
    return { task: runtime.store.task(task.id) };
  }

  api.route('POST', '/schedules/:id/pause', (context) => changeStatus(context, 'pause'));
  api.route('POST', '/schedules/:id/resume', (context) => changeStatus(context, 'resume'));

  api.onDispose(() => {
    unsubscribe();
    for (const workspaceId of [...runtimes.keys()]) closeRuntime(workspaceId);
  });
}
