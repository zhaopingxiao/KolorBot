const TYPE_LABELS = {
  once: '单次',
  chain: '连续',
  frequency: '频率',
  code: '代码',
};

const STATUS_LABELS = {
  active: '等待触发',
  waiting: '等待 AI',
  paused: '已暂停',
  missed: '已错过',
  completed: '已完成',
};

function ensureStyle(href) {
  if (document.querySelector(`link[data-plupin-style="${href}"]`) !== null) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  link.dataset.plupinStyle = href;
  document.head.appendChild(link);
}

function formatTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function isCoolingDown(task) {
  return (
    task.type === 'code' &&
    task.status === 'active' &&
    typeof task.codeCooldownUntil === 'string' &&
    Date.parse(task.codeCooldownUntil) > Date.now()
  );
}

function statusLabel(task) {
  if (isCoolingDown(task)) return '冷却中';
  if (task.type === 'code' && task.status === 'active') return '每分钟检查';
  return STATUS_LABELS[task.status] ?? task.status;
}

function statusClass(task) {
  if (isCoolingDown(task) || task.status === 'missed') return 'task-status-blocked';
  if (task.status === 'active') return 'task-status-pending';
  if (task.status === 'waiting') return 'task-status-in_progress';
  if (task.status === 'paused') return 'task-status-cancelled';
  return 'task-status-done';
}

export function mount(ctx) {
  const { root, api, el, getWorkspaceId, getChats, toast } = ctx;
  ensureStyle('/plupin-ui/schedule/style.css');
  root.innerHTML = '';

  const lead = el('p', 'page-lead');
  lead.append('当前工作区的定时触发。任务由会话里的 AI 创建，到期后把 ');
  lead.appendChild(el('code', '', 'task'));
  lead.append(' 通知送回创建它的会话；该会话繁忙时跳过本次触发。');
  root.appendChild(lead);

  const toolbar = el('div', 'notice-toolbar');
  const count = el('span', 'notice-count', '0 个任务');
  count.id = 'schedule-count';
  const actions = el('div', 'notice-actions');
  const refreshButton = el('button', 'text-button', '刷新');
  refreshButton.id = 'schedule-refresh';
  refreshButton.type = 'button';
  actions.appendChild(refreshButton);
  toolbar.append(count, actions);
  root.appendChild(toolbar);

  const list = el('div', 'list');
  list.id = 'schedule-list';
  root.appendChild(list);

  let refreshToken = 0;

  function currentWorkspaceId() {
    const value = getWorkspaceId();
    return typeof value === 'string' && value !== '' ? value : '';
  }

  function apiUrl(path) {
    const workspaceId = currentWorkspaceId();
    return `/api/plupin-app/schedule${path}${path.includes('?') ? '&' : '?'}workspace=${encodeURIComponent(workspaceId)}`;
  }

  function chatName(chatId) {
    const chats = typeof getChats === 'function' ? getChats() : [];
    return chats.find((chat) => chat.id === chatId)?.name ?? chatId;
  }

  async function refresh() {
    const token = ++refreshToken;
    if (currentWorkspaceId() === '') {
      count.textContent = '0 个任务';
      list.innerHTML = '';
      list.appendChild(el('p', 'topic-empty', '先添加并选择工作区。'));
      return;
    }
    try {
      const data = await api(apiUrl('/schedules'));
      if (token !== refreshToken) return;
      const tasks = data?.tasks ?? [];
      count.textContent = `${tasks.length} 个任务`;
      list.innerHTML = '';
      if (tasks.length === 0) {
        list.appendChild(
          el(
            'p',
            'topic-empty',
            '还没有定时任务。可以直接让 AI 创建一个单次、连续、频率或代码触发任务。',
          ),
        );
        return;
      }
      for (const task of tasks) list.appendChild(renderTask(task));
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  function renderTask(task) {
    const item = el('div', 'list-item task-item');
    const grow = el('div', 'grow');
    const meta = el('div', 'task-meta');
    meta.appendChild(el('span', 'task-kind', TYPE_LABELS[task.type] ?? task.type));
    meta.appendChild(el('span', `task-status ${statusClass(task)}`, statusLabel(task)));
    if (task.type === 'frequency' && task.everyMinutes !== undefined) {
      meta.appendChild(el('span', 'task-kind', `每 ${task.everyMinutes} 分钟`));
    }
    if (task.type === 'code' && task.method) {
      meta.appendChild(el('span', 'task-kind', `方法 ${task.method}`));
    }
    if (task.chatId) {
      meta.appendChild(el('span', 'task-kind', `会话：${chatName(task.chatId)}`));
    }
    if (task.nextAt) {
      meta.appendChild(el('span', 'task-due', `下一次 ${formatTime(task.nextAt)}`));
    }
    if (task.type === 'code' && isCoolingDown(task)) {
      meta.appendChild(el('span', 'task-due', `冷却至 ${formatTime(task.codeCooldownUntil)}`));
    }
    grow.appendChild(meta);
    grow.appendChild(el('div', 'task-title', task.name));
    grow.appendChild(el('div', 'task-detail', task.instruction));
    if (task.waitReason) grow.appendChild(el('div', 'task-detail', task.waitReason));
    if (task.type === 'code' && task.repairPending) {
      grow.appendChild(el('div', 'task-detail', '已请求 AI 修复代码，等待所属会话空闲后送达。'));
    }
    const stats = [`触发 ${task.triggerCount ?? 0} 次`, `跳过 ${task.skipCount ?? 0} 次`];
    if (task.type === 'code' && task.codeTrueStreak > 0) {
      stats.push(`连续 true ${task.codeTrueStreak} 次`);
    }
    if (task.type === 'code' && task.codeFailures > 0) {
      stats.push(`连续未触发 ${task.codeFailures} 次`);
    }
    if (task.type === 'code' && task.lastResult) {
      stats.push(`上次结果 ${task.lastResult}`);
    }
    grow.appendChild(el('div', 'task-detail', stats.join(' · ')));
    item.appendChild(grow);

    if (task.status === 'active' || task.status === 'paused') {
      const action = task.status === 'paused' ? 'resume' : 'pause';
      const button = el('button', 'text-button', task.status === 'paused' ? '继续' : '暂停');
      button.type = 'button';
      button.addEventListener('click', async () => {
        try {
          await api(apiUrl(`/schedules/${encodeURIComponent(task.id)}/${action}`), {
            method: 'POST',
          });
          await refresh();
          toast(action === 'pause' ? '定时任务已暂停' : '定时任务已继续');
        } catch (error) {
          toast(error.message, 'error');
        }
      });
      item.appendChild(button);
    }

    const remove = el('button', 'text-button danger', '删除');
    remove.type = 'button';
    remove.addEventListener('click', async () => {
      if (!window.confirm(`删除定时任务「${task.name}」？`)) return;
      try {
        await api(apiUrl(`/schedules/${encodeURIComponent(task.id)}`), { method: 'DELETE' });
        await refresh();
        toast('定时任务已删除');
      } catch (error) {
        toast(error.message, 'error');
      }
    });
    item.appendChild(remove);
    return item;
  }

  refreshButton.addEventListener('click', () => void refresh());
  void refresh();
  return { refresh };
}
