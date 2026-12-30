// What the preload script gives the window (window.orchestrator). Types and channel names only.

export type ConnectionInfo =
  | { mode: 'engine'; port: number; token: string }
  | { mode: 'demo'; reason: string } // the window plays recorded events and says so
  | { mode: 'failed'; reason: string; retrying: boolean }; // no engine: the window says so and offers choices

// What the app tells the window about the engine while the page is open.
export type EngineState =
  | { state: 'restarting'; attempt: number; of: number; reason: string }
  | { state: 'failed'; reason: string }
  | { state: 'stopping'; chats: number; restart: boolean }; // restart: the app starts again after it

// A newer build that is ready in the app's folder.
export interface NewBuild {
  id: string;
  startedAgain: boolean; // told because the app was started again: show it even if it was dismissed
}

// Why macOS shows no notifications: they are off in System Settings, or this is the stock Electron, which may show none.
export type NotesOff = 'settings' | 'stock';

// The `flockwork` command for the user's terminals: where it is or would go, and why it cannot be installed there.
export interface OrchCommand {
  file: string | null;
  state: 'none' | 'installed' | 'outdated'; // outdated: ours, but made by another version or for another folder of the app
  problem: string | null;
}
export type OrchAction = 'look' | 'install' | 'remove';

// The lines of one setting in the user's shell file.
export interface ShellLines {
  file: string | null; // null: a shell the app does not know
  state: 'none' | 'added' | 'outdated' | 'broken'; // outdated: ours, but not the lines below; broken: ours, but changed by someone
  lines: string; // exactly what goes into the file
  after: number; // how many lines of the file stand before them
  problem: string | null; // why the app does not write them
  stamp: string; // of the file and the lines together
  changed?: boolean; // the file is not the one the preview showed, so nothing was written: this is the new preview
}
export type ShellLinesAction = 'look' | 'preview' | 'add' | 'remove';
export type ShellLinesOf = 'opens' | 'shows'; // of which setting (shell-lines.ts)

// How to install each CLI, as its maker says it. The addresses are in pages.ts.
export type SetupPage = 'claude' | 'antigravity';

// Of the product that runs for the page of Switches: its page in the user's browser, or its folder in Finder.
export type ProductPlace = 'address' | 'folder';

export interface OrchestratorBridge {
  times: string | undefined; // how this Mac writes times, as a locale (times.ts)
  home: string | undefined; // the user's home folder
  connection(): Promise<ConnectionInfo>;
  setRunningCount(n: number): void; // chats that would stop if the app quit now
  setAwake(on: boolean): void; // Night mode is on and a chat works: the Mac does not go to sleep by itself
  setUnsaved(on: boolean): void; // changes in Settings that a quit would lose
  notify(n: { chatId: string; title: string; body: string }): void; // a Mac notification
  setNeedsYou(ids: string[], more: number): void; // who stands still for the user, and how many others need him: the Dock shows how many, and jumps for a new one of the first
  onNotesOff(listener: (why: NotesOff | null) => void): () => void; // told now and on every change; null while they show
  onReader(listener: (on: boolean) => void): () => void; // told now and on every change: a screen reader is on
  lastRun(): Promise<string | null>; // once per start of the app: that its last run ended without closing
  onOpenChat(listener: (chatId: string) => void): () => void; // a notification was clicked
  onEngineState(listener: (state: EngineState) => void): () => void;
  retryEngine(): void; // after 'failed': try to start the engine again
  useDemo(): void; // after 'failed', on the user's choice: reload with demo data
  pickFolder(what?: 'record'): Promise<string | null>; // a native folder picker, for a repository or where a record goes: the folder's path; null when cancelled
  openPage(which: SetupPage): Promise<void>; // in the user's browser; rejects when it did not open
  openProduct(projectId: string, what: ProductPlace): Promise<void>; // the engine says where that is, not the window; rejects when it did not open
  // Told now, on every change and when the app is started again; null when there is none.
  onNewBuild(listener: (build: NewBuild | null) => void): () => void;
  orchCommand(action: OrchAction): Promise<OrchCommand>; // rejects with why it did not work
  shellLines(action: ShellLinesAction, stamp?: string, of?: ShellLinesOf): Promise<ShellLines>; // add: with the preview's stamp
  pathOf(file: File): string; // where a file is that was dragged into the window
  zoom(): number; // what the page is zoomed to
  setZoom(to: number): void;
  setSmall(on: boolean): void; // the window goes to its small place beside the editor, or to its whole one
  setPin(on: boolean): void; // the small one stays in front of other windows
  onPin(listener: (on: boolean) => void): () => void; // told now and on every change
  restart(): void; // restart the app on that build; asks first when chats are working
}

export const CHANNELS = {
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
} as const;
