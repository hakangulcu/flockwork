// Runs in the sandboxed window before the page. Gives the page a small, fixed API and nothing else.
// CommonJS on purpose: sandboxed preload scripts cannot be ES modules.
import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron';
import type { ConnectionInfo, EngineState, NewBuild, NotesOff, OrchCommand, OrchestratorBridge, ShellLines } from './bridge.js';

// Kept in step with CHANNELS in bridge.ts (a sandboxed preload cannot import other files).
const CH = {
  connection: 'orchestrator:connection',
  running: 'orchestrator:running',
  awake: 'orchestrator:awake',
  unsaved: 'orchestrator:unsaved',
  notify: 'orchestrator:notify',
  needsYou: 'orchestrator:needs-you',
  notesOff: 'orchestrator:notes-off',
  reader: 'orchestrator:reader',
  lastRun: 'orchestrator:last-run',
  openChat: 'orchestrator:open-chat',
  engineState: 'orchestrator:engine-state',
  retryEngine: 'orchestrator:retry-engine',
  useDemo: 'orchestrator:use-demo',
  pickFolder: 'orchestrator:pick-folder',
  openPage: 'orchestrator:open-page',
  openProduct: 'orchestrator:open-product',
  newBuild: 'orchestrator:new-build',
  restart: 'orchestrator:restart',
  orchCommand: 'orchestrator:orch-command',
  shellLines: 'orchestrator:shell-lines',
  zoomed: 'orchestrator:zoomed',
  small: 'orchestrator:small',
  pin: 'orchestrator:pin',
};

const listen = <T,>(channel: string, listener: (value: T) => void) => {
  const handler = (_: unknown, value: T) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
};

const bridge: OrchestratorBridge = {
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

contextBridge.exposeInMainWorld('orchestrator', bridge);
