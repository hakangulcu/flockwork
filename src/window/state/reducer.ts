// Applies engine events to the window's copy of the engine state. Pure: no I/O, no time.
import type { AppState, EngineEvent, Id, Message, RuleScope, TranscriptEvent } from '../../shared/protocol';

// The window keeps at most this many messages (the engine's snapshot size); older ones count as hidden.
export const MESSAGE_CAP = 500;

export interface ClientState {
  app: AppState | null; // null until the first snapshot
  transcripts: Record<Id, TranscriptEvent[]>; // per chat, sorted by seq, no duplicates
  liveMessageId: Id | null; // the newest message that arrived after the snapshot
  // Permission requests the user answered, per chat, with the chat's last transcript seq at that moment:
  // an answer counts only in the turn it was given (a new process may reuse the id).
  answered: Record<Id, { requestId: string; seq: number }[]>;
}

export type ClientAction =
  | EngineEvent
  | { type: 'older_messages'; messages: Message[] } // reply to get_messages
  | { type: 'transcript_batch'; events: TranscriptEvent[] } // reply to get_transcript
  | { type: 'permission_answered'; chatId: Id; requestId: string }; // the engine took the answer

export const initialState: ClientState = { app: null, transcripts: {}, liveMessageId: null, answered: {} };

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

export function reduce(state: ClientState, action: ClientAction): ClientState {
  if (action.type === 'snapshot') {
    const ids = new Set(action.state.chats.map((c) => c.id));
    const transcripts: Record<Id, TranscriptEvent[]> = {};
    for (const [id, list] of Object.entries(state.transcripts)) if (ids.has(id)) transcripts[id] = list;
    return { app: action.state, transcripts, liveMessageId: null, answered: state.answered };
  }
  const app = state.app;
  if (!app) return state; // nothing to apply to before the first snapshot

  switch (action.type) {
    case 'account':
      return { ...state, app: { ...app, accounts: upsert(app.accounts, action.account, (a, b) => a.id === b.id) } };
    case 'limits':
      return { ...state, app: { ...app, limits: upsert(app.limits, action.limits, (a, b) => a.accountId === b.accountId) } };
    case 'project':
      return { ...state, app: { ...app, projects: upsert(app.projects, action.project, (a, b) => a.id === b.id) } };
    case 'task':
      return { ...state, app: { ...app, tasks: upsert(app.tasks, action.task, (a, b) => a.id === b.id) } };
    case 'chat':
      return { ...state, app: { ...app, chats: upsert(app.chats, action.chat, (a, b) => a.id === b.id) } };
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
      const oldest = app.messages[0];
      if (app.messagesHidden > 0 && oldest && m.at < oldest.at) return state;
      let messages = [...app.messages, m];
      let messagesHidden = app.messagesHidden;
      if (messages.length > MESSAGE_CAP) {
        const drop = messages.length - MESSAGE_CAP;
        messages = messages.slice(drop);
        messagesHidden += drop;
      }
      return { ...state, app: { ...app, messages, messagesHidden }, liveMessageId: m.id };
    }
    case 'older_messages': {
      const have = new Set(app.messages.map((m) => m.id));
      const older = action.messages.filter((m) => !have.has(m.id)).sort((a, b) => a.at.localeCompare(b.at));
      if (!older.length) return { ...state, app: { ...app, messagesHidden: action.messages.length ? app.messagesHidden : 0 } };
      return {
        ...state,
        app: { ...app, messages: [...older, ...app.messages], messagesHidden: Math.max(0, app.messagesHidden - older.length) },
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
    case 'notify':
    case 'reply':
      return state; // side effects only: handled by the connection and the window
  }
}
