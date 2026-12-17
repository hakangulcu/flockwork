// Runs in the sandboxed window before the page. Gives the page a small, fixed API and nothing else.
// CommonJS on purpose: sandboxed preload scripts cannot be ES modules.
import { contextBridge, ipcRenderer } from 'electron';
import type { ConnectionInfo, OrchestratorBridge } from './bridge.js';

// Kept in step with CHANNELS in bridge.ts (a sandboxed preload cannot import other files).
const CH = {
  connection: 'orchestrator:connection',
  running: 'orchestrator:running',
  notify: 'orchestrator:notify',
  openChat: 'orchestrator:open-chat',
};

const bridge: OrchestratorBridge = {
  connection: () => ipcRenderer.invoke(CH.connection) as Promise<ConnectionInfo>,
  setRunningCount: (n) => ipcRenderer.send(CH.running, n),
  notify: (n) => ipcRenderer.send(CH.notify, { chatId: String(n.chatId), title: String(n.title), body: String(n.body) }),
  onOpenChat: (listener) => {
    const handler = (_: unknown, chatId: unknown) => typeof chatId === 'string' && listener(chatId);
    ipcRenderer.on(CH.openChat, handler);
    return () => ipcRenderer.removeListener(CH.openChat, handler);
  },
};

contextBridge.exposeInMainWorld('orchestrator', bridge);
