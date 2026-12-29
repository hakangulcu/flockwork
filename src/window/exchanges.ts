// What chats say to each other, as the Messages panel and the map show it: an ask and its answer are one exchange, and so
// are a tell and the reply of the turn that read it.
// Pure: no React, no I/O.
import { ownWordsOf } from '../shared/about';
import { outsideSaid } from '../shared/describe';
import { behindNotes, NOTE_BEGINS } from '../shared/own-words';
import { TOGETHER } from '../shared/says';
import { USER_LINE, type Id, type Message, type Provider } from '../shared/protocol';
import { firstSentence, preview } from './markdown';

export type ExchangeState = 'waiting' | 'answered' | 'failed' | 'queued' | 'sent';

export interface Exchange {
  id: Id; // its first message's
  ask: Message | null; // the question, or the only message when it needs no answer; null: the question is not loaded
  answer: Message | null;
  at: string; // when something last happened in it
  state: ExchangeState;
}

const stateOf = (ask: Message, answer: Message | null): ExchangeState => {
  if (ask.status === 'failed') return 'failed';
  if (answer || ask.status === 'answered') return 'answered';
  if (ask.kind !== 'ask') return ask.status === 'queued' ? 'queued' : 'sent';
  return 'waiting';
};

// Newest first. An answer whose question is not among the messages (it is older than the loaded ones) is an exchange
// of its own, and joins its question once that is loaded.
export function exchanges(messages: Message[]): Exchange[] {
  const asks = new Set(messages.filter((m) => m.kind === 'ask' || m.kind === 'tell').map((m) => m.id));
  const answers = new Map<Id, Message>();
  const rest: Message[] = [];
  for (const m of messages) {
    if (m.status === 'dropped') continue;
    if (m.kind === 'answer' && m.replyTo && asks.has(m.replyTo) && !answers.has(m.replyTo)) answers.set(m.replyTo, m);
    else rest.push(m);
  }
  return rest
    .map((m, i): Exchange & { i: number } => {
      if (m.kind === 'answer') return { id: m.id, ask: null, answer: m, at: m.at, state: 'answered', i };
      const answer = answers.get(m.id) ?? null;
      return { id: m.id, ask: m, answer, at: answer && answer.at > m.at ? answer.at : m.at, state: stateOf(m, answer), i };
    })
    .sort((a, b) => b.at.localeCompare(a.at) || b.i - a.i)
    .map(({ i: _, ...e }) => e);
}

const NEAR_MS = 30 * 60_000;

// Many short questions stand as one: at least two that one chat asked chats that a command started, all of one provider, each no
// more than 30 minutes after the one before. runs: the provider of such a chat, null for any other. Both in the order of the list,
// a group at the place of its newest one; what belongs to no group is alone.
export function together(list: readonly Exchange[], runs: (id: Id) => Provider | null): Exchange[][] {
  const asked = new Map<string, Exchange[]>();
  for (const e of list) {
    const by = e.ask?.kind === 'ask' ? senderOf(e.ask) : 'user';
    const provider = by === 'user' || by === 'app' ? null : runs(e.ask!.to);
    if (!provider) continue;
    const key = `${provider} ${by}`;
    const all = asked.get(key);
    if (all) all.push(e);
    else asked.set(key, [e]);
  }
  const groupOf = new Map<Exchange, Set<Exchange>>();
  for (const all of asked.values()) {
    let group: Set<Exchange> | undefined;
    let last = -Infinity;
    for (const e of all.sort((a, b) => a.ask!.at.localeCompare(b.ask!.at))) {
      const at = Date.parse(e.ask!.at);
      if (!group || at - last > NEAR_MS) group = new Set();
      groupOf.set(e, group.add(e));
      last = at;
    }
  }
  const out = new Map<unknown, Exchange[]>();
  for (const e of list) {
    const group = groupOf.get(e);
    const key = group && group.size >= TOGETHER ? group : e;
    const row = out.get(key);
    if (row) row.push(e);
    else out.set(key, [e]);
  }
  return [...out.values()];
}

// One line for a message: what its sender wrote for the user, else the start of its text. all: the messages of the window, to
// leave away what the sender puts before each of them.
export const gist = (m: Message, all?: readonly Message[]): string => preview(m.summary ?? '') || (m.kind === 'answer' ? firstSentence(m.text) : preview(all ? ownWordsOf(m, all) : m.text));

// A message as the engine hands it to a chat: "[From chat …]", the line for the user, then the text. The notes the
// app puts before it stay apart. Today every message and note is an item of its own; older transcripts hold them joined.
export interface Incoming {
  how: 'message' | 'answer';
  notes: string; // also that its sender had read text from outside. '' when there are none
  summary: string | null;
  text: string;
}

const HEAD = /(?:^|\n\n)\[(?:From chat "[^\n]*|(?:Answer to your ask, ticket [^\]\n]*|Reply to your message)\] From chat "[^\n]*)\n/;

// The frame around a local model's answer (engine/ranks.ts) is for the chat that reads it, not for the user.
const MATERIAL = /^\[Output of the local model [^\n]* with (\w+)\.\]\n([^]*)\n\[End of output \1\]$/;

// What a header says of a sender that had text from outside in its work (engine/provenance.ts), in the words for the user.
function fromOutside(head: string): string {
  const what = /\. It has read text from outside \((.*?)\): /.exec(head)?.[1];
  return what ? outsideSaid({ what }) : '';
}

// Who wrote it: the app also writes some in the name of the user.
export const senderOf = (m: Message): Id | 'user' | 'app' => (m.byApp ? 'app' : m.from);
// Its words without its name, which stands beside them.
export const appWords = (text: string): string => text.replace(/^\[(?:From|Note from) the app\] /, '');

// sender: the name of the chat it is from. A first header with another name belongs to a message of another chat that an
// older version joined in front: then all of it shows as it was written.
export function readIncoming(text: string, sender?: string): Incoming {
  const { notes, text: own } = behindNotes(text);
  if (notes) {
    const m = readIncoming(own, sender);
    return { ...m, notes: [notes.replaceAll(NOTE_BEGINS, ''), m.notes].filter(Boolean).join('\n') };
  }
  const head = HEAD.exec(text);
  // Only at the start, or after the app's own notes: the words may also stand in a message.
  const others = !!head && sender !== undefined && !head[0].includes(`From chat "${sender}"`);
  if (!head || others || (head.index > 0 && !text.startsWith('[Note from the app]'))) return { how: 'message', notes: '', summary: null, text };
  let rest = text.slice(head.index + head[0].length);
  let summary: string | null = null;
  if (rest.startsWith(USER_LINE)) {
    const end = rest.indexOf('\n');
    summary = rest.slice(USER_LINE.length, end < 0 ? undefined : end).trim();
    rest = end < 0 ? '' : rest.slice(end + 1);
  }
  return {
    how: head[0].includes('[Answer to your ask') || head[0].includes('[Reply to your message') ? 'answer' : 'message',
    notes: [text.slice(0, head.index).replaceAll('[Note from the app] ', '').trim(), fromOutside(head[0])].filter(Boolean).join('\n'),
    summary,
    text: rest.trim().replace(MATERIAL, '$2'),
  };
}
// What its sender wrote, in one piece as it stands in the record: without the header and the notes of the app.
export function writtenIn(text: string, m: Incoming): string {
  const to = m.text ? text.lastIndexOf(m.text) : -1;
  const from = m.summary && to >= 0 ? text.lastIndexOf(m.summary, to) : -1;
  if (from >= 0 && !text.slice(from + m.summary!.length, to).trim()) return text.slice(from, to + m.text.length);
  return m.text || m.summary || '';
}
