import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { APP_QUIT } from '../../shared/cuts';
import { WAITS_FOR_USER } from '../../shared/describe';
import { columnsOf } from '../projects/columns';
import { checksNow } from '../../shared/verdict';
import type { AppState, BranchLook, Chat, ChatAgent, ChatWords, NightMode, PermissionMode, MergeState, Task, Trail, TranscriptItem } from '../../shared/protocol';
import { withBothDay } from '../demo/both-day';
import { makeDemo } from '../demo/data';
import { withHomeDay, type HomeDay } from '../demo/home-days';
import { demoTrail } from '../demo/trail';
import type { SideProps } from '../side/parts';
import { TaskSide } from '../calm/task/TaskSide';
import { taskWords } from '../listWords';
import { Model, clock, readNow, troubleOf } from '../model';
import { initialState, reduce, type ClientState } from '../state/reducer';
import { passedOn } from '../trust';
import { homeNow, inOneLine, piecesOf, type Piece, type Waiting } from './brought';
import { HomeNew } from './HomeNew';
import { forgets, openedAs, putAway, type Away } from './noticed';
import { looksOnHome, pageOf } from './looks';
import { placesOf, type EndedRow, type Places } from './places';
import { listOf } from '../calm/list/pieces';
import { toldOn, type OnCard } from '../map/next/hands';
import { layout, sized } from '../map/next/wings/layout';
import { newModel, valuesOf } from '../map/next/wings/model';
import { piecesOf as rowsOfMap } from '../map/next/wings/pieces';
import { stateOf, sync, topOf } from '../map/next/wings/world';
import { looksIn } from '../side/thing';
import { newLooks } from '../told';
import { mergeAsks, verdictsOf } from '../home';
import { countOf, questionWords, seenFailures } from '../counts';
import { notInAuto, notStarted, stillWaits, waitsForReset } from '../night';

const css = readFileSync(new URL('../map/next/wings/values.css', import.meta.url), 'utf8');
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
// Where all stands when he comes to Home now.
const places = (s: ClientState, x: { been?: number; model?: Model; opened?: string[]; heard?: string[]; stand?: Places['results'] } = {}): Places => {
  const model = x.model ?? modelOf(s);
  const list = piecesOf(model, new Map(), new Set(x.opened ?? []));
  const visit = { came: NOW, been: x.been ?? NOW };
  return placesOf(model, { pieces: list, ended: homeNow(model, list, ago(0)).ended, looks: looksOnHome(model, new Set(x.heard ?? []), []), heard: new Set(x.heard ?? []), visit, laned: new Set(), stand: x.stand ?? [] });
};
const keysOf = (list: { p?: Piece | null; key: string }[]) => list.map((x) => x.p?.key ?? x.key);
const asked = (list: EndedRow[]) => list.map((x) => x.x.text);
const inTurn = (list: Piece[]) => list.filter((p) => p.waits.length).sort((a, b) => a.waits[0]!.turn - b.waits[0]!.turn);

describe('his chats', () => {
  it('has a place for each piece of work that he gave, and what others started belongs to it', () => {
    const { s } = day('asks');
    const list = pieces(s);
    expect(list.filter((p) => p.is !== 'rests').map((p) => `${p.name}: ${p.is}`).sort()).toEqual(['Arama sayfası neden yavaş: waits', 'Coordinator: works', 'Find the 214 missing returns: waits', 'Invoices as PDF: waits', 'Metric and imperial: waits', 'Move the photo upload to the new API: works', 'Read the invoice rules and say what is missing: works']);
    expect(piece(list, 'h-design')).toBeUndefined();
    // As on the map, in the list and in All projects (works() in map-data.ts): one that a chat only started for another job leads its own.
    const started = pieces(change(s, 'h-design', { parentId: null, found: 'claude_app', startedBy: { chatId: 'h-lead', name: 'Coordinator' } }));
    expect([piece(started, 'h-lead').chats, piece(started, 'h-design').chats].map((x) => x.includes('h-design'))).toEqual([false, true]);
    // One of a piece stays in it, whether he writes to it himself or it asks him: his answer and its question have a row there.
    const wrote = change(change(s, 'h-design', { state: 'finished_unread', step: null, agents: undefined, lookedAt: undefined }, { userAt: ago(9), orderAt: ago(9), orderBy: 'user', said: { text: 'The page has two columns now.', at: ago(2) }, answeredAt: ago(2) }), 'h-lead', { state: 'idle', step: null, agents: undefined });
    const all = pieces(change(wrote, 'h-front', { state: 'idle', waitingFor: null }));
    expect(piece(all, 'h-design')).toBeUndefined();
    expect(piece(all, 'h-lead').inside.map((x) => x.text).concat(piece(all, 'h-lead').out?.text ?? '')).toContain('The page has two columns now.');
    // Also while the piece goes on or asks him: its end can be days away. Not what it answered the chat that leads it.
    const answered = (x: ClientState) => places(x).results.filter((r) => r.inside).map((r) => [r.name, r.out!.text]);
    const goesOn = change(wrote, 'h-lead', { state: 'working', step: { text: 'Reading', since: ago(1) } });
    const own = [['Coordinator · Designer', 'The page has two columns now.']];
    expect([goesOn, change(wrote, 'h-lead', { screenWaits: 'Do you trust this folder?' })].map(answered)).toEqual([own, own]);
    expect(answered(change(goesOn, 'h-design', {}, { orderBy: 'chat' }))).toEqual([]);
    const read = places(change(goesOn, 'h-design', { lookedAt: ago(0) }), { stand: places(goesOn).results });
    expect(read.results.filter((r) => r.inside).map((r) => r.isNew)).toEqual([false]);
    const asks = piece(pieces(change(s, 'h-design', { screenWaits: 'Do you trust this folder?' })), 'h-lead');
    expect([asks.is, asks.waits.map((w) => [w.chat, w.who])]).toEqual(['waits', [['h-design', 'Designer']]]);
  });

  it('puts his trust in a project before all other questions, and says of the chats behind it that they wait', () => {
    const { s } = day('trust');
    const asked = change(s, 'h-rules', { state: 'asked_you', lastTurnAt: ago(50) });
    expect(inTurn(pieces(asked)).map((p) => p.key)).toEqual(['t-greeting', 't-orders', 't:t-five', 'h-rules']);
    const behind = piece(pieces(s), 't-tests');
    const at = places(s);
    expect([keysOf([...at.results, ...at.earlier, ...at.merge]).filter((key) => key.startsWith('t')), at.older]).toEqual([[], 0]); // no result: the lane says how many wait
    expect([behind.is, behind.out]).toEqual(['rests', expect.objectContaining({ text: 'Starts once you trust the project.', waits: true, isNew: false })]);
    // He removed the one that asks: until Undo is over it is hidden, and the next one asks.
    const hidden = new Set(['t-greeting']);
    const left = piecesOf(new Model(passedOn(s.app!, hidden), s.transcripts, hidden, NOW));
    expect(inTurn(left).flatMap((p) => p.waits.map((w) => `${p.key}: ${w.question}`))).toEqual(['t-tests: Trust the project help-bot?', 't-orders: Trust the project web-shop?', 't:t-five: Trust the project recipe-box?']);
  });

  it('says the whole question, what one can choose in his terminal, and what broke', () => {
    const list = pieces(day('asks').s);
    const [returns, pdf, units, slow] = ['h-returns', 't:t-pdf', 'h-units', 'h-slow'].map((key) => piece(list, key).waits[0]!);
    expect(returns!.question).toBe('What shall I do with the 214 returns that have no country?');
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

  it('a result that he opened stays where it is until he comes again; then it stands with the earlier ones, or with what is to be merged', () => {
    const { s } = day('back');
    const before = places(s);
    const keys = (at: Places) => [at.results, at.merge, at.earlier].map(keysOf);
    const [ids] = before.results.filter((r) => r.p?.key === 'h-ids');
    const read = (stand: Places['results'], x = s) => {
      const model = modelOf(x);
      const list = piecesOf(model, new Map(), new Set([ids!.key]));
      return placesOf(model, { pieces: list, ended: [], looks: [], heard: new Set(), visit: { came: NOW, been: NOW }, laned: new Set(), stand });
    };
    const now = read(before.results);
    expect(keys(now)).toEqual(keys(before));
    expect(now.results.filter((r) => !r.isNew).map((r) => r.key)).toEqual([ids!.key]);
    expect(now.results.find((r) => r.key === ids!.key)).toEqual({ ...ids!, isNew: false, out: { ...ids!.out!, isNew: false }, p: { ...ids!.p!, out: { ...ids!.out!, isNew: false } } }); // the same words, so the same height
    const later = read([]);
    expect([keysOf(later.results).includes('h-ids'), keysOf(later.earlier)[0]]).toEqual([false, 'h-ids']);
    // The branch of a task still has to be merged, or has something that he may not have heard.
    const full = day('rows').s;
    const [model, opened] = [modelOf(full), new Set(places(full).results.map((r) => r.key))];
    const git = new Map(mergeAsks(model).filter((a) => a.taskId === 't-start').map((a) => [a.key, { step: 'ready', way: 'merge' }]));
    const list = piecesOf(model, git as never, opened);
    const at = placesOf(model, { pieces: list, ended: [], looks: [], heard: new Set(), visit: { came: NOW, been: NOW }, laned: new Set(), stand: [] });
    expect([keysOf(at.merge), at.results]).toEqual([['t:t-start', 't:t-limits'], []]);
  });

  const agents = (...all: [ChatAgent['state'], endedMin?: number, result?: string][]): ChatAgent[] =>
    all.map(([state, min = 5, result], i) => ({ id: `x${i}`, parentId: null, callId: `x${i}`, name: `Part ${i + 1}`, kind: 'Explore', state, step: null, startedAt: ago(50), endedAt: state === 'working' ? null : ago(min), result }));

  it('says how far a piece at work is: its chats, its agents and its short questions, and never how many agents finished', () => {
    const { s } = day('work');
    const far = (x: ClientState, key: string) => piece(pieces(x), key).far.more.map((y) => (y.failed ? `! ${y.says}` : y.says));
    expect(far(s, 'h-lead')).toEqual(['2 of 3 chats at work', '11 agents at work']);
    expect(far(change(s, 'h-rules', { agents: agents(['done'], ['done'], ['working']) }), 'h-rules')).toEqual(['1 agent at work']);
    const { s: asks } = day('asks');
    const done = { said: { text: 'All is built.', at: ago(4) }, answeredAt: ago(4), asks: undefined };
    const [lead, code] = ['h-pdf-lead', 'h-pdf-code'];
    const works = change(asks, lead, { state: 'working', step: { text: 'Reading', since: ago(1) } });
    expect(far(change(works, code, { state: 'idle' }, done), 't:t-pdf')).toEqual(['1 of 2 chats at work, 1 finished']);
    expect(far(change(change(asks, lead, { state: 'idle' }, done), code, { state: 'idle' }, done), 't:t-pdf')).toEqual(['Both chats finished']);
    // What a command of it asks another model is no chat of the piece. One alone is not said.
    const question = (i: number, x: Partial<Chat>): Chat => ({ ...s.app!.chats.find((c) => c.id === 'h-rules')!, id: `q${i}`, name: `Question ${i}`, found: 'command', closedAt: null, parentId: 'h-rules', accountId: 'acc-gemini', state: 'idle', step: null, words: { seq: 2, orderAt: ago(9), answeredAt: ago(5) }, ...x });
    const with_ = (...all: Partial<Chat>[]) => far(all.reduce<ClientState>((x, y, i) => reduce(x, { type: 'chat', chat: question(i, y) }), s), 'h-rules');
    const runs = { state: 'working' as const, words: { seq: 1, orderAt: ago(2) } };
    expect(with_({}, {}, runs)).toEqual(['3 questions to Gemini: 1 at work, 2 answered']);
    expect(with_({}, {})).toEqual(['2 questions to Gemini, all answered']);
    expect(with_({})).toEqual([]);
    // One that a command opened in a terminal is no chat of his either, until he writes to it.
    const run = (words: Partial<ChatWords>) => piece(pieces(reduce(s, { type: 'chat', chat: question(7, { found: 'terminal', parentId: 'gone', words: { seq: 2, orderAt: ago(9), orderBy: 'user', answeredAt: ago(5), ...words } }) })), 'q7');
    expect([run({}), run({ hisAt: ago(9) })?.key]).toEqual([undefined, 'q7']);
    expect(questionWords([question(0, {}), question(1, runs), question(2, { state: 'crashed' })], () => 'gemini')).toMatchObject([{ says: '3 questions to Gemini: 1 at work, 1 answered', failed: '1 failed' }]);
  });

  it('says the step of the plan of the chat that leads first, and of when that is once it is old', () => {
    const { s } = day('work');
    const far = (min: number, x: Partial<Chat> = {}) => piece(pieces(change(s, 'h-rules', { plan: { steps: [{ text: 'Read the rules', state: 'done' }, { text: 'Look at the last three', state: 'now' }], at: ago(min), callId: 'p' }, ...x }, { userAt: ago(24), orderAt: ago(24) })), 'h-rules').far.more[0]?.says;
    expect([far(3), far(12)]).toEqual(['Step 2 of 2: Look at the last three', `Step 2 of 2: Look at the last three (plan of ${clock(ago(12), NOW)})`]);
    expect(far(3, { state: 'idle', step: null })).toBeUndefined();
  });

  it('says of two pieces that one helps the other, until he writes to it himself', () => {
    const { s } = day('work');
    const order = { id: 'm1', from: 'h-rules', to: 'h-photos', kind: 'ask' as const, text: 'Which size do the photos have?', replyTo: null, status: 'delivered' as const, reason: null, at: ago(3) };
    const helped = reduce(s, { type: 'message', message: order });
    const says = (x: ClientState) => ['h-rules', 'h-photos'].map((key) => piece(pieces(x), key).far.more.at(-1)?.says);
    expect(says(helped)).toEqual(['Move the photo upload to the new API helps', 'Helps Read the invoice rules and say what is missing']);
    expect(says(change(helped, 'h-photos', {}, { userAt: ago(1) }))).toEqual([undefined, undefined]);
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
    // Another chat wrote to it since: that is no look of his. A row says it, and a lane too.
    const wrote = change(s, 'h-design', { agents: three, agentsFrom: ago(2) });
    const says = (x: ClientState) => places(x).work.find((r) => r.key === 'h-lead')?.p.far.agents?.says;
    expect([says(wrote), says(change(wrote, 'h-design', { lookedAt: ago(1) }))]).toEqual(['3 agents failed', undefined]);
    // In a result that he opens now the line stays, so that no row moves.
    const result = (x: ClientState, stand?: Places['results']) => places(x, { stand }).results.find((r) => r.p?.key === 'h-rules');
    const rests = change(s, 'h-rules', { state: 'finished_unread', step: null, unread: true, agents: three }, { answeredAt: ago(1), said: { text: 'All 14 rules are covered.', at: ago(1) } });
    const read = change(rests, 'h-rules', { state: 'idle', unread: false, lookedAt: ago(0) });
    expect([result(rests), result(read, places(rests).results)].map((r) => [r?.isNew, r?.p?.far.agents?.says])).toEqual([[true, '3 agents failed'], [false, '3 agents failed']]);
    expect(wordsOf(rowOf(drawn(change(wrote, 'h-lead', { screenWaits: 'Do you trust this folder?' }), ago(0)), 'lane:h-lead'))).toContain('3 agents failed');
    // Its tab goes by the same, also after a restart: all that ended before it are of an earlier order then.
    const restarted = (x: ClientState) => change(x, 'h-rules', { agentsFrom: ago(3) });
    const tab = (x: ClientState) => taskWords(modelOf(x), [modelOf(x).chat('h-rules')!]);
    const both = (x: ClientState) => [tab(x).sign, tab(x).short, piece(pieces(x), 'h-rules').far.agents?.says];
    const [red, calm] = [['problem', 'Finished, 3 agents failed', '3 agents failed'], ['done', 'Finished', undefined]];
    expect([rests, restarted(rests), read, restarted(read)].map(both)).toEqual([red, red, calm, calm]);
    // The engine keeps that he looked, also when nothing else there is unread.
    expect([rests, read].map((x) => readNow([{ ...x.app!.chats.find((c) => c.id === 'h-rules')!, state: 'idle', unread: false }], 'h-rules', true))).toEqual([['h-rules'], []]);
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
  const at = places(s);
  expect(at.results.map((x) => x.out?.text)).toContain('Three tests fail on main.');
  expect([asked(at.fresh), at.fresh[0]!.only]).toEqual([['May I clean the old logs?'], false]);
  // The same when it failed after it: its lane stands beside the question.
  const broke = change(s, 'h-hello', { state: 'crashed' }, { failed: { text: 'It broke.', at: ago(4) } });
  const after = places(broke);
  expect([keysOf(Object.values(after.lanes)), asked(after.fresh)]).toEqual([['h-hello'], ['May I clean the old logs?']]);
  expect(piece(pieces(broke), 'h-hello').waits).toMatchObject([{ is: 'failed', at: ago(4) }]);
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

  it('the newest words of the piece stand in its row, with who said them when that is not the one who leads', () => {
    const { s } = day('work');
    const p = piece(pieces(change(s, 'h-design', {}, { said: { text: 'The page holds.', at: ago(0) }, answeredAt: ago(0) })), 'h-lead');
    expect([p.chatId, p.says, p.by]).toEqual(['h-lead', 'The page holds.', 'Designer']);
  });

  it('a chat at work without a word since its order says what it does, else since when it works, and never that it said nothing', () => {
    const { s } = day('work');
    const says = (x: Partial<Chat>, words: Partial<ChatWords> = {}) => piece(pieces(change(s, 'h-rules', x, { orderAt: ago(1), ...words })), 'h-rules').says;
    expect(says({ step: { text: 'Reading night.log', since: ago(0) } })).toBe('Reading night.log');
    expect(says({ step: null })).toBe(`Started ${clock(ago(1), NOW)}`);
    expect(says({ step: null }, { orderAt: ago(5) })).toMatch(/^11 of the 14 rules/);
  });
});

describe('the first lines', () => {
  const of = (s: ClientState, since: string, offline = false) => {
    const model = modelOf(s, offline);
    const h = homeNow(model, piecesOf(model), since);
    return [h.title, ...h.lines];
  };

  it('says who waits, and below it only what he would not expect', () => {
    const [asks, back] = [day('asks'), day('back')];
    expect(of(asks.s, asks.since)).toEqual(['4 chats need you']);
    expect(of(back.s, back.since)).toEqual(['No chat asks you']);
    expect(of(asks.s, asks.since, true)).toEqual(['Not connected', 'What stands here is from before. What the chats do now is not known.']);
  });
});

const drawn = (s: ClientState, since: string, more: object = {}, model = modelOf(s)) => {
  const none = () => {};
  return renderToStaticMarkup(createElement(HomeNew, { model, conn: {} as never, since, noAccount: null, opened: null, side: 700, covered: 0, onOpen: none, onMap: none, onAll: none, onAct: none, onMerges: none, ...more }));
};

const rowOf = (html: string, item: string) => html.split(/(?=<li class="cw-row"|<h[12])/).find((x) => x.startsWith('<li') && x.includes(`data-item="${item}`)) ?? '';
const wordsOf = (html: string) => html.replace(/<[^>]+>/g, '|').split('|').filter(Boolean);

it('says since when it waits only where that is known: of who was cut off since the quit, of a question on its own screen nothing, and that comes after who is known to wait', () => {
  const { s, since } = day('asks');
  // It said something 11 minutes ago, got an order, and the app quit a minute ago.
  const quit = change(s, 'h-rules', { state: 'finished_unread', step: null, lastTurnAt: ago(11) }, { said: { text: 'All 14 rules are covered.', at: ago(11) }, answeredAt: ago(11) });
  const cut = { ...quit, transcripts: { ...quit.transcripts, 'h-rules': [{ chatId: 'h-rules', seq: 1, at: ago(1), item: { type: 'note' as const, text: APP_QUIT } }] } };
  expect(rowOf(drawn(cut, since), 'lane:h-rules')).toContain(`>Cut off ${clock(ago(1), NOW)}</time>`);
  // Its last turn ended long before the others began to ask.
  const screen = change(s, 'h-photos', { screenWaits: 'It asks for your permission on its screen.', step: null, lastTurnAt: ago(50) });
  expect(inTurn(pieces(screen)).map((p) => [p.key, p.waits[0]!.at])).toEqual([['t:t-pdf', ago(2)], ['h-units', ago(19)], ['h-returns', ago(6)], ['h-photos', null], ['h-slow', ago(11)]]);
  expect(rowOf(drawn(screen, since), 'lane:h-photos')).toMatch(/>Asks you<\/span>/);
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

it('while the app is not connected no result has a sign that says how it ended', () => {
  const { s, since } = day('back');
  const signs = (offline: boolean) => new Set([...drawn(s, since, {}, modelOf(s, offline)).matchAll(/class="cw-sign" data-is="(\w+)"[^>]*aria-label="([^"]*)"/g)].map((m) => `${m[1]} ${m[2]}`));
  expect([signs(false).has('failed Failed'), signs(false).has('done Finished'), signs(true)]).toEqual([true, true, new Set(['unknown Not known'])]);
});

it('a chat that failed has a lane until he presses Seen, and then stands with the earlier results, still as failed', () => {
  const { s, since } = day('asks');
  expect(wordsOf(rowOf(drawn(s, since), 'lane:h-slow'))).toEqual(expect.arrayContaining(['Restart', 'Seen']));
  const seen = new Model(s.app!, s.transcripts, new Set(), NOW, s.answered, false, s.app!.chats.flatMap((c) => (c.id === 'h-slow' ? [troubleOf(c)!] : [])));
  const at = places(s, { model: seen });
  expect([at.lanes['h-slow'], keysOf(at.results).includes('h-slow'), at.earlier.find((r) => r.p?.key === 'h-slow')?.out?.is]).toEqual([undefined, false, 'failed']);
});

it('a task that git calls ready is not called so while another chat of it is at its limit', () => {
  const { s: held, since } = day('held');
  const s = change(change(held, 'h-code', { state: 'idle', lastTurnAt: ago(21) }), 'h-reader', { state: 'account_limit', limitResetsAt: null });
  git.says = new Map(mergeAsks(modelOf(s)).map((a) => [a.key, { step: 'ready', way: 'merge' }]));
  const row = rowOf(drawn(s, since), 'piece:t:t-voucher');
  git.says = new Map();
  expect(row).toContain('used up');
  expect(row).not.toMatch(/<time|Ready to merge/); // beside who is at a limit a time reads as how long it is there
});

it('the accounts are set up at the first start and in Settings, not beside work', () => {
  const { s, since } = day('asks');
  const setUp = (x: ClientState) => drawn({ ...x, app: { ...x.app!, setup: { ...x.app!.setup!, completedAt: null } } }, since).includes('>Set up accounts<');
  expect([setUp(s), setUp({ ...s, app: { ...s.app!, chats: [], tasks: [] } })]).toEqual([false, true]);
});

it('who is at its limit, or silent and he knows it, has no card and is not at work: each stands under its own head, with until or since when', () => {
  const { s: work, since } = day('work');
  const limit = (x: ClientState, id: string, limitResetsAt: string | null) => change(x, id, { state: 'account_limit', step: null, limitResetsAt });
  const s = change(limit(limit(work, 'h-rules', ago(-120)), 'h-photos', null), 'h-deleted', { state: 'working', step: null, quietSince: ago(14) });
  const seen = [troubleOf(s.app!.chats.find((c) => c.id === 'h-deleted')!)!];
  const model = new Model(s.app!, s.transcripts, new Set(), NOW, s.answered, false, seen);
  const list = piecesOf(model);
  const { lanes, work: atWork, limit: held, silent } = places(s, { model });
  const says = (of: { p: Piece }[]) => of.map(({ p }) => [p.chatId, p.says]).sort();
  expect([inTurn(list), lanes, keysOf(atWork)]).toEqual([[], {}, ['h-lead']]);
  expect([says(held), says(silent)]).toEqual([[['h-photos', 'Used up'], ['h-rules', `Used up until ${clock(ago(-120), NOW)}`]], [['h-deleted', `Silent since ${clock(ago(14), NOW)}`]]]);
  const html = drawn(s, since, {}, model);
  expect([...html.matchAll(/<h2[^>]*>([^<]*)/g)].map(([, x]) => x!.trim())).toEqual(['At work', 'Used up', 'Silent', 'Earlier results']);
  expect(rowOf(html, 'piece:h-photos')).toMatch(/<button[^>]*>Move to Claude Work<\/button>/);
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

it('what one chat of a task answered him stands among the results while another one is at its limit, and is no result of that one', () => {
  const { s } = day('asks');
  const both = s.app!.chats.filter((c) => c.taskId === 't-pdf');
  const [first, other] = both.map((c) => c.id) as [string, string];
  const answer = (x: ClientState, id: string) => change(x, id, { state: 'idle', step: null, unread: true, lookedAt: undefined }, { userAt: ago(30), answeredAt: ago(5), orderBy: 'user', said: { text: 'The invoice has all its lines.', at: ago(5) }, asks: undefined });
  const held = change(answer(answer(s, first), other), first, { state: 'account_limit', limitResetsAt: ago(-60) });
  const p = piece(pieces(held), 't:t-pdf');
  expect([p.is, p.out, places(held).results.filter((x) => x.p?.key === p.key).map((x) => [x.out!.text, x.out!.thing])]).toEqual(['limit', null, [['The invoice has all its lines.', { kind: 'chat', id: other }]]]);
});

it('every chat that waits has a lane that is open, and no Allow before its command was seen to fit', () => {
  const { s, since } = day('asks');
  const buttons = (item: string) => wordsOf(rowOf(drawn(s, since), `lane:${item}`)).filter((x) => ['Allow', 'Deny', 'Read all of it', 'Do not allow', 'Restart', 'Seen', 'Write an answer', 'Skip'].includes(x));
  expect([buttons('h-pdf-code'), buttons('h-slow'), buttons('h-units')]).toEqual([['Read all of it', 'Do not allow'], ['Restart', 'Seen'], []]);
  expect(wordsOf(rowOf(drawn(s, since), 'lane:h-units'))).toEqual(expect.arrayContaining(['Which one is the default for a new user?', 'It waits in your terminal. Answer it there.']));
});

it('says that others wait for what a chat asks only from two on', () => {
  const { s, since } = day('asks');
  const waiting = (...ids: string[]) => wordsOf(rowOf(drawn(ids.reduce((x, id) => change(x, id, { state: 'waiting_for_chat', waitingFor: 'h-returns' }), s), since), 'lane:h-returns')).filter((x) => x.endsWith('for this.'));
  expect([waiting('h-rules'), waiting('h-rules', 'h-photos')]).toEqual([[], ['Two chats wait for this.']]);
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
  const news = (x: ClientState) => [...places(x).results, ...places(x).earlier].flatMap((r) => (r.out?.thing.kind === 'chat' ? [r.out.thing.id] : []));
  for (const x of [s, two]) expect(news(x).filter((id) => id.startsWith('h-ends'))).toEqual([]);
  const seen = change(s, 'h-ends', {}, { ends: undefined });
  expect(home(seen).ended.map((x) => x.chatId)).toEqual(['h-ends-tr']);
  expect(news(seen)).toContain('h-ends');
});

describe('a suggested task', () => {
  const { s, since } = day('suggested');
  const task = s.app!.tasks[0]!;
  const add = (to: ClientState, ...list: Partial<Task>[]) => list.reduce((x, t, i) => reduce(x, { type: 'task', task: { ...task, id: `t-more${i}`, name: `More ${i}`, ...t } }), to);
  const home = (x: ClientState) => homeNow(modelOf(x), pieces(x), since);
  const card = (x: ClientState, more = {}) => rowOf(drawn(x, since, more), 'lane:t:t-parcel');

  it('waits for him with who suggests it and why, until he starts or dismisses it', () => {
    expect([home(s).title, home(s).asks]).toEqual(['1 suggested task waits for you', true]);
    const html = card(s);
    for (const x of ['Suggested by Customers pay', 'Two faults in src/price.js: 1. Exactly 1 kg', 'on a new branch from the newest main.', '>Start<', '>Dismiss<']) expect(html).toContain(x);
    expect(card(s, { starting: new Set(['t-parcel']) })).toContain('>Starting…<');
    expect(card(add(s, { id: 't-parcel', name: task.name, reason: null, suggestedBy: 'gone' }))).toMatch(/>Suggested task<.*>It gave no reason\.</s);
    for (const status of ['open', 'dismissed'] as const) {
      const over = add(s, { id: 't-parcel', status });
      expect([home(over).title, home(over).asks, card(over)]).toEqual(['No chat asks you', false, '']);
    }
  });

  it('stands after who asks and before what failed', () => {
    const x = add(day('asks').s, { createdAt: ago(1) }, { createdAt: ago(5), suggestedBy: 'h-pdf-lead' }, { createdAt: ago(3) });
    expect(inTurn(pieces(x)).map((p) => p.key)).toEqual(['t:t-pdf', 'h-units', 'h-returns', 't:t-more1', 't:t-more2', 't:t-more0', 'h-slow']);
    expect([home(x).title, home(add(change(s, 'h-know', { state: 'asked_you' }), {})).title]).toEqual(['4 chats and 3 suggested tasks need you', '1 chat and 2 suggested tasks need you']);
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

  it('says in the morning what it did, from the first time he comes back, and under Noticed until he opened it', () => {
    const on = `Night mode is on since ${clock(of.since!)}.`;
    const says = (n: Partial<NightMode>, tasks = night.s.app!.tasks) => words(with_(night.s, { night: { ...of, ...n }, tasks })).night.replace('since yesterday, ', 'since ');
    expect(says({})).toBe(`${on} It started 2 suggested tasks. Without it, the app would also have asked you 5 times.`);
    expect(says({ asks: 0 })).toBe(`${on} It started 2 suggested tasks.`);
    expect(says({ asks: 1 }, [])).toBe(`${on} Without it, the app would have asked you 1 time.`);
    expect(says({ asks: 0 }, [])).toBe(`${on} Without it, the app would have asked you nothing.`);
    expect(words(night.s, ago(20 * 60)).night).toBe(''); // he has not been away since he turned it on

    const rows = words(night.s).noticed;
    expect(rows.map((x) => [x.name, x.says, x.thing.kind]).sort((a, b) => a[1]!.localeCompare(b[1]!))).toEqual([
      ['Implementer', 'It started 230 agents in one turn, and Night mode let it go on.', 'chat'],
      ['Say the zone on the parcel label', 'Night mode started it. Implementer suggested it.', 'task'],
      ['Fix parcel price at weight boundaries', 'Night mode started it. Implementer suggested it.', 'task'],
      ['Implementer, Reviewer', 'They wrote each other 140 messages, and Night mode let them go on.', 'talk'],
      ['Implementer, Reviewer, Price rounding', 'They wrote each other 180 messages, and Night mode let them go on.', 'chat'],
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
});

describe('what the app noticed', () => {
  const { s, since } = day('noticed');
  const noticed = (x: ClientState, opened: string[] = [], offline = false) => homeNow(modelOf(x, offline), [], since, new Set(opened)).noticed;
  const app = (more: Partial<AppState>): ClientState => ({ ...s, app: { ...s.app!, ...more } });
  const [pair, main] = s.app!.sameWork!;
  const agents = s.app!.chats.find((c) => c.id === 'n-dead')!.agents!;
  const alone = s.app!.tasks.map((t) => ({ ...t, meanwhile: undefined })); // nobody outside this app is at their files

  it('says it in at most three quiet lines, the newest first whatever kind it is, and counts and asks nothing', () => {
    const all = noticed(s);
    expect(all.map((x) => x.since)).toEqual(all.map((x) => x.since).sort().reverse());
    const kind = (x: { key: string }) => ['busy', 'meanwhile', 'same', 'silent'].indexOf(x.key.split(' ')[0]!);
    expect([...all].sort((a, b) => kind(a) - kind(b) || a.since.localeCompare(b.since)).map((x) => [x.name, x.says, x.project, x.thing])).toEqual([
      ['Faster order search', 'Busy without progress. Search implementer ran the same command 14 times with the same result: npm test.', 'web-shop', { kind: 'task', id: 't-search' }],
      ['Refund flow', "mira-k's pull request would conflict · #214 Round refunds once, at the end", 'web-shop', { kind: 'task', id: 't-refund' }],
      ['Refund flow, Faster order search', 'Both changed price.js. Neither is merged yet.', 'web-shop', { kind: 'task', id: 't-refund' }],
      ['Prices with VAT, Refund flow', 'Both changed the same 2 files: mail.js, refunds.js. The first one did it in the main folder.', 'web-shop', { kind: 'chat', id: 'n-vat' }],
      ['Find code that nobody uses', '3 agents silent for more than 6 min.', 'recipe-box', { kind: 'silent', chatId: 'n-dead' }],
    ]);
    const html = drawn(s, since);
    expect(html).toMatch(/<h1>No chat asks you</);
    expect([...html.matchAll(/data-item="noticed:.*?<\/li>/gs)].map(([x]) => /cw-sign" data-is="(\w+)"/.exec(x)![1])).toEqual(['open', 'open', 'open']);
    expect(html).toMatch(/>2 more<.*Earlier results/s);
  });

  it('has the words for more files and for one folder', () => {
    const x = { ...pair!, files: ['a/one.ts', 'b/two.ts', 'c/three.ts'], fileCount: 3 };
    const words = (more: Partial<AppState>) => noticed(app({ progress: [], tasks: alone, chats: s.app!.chats.map((c) => ({ ...c, agents: undefined })), ...more })).map((n) => [n.name, n.says]);
    expect(words({ sameWork: [x] })).toEqual([['Refund flow, Faster order search', 'Both changed the same 3 files: one.ts, two.ts, three.ts. Neither is merged yet.']]);
    expect(words({ sameWork: [{ ...x, kind: 'folder' }] })).toEqual([['Refund implementer, Search implementer', 'Both write in the same folder at the same time: one.ts, two.ts, three.ts.']]);
  });

  it('names a pull request whose checks failed or where somebody asked for changes, and not again once he opened that task', () => {
    const [t, ...rest] = alone.filter((x) => x.status === 'open');
    const failed = { of: 'c1 a', count: 2, at: ago(9) };
    const asks = { of: 'R1', by: ['mira-k'], at: ago(8) };
    const lines = (pullNews: object | undefined, opened: string[] = []) =>
      noticed(reduce(s, { type: 'snapshot', state: { ...s.app!, progress: [], sameWork: [], chats: [], tasks: [{ ...t!, name: 'Short answers', pull: { repo: 'demo/app', number: 212 }, ...(pullNews ? { pullNews: { at: ago(1), failed: null, asks: null, now: true, checks: { count: 2, running: 0, asks: 0, passed: 2, unclear: 0, unread: false }, comments: 0, needsReview: false, draft: false, ...pullNews } } : {}) }, ...rest] } }), opened);
    const [line, ...more] = lines({ failed, asks });
    expect(more).toEqual([]);
    expect([line!.name, line!.says, line!.thing, line!.since]).toEqual(['Short answers', '2 checks of pull request 212 failed.', { kind: 'task', id: t!.id }, failed.at]);
    expect(lines({ asks }).map((x) => x.says)).toEqual(['mira-k asked for changes in pull request 212.']);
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
    expect([line!.name, line!.says, line!.thing]).toEqual(['Prices with VAT', '“npm test” failed 3 times in a row', { kind: 'chat', id: 'n-vat', seq: 12 }]);
    expect(noticed(with_({ ...one, times: 4 }, two), [openedAs(line!)]).map((x) => x.says)).toEqual(['A push with force: git push -f']);
  });

  it('puts what went wrong of one kind in a chat in one row, whose "I know" is only for what it shows, and keeps it as long as the engine does', () => {
    const skip = (i: number) => ({ id: `t${i}`, kind: 'taken' as const, how: 'skip' as const, what: `it.skip('part ${i}')`, since: ago(6000 - i), seq: i, ...(i === 5 ? { agent: { callId: 'a', name: 'Fixer' } } : {}) });
    const x = change(app({ progress: [], sameWork: [], tasks: alone }), 'n-vat', { watched: [1, 2, 3, 4, 5].map(skip) });
    const [row, ...others] = noticed(x).filter((n) => n.watched);
    expect([others, row!.watched]).toEqual([[], { chatId: 'n-vat', ids: ['t5', 't4', 't3'] }]);
    expect(row!.says).toBe("Agent Fixer: A test was switched off: it.skip('part 5') · A test was switched off: it.skip('part 4') · A test was switched off: it.skip('part 3') · 2 more");
    const html = rowOf(drawn(x, since), 'noticed:watched n-vat taken');
    expect([wordsOf(html).at(-1), countOf(modelOf(x))]).toEqual(['I know', countOf(modelOf(app({ progress: [], sameWork: [], tasks: alone })))]);
  });

  it('goes by itself once it is not true any more, and says nothing of what is not known', () => {
    const kinds = (x: ClientState, offline = false) => noticed(x, [], offline).map((n) => n.key.split(' ')[0]).sort();
    expect(kinds(s)).toEqual(['busy', 'meanwhile', 'same', 'same', 'silent']);
    expect(kinds(app({ tasks: alone }))).toEqual(['busy', 'same', 'same', 'silent']);
    expect(kinds(app({ progress: s.app!.progress!.map((p) => ({ ...p, stalled: null })) }))).toEqual(['meanwhile', 'same', 'same', 'silent']);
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

describe('Seen at what the app noticed', () => {
  const { s, since } = day('noticed');
  const model = (more: Partial<AppState>) => modelOf({ ...s, app: { ...s.app!, ...more } });
  const kinds = (m: Model, away: Away) => homeNow(m, [], since, new Set(), undefined, away).noticed.map((x) => x.key.split(' ')[0]);
  const all = homeNow(modelOf(s), [], since).noticed.reduce<Away>(putAway, []);
  const refund = s.app!.tasks.find((t) => t.id === 't-refund')!;
  const with_ = (x: Partial<Task>) => model({ tasks: s.app!.tasks.map((t) => (t.id === refund.id ? { ...t, ...x } : t)) });

  it('puts the matter away for good: another commit, file or message is the same one', () => {
    expect(kinds(modelOf(s), all)).toEqual([]);
    const { meanwhile } = refund;
    const more = { ...meanwhile!, base: { ...meanwhile!.base!, commitCount: 201, news: { of: ['commit c1', 'commit c2', 'commit c3'], at: ago(0) } } };
    expect(kinds(with_({ meanwhile: more }), all)).toEqual([]);
    expect(kinds(model({ sameWork: s.app!.sameWork!.map((x) => ({ ...x, files: [...x.files, 'src/new.js'] })) }), all)).toEqual([]);
  });

  it('comes back for a first conflict, a new standstill, other silent agents, and a check that fails again after all had passed', () => {
    const { meanwhile } = refund;
    const calm = { ...meanwhile!, pulls: meanwhile!.pulls.map((x) => ({ ...x, conflict: 'no' as const })) };
    const before = homeNow(with_({ meanwhile: calm }), [], since).noticed.reduce<Away>(putAway, []);
    expect([kinds(with_({ meanwhile: calm }), before), kinds(modelOf(s), before)]).toEqual([[], ['meanwhile']]);
    expect(kinds(model({ progress: s.app!.progress!.map((x) => ({ ...x, stalled: { ...x.stalled!, since: ago(9) } })) }), all)).toEqual(['busy']);
    expect(kinds(model({ chats: s.app!.chats.map((c) => (c.id === 'n-dead' ? { ...c, agents: c.agents!.map((a) => ({ ...a, id: `${a.id}x` })) } : c)) }), all)).toEqual(['silent']);

    const pull = (failed: boolean, of = 'c1 a') => with_({ meanwhile: undefined, pull: { repo: 'demo/app', number: 212 }, pullNews: { at: ago(1), failed: failed ? { of, count: 1, at: ago(1) } : null, asks: null, now: true, checks: { count: 2, running: 0, asks: 0, passed: 2, unclear: 0, unread: false }, comments: 0, needsReview: false, draft: false } });
    const put = homeNow(pull(true), [], since).noticed.filter((x) => x.key.startsWith('pull')).reduce<Away>(putAway, all);
    expect(kinds(pull(true, 'c2 b'), forgets(put, pull(true)))).toEqual([]);
    const passed = forgets(put, pull(false));
    expect([kinds(pull(false), passed), kinds(pull(true, 'c3 c'), passed)]).toEqual([[], ['pull']]);
  });

  it('goes by itself after three days', () => {
    expect(kinds(model({ progress: [], tasks: [], chats: [], sameWork: s.app!.sameWork!.map((x) => ({ ...x, since: ago(3 * 24 * 60 + 1) })) }), [])).toEqual([]);
  });
});

it('a chat that waits in its terminal says so and leads there', () => {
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
  expect([work.is, work.by]).toEqual(['works', expect.stringMatching(/^(Dialog|Side panel)$/)]);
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
    return [p.is, [p.by, p.says].filter(Boolean).join(': '), p.chatId];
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
    const at = places(x);
    return [[...at.fresh, ...at.ended].map((e) => e.x.chatId), [...at.results, ...at.earlier].filter((r) => r.out?.thing.kind === 'pair').length];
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
  const rows = (list = looks, opened: string[] = [], open: string | null = null) => looksOnHome(withLooks(list), new Set(opened), open ? [open] : []);
  const [autumn, greet] = looks as [BranchLook, BranchLook];

  it('has a row until he opened its page, and as long as that page is open', () => {
    expect(rows().map((x) => [x.id, x.text, x.more, x.name, x.merged])).toEqual([
      ['l-autumn', 'Only the first 20 of the 214 prices were compared with the new list.', 1, 'Autumn prices', autumn.merged],
      // An agent's own words stand in quote marks.
      ['l-greet', '“Not tried on a phone: I only read the texts.”', 0, 'Shorter greetings', null],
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
    expect(rows([later, autumn]).map((x) => x.id)).toEqual(['l-later']);
    expect(rows([{ ...later, findings: [] }, autumn])).toEqual([]);
    expect(rows([{ ...later, state: 'asking', findings: [] }, autumn]).map((x) => x.id)).toEqual(['l-autumn']);
  });

  // Each finding of the state, wherever its chat is: at rest, at work, asking, closed or in another piece.
  it('stands on Home exactly once, in the row of its piece or in one of its own, and in no count', () => {
    const state = (x: ClientState) => reduce(x, { type: 'branch_looks', list: s.app!.branchLooks! });
    const chats = (f: (c: Chat) => Partial<Chat> | null) => state({ ...s, app: { ...s.app!, chats: s.app!.chats.flatMap((c) => (c.id === 'o-greet' ? (f(c) ? [{ ...c, ...f(c)! }] : []) : [c])) } });
    const states: Record<string, ClientState> = {
      'at rest': state(s),
      'at work': chats(() => ({ state: 'working', step: { text: 'Reading', since: ago(1) } })),
      'at its limit': chats(() => ({ state: 'account_limit', limitResetsAt: null })),
      asking: chats(() => ({ screenWaits: 'Do you trust this folder?' })),
      failed: chats(() => ({ state: 'crashed' })),
      closed: chats(() => null),
      'behind his trust': chats(() => ({ state: 'starting', asksTrust: { since: ago(1), first: false } })),
      'in the piece of another': chats(() => ({ parentId: 'h-rules', state: 'idle' })),
      'ended with a question': chats((c) => ({ words: { ...c.words!, ends: { id: 'e', text: 'Shall I merge it?', at: c.words!.answeredAt!, over: true } } })),
      'read by him': chats(() => ({ lookedAt: ago(0) })),
    };
    for (const [name, x] of Object.entries(states)) {
      const open = newLooks(modelOf(x), new Set()).map((l) => l.id).sort();
      const at = places(x);
      const shown = [...Object.values(at.lanes), ...at.fresh, ...at.work, ...at.limit, ...at.silent, ...at.results, ...at.merge, ...at.ended, ...at.earlier].flatMap((r) => r.looks.map((l) => l.id)).sort();
      expect([name, shown]).toEqual([name, open]);
      expect(open).toHaveLength(3);
    }
    const none = piecesOf(withLooks([]), new Map(), new Set());
    expect(piecesOf(modelOf(s), new Map(), new Set()).map((p) => [p.key, p.is])).toEqual(none.map((p) => [p.key, p.is]));
    expect(countOf(modelOf(s))).toEqual(countOf(withLooks([])));
    expect(places(states.closed!).results.find((r) => !r.p)).toMatchObject({ name: 'Shorter greetings', isNew: true });
    // Also when no chat is left in the app.
    const nobody = { ...states.closed!, app: { ...states.closed!.app!, chats: [], tasks: [] } };
    expect(drawn(nobody, ago(60)).match(/You may not have heard:/g)).toHaveLength(3);
  });

  it('has at most two lines in a row, the newest first, and one that opens the page with all of them', () => {
    const six = Array.from({ length: 6 }, (_, i): BranchLook => ({ ...greet, id: `l${i}`, branch: `b${i}`, remote: `origin/b${i}`, at: ago(10 + i), findings: Array.from({ length: i === 0 || i === 5 ? 2 : 1 }, (_, j) => ({ ...greet.findings[0]!, id: `f${i}${j}`, text: `Open ${i}${j}.` }) as BranchLook['findings'][number]) }));
    for (const chat of [{ state: 'working', step: { text: 'Reading', since: ago(1) } }, { state: 'crashed' }, {}] as Partial<Chat>[]) {
      const row = (list: BranchLook[]) => wordsOf(rowOf(drawn(reduce(change(s, 'o-greet', chat), { type: 'branch_looks', list }), ago(600)), chat.state === 'crashed' ? 'lane:o-greet' : chat.state ? 'piece:o-greet' : 'row:')).join(' ').match(/“Open \d\d|· \d more|\d+ more things? you may/g);
      expect(row([...six].reverse())).toEqual(['“Open 00', '· 1 more', '“Open 10', '5 more things you may']);
      expect(row(six.slice(0, 2))).toEqual(['“Open 00', '· 1 more', '“Open 10']);
      expect(row(six.slice(0, 3))?.at(-1)).toBe('1 more thing you may');
    }
    const model = withLooks(six);
    const page = pageOf(looksOnHome(model, new Set(), []));
    expect(page).toEqual({ kind: 'told', chatId: 'o-greet', look: 'l0', with: ['l1', 'l2', 'l3', 'l4', 'l5'] });
    // All stand there as long as it is open, also when he comes back to Home.
    expect(looksOnHome(model, new Set(six.map((l) => l.id)), looksIn(page))).toHaveLength(6);
  });

  it('leaves the card of a chat to a question, an end with a question and what stands still', () => {
    const on = (state: ClientState, id = 'o-autumn') => {
      const model = modelOf(state);
      const x = { acts: { model }, ready: new Map(), offered: new Map() } as unknown as OnCard;
      return toldOn(x, newLooks(model, new Set()), id)?.text ?? null;
    };
    expect(on(s)).toBe('Only the first 20 of the 214 prices were compared with the new list.');
    expect(on(change(s, 'o-autumn', { state: 'working', step: { text: WAITS_FOR_USER, since: ago(3) } }))).toBeNull();
    expect(on(change(s, 'o-autumn', { state: 'crashed' }))).toBeNull();
    const { answeredAt } = s.app!.chats.find((c) => c.id === 'o-autumn')!.words!;
    expect(on(change(s, 'o-autumn', {}, { ends: { id: 'e', text: 'Shall I merge it?', at: answeredAt! } }))).toBeNull();
  });
});

const mapOf = (s: ClientState, model: Model, merges: Parameters<typeof verdictsOf>[1] = new Map()) => {
  const map = newModel(valuesOf((n) => new RegExp(`${n}:([^;}]+)`).exec(css)![1]!), (text) => text.length * 7, NOW);
  sync(map, { app: s.app!, transcripts: s.transcripts, project: 'p-shop', verdicts: verdictsOf(model, merges), saw: seenFailures(model) } as Parameters<typeof sync>[1], NOW);
  sized(map, 1440, 900);
  layout(map);
  for (const c of map.chats) c.vis = 1;
  return map;
};

describe('Home, All projects, the list, the map from afar and the page of a task say the same of it', () => {
  const { s: held, since } = day('held');
  const task = held.app!.tasks.find((t) => t.id === 't-voucher')!;
  const cwd = task.worktreePath!;
  const trusted = { ...held, app: { ...held.app!, projects: held.app!.projects.map((p) => ({ ...p, trusted: { at: ago(99), folder: '/' } })) } };
  const limit = { state: 'account_limit' as const, limitResetsAt: ago(-60), limitModel: null };
  const rests = (reader: Partial<Chat> = { state: 'idle', limitResetsAt: null, limitModel: null, failedCommand: 'npm run lint' }) => change(change(trusted, 'h-code', { state: 'idle', lastTurnAt: ago(5), cwd }), 'h-reader', { cwd, ...reader });
  const ran = (chatId: string, min: number, command: string, ok: boolean, text: string) =>
    [
      { type: 'user_text' as const, text: 'Look at it', from: 'user' },
      { type: 'tool_call' as const, callId: command, name: 'Bash', input: { command }, subagentOf: null },
      { type: 'tool_result' as const, callId: command, ok, text },
      { type: 'turn_end' as const, costUsd: null, inputTokens: 1, outputTokens: 1 },
    ].map((item, i) => ({ chatId, seq: i + 1, at: ago(min - i / 100), item }));
  const passed = { 'h-code': ran('h-code', 20, 'npm test', true, ' Test Files  2 passed (2)\n      Tests  9 passed (9)') };
  const lint = { ...passed, 'h-reader': ran('h-reader', 30, 'npm run lint', false, 'a.ts: error') }; // whatever passed later, and whoever ran it
  const finding = (id: string) => ({ id, kind: 'open' as const, by: { chatId: 'h-code' }, at: ago(6), text: `Case ${id} is missing.`, place: { chatId: 'h-code', seq: 1 }, told: null });
  const unheard: Task['unheard'] = { state: 'answered', at: ago(4), leadId: null, asked: ago(4), newer: null, toldSince: null, answer: { at: ago(4), model: 'Sonnet', reports: 1, leftOut: 0, findings: [finding('a'), finding('b')] }, earlier: [] };
  const two = '2 things you may not have heard';
  const git_ = (x: Partial<MergeState>) => ({ step: 'ready', way: 'merge', branch: 'b', base: 'main', at: { head: 'h', base: 'b' }, commits: 2, conflicts: [], waitsFor: [], looked: [], blocker: null, running: null, link: null, ...x }) as MergeState;

  // the words, the sign of both rows, what stands beside the words
  it.each<[string, string, string, string, ClientState, Record<string, ReturnType<typeof ran>>, MergeState, Task['unheard']]>([
    ['ready', 'Ready to merge', 'done', '', rests(), passed, git_({}), undefined],
    ['ready, with what he may not have heard', `Ready to merge, ${two}`, 'open', '', rests(), passed, git_({}), unheard],
    ['a failed check that nothing settled', 'Not ready: 1 check failed', 'failed', two, rests(), lint, git_({}), unheard],
    ['conflicts', 'Not ready: conflicts with main', 'failed', '', rests(), passed, git_({ step: 'conflict', conflicts: ['a.ts'] }), undefined],
    ['work that is not committed', 'Not ready: 2 files are not committed', 'open', '', rests(), passed, git_({ step: 'blocked', blocker: { is: 'uncommitted', files: 2, text: 'Not committed', items: [], more: 0, fix: 'Commit them.', ask: 'commit' } as unknown as MergeState['blocker'] }), undefined],
    ['a failed check, and work that is not committed', 'Not ready: 1 check failed, 2 files are not committed', 'failed', '', rests(), lint, git_({ step: 'blocked', blocker: { is: 'uncommitted', files: 2, text: 'Not committed', items: [], more: 0, fix: 'Commit them.', ask: 'commit' } as unknown as MergeState['blocker'] }), undefined],
    ['used up', 'Used up until 4:00 PM', 'open', '', rests(limit), passed, git_({}), undefined],
  ])('%s', (_, words, sign, beside, s, transcripts, m, heard) => {
    const { summary } = demoTrail({ ...s, transcripts }, { taskId: task.id }, {}) as Trail;
    const now = { ...s, app: { ...s.app!, tasks: s.app!.tasks.map((t) => (t.id === task.id ? { ...t, checks: checksNow(summary), unheard: heard } : t)) } };
    const model = modelOf(now);
    const merges = new Map(mergeAsks(model).map((a) => [a.key, m]));
    git.page = m;
    const side = { model, run: async () => {}, conn: {}, whole: false, width: 700, room: { min: 300, max: 800 }, far: null, tasks: { starting: new Set() } } as unknown as SideProps;
    const page = renderToStaticMarkup(createElement(TaskSide, { s: side, thing: { kind: 'task', id: task.id }, t: model.task(task.id)! }));
    git.page = null;
    expect(/class="t-says">([^<]*)/.exec(page)![1]).toBe(words);

    git.says = merges;
    const home = /<li[^>]*data-item="(?:row|piece):t:t-voucher[^]*?<\/li>/.exec(drawn(now, since))![0];
    git.says = new Map();
    const c = columnsOf(model, merges).find((x) => x.id === task.projectId)!;
    const [rest, held] = [c.rests.find((r) => r.key === 't:t-voucher'), c.limit.find((p) => p.key === 't:t-voucher')];
    const says = (html: string) => html.replace(/<[^>]+>/g, ' ').toLowerCase();
    expect(says(home)).toContain(words.toLowerCase());
    expect((held?.says ?? rest!.link!.says).toLowerCase()).toContain(words.toLowerCase());
    expect([/class="cw-sign" data-is="(\w+)"/.exec(home)![1], held ? 'open' : rest!.is]).toEqual([sign, sign]);
    expect([says(home).includes(two), rest?.link?.beside ?? '']).toEqual([!!beside || words.includes(two), beside]);
    expect(home).not.toContain('The command');
    // The list has the sign, and the words in its tip.
    const [inList] = listOf(model, undefined, 'all', merges).groups.flatMap((g) => [...g.pieces, ...g.older]).filter((p) => p.key === 't:t-voucher');
    expect([inList!.is, inList!.title().toLowerCase()]).toEqual([sign, expect.stringContaining(words.toLowerCase())]);
    // The tab of a project is red only for what is red there, and says the same.
    const tab = taskWords(model, model.chats.filter((x) => x.taskId === task.id), 0, verdictsOf(model, merges));
    expect([tab.sign === 'problem', tab.sign === 'problem' ? tab.short.toLowerCase() : '']).toEqual([sign === 'failed', sign === 'failed' ? `finished, ${words.toLowerCase()}` : '']);
    const far = rowsOfMap(mapOf(now, model, merges)).find((p) => p.id === 'piece:t-voucher')!;
    expect([{ over: 'done', still: 'open', failed: 'failed' }[far.sign as 'over'], [far.state, ...far.goes.map((b) => b.s)].join(', ').toLowerCase().replace('dec 17, ', '')]).toEqual([sign, expect.stringContaining(words.toLowerCase())]);
  });

  it('the red cross of a failed check stands on the row that names it, not on that of another chat of the task that finished well', () => {
    const his = (min: number, text: string): [Partial<Chat>, Partial<ChatWords>] => [{ state: 'finished_unread', unread: true, lookedAt: undefined, failedCommand: undefined }, { userAt: ago(min + 5), orderAt: ago(min + 5), orderBy: 'user', said: { text, at: ago(min) }, answeredAt: ago(min) }];
    const s = change(change(rests(), 'h-reader', ...his(2, 'The names are all there.')), 'h-code', ...his(1, 'The vouchers work.'));
    const now = { ...s, app: { ...s.app!, tasks: s.app!.tasks.map((t) => (t.id === task.id ? { ...t, checks: { failed: 1, kinds: [] } } : t)) } };
    git.says = new Map(mergeAsks(modelOf(now)).map((a) => [a.key, git_({})]));
    const rows = drawn(now, since).split(/(?=<li class="cw-row"|<h[12])/).filter((x) => /vouchers work|names are all there/.test(x));
    git.says = new Map();
    expect(rows.map((x) => [/class="cw-sign" data-is="(\w+)"/.exec(x)![1], x.includes('1 check failed')])).toEqual([['failed', true], ['done', false]]);
  });

  // sign: of its row on Home, in All projects, in the list and on the map. words: behind it, or that no page has them.
  const alone = 'h-names';
  const idle = { state: 'idle' as const, limitResetsAt: null, limitModel: null, lastTurnAt: ago(30) };
  const said = (text: string): Partial<ChatWords> => ({ said: { text, at: ago(30) }, answeredAt: ago(30), ends: undefined });
  const ends = { id: 'e', text: 'Shall the old vouchers stay?', at: ago(30), over: true as const };
  const lost = { state: 'crashed' as const, lastTurnAt: ago(30), limitResetsAt: null };
  const mergedAt = { head: 'x', at: ago(20) } as Task['merged'];
  const merged = (s: ClientState): ClientState => ({ ...s, app: { ...s.app!, tasks: s.app!.tasks.map((t) => (t.id === task.id ? { ...t, merged: mergedAt } : t)) } });
  const works = { state: 'working' as const, limitResetsAt: null, step: { text: 'Reading vouchers.ts', since: ago(1) } };
  it.each<[string, string, ClientState, string, RegExp, RegExp?]>([
    ['merged, with a question to him that is open', 't:t-voucher', merged(change(trusted, 'h-code', idle, { ends, answeredAt: ago(30) })), 'ended', /Ended with a question.*Shall the old vouchers stay\?/],
    ['a failure that he has seen while others of it work', 't:t-voucher', change(change(trusted, 'h-reader', lost), 'h-code', works), 'works', /At work/, /Failed|failed/],
    ['its last command failed', alone, change(trusted, alone, { ...idle, failedCommand: 'npm run lint' }, said('It is all in place.')), 'failed', /Failed.*The command “npm run lint” failed\./, /Finished/],
    ['nothing was said there', alone, { ...reduce(trusted, { type: 'chat', chat: { ...trusted.app!.chats.find((c) => c.id === alone)!, ...idle, words: { seq: 1, orderAt: ago(31) } } }), transcripts: {} }, 'stopped', /New/, /Finished/],
    ['it said only that it is ready', alone, change(trusted, alone, idle, said('It is ready for you.')), 'done', /Finished/, /ready for you/],
    ['used up until a time that is over', alone, change(trusted, alone, { limitModel: null, limitResetsAt: ago(3) }), 'open', /Used up/, /until/],
  ])('%s', (_, key, now, sign, words, never = /^$/) => {
    const old = modelOf(now);
    const model = new Model(old.app, old.transcripts, new Set(), NOW, now.answered, false, old.chats.flatMap((c) => (c.state === 'crashed' ? [troubleOf(c)!] : [])));
    const list = piecesOf(model);
    const home = placesOf(model, { pieces: list, ended: homeNow(model, list, ago(0)).ended, looks: [], heard: new Set(), visit: { came: NOW, been: NOW }, laned: new Set(), stand: [] });
    const html = drawn(now, since, {}, model);
    const items = [...home.fresh, ...home.ended].filter((r) => r.p?.key === key).map((r) => r.key).concat([`piece:${key}`, `row:${key}`]);
    const onHome = items.map((item) => rowOf(html, item)).find(Boolean)!;
    const c = columnsOf(model).find((x) => x.id === 'p-shop')!;
    const [rest, goes] = [[...c.lanes.flatMap((l) => l.q?.row ?? []), ...c.rests].find((r) => r.key === key), [...c.works, ...c.limit].find((p) => p.key === key)];
    const [inList] = listOf(model).groups.flatMap((g) => [...g.pieces, ...g.older]).filter((p) => p.key === key);
    const map = mapOf(now, model);
    const far = rowsOfMap(map).find((p) => p.id === `piece:${key.replace('t:', '')}`)!;
    const signs = { over: 'done', still: 'open', rests: 'stopped', failed: 'failed', works: 'works', ended: 'ended', asks: 'asks' };
    expect([/class="cw-sign" data-is="(\w+)"/.exec(onHome)![1], goes ? { works: 'works', limit: 'open' }[goes.is as 'works'] : rest!.is, inList!.is, signs[far.sign]]).toEqual([sign, sign, sign, sign]);
    const said1 = [far.state, ...[...far.goes, ...far.who].map((b) => b.s), ...far.came.map((x) => x.text)].join(' ');
    expect(said1).toMatch(words);
    const heads = [inList!.title(), inList!.end, said1, wordsOf(onHome).join(' '), rest ? `${rest.word} ${rest.text}` : goes!.says].join(' | ');
    expect(heads).not.toMatch(never);
    // Near, its card says the same, and the head counts no failure that he has seen.
    if (key === alone) expect(stateOf(map, map.chats.find((x) => x.id === alone)!).text.split(' ')[0]).toBe(far.state.split(' ')[0]);
    expect(topOf(map).failed).toBe(0);
  });

  it('since when it waits stands on every page or on none: a question in its terminal has a time of its own, one on its own screen has none', () => {
    const times = (x: Partial<Chat>) => {
      const now = change(trusted, alone, { limitModel: null, limitResetsAt: null, step: { text: WAITS_FOR_USER, since: ago(5) }, state: 'working', ...x });
      const model = modelOf(now);
      const [w] = columnsOf(model).flatMap((c) => c.lanes).filter((l) => l.p.key === alone);
      const [inList] = listOf(model).groups.flatMap((g) => g.pieces).filter((p) => p.key === alone);
      const map = mapOf(now, model);
      map.now += 5 * 60_000; // the window has seen it for so long
      return [w!.w!.at, inList!.end, rowsOfMap(map).find((p) => p.id === `piece:${alone}`)!.state];
    };
    expect(times({ found: 'terminal' })).toEqual([ago(5), '5 min', 'Asks you, 10 min']);
    expect(times({ screenWaits: 'It asks for your permission on its screen.', step: { text: 'Reading a.ts', since: ago(5) } })).toEqual([null, 'Asks you', 'Asks you']);
  });

  it('says once in a row that agents failed: not beside a verdict whose words name them', () => {
    const agents = [{ id: 'x', parentId: null, callId: 'x', name: 'Reader', kind: '', state: 'failed', step: null, startedAt: ago(9), endedAt: ago(6) }] as ChatAgent[];
    const now = change(rests(), 'h-code', { agents, agentsFrom: undefined, lookedAt: ago(20) }, { userAt: ago(44) });
    const model = modelOf(now);
    const merges = new Map(mergeAsks(model).map((a) => [a.key, git_({})]));
    const times = (text: string) => text.match(/agents? failed/g)?.length ?? 0;
    git.says = merges;
    const home = rowOf(drawn(now, since), 'row:t:t-voucher');
    git.says = new Map();
    const far = rowsOfMap(mapOf(now, model, merges)).find((p) => p.id === 'piece:t-voucher')!;
    const rest = columnsOf(model, merges).flatMap((c) => c.rests).find((r) => r.key === 't:t-voucher')!;
    const [inList] = listOf(model, undefined, 'all', merges).groups.flatMap((g) => [...g.pieces, ...g.older]).filter((p) => p.key === 't:t-voucher');
    expect(home).toContain('Ready to merge, 1 agent failed');
    expect([wordsOf(home).join(' '), [far.state, ...[...far.goes, ...far.who].map((b) => b.s)].join(' '), `${rest.text} ${rest.link!.says} ${rest.link!.beside ?? ''}`, inList!.title()].map(times)).toEqual([1, 1, 1, 1]);
    // A restart makes no verdict better, nor does another chat that writes to it, or his look: only his next order does.
    const words = (x: Partial<Chat>, more: Partial<ChatWords> = {}) => verdictsOf(modelOf(change(now, 'h-code', x, more)), merges).get('t-voucher')!.words;
    expect([words({ agentsFrom: ago(6) }), words({ agentsFrom: ago(3), lookedAt: ago(1) }, { orderAt: ago(3), orderBy: 'chat' }), words({}, { userAt: ago(1) })]).toEqual(Array(3).fill('Ready to merge, 1 agent failed'));
    expect(words({}, { userAt: ago(3), orderAt: ago(3), orderBy: 'user' })).not.toContain('failed');
    // Without a verdict that names them the row says it itself.
    expect([times(wordsOf(rowOf(drawn(now, since), 'row:t:t-voucher')).join(' ')), times(rowsOfMap(mapOf(now, model)).find((p) => p.id === 'piece:t-voucher')!.who.map((b) => b.s).join(' '))]).toEqual([1, 1]);
  });

  it('checks that failed on GitHub stand in the row of their task, and under Noticed only where it has none', () => {
    const news = { at: ago(1), failed: { of: 'c1', count: 2, at: ago(9) }, asks: { of: 'R1', by: ['mira-k'], at: ago(8) }, now: true, checks: { count: 2, running: 0, asks: 0, passed: 0, unclear: 0, unread: false }, comments: 0, needsReview: false, draft: false };
    const on = (s: ClientState) => ({ ...s, app: { ...s.app!, tasks: s.app!.tasks.map((t) => (t.id === task.id ? { ...t, pull: { repo: 'demo/app', number: 212 } as Task['pull'], pullNews: news as unknown as Task['pullNews'] } : t)) } });
    const noted = (s: ClientState) => [...drawn(s, since).matchAll(/data-item="noticed:pull.*?<\/li>/gs)].map(([x]) => wordsOf(`<${x}`).join(' '));
    const now = on(rests());
    expect(rowOf(drawn(now, since), 'row:t:t-voucher') + rowOf(drawn(now, since), 'piece:t:t-voucher')).toContain('<em>2 checks failed</em>');
    expect(noted(now)).toEqual([expect.stringContaining('mira-k asked for changes in pull request 212.')]);
    const none = { ...now, app: { ...now.app!, chats: now.app!.chats.filter((c) => c.taskId !== task.id) } };
    expect(noted(none)).toEqual([expect.stringContaining('2 checks of pull request 212 failed.')]);
  });
});
