import {
  openUrl,
  snapshotPage,
  clickIndex,
  typeIndex,
  pressKey,
  evaluateJs,
  listWebMcpTools,
  callWebMcpTool,
  closeResources,
  listShotFiles,
  clearShotFiles,
  viewAddress,
} from './server.mjs';

export function activate(api) {
  api.command('open', (args) => openUrl(args), { description: 'Open an http(s) or data URL' });
  api.command('snapshot', () => snapshotPage(), { description: 'Page text outline and screenshot' });
  api.command('click', (args) => clickIndex(args), { description: 'Click an element index from the snapshot' });
  api.command('type', (args) => typeIndex(args), { description: 'Type into an input index' });
  api.command('press', (args) => pressKey(args), { description: 'Press a keyboard key' });
  api.command('evaluate', (args) => evaluateJs(args), { description: 'Run JavaScript in the page' });
  api.command('webmcp_list', () => listWebMcpTools(), { description: 'List page WebMCP tools' });
  api.command('webmcp_call', (args) => callWebMcpTool(args), { description: 'Call a page WebMCP tool' });

  api.settings({
    load() {
      const images = listShotFiles().map((name) => ({
        url: `/api/skill-assets/${encodeURIComponent(api.skillId)}/shots/${encodeURIComponent(name)}`,
        label: name,
      }));
      return {
        title: 'BrowserUse 设置',
        description: '查看这次会话保存的所有结果图，清理截图，或打开实时预览。',
        images,
        links: [{ label: '打开实时预览', url: viewAddress(), primary: true }],
        actions:
          images.length === 0
            ? []
            : [{ id: 'clear', label: '清理全部结果图', confirm: true, danger: true }],
      };
    },
    actions: {
      clear() {
        clearShotFiles();
      },
    },
  });

  api.onDispose(closeResources);
}
