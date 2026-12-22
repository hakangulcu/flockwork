import { beforeEach, expect, it } from 'vitest';
import type { AppState, Chat, Message, Task } from '../../shared/protocol';
import { makeDemo } from '../demo/data';
import { withProjects } from '../demo/projects-day';
import { Model } from '../model';
import { columnsOf, dayOf, fitted, flat, type Column } from './columns';
import { after, openOf, type Kept } from './kept';

const NOW = Date.parse('2026-05-06T14:00:00Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
let state: AppState;
let makeTask: Task;
beforeEach(() => {
  const demo = makeDemo(NOW).events[0]!;
  if (demo.type === 'snapshot') makeTask = demo.state.tasks[0]!;
  const first = withProjects(makeDemo(NOW), 'five', NOW).events[0]!;
  if (first.type === 'snapshot') state = first.state;
});
const columns = (was?: Column[], offline = false) => columnsOf(new Model(state, {}, new Set(), NOW, undefined, offline), new Map(), was);
const change = (name: string, x: Partial<Chat>) => (state = { ...state, chats: state.chats.map((c) => (c.name === name && c.words ? { ...c, ...x } : c)) });
const col = (id: string, was?: Column[]) => columns(was).find((c) => c.id === id)!;
const names = (c: Column) => flat(c.pieces).map((x) => x.name);

it('hangs what goes on under the one that started it, and lays what rests on the ground', () => {
  const harbor = col('harbor');
  expect(harbor.pieces.map((x) => [x.name, x.kids.map((k) => k.name)])).toEqual([['Offline sync', ['Sign-in flow']], ['Crash on resume', []]]);
  expect([harbor.chats, harbor.agents, harbor.rests.length]).toEqual([3, 4, 96]);
  expect(harbor.rests[0]).toMatchObject({ name: 'Tidy the release script', text: 'All 14 have the new names, in the code and in the docs.', fresh: true });
  expect(harbor.rests.filter((r) => r.fresh)).toHaveLength(1);
});

it('orders what rests by when it did, not by when the app found it', () => {
  change('Tidy the release script', { found: 'terminal', createdAt: ago(1), lastTurnAt: ago(5000), words: undefined });
  const { rests } = col('harbor');
  expect(rests[0]!.name).toBe('Eski kayıtları temizle');
  expect(rests.find((r) => r.name === 'Tidy the release script')!.at).toBe(ago(5000));
});

it('begins with his last order, not with one that a chat gave', () => {
  change('Crash on resume', { words: { seq: 1, asked: { text: 'Bring it back as it was.', at: ago(30) } } });
  change('Sign-in flow', { words: { seq: 1, asked: { text: 'Look at the roles.', at: ago(5), byChat: true } } });
  expect(col('harbor').order).toMatchObject({ text: 'Bring it back as it was.', at: ago(30) });
});

it('says who asks: first the one that others wait for, then the oldest', () => {
  change('Nightly import', { state: 'asked_you', words: { seq: 1, asks: { id: 'q', text: 'Which day does it begin?', at: ago(50) } } });
  expect(col('atlas').asks.map((a) => a.text)).toEqual(['Keep the old token table for one more release?', 'Which day does it begin?']);
  expect(columns(undefined, true).flatMap((c) => c.asks)).toEqual([]); // not connected: nobody knows
});

it('leaves everybody in place while he is on the page', () => {
  const first = columns();
  change('Offline sync', { state: 'idle', step: null, agents: undefined });
  change('Sign-in flow', { state: 'idle', step: null, agents: undefined });
  expect(names(col('harbor', first))).toEqual(['Offline sync', 'Sign-in flow', 'Crash on resume']);
  expect(names(col('harbor'))).toEqual(['Crash on resume']); // when he comes in again
});

it('joins two that talk where they stand one below the other, and names the other one elsewhere', () => {
  const [sync, flow] = flat(col('harbor').pieces);
  expect(sync!.talk).toBeNull();
  expect(flow!.talk).toMatchObject({ text: 'Owner, admin and member', down: false, count: 2 });
  expect(flat(col('little-shop').pieces).find((x) => x.name === 'Cost report')!.beyond).toMatchObject({ who: 'to Nightly import, in atlas', text: 'Does the importer keep the payer?' });
  expect(flat(col('atlas').pieces)[0]!.beyond!.who).toBe('from Cost report, in little-shop');
  state = { ...state, messages: state.messages.map((m): Message => ({ ...m, at: ago(3000) })) };
  expect(flat(col('harbor').pieces).some((x) => x.talk || x.beyond)).toBe(false);
});

it('tells a chat without a sign from one that broke', () => {
  const shop = flat(col('little-shop').pieces);
  expect(shop.find((x) => x.name === 'Push alerts')).toMatchObject({ is: 'quiet', text: 'Alerts arrive once, not twice.' });
  expect(shop.find((x) => x.name === 'Price rounding')).toMatchObject({ is: 'failed', text: 'Stopped by an error: the CLI ended with code 1.' });
});

it('says of a chat at its limit until when, and never that it waits for him', () => {
  change('Nightly import', { state: 'account_limit', step: null, agents: undefined, limitResetsAt: ago(-95) });
  expect(flat(col('atlas').pieces)[0]).toMatchObject({ is: 'limit', until: ago(-95) });
  change('Nightly import', { limitResetsAt: null });
  state = { ...state, limits: [], rules: [] };
  expect(flat(col('atlas').pieces)[0]).toMatchObject({ is: 'limit', until: null });
  expect(col('atlas').asks.map((a) => a.name)).toEqual(['Search filters']);
});

it('says of which task a chat is, where it stands and where it asks', () => {
  state = { ...state, tasks: [{ ...makeTask, id: 't', projectId: 'atlas', name: 'Old token table' }] };
  change('Search filters', { taskId: 't', name: 'Coder' });
  expect(names(col('atlas'))).toContain('Old token table · Coder');
  expect(col('atlas').asks[0]!.name).toBe('Old token table · Coder');
  expect(flat(col('atlas').pieces).find((x) => x.name === 'Filter tests')!.waitsFor).toBe('Old token table · Coder');
});

it('gives as a result only what came at the end, after his last order', () => {
  const rest = () => col('harbor').rests.find((r) => r.name === 'Tidy the release script')!.text;
  const said = { text: 'I am now moving the payments over.', at: ago(60) };
  change('Tidy the release script', { words: { seq: 1, orderAt: ago(90), said } });
  expect(rest()).toBe(said.text);
  change('Tidy the release script', { words: { seq: 1, orderAt: ago(90), said: { ...said, midWork: true } } });
  expect(rest()).toBe('');
  change('Tidy the release script', { words: { seq: 1, orderAt: ago(30), said } });
  expect(rest()).toBe('');
});

it('keeps an old crash in sight until he has looked at it, and says nothing of work while it is not connected', () => {
  change('Price rounding', { lastTurnAt: ago(3000) });
  expect(col('little-shop').failed).toBe(1);
  expect(columns(undefined, true).map((c) => c.chats + c.agents)).toEqual([0, 0, 0, 0, 0]);
});

it('puts calm work into a number where there is no room, never what asks or failed', () => {
  const some = (c: Column, room: number) => {
    const { pieces, more } = fitted(c.pieces, room);
    return [flat(pieces).map((x) => x.name), more];
  };
  expect(some(col('atlas'), 1)).toEqual([['Search filters'], 2]);
  expect(some(col('little-shop'), 2)).toEqual([['Dark theme', 'Price rounding'], 2]);
  change('Sign-in flow', { state: 'asked_you' });
  expect(some(col('harbor'), 1)).toEqual([['Offline sync', 'Sign-in flow'], 1]); // with the one that leads it
});

it('keeps a project whole where he is needed or something goes on, and folds the quiet ones for lack of room', () => {
  const all = [
    { id: 'old', asks: false, works: false, at: '1' },
    { id: 'new', asks: false, works: false, at: '2' },
    { id: 'busy', asks: false, works: true, at: '1' },
    { id: 'asks', asks: true, works: false, at: '1' },
  ];
  const none: Kept = { folded: [], opened: [], hidden: [] };
  const open = (kept: Kept, cols: number) => [...openOf(all, kept, cols)].sort();
  expect(open(none, 4)).toEqual(['asks', 'busy', 'new', 'old']);
  expect(open(none, 3)).toEqual(['asks', 'busy']); // the third holds the folded ones
  expect(open(none, 1)).toEqual(['asks', 'busy']); // more than fit: he scrolls
  expect(open(after(none, 'open', 'old'), 3)).toEqual(['asks', 'busy', 'old']);
  expect(open(after(after(none, 'open', 'asks'), 'fold', 'asks'), 9)).toEqual(['busy', 'new', 'old']);
});

it('writes the day of what is over', () => {
  const at = (iso: string) => dayOf(iso, new Date(2026, 4, 6, 14).getTime(), () => '09:00');
  const day = (y: number, m: number, d: number) => at(new Date(y, m, d, 23, 50).toISOString());
  expect([at(new Date(2026, 4, 6, 9).toISOString()), day(2026, 4, 5), day(2026, 4, 1), day(2026, 3, 28), day(2025, 11, 5)]).toEqual(['09:00', 'Yesterday', 'Friday', '28 Apr', '5 Dec 2025']);
});
