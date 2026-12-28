import { expect, it } from 'vitest';
import { APP_QUIT } from '../shared/cuts';
import type { Chat } from '../shared/protocol';
import { DemoEngine } from './demo/engine';
import { listWords, taskWords } from './listWords';
import { Model, tellTimesAs } from './model';

const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
tellTimesAs('en-GB');
const NOW = new Date(2026, 11, 17, 12).getTime(); // the clock of each model here
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const [ended, resets] = [ago(20), ago(-60)];
let n = 0;
const chat = (over: Partial<Chat>): Chat => ({ ...app.chats[0]!, id: `c${n++}`, taskId: null, state: 'idle', step: null, screenWaits: undefined, needs: undefined, openRequests: undefined, quietSince: null, found: undefined, agents: [], limitResetsAt: null, lastTurnAt: ended, ...over }) as Chat;
const quit = { chatId: '', seq: 1, at: ended, item: { type: 'note' as const, text: APP_QUIT } };
// Each unread one here was cut off by the quit of the app.
const modelOf = (chats: Chat[], offline = false) => new Model({ ...app, limits: [], chats }, Object.fromEntries(chats.flatMap((c) => (c.state === 'finished_unread' ? [[c.id, [quit]]] : []))), new Set(), NOW, undefined, offline);

const asks = { state: 'asked_you' } as const;
const silent = { state: 'working', quietSince: ago(14) } as const;
const usedUp = { state: 'account_limit', limitResetsAt: resets } as const;
const failed = { state: 'crashed' } as const;
const cut = { state: 'finished_unread' } as const;

it.each<[string, Partial<Chat>, [sign: string, word: string, full: string, short: string, still: boolean]]>([
  ['at work', { state: 'working' }, ['working', '', 'At work', 'At work', false]],
  ['at work, while its CLI starts', { state: 'working', step: { text: 'Starting', since: ago(0) } }, ['starting', 'Starting', 'Starting', 'Starting', false]],
  ['finished', {}, ['done', '', 'Finished 11:40', 'Finished', false]],
  ['asks', asks, ['waiting', 'Asks you', 'Asks you', 'Asks you', false]],
  ['asks, and went silent', { ...silent, ...asks }, ['waiting', 'Asks you', 'Asks you', 'Asks you', false]],
  ['cut off by a quit', cut, ['waiting', 'Cut off', 'Cut off when the app quit', 'Cut off', false]],
  ['cut off, and he has opened it since', { words: { seq: 1, cutAt: ended } }, ['paused', 'Cut off', 'Cut off when the app quit', 'Cut off', false]],
  ['cancelled by him in its terminal', { words: { seq: 1, orderAt: ago(25), canceledAt: ago(10) } }, ['paused', 'Stopped', 'Stopped 11:50', 'Stopped', false]],
  ['cancelled there, and at the next order since', { words: { seq: 1, orderAt: ago(22), canceledAt: ago(30), answeredAt: ago(20) } }, ['done', '', 'Finished 11:40', 'Finished', false]],
  ['silent', silent, ['new', 'Silent', 'Silent for 14 min', 'Silent', true]],
  ['a limit with a known end', usedUp, ['new', 'Used up', 'Used up until 13:00', 'Used up', true]],
  ['a limit without one', { state: 'account_limit' }, ['new', 'Used up', 'Used up', 'Used up', true]],
  ['a limit whose end is a guess', { ...usedUp, limitGuess: true }, ['new', 'Used up', 'Used up', 'Used up', true]],
  ['failed', failed, ['crashed', 'Failed', 'Failed 11:40', 'Failed', false]],
])('says of a chat what the map says: %s', (_, over, says) => {
  const c = chat(over);
  const { sign, word, full, short, still } = listWords(modelOf([c]), c);
  expect([sign, word, full, short, still]).toEqual(says);
});

it('knows of no chat what it does while disconnected', () => {
  const c = chat(asks);
  expect(listWords(modelOf([c], true), c)).toMatchObject({ sign: 'offline', word: 'Not known', still: false });
});

it.each<[string, Partial<Chat>[], [sign: string, short: string, still: boolean, failed: boolean]]>([
  ['one asks', [failed, silent, asks], ['waiting', 'Asks you', false, true]],
  ['one asks, another was cut off', [cut, asks], ['waiting', 'Asks you', false, false]],
  ['one was cut off', [failed, cut], ['waiting', 'Cut off', false, true]],
  ['one failed', [{ state: 'working' }, silent, failed], ['crashed', 'Failed', false, true]],
  ['one is used up', [{}, usedUp], ['new', 'Used up', true, false]],
  ['one is silent, another works', [silent, { state: 'working' }], ['working', 'At work', false, false]],
  ['one works', [{}, { state: 'working' }], ['working', 'At work', false, false]],
  ['all finished', [{}, {}], ['done', 'Finished', false, false]],
])('a folded task has the sign of the one that matters most: %s', (_, overs, says) => {
  const chats = overs.map(chat);
  const t = taskWords(modelOf(chats), chats);
  expect([t.sign, t.short, t.still, t.failed]).toEqual(says);
});
