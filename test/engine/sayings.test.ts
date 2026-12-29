// The record of who said what to whom: what the agents of a task reported, and what the user was told.
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { reportsChanged, reportsOf, sayings } from '../../src/engine/sayings.js';
import { Store } from '../../src/engine/store.js';
import type { Chat, Message, Task, TranscriptItem } from '../../src/shared/protocol.js';

let dir: string;
let store: Store;
let now: number;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'orch-sayings-'));
  store = new Store(dir);
  now = Date.parse('2026-12-21T09:00:00.000Z');
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const chats = new Map([{ id: 'Lead', taskId: 'T' }, { id: 'Gem' }, { id: 'Other' }].map((c) => [c.id, { createdAt: '2026-12-01T00:00:00.000Z', ...c } as Chat]));
const known = { chat: (id: string) => chats.get(id), task: () => ({ id: 'T', createdAt: '2026-12-01T00:00:00.000Z' }) as Task, chats: () => chats.values() };
const tick = () => new Date((now += 60_000)).toISOString();
const lines = (chatId: string, ...items: TranscriptItem[]) => items.map((item) => store.appendTranscript(chatId, tick(), item).seq).at(-1)!;
const says = (text: string): TranscriptItem => ({ type: 'assistant_text', text });
const call = (callId: string, name: string, input: unknown, subagentOf: string | null = null): TranscriptItem => ({ type: 'tool_call', callId, name, input, subagentOf });
const back = (callId: string, text: string): TranscriptItem => ({ type: 'tool_result', callId, ok: true, text });
const agent = (callId: string, status: 'started' | 'done', text?: string, agentId = `id-${callId}`): TranscriptItem => ({ type: 'subagent', callId, status, description: '', ...(status === 'started' ? { agentId } : {}), ...(text ? { text } : {}) });
const sends = (id: string, from: string, to: string, kind: Message['kind'], text: string) => {
  store.putMessage({ id, from, to, kind, text, replyTo: null, status: 'delivered', reason: null, at: tick() });
  return lines(to, { type: 'user_text', text: `[From chat "${from}", project P, account A]\n${text}`, from, messageId: id });
};

it('has every report of every agent, whole and with its place, and what the user was told since the first was opened', async () => {
  const long = `It can be paid twice.\n\n${'More of it. '.repeat(300)}`;
  lines('Lead', { type: 'user_text', text: 'Build it', from: 'user' }, says('I plan it.'));
  lines('Lead', call('a', 'Agent', { description: 'Review', prompt: 'Look' }), agent('a', 'started'), call('b', 'Agent', { description: 'Test', prompt: 'Try' }, 'a'), agent('b', 'started'));
  const test = lines('Lead', agent('b', 'done', 'One fails'));
  const review = lines('Lead', agent('a', 'done', 'First look'));
  lines('Lead', says('The review runs.'));
  sends('q', 'Lead', 'Gem', 'ask', 'And you?');
  const gem = sends('r', 'Gem', 'Lead', 'answer', 'Fine by me');
  sends('x', 'Other', 'Gem', 'tell', 'Not of this task');
  // Woken: it hands over all of it, and its end says it once more in short.
  lines('Lead', call('s', 'SendMessage', { to: 'id-a', message: 'Look again' }), agent('s', 'started', undefined, 'id-a'));
  const again = lines('Lead', call('h', 'SubagentHandback', { message: long }, 's'));
  lines('Lead', agent('s', 'done', 'Handed over.'), says('Reviewed, all is well.'));
  // Only the result of its call has what this one says.
  lines('Lead', call('c', 'Agent', { description: 'Count', prompt: 'How many?' }), agent('c', 'started'), back('c', 'There are 12 of them.'));
  const count = lines('Lead', agent('c', 'done'));
  const until = new Date(now).toISOString();
  lines('Lead', agent('b', 'done', 'All pass now'), says('Merged.'));

  const { since, reports, told, mark } = await reportsOf(store, known, 'T', until);
  expect(since).toBe('2026-12-21T09:03:00.000Z');
  expect(reports.map((r) => [r.by.agent?.name ?? r.by.chatId, r.by.agent?.under ?? null, r.text, r.to, r.place.seq])).toEqual([
    ['Test', 'a', 'One fails', { chatId: 'Lead', agent: 'a' }, test],
    ['Review', null, 'First look', { chatId: 'Lead' }, review],
    ['Gem', null, 'Fine by me', { chatId: 'Lead' }, gem],
    ['Review', null, long, { chatId: 'Lead' }, again],
    ['Count', null, 'There are 12 of them.', { chatId: 'Lead' }, count],
  ]);
  expect(told.map((t) => t.text)).toEqual(['The review runs.', 'Reviewed, all is well.']);

  // Work alone is no news; a report, a word to the user and an answer are.
  expect(await reportsChanged(store, known, 'T', mark)).toEqual({ changed: false, mark });
  lines('Lead', call('e', 'Edit', { file_path: '/r/a.ts', old_string: 'a', new_string: 'b' }), back('e', 'Done'));
  const quiet = await reportsChanged(store, known, 'T', mark);
  expect(quiet.changed).toBe(false);
  lines('Lead', agent('b', 'done', 'And again'));
  const news = await reportsChanged(store, known, 'T', quiet.mark);
  expect(news.changed).toBe(true);
  store.putMessage({ id: 'r2', from: 'Gem', to: 'Lead', kind: 'answer', text: 'Still fine', replyTo: null, status: 'delivered', reason: null, at: tick() });
  expect((await reportsChanged(store, known, 'T', news.mark)).changed).toBe(true);
});

it('counts from the first work that a chat of the task gave with a tell, too', async () => {
  lines('Lead', says('I plan it.'));
  sends('n', 'Other', 'Lead', 'tell', 'News of another task');
  sends('t', 'Lead', 'Gem', 'tell', 'Review it, please');
  sends('r', 'Gem', 'Lead', 'answer', 'Two faults: A and B');
  lines('Lead', says('Gem found two faults.'));
  const { since, reports, told } = await reportsOf(store, known, 'T');
  expect([since, reports.map((r) => r.text), told.map((t) => t.text)]).toEqual([store.getMessage('t')!.at, ['Two faults: A and B'], ['Gem found two faults.']]);
});

it('loses no word to the user that was written in the same millisecond as the tell that began the work', async () => {
  const at = tick();
  store.putMessage({ id: 't', from: 'Lead', to: 'Gem', kind: 'tell', text: 'Build it', replyTo: null, status: 'delivered', reason: null, at });
  store.appendTranscript('Lead', at, says('A refund may run twice, know that.'));
  expect((await reportsOf(store, known, 'T')).told.map((t) => t.text)).toEqual(['A refund may run twice, know that.']);
});

it('gives what a chat said and got, from a moment on', async () => {
  lines('Gem', says('Before'));
  const from = tick();
  sends('q', 'Lead', 'Gem', 'ask', 'And you?');
  lines('Gem', says('I look'));
  sends('r', 'Gem', 'Lead', 'answer', 'Fine by me');
  expect((await sayings(store, known, { of: { chatId: 'Gem' }, from })).map((s) => [s.kind, s.text, s.messageId])).toEqual([['ask', 'And you?', 'q'], ['words', 'I look', undefined], ['answer', 'Fine by me', 'r']]);
});
