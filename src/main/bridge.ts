// What the preload script gives the window (window.orchestrator). Types and channel names only.

export type ConnectionInfo =
  | { mode: 'engine'; port: number; token: string }
  | { mode: 'demo'; reason: string }; // the window plays recorded events and says so

export interface OrchestratorBridge {
  connection(): Promise<ConnectionInfo>;
  setRunningCount(n: number): void; // chats that would stop if the app quit now
  notify(n: { chatId: string; title: string; body: string }): void; // a Mac notification
  onOpenChat(listener: (chatId: string) => void): () => void; // a notification was clicked
}

export const CHANNELS = {
  connection: 'orchestrator:connection',
  running: 'orchestrator:running',
  notify: 'orchestrator:notify',
  openChat: 'orchestrator:open-chat',
} as const;
