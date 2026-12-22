// Applies engine events to the window's copy of the engine state. Pure: no I/O, no time.
import type { AppState, Chat, EngineEvent, Id, Message, RuleScope, TranscriptEvent } from '../../shared/protocol';
import { NEWEST_MESSAGES, stillWaits } from '../../shared/messages';

// The window keeps this many messages, as many as the engine's snapshot has; what "Show older" loaded stays until as many
// newer ones came. Of what is older only what still waits stays, in front of them; the rest counts as hidden.
export const MESSAGE_CAP = NEWEST_MESSAGES;

export interface ClientState {
  app: AppState | null; // null until the first snapshot
  transcripts: Record<Id, TranscriptEvent[]>; // per chat, sorted by seq, no duplicates
  inLine: number; // so many of the last messages follow each other without a gap; those in front of them still wait
  mostInLine: number;
  liveMessageId: Id | null; // the newest message that arrived after the snapshot
  // Permission requests the user answered, per chat, with the chat's last transcript seq at that moment:
  // an answer counts only in the turn it was given (a new process may reuse the id).
  answered: Record<Id, { requestId: string; seq: number }[]>;
  // Chats the engine reported idle between starting and working: shown as starting until they work,
  // or until the window lets go of them ('start_settled').
  held: Record<Id, true>;
}

export type ClientAction =
  | EngineEvent
  | { type: 'older_messages'; messages: Message[] } // reply to get_messages
  | { type: 'transcript_batch'; events: TranscriptEvent[] } // reply to get_transcript
  | { type: 'permission_answered'; chatId: Id; requestId: string } // the engine took the answer
  | { type: 'start_settled'; chatId: Id }; // a chat held as starting is shown as the engine has it

export const initialState: ClientState = { app: null, transcripts: {}, inLine: 0, mostInLine: MESSAGE_CAP, liveMessageId: null, answered: {}, held: {} };

function upsert<T>(list: T[], item: T, same: (a: T, b: T) => boolean): T[] {
  const i = list.findIndex((x) => same(x, item));
  if (i < 0) return [...list, item];
  const next = list.slice();
  next[i] = item;
  return next;
}

export const sameScope = (a: RuleScope, b: RuleScope): boolean =>
  a.level === b.level &&
  (a.level === 'app' ||
    (a.level === 'project' && b.level === 'project' && a.projectId === b.projectId) ||
    (a.level === 'task' && b.level === 'task' && a.taskId === b.taskId));

function addTranscript(map: Record<Id, TranscriptEvent[]>, events: TranscriptEvent[]): Record<Id, TranscriptEvent[]> {
  if (!events.length) return map;
  const next = { ...map };
  for (const e of events) {
    const list = next[e.chatId] ?? [];
    if (list.some((x) => x.seq === e.seq)) continue;
    const last = list[list.length - 1];
    next[e.chatId] = last && last.seq > e.seq ? [...list, e].sort((a, b) => a.seq - b.seq) : [...list, e];
  }
  return next;
}

// The message before which "Show older" goes on.
export const oldestInLine = ({ app, inLine }: ClientState): Id | null => app?.messages.at(-inLine)?.id ?? null;

export function reduce(state: ClientState, action: ClientAction): ClientState {
  if (action.type === 'snapshot') {
    const ids = new Set(action.state.chats.map((c) => c.id));
    const transcripts: Record<Id, TranscriptEvent[]> = {};
    for (const [id, list] of Object.entries(state.transcripts)) if (ids.has(id)) transcripts[id] = list;
    return { app: action.state, transcripts, inLine: Math.min(action.state.messages.length, MESSAGE_CAP), mostInLine: MESSAGE_CAP, liveMessageId: null, answered: state.answered, held: {} };
  }
  const app = state.app;
  if (!app) return state; // nothing to apply to before the first snapshot

  switch (action.type) {
    case 'account':
      return {
        ...state,
        app: {
          ...app,
          accounts: upsert(app.accounts, action.account, (a, b) => a.id === b.id),
          removedAccounts: (app.removedAccounts ?? []).filter((a) => a.id !== action.account.id),
        },
      };
    case 'account_removed':
      return {
        ...state,
        app: {
          ...app,
          accounts: app.accounts.filter((a) => a.id !== action.accountId),
          removedAccounts: action.account
            ? upsert(app.removedAccounts ?? [], action.account, (a, b) => a.id === b.id)
            : (app.removedAccounts ?? []),
          limits: app.limits.filter((l) => l.accountId !== action.accountId),
        },
      };
    case 'account_auth_done':
      if (action.kind === 'sign_out' && action.ok) {
        return { ...state, app: { ...app, limits: app.limits.filter((l) => l.accountId !== action.accountId) } };
      }
      return state;
    case 'own_screen':
      return { ...state, app: { ...app, ownScreen: { ...app.ownScreen, [action.provider]: action.on } } };
    case 'loop_brake':
      return { ...state, app: { ...app, loopBrake: action.on } };
    case 'show_open_chats':
      return { ...state, app: { ...app, showOpenChats: action.on } };
    case 'setup':
      return { ...state, app: { ...app, setup: action.setup } };
    case 'limits':
      return { ...state, app: { ...app, limits: upsert(app.limits, action.limits, (a, b) => a.accountId === b.accountId) } };
    case 'project':
      return { ...state, app: { ...app, projects: upsert(app.projects, action.project, (a, b) => a.id === b.id) } };
    case 'task':
      return { ...state, app: { ...app, tasks: upsert(app.tasks, action.task, (a, b) => a.id === b.id) } };
    case 'chat': {
      // A chat that starts goes starting, idle, working: the idle in between is not shown.
      const was = app.chats.find((c) => c.id === action.chat.id)?.state;
      const others = (list: Chat[]) => list.filter((c) => c.id !== action.chat.id);
      if (action.chat.removedAt || action.chat.leftAt) {
        const held = { ...state.held };
        delete held[action.chat.id];
        return { ...state, app: { ...app, chats: others(app.chats), removedChats: [...others(app.removedChats), action.chat] }, held };
      }
      const hold = action.chat.state === 'idle' && was === 'starting';
      const chat = hold ? { ...action.chat, state: 'starting' as const } : action.chat;
      let held = state.held;
      if (hold !== !!held[chat.id]) {
        held = { ...held };
        if (hold) held[chat.id] = true;
        else delete held[chat.id];
      }
      return { ...state, app: { ...app, chats: upsert(app.chats, chat, (a, b) => a.id === b.id), removedChats: others(app.removedChats) }, held };
    }
    case 'start_settled': {
      if (!state.held[action.chatId]) return state;
      const held = { ...state.held };
      delete held[action.chatId];
      const chats = app.chats.map((c) => (c.id === action.chatId && c.state === 'starting' ? { ...c, state: 'idle' as const } : c));
      return { ...state, app: { ...app, chats }, held };
    }
    case 'pair':
      return { ...state, app: { ...app, pairs: upsert(app.pairs, action.pair, (a, b) => a.a === b.a && a.b === b.b) } };
    case 'rules':
      return { ...state, app: { ...app, rules: upsert(app.rules, action.rules, (a, b) => sameScope(a.scope, b.scope)) } };
    case 'message': {
      const m = action.message;
      if (app.messages.some((x) => x.id === m.id)) {
        return { ...state, app: { ...app, messages: app.messages.map((x) => (x.id === m.id ? m : x)) } };
      }
      // An update to a message older than the ones kept: it is already counted as hidden.
      const oldest = app.messages.at(-state.inLine);
      if (app.messagesHidden > 0 && oldest && m.at < oldest.at) return state;
      let messages = [...app.messages, m];
      let messagesHidden = app.messagesHidden;
      let inLine = state.inLine + 1;
      if (inLine > state.mostInLine) {
        inLine = state.mostInLine;
        messages = [...messages.slice(0, -inLine).filter(stillWaits), ...messages.slice(-inLine)];
        messagesHidden += app.messages.length + 1 - messages.length;
      }
      // One from the past of two found chats is no news.
      const past = app.messages.some((x) => Date.parse(x.at) - Date.parse(m.at) > 60_000);
      return { ...state, app: { ...app, messages, messagesHidden }, inLine, liveMessageId: past ? state.liveMessageId : m.id };
    }
    case 'older_messages': {
      if (!action.messages.length) return { ...state, app: { ...app, messagesHidden: 0 } };
      const at = app.messages.length - state.inLine;
      const line = app.messages.slice(at);
      const have = new Set(line.map((m) => m.id));
      const older = action.messages.filter((m) => !have.has(m.id)).sort((a, b) => a.at.localeCompare(b.at));
      const ids = new Set(older.map((m) => m.id));
      const waits = app.messages.slice(0, at).filter((m) => !ids.has(m.id)); // the others take their place between the older ones
      const messages = [...waits, ...older, ...line];
      return {
        ...state,
        app: { ...app, messages, messagesHidden: Math.max(0, app.messagesHidden - (messages.length - app.messages.length)) },
        inLine: older.length + line.length,
        mostInLine: older.length + line.length + MESSAGE_CAP,
      };
    }
    case 'transcript':
      return { ...state, transcripts: addTranscript(state.transcripts, [action.event]) };
    case 'transcript_batch':
      return { ...state, transcripts: addTranscript(state.transcripts, action.events) };
    case 'permission_answered': {
      const list = state.answered[action.chatId] ?? [];
      const seq = state.transcripts[action.chatId]?.at(-1)?.seq ?? 0;
      return { ...state, answered: { ...state.answered, [action.chatId]: [...list, { requestId: action.requestId, seq }] } };
    }
    case 'live':
    case 'screen': // kept apart (live.ts)
    case 'auth_screen':
    case 'auth_url':
    case 'notify':
    case 'reply':
      return state; // side effects only: handled by the connection and the window
  }
}
