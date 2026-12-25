import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { AppState, HeardChat, HeardOf, HeardTold, WhoHeard, WindowCommandBody } from '../shared/protocol';
import { Markdown } from './components/Markdown';
import { ALLOW_HOLD_MS, mayAllow, standing } from './allowGuard';
import { FIRST, buttonWords, isTicked, leftOut, mapWord, onMapOf, planOf, settled, ticked, tickedAll, toldWords, woken, type Told } from './heard';
import { askedIn, sentenceAt, shownAt, wholeWord, withoutStop } from './said';
import { LOST } from './state/client';
import { HeardNow } from './state/heard';

const at = (min: number) => new Date(new Date().setHours(9, min, 0, 0)).toISOString();
const chat = (chatId: string, x: Partial<HeardChat> = {}): HeardChat => ({ chatId, heard: 'has', at: at(10), tell: { how: 'now' }, ...x });
const rests = { how: 'next', rests: true } as const;
const names = (l: readonly HeardChat[]) => l.map((h) => h.chatId);

// What the window asks with when he marks `words` in what it shows of a line; n: which one, when they stand there more than once.
const marked = (record: string, shown: string, words: string, n = 0) => {
  let from = shown.indexOf(words);
  while (n-- > 0) from = shown.indexOf(words, from + 1);
  return askedIn(record, shown, from, from + words.length);
};

test('it is asked with the words that he marked, else with the sentence that he points at, as they stand in the record', () => {
  const record = 'Look at **orders.expiry** first. Cancel unpaid orders after 14 days, e.g. in `close.ts`. Then rest.';
  const shown = 'Look at orders.expiry first. Cancel unpaid orders after 14 days, e.g. in close.ts. Then rest.';
  const under = (word: string) => askedIn(record, shown, ...sentenceAt(shown, shown.indexOf(word)));
  expect(under('expiry')).toBe('Look at **orders.expiry** first');
  expect(under('Then')).toBe('Then rest');
  expect(marked(record, shown, 'days, e.g. in close.ts')).toBe('days, e.g. in `close.ts');
  expect(marked(record, shown, ' 14 days')).toBe('14 days');
  expect(withoutStop('Bitti mi? Evet.')).toBe('Bitti mi? Evet');
});

test('the place that he marked counts, not the first that looks like it, and with all of its signs', () => {
  const asked = (text: string, words: string) => marked(text, text, words);
  expect(asked('It took 1.4 days. Cancel unpaid orders after 14 days', '14 days')).toBe('14 days');
  expect(asked('Wait 1.5 seconds, then 15 seconds.', '15 seconds')).toBe('15 seconds');
  expect(asked('Set x = -1 first and x = 1 then', 'x = 1')).toBe('x = 1');
  expect(asked('Fill it in form by form and inform me', 'inform')).toBe('inform');
  expect([asked('Is it so? 👍🏽 now', '👍🏽 now'), asked('Only those > 14 days', '> 14 days')]).toEqual(['👍🏽 now', '> 14 days']);
  expect(marked('First **14 days**, later 14 days', 'First 14 days, later 14 days', '14 days', 1)).toBe('14 days');
});

test('what the window draws in another way is found in the record with its signs: links, code, lists, tables, quotes', () => {
  const link = 'Before it. See [the docs](https://shop.test/the/docs) for it, and then rest.';
  const drawn = 'Before it. See the docs for it, and then rest.';
  expect(marked(link, drawn, 'See the docs for it')).toBe('See [the docs](https://shop.test/the/docs) for it');
  expect([marked(link, drawn, 'the docs'), marked(link, drawn, 'docs for it')]).toEqual(['the docs', '[the docs](https://shop.test/the/docs) for it']);
  // A file reads as its name: then the link is taken as it was written.
  expect(marked('Look into [src/close.ts](src/close.ts:12) now', 'Look into close.ts:12 now', 'close.ts')).toBe('[src/close.ts](src/close.ts:12)');
  // Behind a name that says more, the window writes which file it is.
  const [only, name] = ['Before\n\n- [the parser](src/parse.ts:12)', 'Before\nthe parser parse.ts:12'];
  expect(['the parser parse.ts:12', 'parse.ts', 'parser'].map((w) => marked(only, name, w))).toEqual(['[the parser](src/parse.ts:12)', '[the parser](src/parse.ts:12)', 'parser']);
  const all = '## Plan\n\n1. Cancel **unpaid** orders\n2. [x] Mail \\*them\\*\n   - after `14 days`\n\n```ts title="a.ts"\nif (a > 1) {\n  go();\n}\n```\n\n| Day | What |\n|:--|--:|\n| 14 | a \\| b |\n\n> Quoted\n> words\n\n---\nThe end';
  const page = 'Plan\nCancel unpaid orders\nMail *them*\nafter 14 days\nif (a > 1) {\n  go();\n}\nDay\nWhat\n14\na | b\nQuoted\nwords\nThe end';
  expect(['Plan', 'unpaid orders', '*them*', '14 days', 'go();', 'a | b', 'Quoted\nwords', 'The end'].map((w) => marked(all, page, w))).toEqual(['Plan', 'unpaid** orders', '*them\\*', '14 days', 'go();', 'a \\| b', 'Quoted\n> words', 'The end']);
});

test('a line that shows only the beginning of what was said is found there, and words that do not stand in the record are never asked', () => {
  const letter = 'The **reminder** goes out\nIt has to go out before the order is cancelled. Then rest.';
  expect(marked(letter, 'The reminder goes out', 'reminder')).toBe('reminder');
  expect(marked(letter, 'It has to go out before the order is cancelled.', 'to go out')).toBe('to go out');
  // Folded, the first point of a list shows with its number.
  const list = 'For you\n1. **Cancel** the orders. Then rest.\n2. Mail them';
  expect([marked(list, '1. Cancel the orders.', '1. Cancel the orders.'), marked(list, '1. Cancel the orders.', 'Cancel'), marked(list, '3. Cancel the orders.', 'Cancel')]).toEqual(['1. **Cancel** the orders', 'Cancel', null]);
  expect(marked('Took 1.4 days', '4 days', '4 days')).toBeNull();
  expect(marked(letter, 'LeadThe reminder goes out', 'Lead')).toBeNull();
  expect(marked('| a | b |\n|--|--|', 'a · b', 'a · b')).toBeNull();
});

test('a mark that begins or ends in the middle of a word takes all of that word, and no more', () => {
  const text = 'cancelled after 14 days, not 30';
  const whole = (at: number) => text.slice(...wholeWord(text, at));
  expect([whole(text.indexOf('ays')), whole(text.indexOf('days')), whole(text.indexOf(',')), whole(text.length)]).toEqual(['days', '', '', '']);
});

test('words that he came for are marked where they stand, as whole words', () => {
  const shown = 'It took 114 days and 1.4 days.\nCancel Unpaid orders\nafter 14 days';
  const at = (words: string) => ((r) => r && shown.slice(...r))(shownAt(shown, words));
  expect([at('14 days'), at('cancel **unpaid** orders after 14 days'), at('4 days'), at('30 days')]).toEqual(['14 days', 'Cancel Unpaid orders\nafter 14 days', null, null]);
  expect(shownAt(shown, '14 days')![0]).toBe(shown.lastIndexOf('14 days'));
});

test('while the answer is open no row changes its place', () => {
  const was = [chat('a'), chat('b'), chat('c', { heard: 'may' }), chat('d', { heard: 'may' })];
  const now = [chat('n'), chat('b'), chat('a'), chat('c'), chat('m', { heard: 'may' }), chat('d', { heard: 'may' })];
  expect(names(settled(was, now))).toEqual(['a', 'b', 'n', 'c', 'd', 'm']);
});

test('ticked at first are those that have it and can be told; who is woken is ticked, and who is not ticked is not woken', () => {
  const [a, b, gone, may] = [chat('a'), chat('b', { tell: rests }), chat('gone', { tell: { how: 'not', code: 'removed' } }), chat('may', { heard: 'may', tell: rests })];
  const all = [a, b, gone, may];
  const of = (t: typeof FIRST) => planOf(t, all).to.map((x) => (x.start ? `${x.chatId}!` : x.chatId));
  expect(of(FIRST)).toEqual(['a', 'b']);
  expect(leftOut(FIRST, all)).toBe('1 that may have it is not ticked.');
  const t = woken(FIRST, may, true);
  expect(of(t)).toEqual(['a', 'b', 'may!']);
  expect(of(ticked(t, may, false))).toEqual(['a', 'b']);
  // A chat that comes later is as its group.
  const none = tickedAll(FIRST, [a, b, gone], false);
  expect([isTicked(none, chat('new')), of(none)]).toEqual([false, []]);
  // It works now: there is nothing to wake, and it gets it at once.
  expect(planOf(t, [{ ...may, tell: { how: 'now' } }])).toMatchObject({ to: [{ chatId: 'may' }], now: 1, wake: 0 });
});

test('the button says how many get it now, are woken, or read it with their next turn', () => {
  const words = (now: number, wake: number, next: number) => {
    const all = [...Array(now + wake + next)].map((_, i) => chat(`${i}`, i < now ? {} : { tell: rests }));
    return buttonWords(planOf(all.slice(now, now + wake).reduce((t, h) => woken(t, h, true), FIRST), all), 'Order expiry · Lead');
  };
  expect([words(4, 0, 3), words(4, 1, 1), words(2, 0, 0), words(0, 0, 3), words(0, 1, 2), words(0, 2, 0)]).toEqual(['Tell 4 now, 3 with their next turn', 'Tell 4 now, wake 1, 1 with its next turn', 'Tell 2 now', 'Tell 3 with their next turn', 'Wake 1, tell 2 with their next turn', 'Wake 2 and tell them']);
  expect([words(1, 0, 0), words(0, 1, 0), words(0, 0, 0)]).toEqual(['Tell Order expiry · Lead now', 'Wake Order expiry · Lead and tell it', 'Tell nobody']);
  expect(buttonWords(planOf(FIRST, [chat('a', { tell: rests })]), 'A name that is much longer than the button')).toBe('Tell 1 with its next turn');
});

test('a press does not count when what it would do has just changed under the pointer', () => {
  const [works, ended] = [planOf(FIRST, [chat('a')]).key, planOf(FIRST, [chat('a', { tell: rests })]).key];
  const place = [0, 0, 100, 32] as const;
  const then = standing(null, works, place, 0);
  const now = standing(then, ended, place, 5_000)!;
  const press = (t: number, key: string) => mayAllow({ shownAt: now.since, lastAllowAt: 0 }, { detail: 1, key: ended, began: { key, at: t } }, t);
  expect([press(5_100, ended), press(5_100, works), press(5_000 + ALLOW_HOLD_MS, ended)]).toEqual([false, false, true]);
});

test('a card says what is known: that it has it or may have it, by an agent, with its next turn, or that it was told', () => {
  const agent = (heard: 'has' | 'may') => ({ callId: 'x', name: 'x', heard, at: at(20), seq: 1 });
  const word = (x: Partial<HeardChat>, told: Told | null = null) => mapWord(chat('a', { at: at(14), ...x }), told).text.replace(/\s/g, ' ');
  expect([
    word({}),
    word({ heard: 'may' }),
    word({ onlyAgents: true, agents: [agent('has'), agent('has'), agent('may')] }),
    word({ onlyAgents: true, heard: 'may', agents: [agent('may')] }),
    word({ waits: true }),
    word({ waits: true, heard: 'may' }),
    word({ told: { at: at(32), read: true } }),
    word({ told: { at: at(32), read: false } }),
  ]).toEqual(['has it, 9:14 AM', 'may have it, 9:14 AM', '2 agents have it, 9:14 AM', 'an agent may have it, 9:14 AM', 'gets it next turn', 'may get it next turn', 'told, 9:32 AM', 'gets it next turn']);
});

test('the map has the way to the chat where it was said also when the engine names none, but from nobody that it does not know', () => {
  const of = { chatId: 'a', seq: 4, text: 'Cancel orders after 14 days' };
  const way = (from: string, first: Partial<HeardChat> = {}) => onMapOf({ said: { from, at: at(10) }, chats: [chat('a', first), chat('b')] }, null, of).chats.get('a')!.way;
  expect(way('user')).toMatchObject({ from: 'user', at: at(10), text: of.text, holds: true });
  expect(way('b')).toMatchObject({ from: 'b', holds: true });
  expect([way('a'), way('app'), way('gone')]).toEqual([undefined, undefined, undefined]);
  const named = { from: 'user', kind: 'user', at: at(9), text: 'x', holds: true, messageId: 'm' } as const;
  expect(way('user', { way: named })).toBe(named);
});

test('after the press it says what came of it, and later who got it with its next turn', () => {
  const told: Told = { text: 'x', sent: at(41), at: at(41), chats: (['now', 'started', 'next', 'next', 'before', 'not'] as const).map((did, i) => ({ chatId: `${i}`, did })) };
  const words = (...chats: HeardChat[]) => toldWords(told, chats).replace(/\s/g, ' ');
  expect(words()).toBe('2 told at 9:41 AM. 2 get it with their next turn. 1 had been told before. 1 not told.');
  expect(words(chat('2', { told: { at: at(41), read: true } }))).toBe('2 told at 9:41 AM. 1 gets it with its next turn. 1 got it with its next turn. 1 had been told before. 1 not told.');
});

/* ---------- the question that stands ---------- */

const OF: HeardOf = { chatId: 'a', seq: 4, text: 'Cancel orders after 14 days' };
const answer = (x: Partial<WhoHeard> = {}): WhoHeard => ({ text: OF.text, said: { from: 'user', at: at(10) }, chats: [chat('a'), chat('b', { heard: 'may' })], parts: [], work: [], looked: { chats: 2, lines: 9, left: 0 }, whole: true, ...x });
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

// Answers each command when the test says so.
function asking() {
  const sent: { body: WindowCommandBody; ok(data: unknown): Promise<void>; no(text: string): Promise<void> }[] = [];
  const conn = { send: (body: WindowCommandBody) => new Promise<unknown>((ok, no) => void sent.push({ body, ok: async (d) => (ok(d), void (await vi.advanceTimersByTimeAsync(0))), no: async (t) => (no(new Error(t)), void (await vi.advanceTimersByTimeAsync(0))) })) };
  return { now: new HeardNow(conn), sent, asked: () => sent.map((s) => s.body).filter((b) => b.type === 'who_heard') };
}

test('it goes on asking until all chats are read, and an answer to an earlier question is dropped', async () => {
  const { now, sent, asked } = asking();
  now.show(OF);
  await vi.advanceTimersByTimeAsync(500);
  expect(now.now!.is).toBe('late');
  await sent[0]!.ok(answer({ whole: false, looked: { chats: 1, lines: 2, left: 7 } }));
  expect([now.now!.is, now.now!.answer!.whole, asked()[1]]).toEqual(['there', false, { type: 'who_heard', of: OF, whole: true }]);
  now.with('14 days');
  await sent[2]!.ok(answer({ text: '14 days', chats: [chat('a'), chat('b')] }));
  await sent[1]!.ok(answer({ chats: [] }));
  expect([now.now!.answer!.text, names(now.now!.answer!.chats), asked()[2]]).toEqual(['14 days', ['a', 'b'], { type: 'who_heard', of: { ...OF, part: '14 days' } }]);
});

test('a search that failed says so and can be tried again, and one that fails later leaves the answer there', async () => {
  const { now, sent } = asking();
  now.show(OF);
  await sent[0]!.no('Unknown command: who_heard');
  expect(now.now).toMatchObject({ is: 'failed', why: 'Unknown command: who_heard', answer: null });
  now.retry();
  await sent[1]!.ok(answer());
  now.refresh();
  await vi.advanceTimersByTimeAsync(1_000);
  await sent[2]!.no(LOST);
  expect([now.now!.is, names(now.now!.answer!.chats)]).toEqual(['there', ['a', 'b']]);
});

test('what he wrote stays with the question until it is sent, and nothing goes out without his press', async () => {
  const { now, sent } = asking();
  now.show(OF);
  await sent[0]!.ok(answer());
  now.write('It is 30 days');
  now.show(null);
  now.show(OF);
  expect(now.now).toMatchObject({ text: 'It is 30 days', chooses: true });
  await sent[1]!.ok(answer());
  const press = () => (void now.tell(), sent.findLast((s) => s.body.type === 'tell_heard')!);
  await press().no('no');
  expect(now.now).toMatchObject({ unsent: 'not', text: 'It is 30 days', chooses: true });
  await press().no(LOST);
  expect(now.now!.unsent).toBe('unknown');
  const third = press();
  expect(third.body).toEqual({ type: 'tell_heard', of: OF, text: 'It is 30 days', to: [{ chatId: 'a' }] });
  await third.ok({ chats: [{ chatId: 'a', did: 'now' }] } satisfies HeardTold);
  expect(now.now).toMatchObject({ text: '', chooses: false, told: { chats: [{ chatId: 'a', did: 'now' }] } });
  now.show(null);
  now.show(OF);
  expect(now.now!.text).toBe('');
  expect(sent.filter((s) => s.body.type === 'tell_heard')).toHaveLength(3);
});

test('a turn that begins or ends after the answer came is noticed at once, so the button does not go on saying "now"', async () => {
  const { now, sent, asked } = asking();
  const app = (state: string) => ({ chats: [{ id: 'a', state }, { id: 'z', state }], tasks: [] }) as unknown as AppState;
  now.show(OF);
  now.look(app('working'));
  await sent[0]!.ok(answer());
  await vi.advanceTimersByTimeAsync(5_000);
  expect(asked()).toHaveLength(1);
  now.look(app('idle'));
  await vi.advanceTimersByTimeAsync(0);
  expect(asked()).toHaveLength(2);
});

test('while he asks with a part and no answer is there, the map says of nobody that it has it', async () => {
  const { now, sent } = asking();
  now.show(OF);
  await sent[0]!.ok(answer());
  expect(now.onMap!.chats.size).toBe(2);
  now.with('14 days');
  await sent[1]!.no('Unknown command: who_heard');
  expect([now.onMap!.chats.size, now.onMap!.words.size, now.onMap!.keeps.has('a')]).toEqual([0, 0, true]);
  now.with(null);
  await sent[2]!.ok(answer());
  expect(now.onMap!.chats.size).toBe(2);
});

test('what he wrote and did not send stands there again when he asks the same after the window was loaded anew, and is gone once it went out', async () => {
  const write = (text: string) => {
    const { now, sent } = asking();
    now.show(OF);
    now.write(text);
    return { now, sent };
  };
  write('Not 14 days');
  const { now, sent } = asking();
  now.show({ ...OF, text: 'something else' });
  expect(now.now!.text).toBe('');
  now.show(OF);
  expect([now.now!.text, now.now!.chooses]).toEqual(['Not 14 days', true]);
  await sent[1]!.ok(answer());
  void now.tell();
  await sent[2]!.ok({ chats: [] });
  const after = asking();
  after.now.show(OF);
  expect(after.now.now!.text).toBe('');
});

test('each letter that the window draws of a long text is found in its record, however it is drawn', () => {
  for (const file of ['README.md', 'docs/interface.md']) {
    const record = readFileSync(file, 'utf8');
    const html = renderToStaticMarkup(createElement(Markdown, { text: record })).replace(/<div class="cbh">.*?<\/div>/gs, '');
    const shown = html.replace(/<[^>]*>/g, ' ').replace(/&(lt|gt|quot|amp|#x27);/g, (_, c: string) => ({ lt: '<', gt: '>', quot: '"', amp: '&' })[c] ?? "'");
    const from = shown.lastIndexOf('Who heard this?');
    expect([file, askedIn(record, shown, from, from + 15)]).toEqual([file, 'Who heard this?']);
  }
});
