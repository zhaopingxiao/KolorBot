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
  api.onDispose(closeResources);
}