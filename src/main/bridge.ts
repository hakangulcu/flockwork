// What the preload script gives the window (window.orchestrator). Types and channel names only.

export type ConnectionInfo =
  | { mode: 'engine'; port: number; token: string }
  | { mode: 'demo'; reason: string } // the window plays recorded events and says so
  | { mode: 'failed'; reason: string; retrying: boolean }; // no engine: the window says so and offers choices

// What the app tells the window about the engine while the page is open.
export type EngineState =
  | { state: 'restarting'; attempt: number; of: number; reason: string }
  | { state: 'failed'; reason: string }
  | { state: 'stopping'; chats: number };

export interface PickedFolder {
  path: string;
  isGitRepo: boolean;
  baseBranch: string | null; // the repo's default branch, when git says it cheaply
}

export interface OrchestratorBridge {
  connection(): Promise<ConnectionInfo>;
  setRunningCount(n: number): void; // chats that would stop if the app quit now
  notify(n: { chatId: string; title: string; body: string }): void; // a Mac notification
  onOpenChat(listener: (chatId: string) => void): () => void; // a notification was clicked
  onEngineState(listener: (state: EngineState) => void): () => void;
  retryEngine(): void; // after 'failed': try to start the engine again
  useDemo(): void; // after 'failed', on the user's choice: reload with demo data
  pickFolder(): Promise<PickedFolder | null>; // a native folder picker; null when cancelled
}

export const CHANNELS = {
  connection: 'orchestrator:connection',
  running: 'orchestrator:running',
  notify: 'orchestrator:notify',
  openChat: 'orchestrator:open-chat',
  engineState: 'orchestrator:engine-state',
  retryEngine: 'orchestrator:retry-engine',
  useDemo: 'orchestrator:use-demo',
  pickFolder: 'orchestrator:pick-folder',
} as const;
