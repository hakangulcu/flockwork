// Applies engine events to the window's copy of the engine state. Pure: no I/O, no time.
import type { AppState, Chat, EngineEvent, Id, Message, RuleScope, TranscriptEvent, TranscriptPart } from '../../shared/protocol';
import { NEWEST_MESSAGES, stillWaits } from '../../shared/messages';
import { merge, shortened, takePart, type Past } from './transcript';

// The window keeps this many messages, as many as the engine's snapshot has; what "Show older" loaded stays until as many
// newer ones came. Of what is older only what still waits stays, in front of them; the rest counts as hidden.
export const MESSAGE_CAP = NEWEST_MESSAGES;

export interface ClientState {
  app: AppState | null; // null until the first snapshot
  transcripts: Record<Id, TranscriptEvent[]>; // per chat, sorted by seq, no duplicates; lines can be missing between them
  past: Record<Id, Past>; // what counts of the lines that are not held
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
  | { type: 'transcript_part'; chatId: Id; part: TranscriptPart; newest?: boolean; only?: boolean } // reply to get_transcript_part
  | { type: 'shorten'; open: readonly (Id | null)[] } // of all chats but these only the newest lines stay
  | { type: 'permission_answered'; chatId: Id; requestId: string } // the engine took the answer
  | { type: 'start_settled'; chatId: Id }; // a chat held as starting is shown as the engine has it

export const initialState: ClientState = { app: null, transcripts: {}, past: {}, inLine: 0, mostInLine: MESSAGE_CAP, liveMessageId: null, answered: {}, held: {} };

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

// The message before which "Show older" goes on.
export const oldestInLine = ({ app, inLine }: ClientState): Id | null => app?.messages.at(-inLine)?.id ?? null;

export function reduce(state: ClientState, action: ClientAction): ClientState {
  if (action.type === 'snapshot') {
    const ids = new Set(action.state.chats.map((c) => c.id));
    const kept = <T,>(of: Record<Id, T>) => Object.fromEntries(Object.entries(of).filter(([id]) => ids.has(id)));
    const inLine = Math.min(action.state.messages.length, MESSAGE_CAP);
    return { app: action.state, transcripts: kept(state.transcripts), past: kept(state.past), inLine, mostInLine: MESSAGE_CAP, liveMessageId: null, answered: state.answered, held: {} };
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
    case 'night_mode':
      return { ...state, app: { ...app, night: action.night } };
    case 'loop_brake':
      return { ...state, app: { ...app, loopBrake: action.on } };
    case 'watches':
      return { ...state, app: { ...app, watches: action.on } };
    case 'show_open_chats':
      return { ...state, app: { ...app, showOpenChats: action.on } };
    case 'open_chats_read':
      return { ...state, app: { ...app, readsOpenChats: false } };
    case 'open_with':
      return { ...state, app: { ...app, openWith: action.openWith } };
    case 'same_work':
      return { ...state, app: { ...app, sameWork: action.list } };
    case 'mix_off':
      return { ...state, app: { ...app, mixes: (app.mixes ?? []).filter((m) => m.projectId !== action.projectId) } };
    case 'mix':
      return { ...state, app: { ...app, mixes: upsert(app.mixes ?? [], action.mix, (a, b) => a.projectId === b.projectId) } };
    case 'setup':
      return { ...state, app: { ...app, setup: action.setup } };
    case 'use': {
      const into = <T>(list: readonly T[] | undefined, news: readonly T[], id: (x: T) => Id): T[] => news.reduce((all, x) => upsert(all, x, (a, b) => id(a) === id(b)), [...(list ?? [])]);
      const { chats, tasks, accounts } = action.use;
      const use = { chats: into(app.use?.chats, chats, (x) => x.chatId), tasks: into(app.use?.tasks, tasks, (x) => x.taskId), accounts: into(app.use?.accounts, accounts, (x) => x.accountId) };
      return { ...state, app: { ...app, use, progress: into(app.progress, action.progress, (x) => x.taskId) } };
    }
    case 'policy':
      return { ...state, app: { ...app, policy: action.policy } };
    case 'unheard':
      return { ...state, app: { ...app, unheard: action.unheard } };
    case 'branch_looks':
      return { ...state, app: { ...app, branchLooks: action.list } };
    case 'limits':
      return { ...state, app: { ...app, limits: upsert(app.limits, action.limits, (a, b) => a.accountId === b.accountId) } };
    case 'project':
      return { ...state, app: { ...app, projects: upsert(app.projects, action.project, (a, b) => a.id === b.id) } };
    case 'task':
      return { ...state, app: { ...app, tasks: upsert(app.tasks, action.task, (a, b) => a.id === b.id) } };
    case 'chat': {
      // A chat that starts goes starting, idle, working: the idle in between is not shown.
      const same = (c: Chat) => c.id === action.chat.id;
      const shown = app.chats.find(same);
      const was = shown?.state;
      const news: Chat = { ...action.chat, commands: action.chat.commands ?? (shown ?? app.removedChats.find(same))?.commands ?? [], ...(action.sameAgents && shown?.agents ? { agents: shown.agents } : {}) };
      const others = (list: Chat[]) => list.filter((c) => c.id !== action.chat.id);
      if (action.chat.removedAt || action.chat.leftAt) {
        const held = { ...state.held };
        delete held[action.chat.id];
        return { ...state, app: { ...app, chats: others(app.chats), removedChats: [...others(app.removedChats), news] }, held };
      }
      const hold = action.chat.state === 'idle' && was === 'starting';
      const chat = hold ? { ...news, state: 'starting' as const } : news;
      let held = state.held;
      if (hold !== !!held[chat.id]) {
        held = { ...held };
        if (hold) held[chat.id] = true;
        else delete held[chat.id];
      }
      return { ...state, app: { ...app, chats: upsert(app.chats, chat, (a, b) => a.id === b.id), removedChats: others(app.removedChats) }, held };
    }
    case 'commands':
      return { ...state, app: { ...app, chats: app.chats.map((c) => (c.id === action.chatId ? { ...c, commands: action.commands } : c)) } };
    case 'agents': {
      const more = (c: Chat): Chat => {
        const next = new Map(action.agents.map((a) => [a.id, a]));
        const had = (c.agents ?? []).map((a) => next.get(a.id) ?? a);
        for (const a of c.agents ?? []) next.delete(a.id);
        return { ...c, agents: [...had, ...next.values()] };
      };
      return { ...state, app: { ...app, chats: app.chats.map((c) => (c.id === action.chatId ? more(c) : c)) } };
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
      return { ...state, transcripts: { ...state.transcripts, [action.event.chatId]: merge(state.transcripts[action.event.chatId] ?? [], [action.event]) } };
    case 'transcript_part': {
      const { chatId: id } = action;
      const { events, past } = takePart({ events: state.transcripts[id] ?? [], past: state.past[id] }, action.part, action.newest, action.only);
      return { ...state, transcripts: { ...state.transcripts, [id]: events }, past: past ? { ...state.past, [id]: past } : state.past };
    }
    case 'shorten': {
      const [transcripts, past] = [{ ...state.transcripts }, { ...state.past }];
      let less = false;
      for (const [id, events] of Object.entries(state.transcripts)) {
        if (action.open.includes(id)) continue;
        const chat = app.chats.find((c) => c.id === id);
        const now = chat && shortened({ events, past: past[id] }, chat.openRequests?.map((r) => r.requestId));
        if (now?.events === events) continue;
        less = true;
        if (now) [transcripts[id], past[id]] = [now.events, now.past!];
        else for (const of of [transcripts, past]) delete of[id]; // it left the app
      }
      return less ? { ...state, transcripts, past } : state;
    }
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
