import { beforeEach, expect, it } from 'vitest';
import { APP_QUIT } from '../../shared/cuts';
import type { AppState, Chat, ChatAgent, Message, Task } from '../../shared/protocol';
import { withBothDay } from '../demo/both-day';
import { makeDemo } from '../demo/data';
import { withProjects } from '../demo/projects-day';
import { Model, troubleOf } from '../model';
import { columnsOf, dayOf, firstOf, fitted, flat, headOf, notesOf, type Column, openTalks, type Looks } from './columns';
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

it('does not show as a result of a task that it is ready', () => {
  const said = { text: 'It is ready for you.', at: ago(1) };
  const before = col('harbor');
  change('Tidy the release script', { taskId: makeTask.id, words: { seq: 9, said, answeredAt: said.at } });
  const rest = col('harbor').rests.find((r) => r.id === before.rests[0]!.id)!;
  expect(rest.text).toBe('');
  expect(col('harbor').last?.text).not.toBe(said.text);
});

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
  expect(flow!.talk).toMatchObject({ text: 'Owner, admin and member can sign in.', down: false, count: 2, by: { name: 'Sign-in flow' }, open: true, before: { name: 'Offline sync', text: 'Which roles are there?' } });
  expect(flat(col('little-shop').pieces).find((x) => x.name === 'Cost report')!.beyond).toMatchObject({ who: 'to Nightly import, in atlas', text: 'Does the importer keep the payer?' });
  // Nothing stands between the two: the letter from the other project comes below them, with both names.
  const [upper, lower] = flat(col('atlas').pieces);
  expect([upper!.beyond, lower!.under!.who]).toEqual([null, 'Cost report, in little-shop, to Nightly import']);
  expect(lower!.talk).toMatchObject({ down: true, by: { name: 'Nightly import' }, open: true, before: { name: 'Search filters' } });
  const now = state.messages;
  state = { ...state, messages: now.map((m): Message => ({ ...m, at: ago(11) })) };
  expect(flat(col('atlas').pieces)[1]!.talk).toMatchObject({ open: false, before: { name: 'Search filters' } }); // old after ten minutes; what it said stays
  state = { ...state, messages: now.filter((m) => m.text !== 'Which roles are there?') };
  expect(flat(col('harbor').pieces)[1]!.talk).toMatchObject({ open: false }); // one letter alone
  state = { ...state, messages: state.messages.map((m): Message => ({ ...m, at: ago(3000) })) };
  expect(flat(col('harbor').pieces).some((x) => x.talk || x.beyond)).toBe(false);
});

it('gives each of the largest teams its own dots, and says how many are at work beside them', () => {
  const team = (name: string, n: number) => Array.from({ length: n }, (_, i): ChatAgent => ({ id: `${name}${i}`, parentId: null, callId: `${name}${i}`, name: `${name} ${i + 1}`, kind: 'x', state: i ? 'working' : 'done', step: null, startedAt: ago(9), endedAt: i ? null : ago(1), lastAt: ago(1) }));
  change('Offline sync', { agents: ['Build', 'Check', 'Read', 'Sort', 'Test', 'Trace', 'Weigh', 'Write'].flatMap((name) => team(name, 4)), found: 'terminal' });
  const sync = flat(col('harbor').pieces)[0]!;
  expect(sync.teams.map((t) => [t.says, t.dots.map((d) => d.is).join()])).toEqual(Array(6).fill(['3 at work, 1 finished', 'done,working,working,working']));
  expect([sync.agents.working, sync.others]).toEqual([24, '6 more in 2 teams']);
  expect(sync.place).toBe('in your terminal');
});

it('says of a chat that rests that it ended with a question', () => {
  const rest = col('harbor').rests[0]!;
  const ends = { id: 'e', text: 'Shall I also rename the old ones?', at: ago(4) };
  state = { ...state, chats: state.chats.map((c) => (c.id === rest.id ? { ...c, state: 'idle', closedAt: null, words: { ...c.words!, ends, answeredAt: ends.at, orderAt: ago(20) } } : c)) };
  expect(col('harbor').rests.find((r) => r.id === rest.id)!.text).toBe('Ended with a question: Shall I also rename the old ones?');
  expect(col('harbor').asks).toEqual([]); // nothing stands still for it
});

it('says what he answered until the chat speaks again', () => {
  change('Search filters', { state: 'working' });
  const c = state.chats.find((c) => c.name === 'Search filters')!;
  const textAfter = (text: string, words: Partial<NonNullable<Chat['words']>> = {}) => {
    state = { ...state, chats: state.chats.map((x) => (x.id === c.id ? { ...x, words: { ...x.words, ...words } as Chat['words'] } : x)) };
    const model = new Model(state, { [c.id]: [{ chatId: c.id, seq: 1, at: ago(3), item: { type: 'question_answered', requestId: 'q', text } }] }, new Set(), NOW);
    return flat(columnsOf(model, new Map()).find((x) => x.id === 'atlas')!.pieces).find((x) => x.id === c.id)!.text;
  };
  const before = flat(col('atlas').pieces).find((x) => x.id === c.id)!.text;
  expect(textAfter('Yes, for one release')).toBe('You said: Yes, for one release');
  expect(textAfter('Closed: the chat waits for no answer any more.')).toBe(before); // nobody answered
  expect(textAfter('Yes, for one release', { said: { text: 'The old table stays.', at: ago(2) } })).toBe('The old table stays.');
});

it('says of a chat on a new order what it does now, and its answer to the order before only as the last one', () => {
  const words = { seq: 9, said: { text: 'The command finished after 40 seconds.', at: ago(12) }, answeredAt: ago(12), orderAt: ago(2) };
  const now = (x: Partial<Chat>) => {
    change('Sign-in flow', { state: 'working', agents: [], step: { text: 'Running npm test', since: ago(1) }, words, ...x });
    const { text, at } = flat(col('harbor').pieces).find((p) => p.name === 'Sign-in flow')!;
    return [text, at];
  };
  expect(now({})).toEqual(['Running npm test', null]); // no "12 min ago" beside it
  const plan = { steps: [{ text: 'Read the form', state: 'done' as const }, { text: 'Mend the login', state: 'now' as const, since: ago(1) }], at: ago(1), callId: 'p' };
  expect(now({ plan })).toEqual(['Step 2 of 2: Mend the login', null]);
  expect(now({ plan: undefined, words: { ...words, orderAt: ago(14) } })).toEqual(['The command finished after 40 seconds.', ago(12)]);
  for (const x of [{ step: null }, { quietSince: ago(1) }]) expect(now(x)).toEqual([expect.stringMatching(/^Its last answer, \d.*: The command finished after 40 seconds\.$/), null]);
});

it('says of a command what it wants, and its first line', () => {
  change('Search filters', { state: 'needs_permission' });
  const id = state.chats.find((c) => c.name === 'Search filters')!.id;
  const item = { type: 'permission_request' as const, requestId: 'r', tool: 'Bash', input: { command: 'npm run build\nnpm test' } };
  const model = new Model(state, { [id]: [{ chatId: id, seq: 1, at: ago(1), item }] }, new Set(), NOW);
  const atlas = columnsOf(model, new Map()).find((c) => c.id === 'atlas')!;
  expect(flat(atlas.pieces).find((x) => x.id === id)).toMatchObject({ is: 'asks', text: 'Wants to run a command', command: 'npm run build' });
});

it('closes a talk that grew old only where he sees nothing move, and opens one never under his pointer', () => {
  const talks = [{ id: 'old', open: false }, { id: 'new', open: true }, { id: 'same', open: true }];
  const by = (looks: Looks) => openTalks(['old', 'same'], talks, () => looks);
  expect(by('sees')).toEqual(['old', 'new', 'same']);
  expect(by('points')).toEqual(['old', 'same']);
  expect(by('away')).toEqual(['new', 'same']);
  expect(openTalks(null, talks, () => 'points')).toEqual(['new', 'same']); // as he comes in
});

it('tells a chat without a sign from one that broke', () => {
  const shop = flat(col('little-shop').pieces);
  expect(shop.find((x) => x.name === 'Push alerts')).toMatchObject({ is: 'quiet', text: 'Alerts arrive once, not twice.', does: 'Running npm test' });
  expect(shop.find((x) => x.name === 'Price rounding')).toMatchObject({ is: 'failed', text: 'Failed: the CLI ended with code 1.' });
});

it('says that a chat was cut off, or stopped, and when: at rest with the time of the stop', () => {
  const id = state.chats.find((c) => c.name === 'Search filters')!.id;
  change('Search filters', { state: 'finished_unread' });
  const quit = [{ chatId: id, seq: 1, at: ago(16), item: { type: 'note' as const, text: APP_QUIT } }];
  const cut = flat(columnsOf(new Model(state, { [id]: quit }, new Set(), NOW), new Map()).find((c) => c.id === 'atlas')!.pieces);
  expect([cut.find((x) => x.id === id), cut.find((x) => x.id !== id)]).toMatchObject([{ is: 'asks', word: 'Cut off', at: ago(16) }, { word: '' }]);
  const rest = (x: Partial<Chat>) => {
    change('Tidy the release script', { lastTurnAt: ago(90), ...x });
    const { word, at } = col('harbor').rests.find((r) => r.name === 'Tidy the release script')!;
    return [word, at];
  };
  const words = { seq: 1, orderAt: ago(90), said: { text: 'I look at it.', at: ago(89) } };
  expect(rest({ words })).toEqual(['', ago(89)]);
  expect(rest({ words, found: 'terminal', closedAt: ago(10) })).toEqual(['', ago(89)]); // he closed its terminal later: that is not when it answered
  change('Tidy the release script', { found: undefined, closedAt: undefined });
  expect(rest({ words: { ...words, cutAt: ago(40) } })).toEqual(['Cut off', ago(40)]); // he has opened it since
  expect(rest({ words: { ...words, canceledAt: ago(50) } })).toEqual(['Stopped', ago(50)]); // in its terminal
  expect(rest({ words, state: 'stopped', stoppedAt: ago(60) })).toEqual(['Stopped', ago(60)]);
});

it('says of a chat that rests that a command of it, or the chat itself, failed; not once it was stopped, merged or nobody knows', () => {
  const { id } = state.chats.find((c) => c.name === 'Tidy the release script')!;
  const rest = (x: Partial<Chat>, offline = false) => {
    change('Tidy the release script', { lastTurnAt: ago(90), ...x });
    const { text, sign, word, failed } = columnsOf(new Model(state, {}, new Set(), NOW, undefined, offline, [troubleOf(state.chats.find((c) => c.id === id)!)!]), new Map()).find((c) => c.id === 'harbor')!.rests.find((r) => r.name === 'Tidy the release script')!;
    return [text, sign, word, failed];
  };
  const words = { seq: 1, orderAt: ago(95), said: { text: 'I ran it.', at: ago(91) } };
  const lint = 'The command “npm run lint” failed.';
  expect(rest({ words, failedCommand: 'npm run lint' })).toEqual([lint, 'problem', '', true]);
  expect(rest({}, true)).toEqual(['', 'offline', '', false]);
  expect(rest({ words: { ...words, canceledAt: ago(90) } })).toEqual(['', 'paused', 'Stopped', false]);
  state = { ...state, tasks: [{ ...makeTask, id: 't', projectId: 'harbor', merged: { at: ago(2) } as Task['merged'] }] };
  change('Tidy the release script', { taskId: 't' });
  expect(col('harbor').rests.some((r) => r.failed)).toBe(false);
  expect(rest({ taskId: null, words, state: 'crashed', failedCommand: undefined, lastTurnAt: ago(3000) })).toEqual(['Failed.', 'crashed', 'Failed', true]);
});

it('says of a chat at its limit until when, and never that it waits for him', () => {
  change('Nightly import', { state: 'account_limit', step: null, agents: undefined, limitResetsAt: ago(-95) });
  expect(flat(col('atlas').pieces)[0]).toMatchObject({ is: 'limit', text: expect.stringMatching(/ is used up until .+\.$/) });
  change('Nightly import', { limitResetsAt: null });
  state = { ...state, limits: [], rules: [] };
  expect(flat(col('atlas').pieces)[0]).toMatchObject({ is: 'limit', text: expect.stringMatching(/ is used up\.$/) });
  expect(col('atlas').asks.map((a) => a.name)).toEqual(['Search filters']);
  change('Nightly import', { needs: [{ id: 'n', what: 'Turn on the VPN', at: ago(3), mergeOf: null }] });
  expect(flat(col('atlas').pieces).find((x) => x.name === 'Nightly import')!.is).toBe('asks'); // its question goes before the limit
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

it('says of a folded project who asks, else who failed, before the last sentence of any other', () => {
  expect(firstOf(col('little-shop'))).toMatchObject({ is: 'failed', name: 'Price rounding', text: 'Failed: the CLI ended with code 1.' });
  change('Push alerts', { state: 'asked_you', quietSince: null });
  expect(firstOf(col('little-shop'))).toMatchObject({ is: 'asks', name: 'Push alerts' });
  expect(firstOf(col('harbor'))).toBeNull();
});

it('puts calm work into a number where there is no room, never what asks or failed', () => {
  const some = (c: Column, room: number) => {
    const { pieces, more } = fitted(c.pieces, room);
    return [flat(pieces).map((x) => x.name), more];
  };
  expect(some(col('atlas'), 1)).toEqual([['Search filters'], 2]);
  expect(some(col('little-shop'), 2)).toEqual([['Price rounding', 'Dark theme'], 2]);
  change('Sign-in flow', { state: 'asked_you' });
  expect(some(col('harbor'), 1)).toEqual([['Offline sync', 'Sign-in flow'], 1]); // with the one that leads it
});

it('keeps all whole where they fit, else those where he is needed most, and leaves the others in the stack', () => {
  const of = (id: string, at: string, x = {}) => ({ id, asks: false, failed: false, works: false, at, ...x });
  const all = [of('old', '1'), of('new', '2'), of('busy', '1', { works: true }), of('busier', '3', { works: true }), of('broke', '1', { failed: true, works: true }), of('asks', '1', { asks: true })];
  const none: Kept = { folded: [], opened: [], hidden: [] };
  const open = (kept: Kept, cols: number, beside: number) => [...openOf(all, kept, { cols, beside })];
  expect(open(none, 6, 5)).toHaveLength(6);
  expect(open(none, 5, 5)).toEqual(['asks', 'broke', 'busier', 'busy', 'new']);
  expect(open(none, 1, 1)).toEqual(['asks']);
  expect(open(after(after(none, 'open', 'old'), 'open', 'new'), 1, 1)).toEqual(['new', 'old']); // by hand: more than fit, he scrolls
  expect(open(after(after(none, 'open', 'asks'), 'fold', 'asks'), 9, 9)).toEqual(['broke', 'busier', 'busy', 'new', 'old']);
});

it('puts who asks first, then what failed, when he comes in, and leaves two that talk together', () => {
  expect(names(col('little-shop'))).toEqual(['Price rounding', 'Dark theme', 'Cost report', 'Push alerts']);
  expect(names(col('atlas'))).toEqual(['Nightly import', 'Search filters', 'Filter tests']);
  state = { ...state, messages: [] };
  expect(names(col('atlas'))).toEqual(['Search filters', 'Filter tests', 'Nightly import']);
  const first = columns();
  change('Push alerts', { state: 'asked_you', quietSince: null });
  expect(names(col('little-shop', first))).toEqual(['Price rounding', 'Dark theme', 'Cost report', 'Push alerts']); // while he is here
});

it('writes the day of what is over', () => {
  const at = (iso: string) => dayOf(iso, new Date(2026, 4, 6, 14).getTime(), () => '09:00');
  const day = (y: number, m: number, d: number) => at(new Date(y, m, d, 23, 50).toISOString());
  expect([at(new Date(2026, 4, 6, 9).toISOString()), day(2026, 4, 5), day(2026, 4, 1), day(2026, 3, 28), day(2025, 11, 5)]).toEqual(['09:00', 'Yesterday', 'Friday', '28 Apr', '5 Dec 2025']);
});

it('names in the head of a column who asks, failed or is silent; how many wait for him is said only from three who ask on', () => {
  const head = (id: string) => headOf(notesOf(col(id), NOW)).said.map((x) => x.says);
  expect(head('little-shop')).toEqual(['Price rounding failed', 'Push alerts silent for 14 min']); // two need him, and nobody asks
  const [a, b, c] = flat(col('harbor').pieces).map((x) => x.name);
  for (const name of [a!, b!]) change(name, { state: 'asked_you' });
  expect(head('harbor').sort()).toEqual([`${a} waits for you`, `${b} waits for you`].sort());
  change(c!, { state: 'asked_you' });
  expect(head('harbor')).toEqual(['3 chats wait for you']);
});

it('says of each of two that build both answers which one it builds', () => {
  const first = withBothDay(makeDemo(NOW), 'half', NOW).events[0]!;
  if (first.type === 'snapshot') state = first.state;
  const { pieces, rests } = col('p-shop');
  expect([...flat(pieces), ...rests].filter((x) => x.about).map((x) => [x.name, x.about]).sort()).toEqual([['Cart from the header · Implementer', 'Builds “Dialog”'], ['Cart from the header: Side panel · Implementer 2', 'Builds “Side panel”']]);
});
