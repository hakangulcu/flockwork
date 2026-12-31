// Runs in the sandboxed window before the page. Gives the page a small, fixed API and nothing else.
// CommonJS on purpose: sandboxed preload scripts cannot be ES modules.
import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron';
import type { ConnectionInfo, EngineState, FlockworkBridge, NewBuild, NotesOff, OrchCommand, ShellLines } from './bridge.js';

// After an update the app of the earlier version runs on until Restart. When its page loads again it gets this file, and still
// listens under the app's earlier name: without this the page would show the demo instead of the user's chats.
const called = process.argv.includes('--channels=flockwork') ? 'flockwork' : 'orchestrator';

// Kept in step with CHANNELS in bridge.ts (a sandboxed preload cannot import other files).
const CH = {
  connection: `${called}:connection`,
  running: `${called}:running`,
  awake: `${called}:awake`,
  unsaved: `${called}:unsaved`,
  notify: `${called}:notify`,
  needsYou: `${called}:needs-you`,
  notesOff: `${called}:notes-off`,
  reader: `${called}:reader`,
  lastRun: `${called}:last-run`,
  openChat: `${called}:open-chat`,
  engineState: `${called}:engine-state`,
  retryEngine: `${called}:retry-engine`,
  useDemo: `${called}:use-demo`,
  pickFolder: `${called}:pick-folder`,
  openPage: `${called}:open-page`,
  openProduct: `${called}:open-product`,
  newBuild: `${called}:new-build`,
  restart: `${called}:restart`,
  orchCommand: `${called}:orch-command`,
  shellLines: `${called}:shell-lines`,
  zoomed: `${called}:zoomed`,
  small: `${called}:small`,
  pin: `${called}:pin`,
};

const listen = <T,>(channel: string, listener: (value: T) => void) => {
  const handler = (_: unknown, value: T) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
};

const bridge: FlockworkBridge = {
  times: process.argv.find((a) => a.startsWith('--times='))?.slice('--times='.length),
  home: process.argv.find((a) => a.startsWith('--home='))?.slice('--home='.length),
  connection: () => ipcRenderer.invoke(CH.connection) as Promise<ConnectionInfo>,
  setRunningCount: (n) => ipcRenderer.send(CH.running, n),
  setAwake: (on) => ipcRenderer.send(CH.awake, on === true),
  setUnsaved: (on) => ipcRenderer.send(CH.unsaved, on === true),
  notify: (n) => ipcRenderer.send(CH.notify, { chatId: String(n.chatId), title: String(n.title), body: String(n.body) }),
  setNeedsYou: (ids, more) => ipcRenderer.send(CH.needsYou, ids.map(String), Number(more)),
  onNotesOff: (listener) => {
    void (ipcRenderer.invoke(CH.notesOff) as Promise<NotesOff | null>).then(listener);
    return listen<NotesOff | null>(CH.notesOff, listener);
  },
  onReader: (listener) => {
    void (ipcRenderer.invoke(CH.reader) as Promise<boolean>).then(listener);
    return listen<boolean>(CH.reader, listener);
  },
  lastRun: () => ipcRenderer.invoke(CH.lastRun) as Promise<string | null>,
  onOpenChat: (listener) => listen<unknown>(CH.openChat, (id) => typeof id === 'string' && listener(id)),
  onEngineState: (listener) => listen<EngineState>(CH.engineState, listener),
  retryEngine: () => ipcRenderer.send(CH.retryEngine),
  useDemo: () => ipcRenderer.send(CH.useDemo),
  pickFolder: (what) => ipcRenderer.invoke(CH.pickFolder, what) as Promise<string | null>,
  openPage: (which) => ipcRenderer.invoke(CH.openPage, which) as Promise<void>,
  openProduct: (projectId, what) => ipcRenderer.invoke(CH.openProduct, String(projectId), String(what)) as Promise<void>,
  onNewBuild: (listener) => {
    void (ipcRenderer.invoke(CH.newBuild) as Promise<NewBuild | null>).then(listener);
    return listen<NewBuild | null>(CH.newBuild, listener);
  },
  orchCommand: (action) => ipcRenderer.invoke(CH.orchCommand, action) as Promise<OrchCommand>,
  shellLines: (action, stamp, of) => ipcRenderer.invoke(CH.shellLines, action, stamp, of) as Promise<ShellLines>,
  pathOf: (file) => webUtils.getPathForFile(file),
  zoom: () => webFrame.getZoomFactor(),
  setZoom: (to) => {
    webFrame.setZoomFactor(to);
    ipcRenderer.send(CH.zoomed, to);
  },
  setSmall: (on) => ipcRenderer.send(CH.small, on === true),
  setPin: (on) => ipcRenderer.send(CH.pin, on === true),
  onPin: (listener) => {
    void (ipcRenderer.invoke(CH.pin) as Promise<boolean>).then(listener);
    return listen<boolean>(CH.pin, listener);
  },
  restart: () => ipcRenderer.send(CH.restart),
};

contextBridge.exposeInMainWorld('flockwork', bridge);
