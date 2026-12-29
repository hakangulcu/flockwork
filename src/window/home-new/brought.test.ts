import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { APP_QUIT } from '../../shared/cuts';
import { WAITS_FOR_USER } from '../../shared/describe';
import { checksNow } from '../../shared/verdict';
import type { AppState, BranchLook, Chat, ChatAgent, ChatWords, NightMode, PermissionMode, MergeState, Task, Trail, TranscriptItem } from '../../shared/protocol';
import { withBothDay } from '../demo/both-day';
import { makeDemo } from '../demo/data';
import { withHomeDay, type HomeDay } from '../demo/home-days';
import { demoTrail } from '../demo/trail';
import type { SideProps } from '../side/parts';
import { TaskSide } from '../calm/task/TaskSide';
import { Model, clock, troubleOf } from '../model';
import { initialState, reduce, type ClientState } from '../state/reducer';
import { passedOn } from '../trust';
import { answered, answersHere, around, besides, fitting, holds, homeNow, inOneLine, inTurn, letByNight, piecesOf, started, takesMiddle, type Piece, type Waiting } from './brought';
import { HomeNew, rowsOf } from './HomeNew';
import { openedAs } from './noticed';
import { toldRows } from './ToldList';
import { toldOn, type OnCard } from '../map/next/hands';
import { newLooks } from '../told';
import { mergeAsks } from '../home';
import { countOf } from '../counts';
import { notInAuto, notStarted, stillWaits, waitsForReset } from '../night';

const git = vi.hoisted(() => ({ says: new Map(), page: null as unknown })); // where the branches of tasks stand
vi.mock('../state/merges', () => ({ useMerges: () => git.says }));
vi.mock('../calm/task/useMerge', async (real) => ({ ...(await real<typeof import('../calm/task/useMerge')>()), useMerge: () => ({ m: git.page, error: '', doing: null }) }));

const NOW = new Date(2026, 11, 17, 15, 0).getTime();
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const day = (d: HomeDay) => {
  const data = withHomeDay(makeDemo(NOW), d, NOW);
  return { s: data.events.reduce(reduce, initialState), since: data.lookedAt! };
};
const modelOf = (s: ClientState, offline = false) => new Model(s.app!, s.transcripts, new Set(), NOW, s.answered, offline);
const change = (s: ClientState, id: string, x: Partial<Chat>, words: Partial<ChatWords> = {}) => {
  const c = s.app!.chats.find((y) => y.id === id)!;
  return reduce(s, { type: 'chat', chat: { ...c, ...x, words: { ...c.words!, ...words } } });
};
const pieces = (s: ClientState, opened: string[] = []) => piecesOf(modelOf(s), new Map(), new Set(opened));
const piece = (list: Piece[], key: string) => list.find((p) => p.key === key)!;
const texts = (list: { text: string }[]) => list.map((x) => x.text);

describe('his chats', () => {
  it('has a place for each piece of work that he gave, and what others started belongs to it', () => {
    const { s } = day('asks');
    const list = pieces(s);
    expect(list.filter((p) => p.is !== 'rests').map((p) => `${p.name}: ${p.is}`).sort()).toEqual(['Arama sayfası neden yavaş: waits', 'Coordinator: works', 'Find the 214 missing returns: waits', 'Invoices as PDF: waits', 'Metric and imperial: waits', 'Move the photo upload to the new API: works', 'Read the invoice rules and say what is missing: works']);
    // One that he writes to himself is his, as is one that waits for him.
    expect(piece(list, 'h-design')).toBeUndefined();
    expect(piece(pieces(change(s, 'h-design', {}, { userAt: ago(1) })), 'h-design').is).toBe('works');
    expect(piece(pieces(change(s, 'h-design', { screenWaits: 'Do you trust this folder?' })), 'h-design').is).toBe('waits');
  });

  it('puts his trust in a project before all other questions, and says of the chats behind it that they wait', () => {
    const { s } = day('trust');
    const asked = change(s, 'h-rules', { state: 'asked_you', lastTurnAt: ago(50) });
    expect(inTurn(pieces(asked)).filter((p) => p.is === 'waits').map((p) => p.key)).toEqual(['t-greeting', 't-orders', 't:t-five', 'h-rules']);
    const behind = piece(pieces(s), 't-tests');
    const right = besides(pieces(s), [], null, NOW);
    expect([right.out.filter((x) => x.waits), right.older]).toEqual([[], 0]); // no result: the card says how many wait
    expect([behind.is, behind.out]).toEqual(['rests', expect.objectContaining({ text: 'Starts once you trust the project.', waits: true, isNew: false })]);
    // He removed the one that asks: until Undo is over it is hidden, and the next one asks.
    const hidden = new Set(['t-greeting']);
    const left = piecesOf(new Model(passedOn(s.app!, hidden), s.transcripts, hidden, NOW));
    expect(inTurn(left).flatMap((p) => p.waits.map((w) => `${p.key}: ${w.question}`))).toEqual(['t-tests: Trust the project help-bot?', 't-orders: Trust the project web-shop?', 't:t-five: Trust the project recipe-box?']);
  });

  it('says the whole question, what one can choose in his terminal, and what broke', () => {
    const list = pieces(day('asks').s);
    const [returns, pdf, units, slow] = ['h-returns', 't:t-pdf', 'h-units', 'h-slow'].map((key) => piece(list, key).waits[0]!);
    expect([returns!.since, returns!.question]).toEqual(['I found them. All 214 came in through the old return form, which did not ask for a country.', 'What shall I do with the 214 returns that have no country?']);
    expect([pdf!.who, pdf!.question, pdf!.about!.place]).toEqual(['Invoice implementer', 'npx playwright test tests/invoice-pdf.spec.ts --project=chromium --headed', 'In /Users/demo/.orchestrator/worktrees/invoices-as-pdf']);
    expect([units!.question, units!.where, units!.choices[0]!.options.map((o) => o.label)]).toEqual(['Which one is the default for a new user?', 'your terminal', ['Metric', 'What the phone is set to']]);
    expect([slow!.is, slow!.question, slow!.card!.can]).toEqual(['failed', 'The program was ended from outside, code 137.', 'restart']);
  });
});

describe('what came out', () => {
  it('is new until he opened it, looked at its chat or wrote to it', () => {
    const { s } = day('back');
    const news = (x: ClientState, opened: string[] = []) => pieces(x, opened).flatMap((p) => (p.out?.isNew ? [p.key] : [])).sort();
    expect(news(s)).toEqual(['h-hello', 'h-ids', 'h-invoice', 'h-lint']);
    expect(news(s, [piece(pieces(s), 'h-ids').out!.key])).toEqual(['h-hello', 'h-invoice', 'h-lint']);
    expect(news(change(s, 'h-ids', { lookedAt: ago(1) }))).toEqual(['h-hello', 'h-invoice', 'h-lint']);
    expect(news(change(s, 'h-ids', {}, { userAt: ago(1) }))).toEqual(['h-hello', 'h-invoice', 'h-lint']);
    expect(piece(pieces(s), 'h-lint').out).toMatchObject({ is: 'failed', text: 'The command “npm run lint” failed.' });
  });

  const agents = (...all: [ChatAgent['state'], endedMin?: number, result?: string][]): ChatAgent[] =>
    all.map(([state, min = 5, result], i) => ({ id: `x${i}`, parentId: null, callId: `x${i}`, name: `Part ${i + 1}`, kind: 'Explore', state, step: null, startedAt: ago(50), endedAt: state === 'working' ? null : ago(min), result }));
  const times = (n: number, state: ChatAgent['state']) => Array.from({ length: n }, (): [ChatAgent['state']] => [state]);

  it('says of a piece that goes on how many of its agents finished, and what these brought is no result', () => {
    const { s } = day('work');
    expect(piece(pieces(s), 'h-lead')).toMatchObject({ is: 'works', inside: [], agents: '17 of 31 agents finished, 3 stopped', leads: 'Leads Designer, Frontend lead and 11 agents' });
    const words = (...all: Parameters<typeof agents>) => {
      const p = piece(pieces(change(s, 'h-rules', { agents: agents(...all) })), 'h-rules');
      expect(p.leads).toBe(p.agents); // on its card, as it leads nobody else
      return p.agents;
    };
    const [works, done, failed, stopped] = (['working', 'done', 'failed', 'stopped'] as const).map((state) => (n: number) => times(n, state));
    for (const [all, says] of [
      [[], ''],
      [works!(14), '14 agents at work'],
      [works!(1), '1 agent at work'],
      [[...done!(6), ...works!(8)], '6 of 14 agents finished'],
      [[...done!(6), ...works!(4), ...failed!(1), ...stopped!(3)], '6 of 14 agents finished, 1 failed, 3 stopped'],
      [done!(14), 'All 14 agents finished'],
      [done!(1), '1 agent finished'],
      [[...works!(13), ...failed!(1)], '13 of 14 agents at work, 1 failed'],
      [failed!(1), '1 agent failed'],
      [stopped!(1), '1 agent stopped'],
      [failed!(3), 'All 3 agents failed'],
      [[...failed!(2), ...stopped!(1)], '2 of 3 agents failed, 1 stopped'],
    ] as const) expect(words(...all)).toBe(says);
    // Of all chats of a task, and without those of an earlier order.
    const { s: asks } = day('asks');
    const two = change(change(asks, 'h-pdf-lead', { agents: agents(['done'], ['working']) }), 'h-pdf-code', { agents: agents(['done'], ['done', 40], ['working']), agentsFrom: ago(30) });
    expect(piece(pieces(two), 't:t-pdf').agents).toBe('2 of 4 agents finished');
    expect(piece(piecesOf(modelOf(s, true)), 'h-lead').agents).toBe('');
  });

  it('tells which agents of a chat failed in one line that opens them, also when the chat rests, until he looked at it', () => {
    const { s } = day('work');
    const inside = (all: ChatAgent[], more: Partial<Chat> = {}, opened: string[] = []) => piece(pieces(change(s, 'h-design', { agents: all, ...more }), opened), 'h-lead').inside;
    const one = agents(['done'], ['failed', 9], ['working']);
    expect(inside(one)).toMatchObject([{ is: 'failed', isNew: true, failed: 1, text: 'It did not finish.', name: 'Part 2', by: 'Designer, Coordinator', project: 'web-shop', thing: { kind: 'agent', chatId: 'h-design', agentId: 'x1' } }]);
    expect(inside(agents(['failed', 9, 'No such table.']))).toMatchObject([{ text: 'No such table.' }]);
    const three = agents(['failed', 9], ['done'], ['failed', 3], ['failed', 6]);
    const [line, ...others] = inside(three);
    expect([line, others]).toMatchObject([{ is: 'failed', isNew: true, failed: 3, text: '3 agents failed', name: 'Part 3, Part 4 and 1 more', by: 'Designer, Coordinator', at: ago(3), thing: { kind: 'team', chatId: 'h-design', name: 'Failed', agentIds: ['x2', 'x3', 'x0'] } }, []]);
    expect(inside(three, { state: 'idle', step: null })).toEqual([line]);
    expect(inside(three, { lookedAt: ago(1) })).toEqual([]);
    // One that he opened is new again with a further one.
    expect(inside(three, {}, [line!.key])[0]!.isNew).toBe(false);
    expect(inside([...three, { ...three[0]!, id: 'x9', endedAt: ago(1) }], {}, [line!.key])[0]).toMatchObject({ isNew: true, text: '4 agents failed' });
  });
});

it('after the merge the chat that led the task does not say what it said before it', () => {
  const { s } = day('suggested');
  const merge = (t: Partial<Task>, x = s) => pieces(reduce(x, { type: 'task', task: { ...s.app!.tasks[0]!, status: 'open', merged: { head: 'a1', at: ago(1) }, ...t } }));
  const says = (list: Piece[]) => piece(list, 'h-parcel').out!;
  const line = { text: '“Fix the parcel price at the weight limits” was merged into main.', at: ago(1), isNew: false };
  expect(says(merge({ merged: null })).text).toMatch(/^I found the cause/);
  expect(says(merge({}))).toMatchObject(line); // it suggested the task
  const led = change(s, 'h-know', { parentId: 'h-parcel' });
  expect(says(merge({ suggestedBy: null, coderChatId: 'h-know' }, led))).toMatchObject(line); // it leads the coder
  expect(says(merge({}, change(s, 'h-parcel', { state: 'idle' }, { cutAt: ago(3) })))).toMatchObject({ ...line, is: 'came' }); // the quit cut it off before the merge
  const later = change(s, 'h-parcel', {}, { said: { text: 'The next one is the zone table.', at: ago(0) }, answeredAt: ago(0) });
  expect(says(merge({}, later)).text).toBe('The next one is the zone table.');
});

it('an old question to him hides no newer result: the question stands in its own list, the result among the news', () => {
  const ends = { id: 'ends:1', text: 'May I clean the old logs?', at: ago(20), over: true as const };
  const s = change(day('back').s, 'h-hello', {}, { ends, answeredAt: ago(5), said: { text: 'Three tests fail on main.', at: ago(5) } });
  const model = modelOf(s);
  const list = piecesOf(model);
  expect(homeNow(model, list, ago(60)).ended.map((x) => x.text)).toContain('May I clean the old logs?');
  expect(besides(list, [], null, NOW).out).toContainEqual(expect.objectContaining({ text: 'Three tests fail on main.', isNew: true }));
});

describe('several chats in one', () => {
  const rests = (s: ClientState, id: string, min: number, text: string) => change(s, id, { state: 'idle', step: null, waitingFor: null, parentId: null, lookedAt: undefined }, { said: { text, at: ago(min) }, answeredAt: ago(min), userAt: ago(60), orderBy: undefined, asks: undefined });

  it('in a task each chat that answered him has its line, and one press reads only that one', () => {
    const two = rests(rests({ ...day('asks').s, transcripts: {} as ClientState['transcripts'] }, 'h-pdf-lead', 20, 'I found three bugs.'), 'h-pdf-code', 10, 'All is built.');
    const p = piece(pieces(two), 't:t-pdf');
    expect([p.out!, ...p.inside].map((x) => [x.text, x.isNew, x.marks])).toEqual([
      ['All is built.', true, ['h-pdf-code']],
      ['I found three bugs.', true, ['h-pdf-lead']],
    ]);
  });

  it('a task whose lead only says that it is ready has the words of its coder, and a press reads that of the lead', () => {
    const two = rests(rests({ ...day('asks').s, transcripts: {} as ClientState['transcripts'] }, 'h-pdf-lead', 2, 'It is ready for you.'), 'h-pdf-code', 4, 'An invoice can be loaded as PDF.');
    const s = change(two, 'h-pdf-code', { unread: false }, { orderBy: 'chat' });
    const p = piece(pieces(s), 't:t-pdf');
    expect(p.out).toMatchObject({ text: 'An invoice can be loaded as PDF.', by: 'Invoice implementer', at: ago(2), isNew: true, marks: ['h-pdf-lead'], thing: { kind: 'chat', id: 'h-pdf-code' } });
    expect(p.inside).toEqual([]);
  });

  it('who leads others says his own words under his name', () => {
    const { s } = day('work');
    const p = piece(pieces(change(s, 'h-design', {}, { said: { text: 'The page holds.', at: ago(0) }, answeredAt: ago(0) })), 'h-lead');
    expect([p.chatId, p.says]).toEqual(['h-lead', expect.stringMatching(/^Six of the twelve parts stand/)]);
  });

  it('what he answered stands until the chat speaks again, and not while something waits', () => {
    const list = pieces(day('asks').s);
    const p = piece(list, 'h-rules');
    const at = Date.parse(p.saysAt!);
    expect(answered(p, { text: 'Allow', at: at + 1 })).toMatchObject({ text: 'Allow' });
    expect(answered(p, { text: 'Allow', at: at - 1 })).toBeNull();
    expect(answered(piece(list, 't:t-pdf'), { text: 'Allow', at: NOW })).toBeNull();
    // It ended without new words: nothing goes on, whatever he answered.
    expect(answered({ ...p, is: 'rests' }, { text: 'Deny', at: at + 1 })).toBeNull();
    expect(answered({ ...p, is: 'rests' }, { text: '', at: at + 1, restart: true })).toMatchObject({ restart: true });
  });
});

describe('where each stands', () => {
  const right = (list: Piece[], cards: string[] = []) => besides(list, cards, null, NOW);

  it('has a card first for who waits, as the app counts them, then for who spoke last; the one he chose comes before all', () => {
    const list = pieces(day('asks').s);
    const keys = inTurn(list).map((p) => p.key);
    expect(keys.slice(0, 4)).toEqual(['t:t-pdf', 'h-units', 'h-returns', 'h-slow']);
    expect(keys.slice(4).sort()).toEqual(['h-lead', 'h-photos', 'h-rules']);
    expect(inTurn(list, piece(list, 'h-returns').waits[0]!.key)[0]!.key).toBe('h-returns');
  });

  it('gives cards to as many as the window holds, and who has none stands at the right with the whole question', () => {
    const list = pieces(day('asks').s);
    const turn = inTurn(list);
    const cards = fitting(turn, turn.map(() => 100), 20, 460).map((p) => p.key); // 100 + 3 x 120 = 460
    expect(cards).toEqual(['t:t-pdf', 'h-units', 'h-returns', 'h-slow']);
    expect(right(list, cards).work.map((p) => p.key).sort()).toEqual(['h-lead', 'h-photos', 'h-rules']);
    expect(right(list, fitting(turn, turn.map(() => 100), 20, 250).map((p) => p.key)).also.map((x) => x.w.question)).toEqual(['What shall I do with the 214 returns that have no country?', 'The program was ended from outside, code 137.']);
    expect(fitting(turn, turn.map(() => 900), 20, 250)).toHaveLength(1);
  });

  it('puts the first one in the middle and the next ones below and above it in turn', () => {
    expect(around(['a', 'b', 'c', 'd', 'e'])).toEqual(['e', 'c', 'a', 'b', 'd']);
  });

  it('a card that asks stands still while those above it get higher and lower: the free room goes first, then the page, and that comes back first', () => {
    const [least, before] = [104, 137];
    let at = { top: 109, up: 0 };
    let above = before;
    const stands = () => at.top + above - at.up; // in the window
    const says = (height: number, scrolled = at.up) => {
      at = holds(at, at.top - (height - above), least, scrolled);
      above = height;
      return at;
    };
    const place = stands();
    expect([says(116), stands()]).toEqual([{ top: 130, up: 0 }, place]);
    expect([says(200), stands()]).toEqual([{ top: 104, up: 58 }, place]);
    expect([says(before), stands()]).toEqual([{ top: 109, up: 0 }, place]);
    // He has scrolled up himself: the page has nothing to give back.
    says(200);
    expect(says(before, 0)).toEqual({ top: 167, up: 58 });
  });

  it('who waits takes the middle once the one there is done, never from one that works or is open', () => {
    const { s } = day('asks');
    const ended = pieces(change(s, 'h-rules', { state: 'finished_unread', step: null }, { said: { text: 'All 14 rules are covered.', at: ago(0) }, answeredAt: ago(0) }));
    const [pdf, units] = ['t:t-pdf', 'h-units'].map((key) => piece(ended, key).waits[0]!.key);
    const next = (list: Piece[], keys: string[], main: string, open: string | null) => {
      const x = takesMiddle(list, { keys, main }, open);
      return x && [x.p.key, x.w.key, ...x.keys];
    };
    expect(next(ended, ['h-photos', 'h-rules', 'h-lead'], 'h-rules', null)).toEqual(['t:t-pdf', pdf, 'h-photos', 't:t-pdf', 'h-lead']);
    expect(next(ended, ['t:t-pdf', 'h-rules', 'h-lead'], 'h-rules', null)).toEqual(['t:t-pdf', pdf, 't:t-pdf', 'h-lead']); // it had a card
    expect(next(pieces(s), ['h-photos', 'h-rules'], 'h-rules', null)).toBeNull();
    expect(next(ended, ['h-rules', 'h-units'], 'h-units', units!)).toBeNull();
    expect(next(ended, ['h-rules', 'h-units'], 'h-units', null)).toEqual(['h-units', units, 'h-rules', 'h-units']); // it began to wait itself
    expect(next(pieces(day('calm').s), ['h-old'], 'h-old', null)).toBeNull();
  });

  // The quit cut off h-rules, which has a card or a line, and h-photos behind it.
  const cutOff = (s: ClientState, id: string, seen = false) => change(s, id, { state: seen ? 'idle' : 'finished_unread', unread: !seen, step: null, agents: undefined, needs: undefined }, { cutAt: ago(3) });
  const noted = (s: ClientState, id: string) => reduce(s, { type: 'transcript', event: { chatId: id, seq: 99, at: ago(3), item: { type: 'note', text: APP_QUIT } } });

  it('opens in place only what a press on Home can answer: who was cut off, or ended with a question, opens at the right, and no card gives its place for it', () => {
    let { s } = day('asks');
    s = cutOff(noted(s, 'h-rules'), 'h-rules');
    s = change(s, 'h-photos', { state: 'idle', step: null, needs: [{ id: 'n', what: 'Which berth does the grey boat get?', at: ago(2), mergeOf: null }] });
    const here = Object.fromEntries(pieces(s).filter((p) => p.is === 'waits').map((p) => [p.key, answersHere(p.waits[0]!)]));
    expect(here).toEqual({ 't:t-pdf': true, 'h-returns': true, 'h-slow': true, 'h-units': false, 'h-rules': false, 'h-photos': false });
    expect(answersHere(piece(pieces(day('suggested').s), 't:t-parcel').waits[0]!)).toBe(true);
  });

  it('who was cut off keeps its place and its line once he has looked at it, until something goes on in it or somebody new asks', () => {
    const before = cutOff(cutOff(noted(noted(day('work').s, 'h-rules'), 'h-photos'), 'h-rules'), 'h-photos');
    const list = pieces(before);
    const [rules, photos] = ['h-rules', 'h-photos'].map((key) => piece(list, key).waits[0]!);
    const asked = new Set(list.flatMap((p) => p.waits.map((w) => w.key)));
    const look = (key: string, row: { w: Waiting; above: string[] } | null = null) => new Map([[key, { lastAt: piece(list, key).lastAt, asked, row }]]);

    const seen = cutOff(before, 'h-rules', true);
    const middle = (s: ClientState, looked = look('h-rules')) => takesMiddle(pieces(s), { keys: ['h-rules'], main: 'h-rules' }, rules!.key, looked)?.p.key;
    expect([middle(seen, new Map()), middle(seen)]).toEqual(['h-photos', undefined]);
    expect(middle(change(seen, 'h-lead', { screenWaits: 'Do you trust this folder?' }))).toBe('h-lead');
    expect(middle(change(seen, 'h-rules', { lastTurnAt: ago(0) }))).toBe('h-photos');

    const lines = (s: ClientState, looked = new Map()) => {
      const { also, out } = besides(pieces(s), [], null, NOW, looked);
      return [also.map((x) => [x.w.key, !!x.seen]), out.some((x) => x.text.startsWith('Cut off'))];
    };
    const order = lines(before)[0] as [string, boolean][];
    expect(order.map(([key]) => key).sort()).toEqual([photos!.key, rules!.key].sort());
    const first = order[0]![0].split(':')[0]!;
    const looked = look(first, { w: piece(list, first).waits[0]!, above: [order[1]![0]] });
    expect(lines(cutOff(before, first, true))).toEqual([[order[1]], true]);
    expect(lines(cutOff(before, first, true), looked)).toEqual([[[order[0]![0], true], order[1]], false]);
  });

  it('tells what failed first, and what ends on a card there, not twice', () => {
    expect(texts(right(pieces(day('back').s)).out).slice(0, 2)).toEqual(['The command “npm run lint” failed.', 'It is never used again. The check that guards it is in orders.ts, and I added a test for it.']);
    const next = pieces(change(day('work').s, 'h-rules', { state: 'finished_unread', step: null }, { said: { text: 'All 14 rules are covered.', at: ago(0) }, answeredAt: ago(0) }));
    expect(piece(next, 'h-rules').out!.text).toBe('All 14 rules are covered.');
    expect(texts(right(next, ['h-rules']).out)).not.toContain('All 14 rules are covered.');
    expect(texts(right(next).out)).toContain('All 14 rules are covered.');
  });

  it('puts the agents that failed behind the new results and before what he knows, and counts them apart from the results', () => {
    const { s, since } = day('back');
    const dead = (id: string, ...min: number[]): ChatAgent[] => min.map((m, i) => ({ id: `${id}${i}`, parentId: null, callId: '', name: `Look ${i}`, kind: '', state: 'failed', step: null, startedAt: ago(50), endedAt: ago(m) }));
    const says = (x: ClientState, opened: string[] = []) => homeNow(modelOf(x), pieces(x, opened), since).lines[0];
    const two = change(change(s, 'h-ids', { agents: dead('i', 2, 3) }), 'h-hello', { agents: dead('h', 1) });
    const out = right(pieces(two)).out;
    expect(out.slice(0, 7).map((x) => [x.isNew, x.is, x.failed ?? 0])).toEqual([[true, 'failed', 0], [true, 'came', 0], [true, 'came', 0], [true, 'came', 0], [true, 'failed', 1], [true, 'failed', 2], [false, 'came', 0]]);
    expect(says(two)).toMatch(/^4 results since .*, 1 failed · 3 agents failed · Nobody is at work$/);
    expect(says(two, [out[5]!.key])).toMatch(/, 1 failed · 1 agent failed · Nobody is at work$/);
    const { s: calm } = day('calm');
    expect(says(change(calm, 'h-old', { agents: dead('o', 1) }))).toBe('1 agent failed · Nobody is at work');
  });

  it('keeps the lines of the results: a read one stays, a new one stands on top once he does not point at them', () => {
    const { s } = day('back');
    const first = right(pieces(s)).out;
    const came = rowsOf(null, first, false);
    const later = [{ ...first[0]!, key: 'later' }, ...right(pieces(s, [first[0]!.key])).out];
    expect(rowsOf(came.now, later, true)).toMatchObject({ more: 1, now: { keys: came.now.keys, cut: came.now.cut } });
    expect(rowsOf(came.now, later, false).now.keys).toEqual(['later', ...came.now.keys]);
  });

  it('counts what is not on the page', () => {
    const { s } = day('calm');
    expect(right(pieces(s)).older).toBe(0);
    const long = 10 * 24 * 60;
    expect(right(pieces(change(s, 'h-week', { lastTurnAt: ago(long) }, { said: { text: 'Old.', at: ago(long) }, answeredAt: ago(long) }))).older).toBe(1);
  });
});

describe('what stands under his name', () => {
  const of = (s: ClientState, since: string, offline = false) => {
    const model = modelOf(s, offline);
    const h = homeNow(model, piecesOf(model), since);
    return [h.title, ...h.lines];
  };

  it('says who waits, what is new and who works, with a time only when it is true', () => {
    const asks = day('asks');
    expect(of(asks.s, asks.since)).toEqual(['4 chats need you', expect.stringMatching(/^1 result since .* · 4 chats and 11 agents at work$/)]);
    const back = day('back');
    expect(of(back.s, back.since)[0]).toBe('No question is open');
    expect(of(back.s, back.since)[1]).toMatch(/^4 results since .*, 1 failed · Nobody is at work$/);
    expect(of(back.s, ago(20))[1]).toBe('4 new results, 1 failed · Nobody is at work');
    const calm = day('calm');
    expect(of(calm.s, calm.since)).toEqual(['No question is open', 'Nobody is at work']);
    // Not over a list of results.
    expect(of({ ...calm.s, app: { ...calm.s.app!, chats: [] } }, calm.since)).toEqual(['No question is open', 'Nothing new · Nobody is at work']);
    expect(of(asks.s, asks.since, true)).toEqual(['Not connected', 'What stands here is from before. What the chats do now is not known.']);
  });
});

const drawn = (s: ClientState, since: string, more: object = {}, model = modelOf(s)) => {
  const none = () => {};
  return renderToStaticMarkup(createElement(HomeNew, { model, conn: {} as never, since, noAccount: null, opened: null, side: 700, covered: 0, onOpen: none, onMap: none, onAll: none, onAct: none, onMerges: none, ...more }));
};

it('stands still when something opens at the right: he and his cards always, and the list too where there is room for it', () => {
  const { s, since } = day('asks');
  const [chosen, only] = [day('work'), day('back')];
  // Without a window the page is 1440 wide, so the side that is open leaves it 1340, 1140 or 740.
  for (const [side, stays] of [[100, true], [300, true], [700, false]] as const) {
    for (const x of [{ s, since }, chosen, { s: { ...only.s, app: { ...only.s.app!, chats: only.s.app!.chats.filter((c) => c.id === 'h-ids') } }, since: only.since }]) {
      const styles = (covered: number) => [...drawn(x.s, x.since, { side, covered }).matchAll(/<(?:div|header|i|section|article|button) class="(hn-[\w-]+)"[^>]*?style="([^"]*)"/g)].map((m) => `${m[1]} ${m[2]}`).filter((m) => stays || !m.startsWith('hn-right'));
      expect(styles(0).length).toBeGreaterThan(2);
      expect(styles(side)).toEqual(styles(0));
    }
  }
});

it('says since when it waits only where that is known: of who was cut off since the quit, of a question on its own screen nothing, and that comes after who is known to wait', () => {
  const { s, since } = day('asks');
  const cardOf = (html: string, key: string) => new RegExp(`<article[^>]*data-item="${key}".*?</article>`).exec(html)![0];
  // It said something 11 minutes ago, got an order, and the app quit a minute ago.
  const quit = change(s, 'h-rules', { state: 'finished_unread', step: null, lastTurnAt: ago(11) }, { said: { text: 'All 14 rules are covered.', at: ago(11) }, answeredAt: ago(11) });
  const cut = { ...quit, transcripts: { ...quit.transcripts, 'h-rules': [{ chatId: 'h-rules', seq: 1, at: ago(1), item: { type: 'note' as const, text: APP_QUIT } }] } };
  const only = { ...cut, app: { ...cut.app!, chats: cut.app!.chats.filter((c) => c.id === 'h-rules') } };
  expect(piece(pieces(cut), 'h-rules').waits[0]!.at).toBe(ago(1));
  expect(cardOf(drawn(only, since), 'h-rules')).toMatch(/data-open="true".*>1 min ago<\/time>/);
  // Its last turn ended long before the others began to ask.
  const screen = change(s, 'h-photos', { screenWaits: 'It asks for your permission on its screen.', step: null, lastTurnAt: ago(50) });
  expect(inTurn(pieces(screen)).filter((p) => p.is === 'waits').map((p) => [p.key, p.waits[0]!.at])).toEqual([['t:t-pdf', ago(2)], ['h-units', ago(19)], ['h-returns', ago(6)], ['h-photos', null], ['h-slow', ago(11)]]);
  expect(cardOf(drawn(screen, since), 'h-photos')).not.toContain('<time');
});

it('says of one that was cut off, or that he cancelled in its terminal, that it stopped and when, and never that it brought a result', () => {
  const { s } = day('work');
  const out = (x: object) => piece(pieces(change(s, 'h-rules', { state: 'idle', step: null, lastTurnAt: ago(50) }, { said: { text: 'Ten rules are covered.', at: ago(50) }, orderAt: ago(60), answeredAt: ago(50), ...x })), 'h-rules').out;
  expect([out({}), out({ cutAt: ago(30) }), out({ canceledAt: ago(20) })]).toMatchObject([
    { is: 'came', text: 'Ten rules are covered.', at: ago(50) },
    { is: 'stopped', text: 'Cut off when the app quit.', at: ago(30) },
    { is: 'stopped', text: 'You stopped it in its terminal.', at: ago(20) },
  ]);
});

it('says the time of its words once: beside them, not in them too', () => {
  const { s } = day('work');
  const says = (at: number, orderAt: number) => piece(pieces(change(s, 'h-rules', {}, { said: { text: 'Ten rules are covered.', at: ago(at) }, orderAt: ago(orderAt) })), 'h-rules');
  expect([says(50, 60), says(50, 5)].map((p) => [p.says, p.saysAt])).toEqual([['Ten rules are covered.', ago(50)], ['Its last answer: Ten rules are covered.', ago(50)]]);
});

it('while the app is not connected no result has a sign that says how it ended', () => {
  const { s, since } = day('back');
  const signs = (offline: boolean) => new Set([...drawn(s, since, {}, modelOf(s, offline)).matchAll(/<svg class="hn-mark" data-is="(\w+)"[^>]*aria-label="([^"]*)"/g)].map((m) => `${m[1]} ${m[2]}`));
  expect([signs(false).has('failed Failed'), signs(false).has('came Result'), signs(true)]).toEqual([true, true, new Set(['unknown Not known'])]);
  expect(drawn(s, since, {}, modelOf(s, true))).not.toMatch(/data-failed|data-line="failed"/);
});

it('marks the card of a chat that failed, also once he has seen it, and has none for one that is only silent', () => {
  const { s, since } = day('asks');
  const html = drawn(change(s, 'h-photos', { quietSince: ago(14) }), since);
  const lineOf = (id: string) => new RegExp(`<article[^>]*data-item="${id}"[^>]*data-line="(\\w+)"`).exec(html)?.[1];
  expect(['h-slow', 'h-photos', 'h-returns'].map(lineOf)).toEqual(['failed', undefined, 'waits']);
  const seen = new Model(s.app!, s.transcripts, new Set(), NOW, s.answered, false, ['h-slow crashed']);
  expect(piece(piecesOf(seen), 'h-slow')).toMatchObject({ is: 'rests', failed: true });
});

it('a task that git calls ready is not called so while another chat of it is at its limit', () => {
  const { s: held, since } = day('held');
  const trusted = { ...held, app: { ...held.app!, projects: held.app!.projects.map((p) => ({ ...p, trusted: { at: ago(99), folder: '/' } })) } };
  const s = change(change(trusted, 'h-code', { state: 'idle', lastTurnAt: ago(21) }), 'h-reader', { state: 'account_limit', limitResetsAt: null });
  git.says = new Map(mergeAsks(modelOf(s)).map((a) => [a.key, { step: 'ready', way: 'merge' }]));
  const html = drawn(s, since);
  git.says = new Map();
  const [row] = /<li[^>]*data-item="work:t:t-voucher"[^]*?<\/li>/.exec(html)!;
  expect([/used up/.test(row), /Ready to merge/.test(row)]).toEqual([true, false]);
});

it('beside who is at a limit stands no time: that of its last words reads as how long it is there', () => {
  const { s, since } = day('held');
  const timed = (x: ClientState) => /<(li|article)[^>]*data-item="(work:)?t:t-voucher"[^]*?<\/\1>/.exec(drawn(x, since))![0].includes('<time');
  expect([timed(s), timed(change(s, 'h-code', { state: 'working', limitResetsAt: null }))]).toEqual([false, true]);
});

it('offers to set up the accounts below what came out, also with cards on the page, until that is done or put off', () => {
  const { s, since } = day('asks');
  const setUp = (completedAt: string | null, more = {}) => {
    const html = drawn({ ...s, app: { ...s.app!, setup: { ...s.app!.setup!, completedAt } } }, since, more);
    expect(html).toContain('<article');
    return /<section class="hn-right".*?<\/section>/.exec(html)![0].endsWith('>Set up accounts</button></p></section>');
  };
  expect([setUp(null), setUp(ago(1))]).toEqual([true, false]);
  expect(setUp(null, { noAccount: 'No account is signed in.' })).toBe(false); // the headline leads him to Settings first
});

it('who is at its limit, or silent and he knows it, has no card and is not at work: each stands under its own head, with until or since when', () => {
  const { s: work, since } = day('work');
  const limit = (x: ClientState, id: string, limitResetsAt: string | null) => change(x, id, { state: 'account_limit', step: null, limitResetsAt });
  const s = change(limit(limit(work, 'h-rules', ago(-120)), 'h-photos', null), 'h-deleted', { state: 'working', step: null, quietSince: ago(14) });
  const seen = [troubleOf(s.app!.chats.find((c) => c.id === 'h-deleted')!)!];
  const model = new Model(s.app!, s.transcripts, new Set(), NOW, s.answered, false, seen);
  const list = piecesOf(model);
  const { also, work: atWork, limit: held, silent } = besides(list, [], null, NOW);
  const says = (of: Piece[]) => of.map((p) => [p.chatId, p.says]).sort();
  expect([inTurn(list).map((p) => p.key), also, atWork.map((p) => p.key)]).toEqual([['h-lead'], [], ['h-lead']]);
  expect([says(held), says(silent)]).toEqual([[['h-photos', 'Used up'], ['h-rules', `Used up until ${clock(ago(-120), NOW)}`]], [['h-deleted', `Silent since ${clock(ago(14), NOW)}`]]]);
  const html = drawn(s, since, {}, model);
  expect([...html.matchAll(/<h2[^>]*>([^<]*)/g)].map(([, x]) => x!.trim())).toEqual(['Results', 'Used up', 'Silent']); // the one at work has a card
  // They can stand below the lower edge: the head names them, and leads there.
  const named = (x: string) => [.../<header.*?<\/header>/s.exec(x)![0].matchAll(/<button class="c-link">([^<]*)/g)].map((m) => m[1]);
  expect([named(html), named(drawn(work, since))]).toEqual([['2 used up', '1 silent'], []]);
  expect(/data-item="work:h-photos".*?<\/li>/s.exec(html)![0]).toMatch(/<button[^>]*>Move to Claude Work<\/button>/);
  // One that leads others, or is led, stands with the piece: that is at work as long as one of them is.
  const front = limit(work, 'h-front', null);
  expect(piece(pieces(front), 'h-lead').is).toBe('works');
  const lead = change(change(front, 'h-lead', { state: 'idle', step: null, agents: undefined }), 'h-design', { state: 'idle', step: null });
  expect(piece(pieces(lead), 'h-lead')).toMatchObject({ is: 'limit', chatId: 'h-front', says: 'Frontend lead used up', vendor: 'gemini' });
  // Only one model is used up: another one would do.
  const only = (x: ClientState, id: string) => change(x, id, { limitModel: 'haiku' });
  const words = `Haiku on Claude Personal is used up until ${clock(ago(-120), NOW)}. Write to it then: it does not start by itself.`;
  expect(piece(pieces(only(s, 'h-rules')), 'h-rules').says).toBe(words);
  expect(piece(pieces(only(lead, 'h-front')), 'h-lead').says).toMatch(/^Frontend lead: Haiku on Gemini is used up\. /);
});

it('what one chat of a task answered him stands in Results while another one is at its limit, and is no result of that one', () => {
  const { s } = day('asks');
  const both = s.app!.chats.filter((c) => c.taskId === 't-pdf');
  const [first, other] = both.map((c) => c.id) as [string, string];
  const answer = (x: ClientState, id: string) => change(x, id, { state: 'idle', step: null, unread: true, lookedAt: undefined }, { userAt: ago(30), answeredAt: ago(5), orderBy: 'user', said: { text: 'The invoice has all its lines.', at: ago(5) }, asks: undefined });
  const held = change(answer(answer(s, first), other), first, { state: 'account_limit', limitResetsAt: ago(-60) });
  const p = piece(pieces(held), 't:t-pdf');
  expect([p.is, p.out, besides([p], [], null, NOW).out.map((x) => [x.text, x.thing])]).toEqual(['limit', null, [['The invoice has all its lines.', { kind: 'chat', id: other }]]]);
});

it('answers only on the card that is open, and has no Allow before its command was seen to fit', () => {
  const { s, since } = day('asks');
  const draw = (state: ClientState) => {
    return [...drawn(state, since).matchAll(/<article[^>]*>(.*?)<\/article>/gs)].map(([, x]) => ({ name: /c-name">(.*?)</.exec(x!)?.[1], buttons: [...x!.matchAll(/<button[^>]*>([^<]+)<\/button>/g)].map((b) => b[1]).filter((b) => ['Allow', 'Deny', 'Read all of it', 'Do not allow', 'Answer', 'Read it and answer', 'Restart'].includes(b!)) }));
  };
  expect(draw(s).filter((x) => x.buttons.length)).toEqual([
    { name: 'Invoices as PDF', buttons: ['Read all of it', 'Do not allow'] },
  ]);
  // Another one is open: then not even here.
  const first = change(s, 'h-units', { step: null, state: 'needs_permission', found: null });
  expect(draw(reduce(first, { type: 'transcript', event: { chatId: 'h-units', seq: 9, at: ago(30), item: { type: 'permission_request', requestId: 'r2', tool: 'Bash', input: { command: 'npm test' } } } })).filter((x) => x.buttons.includes('Do not allow'))).toHaveLength(1);
});

it('names who ended with a question below who waits, not among what came out, until he has seen it', () => {
  const { s, since } = day('asks');
  const home = (x: ClientState) => homeNow(modelOf(x), pieces(x), since);
  expect(home(s).ended.map((x) => [x.chatId, x.text])).toEqual([
    ['h-ends', 'Shall I also rename them in the export, which two customers read by the old names?'],
    ['h-ends-tr', 'Eskisini silmek için onayını bekliyorum.'],
  ]);
  // Each alone, and both in one task that rests.
  const task = reduce(s, { type: 'task', task: { ...s.app!.tasks.find((t) => t.id === 't-pdf')!, id: 't-two', coderChatId: null } });
  const two = change(change(task, 'h-ends', { taskId: 't-two' }), 'h-ends-tr', { taskId: 't-two' });
  for (const x of [s, two]) expect(besides(home(x).pieces, [], null, NOW).out.some((o) => o.thing.kind === 'chat' && o.thing.id.startsWith('h-ends'))).toBe(false);
  const seen = change(s, 'h-ends', {}, { ends: undefined });
  expect(home(seen).ended.map((x) => x.chatId)).toEqual(['h-ends-tr']);
  expect(besides(home(seen).pieces, [], null, NOW).out.some((x) => x.thing.kind === 'chat' && x.thing.id === 'h-ends')).toBe(true);
});

describe('a suggested task', () => {
  const { s, since } = day('suggested');
  const task = s.app!.tasks[0]!;
  const add = (to: ClientState, ...list: Partial<Task>[]) => list.reduce((x, t, i) => reduce(x, { type: 'task', task: { ...task, id: `t-more${i}`, name: `More ${i}`, ...t } }), to);
  const home = (x: ClientState) => homeNow(modelOf(x), pieces(x), since);
  const card = (x: ClientState, more = {}) => /<article[^>]*data-item="t:t-parcel".*?<\/article>/s.exec(drawn(x, since, more))?.[0] ?? '';

  it('waits for him with who suggests it and why, until he starts or dismisses it', () => {
    expect([home(s).title, home(s).asks]).toEqual(['1 suggested task waits for you', true]);
    const html = card(s);
    for (const x of ['Suggested by Customers pay', 'Two faults in src/price.js: 1. Exactly 1 kg', 'on a new branch from the newest main.', '>Start<', '>Dismiss<']) expect(html).toContain(x);
    expect(card(s, { starting: new Set(['t-parcel']) })).toContain('>Starting…<');
    expect(card(add(s, { id: 't-parcel', name: task.name, reason: null, suggestedBy: 'gone' }))).toMatch(/>Suggested task<.*>It gave no reason\.</s);
    for (const status of ['open', 'dismissed'] as const) {
      const over = add(s, { id: 't-parcel', status });
      expect([home(over).title, home(over).asks, card(over)]).toEqual(['No question is open', false, '']);
    }
  });

  it('stands after who asks and before what failed; the first one has a card, the others a line', () => {
    const x = add(day('asks').s, { createdAt: ago(1) }, { createdAt: ago(5), suggestedBy: 'h-pdf-lead' }, { createdAt: ago(3) });
    const list = pieces(x);
    const turn = inTurn(list).map((p) => p.key);
    expect(turn.slice(0, 5)).toEqual(['t:t-pdf', 'h-units', 'h-returns', 't:t-more1', 'h-slow']);
    expect(besides(list, turn, null, NOW).also.map(({ w }) => w.question)).toEqual(['Start the task “More 2”?', 'Start the task “More 0”?']);
    expect([home(x).title, home(add(change(s, 'h-know', { state: 'asked_you' }), {})).title]).toEqual(['4 chats and 3 suggested tasks need you', '1 chat and 2 suggested tasks need you']);
    // The one he presses comes into the middle.
    expect(inTurn(list, 't:t-more0').map((p) => p.key).filter((key) => key.startsWith('t:t-more'))).toEqual(['t:t-more0']);
  });

  it('gives its place to the chat that suggested it once he started it, and that keeps a card it has', () => {
    expect(started({ keys: ['a', 't:x', 'b'], main: 't:x' }, 't:x', 'lead')).toEqual({ keys: ['a', 'lead', 'b'], main: 'lead' });
    expect(started({ keys: ['lead', 't:x', 'b'], main: 't:x' }, 't:x', 'lead')).toEqual({ keys: ['lead', 'b'], main: 'lead' });
    expect(started({ keys: ['a', 't:x'], main: 'a' }, 't:x', null)).toEqual({ keys: ['a'], main: 'a' });
  });

  it('a chat that only failed is counted, but nobody asked: the title is not yellow', () => {
    const calm = day('calm');
    const h = homeNow(modelOf(change(calm.s, 'h-old', { state: 'crashed' })), pieces(change(calm.s, 'h-old', { state: 'crashed' })), calm.since);
    expect([h.title, h.asks]).toEqual(['1 chat failed', false]);
  });
});

describe('Night mode', () => {
  const night = day('night');
  const words = (x: ClientState, since = night.since, opened: string[] = []) => homeNow(modelOf(x), pieces(x), since, new Set(opened));
  const with_ = (x: ClientState, more: Partial<AppState>): ClientState => ({ ...x, app: { ...x.app!, ...more } });
  const of = night.s.app!.night!;

  it('says in the morning what it did, from the first time he comes back, and first of what the app noticed until he opened it', () => {
    const on = `Night mode is on since ${clock(of.since!)}.`;
    const says = (n: Partial<NightMode>, tasks = night.s.app!.tasks) => words(with_(night.s, { night: { ...of, ...n }, tasks })).night.replace('since yesterday, ', 'since ');
    expect(says({})).toBe(`${on} It started 2 suggested tasks. Without it, the app would also have asked you 5 times.`);
    expect(says({ asks: 0 })).toBe(`${on} It started 2 suggested tasks.`);
    expect(says({ asks: 1 }, [])).toBe(`${on} Without it, the app would have asked you 1 time.`);
    expect(says({ asks: 0 }, [])).toBe(`${on} Without it, the app would have asked you nothing.`);
    expect(says({ since: null })).toBe('');
    expect(words(night.s, ago(20 * 60)).night).toBe(''); // he has not been away since he turned it on

    const rows = words(night.s).noticed;
    expect(rows.map((x) => [x.text, x.small, x.thing.kind])).toEqual([
      ['Night mode started “Say the zone on the parcel label”', 'Suggested by Implementer · web-shop', 'task'],
      ['Night mode started “Fix parcel price at weight boundaries”', 'Suggested by Implementer · web-shop', 'task'],
      ['Implementer started 230 agents in one turn', 'Night mode let it go on · web-shop', 'chat'],
      ['Implementer, Reviewer and Price rounding wrote each other 180 messages', 'Night mode let them go on · web-shop', 'chat'],
      ['Implementer and Reviewer wrote each other 140 messages', 'Night mode let them go on · web-shop', 'talk'],
    ]);
    const opened = rows.map(openedAs);
    const after = with_(night.s, { night: { ...of, since: null }, tasks: night.s.app!.tasks.map((t) => (t.id === 't-n1' ? { ...t, status: 'done' as const } : t)) });
    expect(words(after).noticed.map((x) => x.key)).toEqual(rows.filter((x) => x.key !== 'night t-n1').map((x) => x.key)); // also once it is off
    expect(words(after, night.since, opened).noticed).toEqual([]);
    const more = { ...of, let: of.let.map((x) => (x.id === 'l1' ? { ...x, count: 170, asks: 3 } : x)) };
    expect(words(with_(night.s, { night: more }), night.since, opened).noticed.map((x) => x.key)).toEqual(['night l1']);
  });

  it('shows a task that it started as any other, and says of one that it could not start why it waits', () => {
    const { pieces: all, title } = words(night.s);
    expect([title, countOf(modelOf(night.s)).tasks.map((t) => t.id)]).toEqual(['1 suggested task waits for you', ['t-n3']]);
    expect(all.flatMap((p) => p.waits.map((w) => w.offer?.night))).toEqual(['Night mode could not start it: The branch main has no commit yet.']);
    expect(notStarted({ night: { did: 'outside', at: ago(1) } })).toBe('Night mode did not start it, because its words came from outside this Mac.');
    expect(notStarted({ night: { did: 'held', at: ago(1), why: 'it had started 20 already' } })).toBe('Night mode did not start it: it had started 20 already.');
  });

  it('says before it goes on how many chats can stop for a permission, and what waits for him already; not what a brake holds', () => {
    const { s } = day('brakes');
    const chats = (...modes: [PermissionMode, Chat['state']][]) => with_(s, { tasks: [], chats: modes.map(([permissionMode, state], i) => ({ ...s.app!.chats[0]!, id: `c${i}`, name: `Chat ${i}`, agents: undefined, permissionMode, state })) });
    const auto = (x: ClientState) => {
      const a = notInAuto(modelOf(x));
      return a && [a.says, a.works.map((c) => c.name).join(), a.more];
    };
    expect(auto(chats(['auto', 'working'], ['auto', 'idle']))).toEqual(['Every chat is in Auto.', '', 0]);
    expect(auto(chats(['manual', 'working'], ['auto', 'working']))).toEqual(['1 chat is not in Auto and can stop for a permission. It works now: ', 'Chat 0', 0]);
    expect(auto(chats(['manual', 'idle'], ['accept_edits', 'idle']))).toEqual(['2 chats are not in Auto and can stop for a permission.', '', 0]);
    const seven = Array.from({ length: 7 }, (_, i): [PermissionMode, Chat['state']] => ['manual', i < 5 ? 'working' : 'idle']);
    expect(auto(chats(...seven))).toEqual(['7 chats are not in Auto and can stop for a permission. 5 of them work now: ', 'Chat 0,Chat 1,Chat 2', 2]);

    const asked = modelOf(s);
    expect([countOf(asked).asks.length, stillWaits(asked)]).toEqual([3, '']); // three questions of the brakes
    expect(stillWaits(modelOf(with_(s, { tasks: night.s.app!.tasks })))).toBe('1 suggested task waits for you now, and will still wait in the morning.');
    const both = change(with_(s, { tasks: night.s.app!.tasks }), 'h-rules', { state: 'asked_you' });
    expect(stillWaits(modelOf(both))).toBe('1 chat and 1 suggested task wait for you now, and will still wait in the morning.');
  });

  it('keeps the Mac awake for a chat at its limit only where its reset is known and comes within hours', () => {
    const chat = { ...night.s.app!.chats[0]!, state: 'account_limit' as const, agents: undefined, limitResetsAt: ago(-120) };
    const awake = (more: Partial<Chat>, on = true) => waitsForReset(modelOf(with_(night.s, { chats: [{ ...chat, ...more }], limits: [], rules: [], ...(on ? {} : { night: { ...of, since: null } }) })));
    const [soon, days, unknown, guessed, outside, over, off] = [awake({}), awake({ limitResetsAt: ago(-4 * 1440) }), awake({ limitResetsAt: null }), awake({ limitGuess: true }), awake({ openElsewhere: true }), awake({ limitResetsAt: ago(30) }), awake({}, false)];
    expect({ soon, days, unknown, guessed, outside, over, off }).toEqual({ soon: true, days: false, unknown: false, guessed: false, outside: false, over: false, off: false });
  });

  it('stands on the card of a chat that it let go on, until something comes from that', () => {
    const { s } = day('brakes');
    const line = (x: ClientState, seq: number, item: TranscriptItem) => reduce(x, { type: 'transcript', event: { chatId: 'b-research', seq, at: ago(0), item } });
    const goes = line(change(s, 'b-research', { state: 'working', openRequests: [] }), 50, { type: 'permission_closed', requestId: 'pair-agents-1', by: 'night' });
    const on = (x: ClientState) => letByNight(modelOf(x), piece(pieces(x), 'b-research'));
    expect([on(s), on(goes)?.night, on(line(goes, 51, { type: 'assistant_text', text: 'All are read.' }))]).toEqual([null, true, null]);
  });
});

describe('what the app noticed', () => {
  const { s, since } = day('noticed');
  const noticed = (x: ClientState, opened: string[] = [], offline = false) => homeNow(modelOf(x, offline), [], since, new Set(opened)).noticed;
  const app = (more: Partial<AppState>): ClientState => ({ ...s, app: { ...s.app!, ...more } });
  const [pair, main] = s.app!.sameWork!;
  const agents = s.app!.chats.find((c) => c.id === 'n-dead')!.agents!;
  const alone = s.app!.tasks.map((t) => ({ ...t, meanwhile: undefined })); // nobody outside this app is at their files

  it('says it in at most three quiet lines, one of each kind first, and counts and asks nothing', () => {
    expect(noticed(s).map((x) => [x.text, x.small, x.thing])).toEqual([
      ['Faster order search is busy without progress', 'Search implementer ran the same command 14 times with the same result: npm test · web-shop', { kind: 'task', id: 't-search' }],
      ["mira-k's pull request would conflict: Refund flow", '#214 Round refunds once, at the end · web-shop', { kind: 'task', id: 't-refund' }],
      ['Refund flow and Faster order search both changed price.js', 'Neither is merged yet · web-shop', { kind: 'task', id: 't-refund' }],
      ['“Prices with VAT” changed 2 files in the main folder, and Refund flow changed them too', 'mail.js, refunds.js · web-shop', { kind: 'chat', id: 'n-vat' }],
      ['3 agents silent for more than 6 min', 'Find code that nobody uses · recipe-box', { kind: 'silent', chatId: 'n-dead' }],
    ]);
    const html = drawn(s, since);
    expect(html).toMatch(/<h1>No question is open</);
    expect([...html.matchAll(/data-item="noticed:.*?<\/li>/gs)].map(([x]) => [/data-is="(\w+)"/.exec(x)![1], /data-new/.test(x), /<time[^>]*>(.*?)</.exec(x)![1]])).toEqual([['silent', false, '42 min'], ['silent', false, clock(ago(18))], ['silent', false, clock(ago(25))]]);
    expect(html).toMatch(/<h2>Noticed<.*>2 more<.*<h2>Results/s);
    // With one kind only, the oldest three of it.
    const pairs = [3, 9, 5, 7].map((min) => ({ ...pair!, id: `${min}`, since: ago(min) }));
    expect(noticed(app({ progress: [], sameWork: pairs, chats: [], tasks: alone })).map((x) => x.since)).toEqual([9, 7, 5, 3].map(ago));
  });

  it('has the words for more files and for one folder, and cuts a long name but not what it says of it', () => {
    const long = 'n'.repeat(100);
    const x = { ...pair!, files: ['a/one.ts', 'b/two.ts', 'c/three.ts'], fileCount: 3 };
    const words = (more: Partial<AppState>) => noticed(app({ progress: [], tasks: alone, chats: s.app!.chats.map((c) => ({ ...c, agents: undefined })), ...more })).map((n) => [n.text, n.small]);
    expect(words({ sameWork: [x] })).toEqual([['Refund flow and Faster order search both changed the same 3 files', 'one.ts, two.ts, three.ts · Neither is merged yet · web-shop']]);
    expect(words({ sameWork: [{ ...x, kind: 'folder' }] })).toEqual([['“Refund implementer” and “Search implementer” write in the same folder at the same time', 'one.ts, two.ts, three.ts · web-shop']]);
    const [cut] = noticed(app({ sameWork: [pair!], progress: [], tasks: alone.map((t) => ({ ...t, name: long })) }));
    expect([cut!.text, cut!.whole]).toEqual([`${'n'.repeat(40)}… and ${'n'.repeat(40)}… both changed price.js`, `${long} and ${long} both changed price.js`]);
  });

  it('names a pull request whose checks failed or where somebody asked for changes, and not again once he opened that task', () => {
    const [t, ...rest] = alone.filter((x) => x.status === 'open');
    const failed = { of: 'c1 a', count: 2, at: ago(9) };
    const asks = { of: 'R1', by: ['mira-k'], at: ago(8) };
    const lines = (pullNews: object | undefined, opened: string[] = []) =>
      noticed(reduce(s, { type: 'snapshot', state: { ...s.app!, progress: [], sameWork: [], chats: [], tasks: [{ ...t!, name: 'Short answers', pull: { repo: 'demo/app', number: 212 }, ...(pullNews ? { pullNews: { at: ago(1), failed: null, asks: null, now: true, checks: { count: 2, running: 0, passed: 2, unread: false }, needsReview: false, draft: false, ...pullNews } } : {}) }, ...rest] } }), opened);
    const [line, ...more] = lines({ failed, asks });
    expect(more).toEqual([]);
    expect([line!.text, line!.small.split(' · ')[0], line!.thing, line!.since]).toEqual(['2 checks failed: Short answers', 'Pull request #212', { kind: 'task', id: t!.id }, failed.at]);
    expect(lines({ asks }).map((x) => x.text)).toEqual(['mira-k asked for changes: Short answers']);
    expect([lines({}), lines(undefined)]).toEqual([[], []]);
    const opened = [openedAs(line!)];
    expect(lines({ asks }, opened)).toEqual([]);
    expect(lines({ failed: { ...failed, of: 'c2 a' } }, opened)).toHaveLength(1); // of a newer commit
  });

  it('says what went wrong in a chat once: not again after he opened it, but the next one', () => {
    const one = { id: 'again c1', kind: 'again' as const, what: 'npm test', times: 3, since: ago(9), seq: 12 };
    const two = { ...one, id: 'taken c2 0', kind: 'taken' as const, how: 'forced' as const, what: 'git push -f' };
    const with_ = (...watched: Chat['watched'] & object) => app({ progress: [], sameWork: [], tasks: alone, chats: s.app!.chats.filter((c) => c.id === 'n-vat').map((c) => ({ ...c, watched })) });
    const [line] = noticed(with_(one));
    expect([line!.text, line!.small, line!.thing]).toEqual(['“npm test” failed 3 times in a row', 'Prices with VAT · web-shop', { kind: 'chat', id: 'n-vat', seq: 12 }]);
    expect(noticed(with_({ ...one, times: 4 }, two), [openedAs(line!)]).map((x) => x.text)).toEqual(['A push with force: git push -f']);
  });

  it('goes by itself once it is not true any more, and says nothing of what is not known', () => {
    const kinds = (x: ClientState, offline = false) => noticed(x, [], offline).map((n) => n.key.split(' ')[0]);
    expect(kinds(s)).toEqual(['busy', 'meanwhile', 'same', 'same', 'silent']);
    expect(kinds(app({ tasks: alone }))).toEqual(['busy', 'same', 'silent', 'same']);
    expect(kinds(app({ progress: s.app!.progress!.map((p) => ({ ...p, stalled: null })) }))).toEqual(['meanwhile', 'same', 'silent', 'same']);
    expect(kinds(app({ sameWork: [] }))).toEqual(['busy', 'meanwhile', 'silent']);
    expect(kinds(change(s, 'n-dead', { agents: agents.map((a, i) => (i < 2 ? { ...a, lastAt: ago(1) } : a)) }))).toEqual(['busy', 'meanwhile', 'same', 'same']); // one silent agent stands on the map only
    expect(kinds(s, true)).toEqual([]);
  });

  it('is gone the next time once he opened it, until there is another file or a new standstill', () => {
    const list = noticed(s);
    const opened = list.map(openedAs);
    expect(noticed(s, opened)).toEqual([]);
    expect(noticed(s, opened.slice(1)).map((x) => x.key)).toEqual([list[0]!.key]);
    const back = (x: ClientState) => noticed(x, opened).map((n) => n.key.split(' ')[0]);
    expect(back(app({ progress: s.app!.progress!.map((p) => ({ ...p, stalled: { ...p.stalled!, since: ago(31) } })) }))).toEqual(['busy']);
    expect(back(app({ sameWork: [{ ...pair!, files: ['src/price.js', 'src/tax.js'], fileCount: 2 }, main!] }))).toEqual(['same']);
    expect(back(app({ sameWork: [pair!, { ...main!, files: ['src/mail.js'], fileCount: 1 }] }))).toEqual([]); // one file fewer
    expect(back(change(s, 'n-dead', { agents: agents.map((a, i) => (i === 3 ? { ...a, lastAt: ago(7) } : a)) }))).toEqual(['silent']);
    expect(back(change(s, 'n-dead', { agents: agents.slice(1) }))).toEqual([]); // one of them ended
    // Of what others did: not for a push elsewhere, but for another file in common or a first conflict.
    const found = s.app!.tasks.find((t) => t.id === 't-refund')!.meanwhile!;
    const [first, ...others] = found.pulls;
    const after = (more: Partial<typeof first>) => back(app({ tasks: s.app!.tasks.map((t) => (t.id === 't-refund' ? { ...t, meanwhile: { ...found, pulls: [{ ...first!, ...more }, ...others] } } : t)) }));
    expect(after({ commit: 'new', changed: ago(0), state: 'new' })).toEqual([]);
    expect(after({ news: { of: [...first!.news!.of, 'pull 214: src/tax\n.js'], at: ago(0) } })).toEqual(['meanwhile']);
  });
});

it('a chat that waits in its terminal says so and leads there, on the card that is open', () => {
  const { s, since } = day('calm');
  const html = drawn(change(s, 'h-old', { screenWaits: 'It has not started yet. It may ask something first; your message goes in after that.' }), since);
  expect(html).toMatch(/Waits in its terminal<.*It has not started yet\..*>Open its terminal</s);
  expect(html).not.toContain('Open the chat');
});

it('the first box says what its button does', () => {
  const { s, since } = day('calm');
  const button = (names: string[]) => /class="hn-go">([^<]*)</.exec(drawn({ ...s, app: { ...s.app!, chats: [], projects: names.map((name, i) => ({ ...s.app!.projects[0]!, id: `p${i}`, name })) } }, since))![1];
  expect([[], ['Parcel rates'], ['A project whose name does not end'], ['a', 'b']].map(button)).toEqual(['Choose the folder', 'New chat in Parcel rates', 'New chat in A project whose name doe…', 'New chat']);
});

it('has the two that build both answers of a question as one piece, that opens both and is never ready to merge', () => {
  const dayOf = (which: string) => withBothDay(makeDemo(NOW), which, NOW).events.reduce(reduce, initialState);
  const both = (which: string, s = dayOf(which)) => {
    const two = (m: Model) => mergeAsks(m).filter((a) => a.taskId.startsWith('b-cart')).length;
    if (which === 'rest') expect([two(modelOf(s)), two(modelOf({ ...s, app: { ...s.app!, tasks: s.app!.tasks.map(({ pair: _, ...t }) => t) } }))]).toEqual([0, 2]);
    const list = piecesOf(modelOf(s));
    const its = list.filter((p) => p.taskId?.startsWith('b-cart'));
    expect(its.map((p) => [p.name, p.pair, p.ready])).toEqual([['Cart from the header', { kind: 'pair', id: 'b-cart', other: 'b-cart2' }, null]]);
    return its[0]!;
  };
  const [work, half, rest, bad, again] = ['work', 'half', 'rest', 'bad', 'again'].map((which) => both(which)) as [Piece, Piece, Piece, Piece, Piece];
  expect([work.leads, work.says]).toEqual(['Builds “Dialog” and “Side panel”', expect.stringMatching(/^(Dialog|Side panel): /)]);
  expect([half.is, half.says]).toEqual(['works', 'Dialog is finished. Side panel is still at work.']);
  expect(rest.out).toMatchObject({ is: 'came', text: 'Both are finished: Dialog and Side panel.', thing: rest.pair, ready: null });
  expect(['rest', 'half'].map((which) => drawn(dayOf(which), new Date(0).toISOString()).split('>Look at both<').length - 1)).toEqual([1, 0]);
  expect([bad.failed, bad.waits.map((w) => w.who), bad.says]).toEqual([expect.anything(), ['Dialog'], 'Dialog failed. Side panel is finished.']);
  expect(again.waits).toMatchObject([{ who: 'Side panel', card: { id: 'b-two' } }]);
  // One at its limit, or silent and he knows it, is not "still at work".
  const quiet = change(dayOf('work'), 'b-two', { state: 'account_limit', step: null, limitResetsAt: null });
  const stands = (x: ClientState) => {
    const m = new Model(x.app!, x.transcripts, new Set(), NOW, x.answered, false, x.app!.chats.flatMap((c) => troubleOf(c) ?? []));
    const p = piecesOf(m).find((y) => y.pair)!;
    return [p.is, p.says, p.chatId];
  };
  const rests = (x: ClientState) => change(change(x, 'b-one', { state: 'idle', step: null }), 'b-lead', { state: 'idle', waitingFor: null });
  const silent = change(dayOf('work'), 'b-two', { quietSince: ago(14) });
  expect([stands(quiet)[1], stands(rests(quiet)), stands(rests(silent))]).toEqual(['Side panel is used up. Dialog is still at work.', ['limit', 'Side panel: used up', 'b-two'], ['silent', `Side panel: silent since ${clock(ago(14), NOW)}`, 'b-two']]);
  expect(stands(silent)).toEqual(['works', expect.stringMatching(/^Dialog: /), expect.anything()]);
  expect(stands(rests(change(quiet, 'b-two', { limitModel: 'haiku' })))[1]).toMatch(/^Side panel: Haiku on .+ is used up\. /);
  // One that ended with a question is no result: it stands where the chats stand that ended so.
  const at = ago(1);
  const s = dayOf('rest');
  const asks = change(s, 'b-two', {}, { answeredAt: at, ends: { id: 'e', text: 'Shall it stay open?', at } });
  expect(both('rest', asks).out).toMatchObject({ asks: true, text: 'Dialog is finished. Side panel ended with a question.' });
  const now = (x: ClientState) => {
    const pieces = piecesOf(modelOf(x));
    return [homeNow(modelOf(x), pieces, ago(300)).ended.map((e) => e.chatId), besides(pieces, [], null, NOW).out.filter((o) => o.thing.kind === 'pair').length];
  };
  expect([now(s), now(asks)]).toEqual([[[], 1], [['b-two'], 0]]);
});

it('says in one line how a command would run, where the command alone would hide it', () => {
  const line = (input: object) => inOneLine({ question: 'npm start', card: { word: 'Wants to run a command so', pending: { requestId: 'r', tool: 'Bash', input } } } as unknown as Waiting);
  expect([{}, { dangerouslyDisableSandbox: true }, { run_in_background: true }].map((flags) => line({ command: 'npm start', ...flags }))).toEqual(['npm start', 'Wants to run a command so: npm start', 'Wants to run a command so: npm start']);
});

describe('what nobody told him about a pushed branch', () => {
  const { s } = day('told');
  const looks = s.app!.branchLooks!.slice(0, 2);
  const withLooks = (list: BranchLook[]) => modelOf(reduce(s, { type: 'branch_looks', list }));
  const rows = (list = looks, opened: string[] = [], open: string | null = null) => toldRows(withLooks(list), new Set(opened), open);
  const [autumn, greet] = looks as [BranchLook, BranchLook];

  it('has a row until he opened its page, and as long as that page is open', () => {
    expect(rows().map((x) => [x.id, x.kind, x.text, x.small])).toEqual([
      ['l-autumn', 'Left out', 'Only the first 20 of the 214 prices were compared with the new list.', `Autumn prices · web-shop · merged ${clock(autumn.merged!, NOW)} · 1 more`],
      // An agent's own words stand in quote marks.
      ['l-greet', 'Never tried for real', '“Not tried on a phone: I only read the texts.”', 'Shorter greetings · help-bot'],
    ]);
    expect(rows(looks, ['l-autumn'], 'l-autumn')).toHaveLength(2);
    expect(rows(looks, ['l-autumn'], null).map((x) => x.id)).toEqual(['l-greet']);
  });

  it('counts only what is worth a stop and what he does not know, and nothing older than three days', () => {
    const quiet = { ...autumn, findings: autumn.findings.map((f) => ({ ...f, loud: false })) };
    const known = { ...greet, findings: greet.findings.map((f) => ({ ...f, did: { what: 'known' as const, at: ago(1) } })) };
    expect(rows([quiet, known])).toEqual([]);
    expect(rows([{ ...autumn, at: ago(3 * 24 * 60 + 1) }, greet]).map((x) => x.id)).toEqual(['l-greet']);
  });

  it('leaves out what the chat that led it asked for, until that had its time to tell him', () => {
    const asked = (minutes: number, more: object = {}) => [{ ...autumn, asked: { at: ago(minutes), ...more } }, greet];
    expect(rows(asked(9)).map((x) => x.id)).toEqual(['l-greet']);
    expect(rows(asked(10))).toHaveLength(2);
    expect(rows(asked(1, { check: 'over' }))).toHaveLength(2); // and it did not tell him
    expect(rows(asked(1), [], 'l-autumn')).toHaveLength(2); // its page is open
  });

  it('has one row for a branch, of its newest look, and keeps it while a later push is read', () => {
    const later = { ...autumn, id: 'l-later', at: ago(2), findings: autumn.findings.slice(1) };
    expect(rows([later, autumn]).map((x) => [x.id, x.kind])).toEqual([['l-later', 'For you to decide']]);
    expect(rows([{ ...later, findings: [] }, autumn])).toEqual([]);
    expect(rows([{ ...later, state: 'asking', findings: [] }, autumn]).map((x) => x.id)).toEqual(['l-autumn']);
  });

  it('stays in its own group on Home: in no question, no count and no yellow, also when its chat is closed', () => {
    const gone = { ...s, app: { ...s.app!, chats: s.app!.chats.filter((c) => c.id !== 'o-greet') } };
    const none = piecesOf(withLooks([]), new Map(), new Set());
    expect(piecesOf(modelOf(s), new Map(), new Set()).map((p) => [p.key, p.is])).toEqual(none.map((p) => [p.key, p.is]));
    expect(countOf(modelOf(s))).toEqual(countOf(withLooks([])));
    expect(toldRows(modelOf(gone), new Set(), null).map((x) => x.small)).toContain('Shorter greetings · help-bot');
  });

  it('leaves the card of a chat to a question, an end with a question and what stands still', () => {
    const on = (state: ClientState, id = 'o-autumn') => {
      const model = modelOf(state);
      const x = { acts: { model }, ready: new Map(), offered: new Map() } as unknown as OnCard;
      return toldOn(x, newLooks(model, new Set(), null), id)?.text ?? null;
    };
    expect(on(s)).toBe('Only the first 20 of the 214 prices were compared with the new list.');
    expect(on(change(s, 'o-autumn', { state: 'working', step: { text: WAITS_FOR_USER, since: ago(3) } }))).toBeNull();
    expect(on(change(s, 'o-autumn', { state: 'crashed' }))).toBeNull();
    const { answeredAt } = s.app!.chats.find((c) => c.id === 'o-autumn')!.words!;
    expect(on(change(s, 'o-autumn', {}, { ends: { id: 'e', text: 'Shall I merge it?', at: answeredAt! } }))).toBeNull();
  });
});

it('says of a task how its checks stand in the same words as its page: a failure that nothing settled counts, whoever ran it and whatever passed later', () => {
  const { s: held, since } = day('held');
  const cwd = held.app!.tasks.find((t) => t.id === 't-voucher')!.worktreePath!;
  const trusted = { ...held, app: { ...held.app!, projects: held.app!.projects.map((p) => ({ ...p, trusted: { at: ago(99), folder: '/' } })) } };
  const s = change(change(trusted, 'h-code', { state: 'idle', lastTurnAt: ago(5), cwd }), 'h-reader', { state: 'idle', cwd, limitResetsAt: null, limitModel: null, failedCommand: 'npm run lint' });
  const task = s.app!.tasks.find((t) => t.id === 't-voucher')!;
  const ran = (chatId: string, min: number, command: string, ok: boolean, text: string) =>
    [
      { type: 'user_text' as const, text: 'Look at it', from: 'user' },
      { type: 'tool_call' as const, callId: command, name: 'Bash', input: { command }, subagentOf: null },
      { type: 'tool_result' as const, callId: command, ok, text },
      { type: 'turn_end' as const, costUsd: null, inputTokens: 1, outputTokens: 1 },
    ].map((item, i) => ({ chatId, seq: i + 1, at: ago(min - i / 100), item }));
  const lines = { 'h-reader': ran('h-reader', 30, 'npm run lint', false, 'a.ts: error'), 'h-code': ran('h-code', 20, 'npm test', true, ' Test Files  2 passed (2)\n      Tests  9 passed (9)') };
  const { summary } = demoTrail({ ...s, transcripts: lines }, { taskId: task.id }, {}) as Trail;
  const now = { ...s, app: { ...s.app!, tasks: s.app!.tasks.map((t) => (t.id === task.id ? { ...t, checks: checksNow(summary) } : t)) } };
  const m = { step: 'ready', way: 'merge', branch: 'b', base: 'main', at: { head: 'h', base: 'b' }, commits: 2, conflicts: [], waitsFor: [], looked: [] } as unknown as MergeState;
  git.says = new Map(mergeAsks(modelOf(now)).map((a) => [a.key, m]));
  const home = /<li[^>]*data-item="(?:row|work):t:t-voucher[^]*?<\/li>/.exec(drawn(now, since))![0].replace(/<[^>]+>/g, ' ');
  git.says = new Map();
  const model = modelOf(now);
  git.page = m;
  const side = { model, run: async () => {}, conn: {}, whole: false, width: 700, room: { min: 300, max: 800 }, far: null, tasks: { starting: new Set() } } as unknown as SideProps;
  const html = renderToStaticMarkup(createElement(TaskSide, { s: side, thing: { kind: 'task', id: task.id }, t: model.task(task.id)! }));
  git.page = null;
  const says = /class="t-says">([^<]*)/.exec(html)![1]!;
  expect(says).toBe('Not ready: 1 check failed');
  expect(home).toContain(says);
  expect(home).not.toContain('The command');
});
