const SOURCE_LABELS = {
  heartbeat: '心跳',
  scheduled: '定时项目',
  chat: '对话',
  other: '其他',
};

function ensureStyle(href) {
  if (document.querySelector(`link[data-plupin-style="${href}"]`) !== null) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  link.dataset.plupinStyle = href;
  document.head.appendChild(link);
}

function formatNoticeTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function mount(ctx) {
  const { root, api, el, getWorkspaceId, renderMarkdown, toast } = ctx;
  ensureStyle('/plupin-ui/notifications/style.css');
  root.innerHTML = '';

  const lead = el('p', 'page-lead');
  lead.append('当前工作区的通知收件箱。会话和定时任务中的 ');
  lead.appendChild(el('code', '', 'send_notification'));
  lead.append(' 会写到这里。');
  root.appendChild(lead);

  const toolbar = el('div', 'notice-toolbar');
  const count = el('span', 'notice-count', '0 条通知');
  count.id = 'notice-count';
  const actions = el('div', 'notice-actions');
  const refreshButton = el('button', 'text-button', '刷新');
  refreshButton.id = 'notice-refresh';
  refreshButton.type = 'button';
  const clearButton = el('button', 'text-button danger', '清空');
  clearButton.id = 'notice-clear';
  clearButton.type = 'button';
  actions.append(refreshButton, clearButton);
  toolbar.append(count, actions);
  root.appendChild(toolbar);

  const list = el('div', 'notice-list');
  list.id = 'notice-list';
  root.appendChild(list);

  let refreshToken = 0;

  function currentWorkspaceId() {
    const value = getWorkspaceId();
    return typeof value === 'string' && value !== '' ? value : '';
  }

  async function refresh() {
    const token = ++refreshToken;
    const workspaceId = currentWorkspaceId();
    if (workspaceId === '') {
      count.textContent = '0 条通知';
      list.innerHTML = '';
      list.appendChild(el('p', 'topic-empty', '先添加并选择工作区。'));
      return;
    }
    let data;
    try {
      data = await api(
        `/api/plupin-app/notifications/notifications?workspace=${encodeURIComponent(workspaceId)}`,
      );
    } catch (error) {
      toast(error.message, 'error');
      return;
    }
    if (token !== refreshToken) return;
    const notices = data?.notifications ?? [];
    count.textContent = `${notices.length} 条通知`;
    list.innerHTML = '';
    if (notices.length === 0) {
      list.appendChild(
        el(
          'p',
          'topic-empty',
          '还没有通知。会话或定时任务中的 send_notification 会显示在这里。',
        ),
      );
      return;
    }
    for (const notice of notices) list.appendChild(renderNotice(notice));
  }

  function renderNotice(notice) {
    const card = el('article', 'notice-card');
    const head = el('div', 'notice-head');
    head.appendChild(
      el(
        'span',
        `notice-source notice-source-${notice.source}`,
        SOURCE_LABELS[notice.source] ?? '通知',
      ),
    );
    head.appendChild(el('span', 'notice-time', formatNoticeTime(notice.createdAt)));
    const remove = el('button', 'text-button danger notice-remove', '删除');
    remove.type = 'button';
    remove.addEventListener('click', async () => {
      const workspaceId = currentWorkspaceId();
      if (workspaceId === '') return;
      try {
        await api(
          `/api/plupin-app/notifications/notifications/${encodeURIComponent(notice.id)}?workspace=${encodeURIComponent(workspaceId)}`,
          { method: 'DELETE' },
        );
        await refresh();
      } catch (error) {
        toast(error.message, 'error');
      }
    });
    head.appendChild(remove);
    card.appendChild(head);
    if (notice.title) card.appendChild(el('h2', 'notice-title', notice.title));
    const body = el('div', 'assistant-message notice-body');
    body.innerHTML = renderMarkdown(notice.content);
    card.appendChild(body);
    return card;
  }

  refreshButton.addEventListener('click', () => void refresh());
  clearButton.addEventListener('click', async () => {
    const workspaceId = currentWorkspaceId();
    if (workspaceId === '') return;
    if (!window.confirm('清空所有通知？')) return;
    try {
      await api(
        `/api/plupin-app/notifications/notifications?workspace=${encodeURIComponent(workspaceId)}`,
        { method: 'DELETE' },
      );
      await refresh();
      toast('通知已清空');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  void refresh();
  return { refresh };
}
