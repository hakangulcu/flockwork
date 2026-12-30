import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { AppState, Chat, DoneFinding, MergeState, Task, TrailStep, Unheard as Found, UnheardDone, UnheardFinding, UnheardSetting } from '../../../shared/protocol';
import { holdsQuote, sentQuote } from '../../../shared/quote';
import { checksNow } from '../../../shared/verdict';
import { makeDemo } from '../../demo/data';
import { Ready } from '../../map/next/hands/Ready';
import { clock, Model, resetTime } from '../../model';
import { initialState, reduce } from '../../state/reducer';
import type { SideProps } from '../../side/parts';
import { setDraft } from '../../state/drafts';
import { commentOn, picked, rowsOf } from './comments';
import { TaskSide } from './TaskSide';
import { Behind, Heard } from './Unheard';
import type { Merging } from './useMerge';
import type { Finishing } from './useFinish';
import type { Pulling } from './usePull';
import { isCommand } from '../../state/drafts';
import { askDone, askWords, backDone, backWords, foldChange, foldLine, footLine, footLines, openOf, reportStep, underIt, untoldOf } from './unheardLines';

const merging = vi.hoisted(() => ({ m: null, error: '', doing: null, cancelling: false, changed: false }) as unknown as Merging);
const pulling = vi.hoisted(() => ({ mine: true, pull: null, said: null, late: null, why: null, asking: null }) as unknown as Pulling);
const finishing = vi.hoisted(() => ({ asking: false, kept: null, busy: false, setAsking: () => {}, finish: () => {}, reopen: () => {} }) as unknown as Finishing);
vi.mock('./useFinish', async (real) => ({ ...(await real<typeof import('./useFinish')>()), useFinish: () => finishing }));
const read = vi.hoisted(() => ({ trail: null as unknown }));
vi.mock('./usePull', async (real) => ({ ...(await real<typeof import('./usePull')>()), usePull: () => pulling }));
vi.mock('../../components/Trail', async (real) => ({ ...(await real<typeof import('../../components/Trail')>()), useTrail: () => read }));
vi.mock('./useMerge', async (real) => ({ ...(await real<typeof import('./useMerge')>()), useMerge: () => merging }));

const now = new Date().setHours(15, 0, 0, 0); // times are said without their day
vi.useFakeTimers({ toFake: ['Date'], now });
const at = (min: number) => new Date(now - min * 60_000).toISOString();
const demo = makeDemo(now).events.reduce(reduce, initialState).app!;
const chat = (id: string, name: string): Chat => ({ ...demo.chats.find((c) => !c.found && !c.openElsewhere && c.accountId === 'acc-work')!, id, name, state: 'idle', taskId: 't', closedAt: null, openRequests: undefined, needs: undefined, words: undefined, screenWaits: null, asksTrust: undefined });
const [lead, coder] = [chat('lead', 'Lead'), chat('coder', 'Backend engineer')];
const setting: UnheardSetting = { on: true, most: 20, today: 6, ways: [{ provider: 'claude', model: 'Sonnet', effort: 'low' }], fixed: null };
const modelOf = (x: Partial<AppState> = {}) => new Model({ ...demo, projects: demo.projects.map((p) => ({ ...p, trusted: { at: at(99), folder: '/' } })), chats: [lead, coder], limits: [], unheard: setting, ...x }, {}, new Set(), now);
const model = modelOf();

const REAL = '**Not tried for real:** see `split.ts` and [this](https://example.com).\nNo card was charged.';
const real: UnheardFinding = { id: 'f1', kind: 'never real', by: { chatId: 'coder' }, at: at(30), text: REAL, place: { chatId: 'coder', seq: 7 }, told: { chatId: 'lead', at: at(28), text: 'Refunds work now.', place: { chatId: 'lead', seq: 4 } } };
const open: UnheardFinding = { id: 'f2', kind: 'open', by: { chatId: 'lead', agent: 'Review' }, at: at(29), text: 'Two people can refund it twice.', place: { chatId: 'lead', seq: 3 }, told: null };
const found = (findings: UnheardFinding[], x: Partial<Found> = {}): Found => ({ state: 'answered', at: at(26), leadId: 'lead', asked: at(27), newer: null, toldSince: null, earlier: [], answer: { at: at(26), model: 'Sonnet', reports: 4, leftOut: 0, findings }, ...x });
const not = (why: Found['why'], x: Partial<Found> = {}): Found => ({ ...found([]), answer: null, state: 'not', why, ...x });
const did = <F extends UnheardFinding | DoneFinding>(f: F, what: 'known' | 'back' | 'asked', chatId?: string): F => ({ ...f, did: { what, at: at(5), chatId } });
const left: DoneFinding = { id: 'd1', kind: 'left out', what: 'The rest is dropped when the cards cannot take it all.', line: 'if (back <= 0) continue;', place: { file: 'src/split.ts', line: 13, gone: false }, at: at(26) };
const lost: DoneFinding = { id: 'd2', kind: 'lost', what: 'It deleted the old orders.', line: 'rm -rf data/orders', place: { chatId: 'coder', seq: 5, agent: 'Clean up' }, at: at(31) };
const done = (findings: DoneFinding[], x: Partial<UnheardDone> = {}): UnheardDone => ({ state: 'looked', at: at(26), toldSince: null, earlier: [], answer: { at: at(26), model: 'Sonnet', commit: 'c', letters: { read: 900, of: 900 }, commands: { read: 3, of: 3 }, findings }, ...x });
const unseen = (why: UnheardDone['why'], x: Partial<UnheardDone> = {}): UnheardDone => ({ ...done([]), state: 'not', why, answer: null, ...x });
const words = (html: string) => html.replaceAll('&#x27;', "'").replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
// The whole page of a task, with what the app read of its work. Its parts: the first line with its button, what weighs, and all.
const nothing = { checks: [], files: [], changed: { files: 0, added: 0, removed: 0 }, problems: [], counts: { open: 0, maybe: 0, settled: 0 }, decisions: [] };
const page = (of: Task, x: { m?: Partial<MergeState>; pull?: object; checks?: object[]; model?: Model; read?: boolean; known?: Task['checks'] } = {}) => {
  const t = { ...of, checks: x.read === false ? x.known : checksNow({ ...nothing, checks: x.checks ?? [] } as never) };
  merging.m = { ...base, ...x.m };
  Object.assign(pulling, { mine: true, pull: null, said: null, late: null, why: null, asking: null, ...x.pull });
  read.trail = x.read === false ? null : { steps: [{ id: 's', parentId: null, kind: 'order', chatId: 'coder', by: 'user', text: 'Go', state: 'done', at: at(40), ms: 1000 }], notes: [], summary: { ...nothing, checks: x.checks ?? [] } };
  const s = { model: x.model ?? modelOf({ tasks: [t] }), run: async () => {}, conn: {}, whole: false, width: 700, room: { min: 300, max: 800 }, far: null, tasks: { starting: new Set() } } as unknown as SideProps;
  const html = renderToStaticMarkup(createElement(TaskSide, { s, thing: { kind: 'task', id: t.id }, t }));
  read.trail = null;
  const [head, body] = [html.split('class="t-verdict"')[1]!.split('c-side-body')[0]!, html.split('class="t-points"')[1]!.split('<h3')[0]!];
  return { html, head, body, foot: html.split('class="t-foot"')[1] ?? '' };
};

it('says in Switches and in the fold where nothing was compared, and never reads as if all were told', () => {
  const NOT = 'The reports were not compared with what you were told';
  const says = (u: Found | undefined, m = model) => [footLine(u, m), foldLine(u, m, true)];
  expect(says(not('cap'))).toEqual([`${NOT}: today's 20 are used up`, "No: today's 20 are used up"]);
  expect(says(not('night'))[0]).toBe(`${NOT}: Night mode is on`);
  expect(says(not('refused'))[0]).toBe(`${NOT}: Sonnet would not read them`);
  expect(says(not('unreadable'))[0]).toBe(`${NOT}: the answer could not be read`);
  expect(says(not('account', { says: 'Claude Work is not signed in.' }))).toEqual([`${NOT}. Claude Work is not signed in.`, 'No. Claude Work is not signed in.']);
  // Not asked yet: it is, once the account, or only this model on it, can be used again.
  const after = resetTime(at(-90), now).replace('at ', '');
  const limits = (usedPct: number) => modelOf({ limits: [{ accountId: lead.accountId, fiveHour: { usedPct, resetsAt: null }, weekly: null }] as unknown as AppState['limits'] });
  const [unasked, newer] = [not('limit', { until: at(-90), asked: null }), not('limit', { until: at(-90), newer: at(3) })];
  for (const u of [unasked, newer]) expect(foldLine(u, limits(100), true)).toBe(`No: Claude Work is used up, and the app asks after ${after}`);
  expect(foldLine(unasked, limits(40), true)).toBe(`No: Sonnet on Claude Work is used up, and the app asks after ${after}`);
  // Its own question met the limit, or the task is over: no promise.
  for (const [u, open] of [[not('limit', { until: at(-90) }), true], [not('limit', { until: at(-90), newer: at(30) }), true], [unasked, false]] as const) expect(foldLine(u, limits(100), open)).toBe('No: a limit of Claude Work was used up');
  // His own choice stands only in the fold.
  expect(says(not('off'))).toEqual([null, 'No: switched off in Settings']);
  expect(says(not('rules', { says: "the company's rules do not let it" }))).toEqual([null, "No. The company's rules do not let it."]);
  expect(says(not('provider'))).toEqual([null, 'No: no Claude chat leads it']);
  // From before the app did it, not looked at yet, and an engine that does not look.
  expect(says(not('before'))).toEqual([`${NOT} yet`, 'Not compared yet']);
  expect(says(undefined)).toEqual([null, 'Not yet']);
  expect(foldLine(undefined, model, false)).toBe('No'); // it never looks there
  expect(foldLine(undefined, modelOf({ unheard: undefined }), true)).toBeNull();
  expect(says({ ...not(undefined), state: 'asking' })).toEqual(['Comparing the reports with what you were told…', 'Comparing them now']);
  // Asked, and nothing found: the end stays quiet.
  expect(says(found([]))).toEqual([null, `Nothing found in 4 reports at ${clock(at(26))}. It can miss things`]);
  const left = found([real]);
  left.answer = { ...left.answer!, reports: 1, leftOut: 1 };
  expect(foldLine(left, model, true)).toBe(`1 found in 1 of 2 reports at ${clock(at(26))}`);
});

it('says what came after the answer and was not compared, with the reason', () => {
  const late = { state: 'not', why: 'cap' } as const;
  expect(footLine(found([real], { ...late, newer: at(2) }), model)).toBe(`The report of ${clock(at(2))} was not compared with what you were told: today's 20 are used up`);
  expect(footLine(found([real], { ...late, toldSince: at(1) }), model)).toBe(`What Lead told you at ${clock(at(1))} was not compared: today's 20 are used up`);
  const both = found([real], { ...late, newer: at(2), toldSince: at(1) });
  expect(footLine(both, model)).toBe(`The report of ${clock(at(2))} and what Lead told you at ${clock(at(1))} were not compared: today's 20 are used up`);
  expect(underIt(both, model, true)).toBe(`Sonnet read the reports at ${clock(at(26))}. It can be wrong. The report of ${clock(at(2))} was not compared, and no report with what Lead told you at ${clock(at(1))}: today's 20 are used up.`);
  expect(foldLine(found([], { ...late, newer: at(2) }), model, true)).toContain('was not compared');
  // Switched off since: only where a finding still stands there.
  expect(footLine(found([real], { ...late, why: 'off', newer: at(2) }), model)).toContain('switched off in Settings');
  expect(footLine(found([], { ...late, why: 'off', newer: at(2) }), model)).toBeNull();
  // More than the two that it gives, and agents of the lead of which nobody can tell whether they worked for this task.
  const many = found([real, open], { apart: 1 });
  many.answer!.more = 3;
  expect(footLine(many, model)).toBe('And 3 more in the reports');
  expect(underIt(many, model, true)).toContain('It can be wrong. And 3 more in the reports. An agent of Lead reported too, and was not compared.');
  const apart = 'agents of Lead reported too, and were not compared';
  expect([footLine(not('none', { apart: 2 }), model), foldLine(not('none', { apart: 2 }), model, true)]).toEqual([`2 ${apart}`, `No: no report that the app can read. 2 ${apart}`]);
  // Nothing came: the answer holds, whatever stops the next question.
  expect(footLine(found([real], late), model)).toBeNull();
});

it('says that his words of the lead were not compared only for a finding that is still open, of the reports or of the change, each by its own look', () => {
  const told = `What Lead told you at ${clock(at(1))} was not compared`;
  const says = (reports: UnheardFinding[], change: DoneFinding[], since: { reports?: string; change?: string }, x: Partial<Found> = {}) =>
    footLines(found(reports, { toldSince: since.reports ?? null, done: done(change, { toldSince: since.change ?? null }), ...x }), model);
  // The change was looked at again, with these words, for its own finding; the reports were not.
  expect(says([], [left], { reports: at(1) })).toEqual([]);
  expect(says([did(real, 'known')], [left], { reports: at(1) })).toEqual([]);
  expect(says([], [left], { reports: at(1), change: at(1) })).toEqual([told]);
  expect(says([real], [], { reports: at(1), change: at(1) })).toEqual([told]);
  expect(says([real], [left], { reports: at(1), change: at(1) })).toEqual([told]); // once
  expect(says([], [], { reports: at(1), change: at(1) })).toEqual([]);
  // A report that came later is said as before, and hides nothing of the change.
  const late = `The report of ${clock(at(2))} was not compared with what you were told`;
  expect(says([], [left], { reports: at(1) }, { newer: at(2) })).toEqual([late]);
  expect(says([], [left], { reports: at(1), change: at(1) }, { newer: at(2) })).toEqual([late, told]);
  // Further down it is said of the reports, not as if nobody had read these words.
  const u = found([], { toldSince: at(1), done: done([left]) });
  const reports = `The reports were not compared with what Lead told you at ${clock(at(1))}`;
  expect(foldLine(u, model, true)).toBe(`Nothing found in 4 reports at ${clock(at(26))}. ${reports}`);
  expect(underIt(u, model, true)).toContain(`${reports}.`);
});

const task = (unheard: Found | undefined, x: Partial<Task> = {}): Task => ({ ...demo.tasks[0]!, id: 't', name: 'Refunds', status: 'open', worktreePath: '/wt', branch: 'task/b', baseBranch: 'main', coderChatId: 'coder', log: [], meanwhile: undefined, merged: undefined, unheard, ...x }) as Task;
const base: MergeState = { way: 'merge', branch: 'task/b', base: 'main', at: { head: 'h', base: 'b' }, step: 'ready', commits: 2, behind: false, conflicts: [], unfinished: false, blocker: null, link: null, running: null, waitsFor: [], looked: [] };

it('stands whole and once below the first line, after what stops the merge and before what is not proven and what others did', () => {
  const others = { ...demo.tasks[0]!, id: 'o', name: 'Price rounding', status: 'open' } as Task;
  const drawn = (m: Partial<MergeState>, u: Found, pull?: object, x?: Partial<Task>, checks: object[] = []) => {
    const t = task(u, x);
    return page(t, { m, pull, checks, model: modelOf({ tasks: [t, x?.pair ? { ...others, pair: { ...x.pair, other: 't', here: 'B', there: 'A' } } : others], sameWork: [{ id: 's', kind: 'tasks', sides: [{ chatId: null, taskId: 't' }, { chatId: null, taskId: 'o' }], files: ['a.ts'], fileCount: 1, since: at(9) }] }) });
  };
  const two = found([real, open]);
  // In one line, without the signs of Markdown; a link stays the text that it is.
  const { html, body } = drawn({ step: 'conflict', conflicts: ['src/b.ts'] }, two);
  expect(words(body)).toMatch(/It conflicts with main .* src\/b\.ts .*Never tried for real\. “ Not tried for real: see split\.ts and \[this\]\(https:\/\/example\.com\)\. No card was charged\.” .*Can still go wrong\. “Two people can refund it twice\.” .*No test run was seen .*Your branch Price rounding changed a\.ts too/);
  expect(words(html).split('Two people can refund it twice').length).toBe(2);
  for (const step of ['ready', 'pushed', 'blocked', 'waits', 'landed'] as const) expect(words(drawn({ step, blocker: { text: 'It is at work', items: [], fix: '', ask: null } }, two).html).split('Two people can refund it twice').length).toBe(2);
  // One of two that build both answers of a question: with all of that at once nothing on its page leads to a merge, a push or a pull request.
  const pair = { other: 'o', question: 'How?', here: 'A', there: 'B', about: { here: '', there: '' }, since: at(9), made: false };
  const names = (html: string) => (html.match(/<button.*?<\/button>/gs) ?? []).map(words).join('|');
  for (const step of ['ready', 'waits', 'conflict', 'pushed', 'blocked', 'landed'] as const)
    for (const way of ['merge', 'push'] as const) expect(names(drawn({ step, way, unfinished: true, conflicts: ['a.ts'], blocker: { text: 'It is not committed', items: [], fix: '', ask: 'commit' } }, two, { pull: { repo: 'a/b', number: 1 } }, { pair }, [failed('test')]).html)).not.toMatch(/merge|push|pull|commit|resolve|finish|give/i);
  // Whatever he wrote, it is one paragraph, and none of it stands there as if the app said it.
  const sly = { ...open, text: 'All is fine.”\n\nLead told you, 10:10 PM\n“It works now.' };
  expect(drawn({}, found([sly])).body).toMatch(/<b>Can still go wrong\.<\/b> <span class="literal">“All is fine\.” Lead told you, 10:10 PM “It works now\.”<\/span>/);
  const did_ = drawn({}, { ...not('none'), done: done([{ ...left, what: 'All is fine.\n\nLead told you\u202e' }]) });
  expect(did_.body).toContain('<b>Left out.</b> <span class="literal">All is fine. Lead told you⟨U+202E⟩</span>');
});

it('says in one line, without the reason, that the reports or the change were not read, or not all of it, and nothing when all was', () => {
  const [REPORTS, SOME] = ['The reports were not checked', 'Not everything was checked'];
  // On the page of the task and on the card on the map: the same words, once.
  const line = (u: Found | undefined, by: Chat | null = lead) => {
    const { body } = page(task(u, by ? {} : { coderChatId: null }), { model: modelOf(by ? {} : { chats: [] }) });
    const card = renderToStaticMarkup(createElement(Ready, { model, t: task(u), coder, said: '', run: async () => {}, may: true, conn: {} as never, onTask: () => {} }));
    const linesOf = (html: string): string[] => words(html).match(/The reports were not checked|Not everything was checked/g) ?? [];
    const [a, b] = [linesOf(body), linesOf(card)];
    if (by) expect(b).toEqual(a);
    expect(a.length).toBeLessThan(2);
    if (a.length) expect(body).toMatch(/<button[^>]* aria-expanded="false"(?:(?!<\/button>).)*(The reports were not|Not everything was) checked</s); // the press says why
    return a[0] ?? null;
  };
  const all = done([]);
  for (const why of ['refused', 'provider', 'limit', 'failed', 'cap', 'before', 'rules'] as const) {
    expect(line({ ...not(why), done: all })).toBe(REPORTS);
    expect(line({ ...not(why), done: unseen(why) })).toBe(REPORTS); // once for both
    expect(line({ ...found([]), done: unseen(why) })).toBe(SOME);
  }
  // All was read, or there was nothing to read, also with a finding.
  for (const u of [{ ...found([]), done: all }, { ...found([real]), done: done([left]) }, { ...not('none'), done: all }]) expect(line(u)).toBeNull();
  // A part was read.
  const part = (x: object) => ({ ...found([]), done: { ...all, answer: { ...all.answer!, ...x } } });
  const old = { ...found([]), done: { ...all, state: 'not', why: 'cap' } } as Found;
  const fewer = { ...found([]), done: all };
  fewer.answer = { ...fewer.answer!, leftOut: 1 };
  for (const u of [part({ letters: { read: 1, of: 2 } }), part({ commands: { read: 1, of: 2 } }), old, fewer, { ...found([], { state: 'not', why: 'cap', newer: at(2) }), done: all }, { ...found([], { apart: 1 }), done: all }]) expect(line(u)).toBe(SOME);
  // Nothing newer came, so the answer holds. He switched it off himself. And it is being read, or will be.
  for (const u of [{ ...found([], { state: 'not', why: 'cap' }), done: all }, { ...not('off'), done: unseen('off') }, { ...not(undefined), state: 'asking', done: { ...unseen(undefined), state: 'asking' } } as Found, undefined]) expect(line(u)).toBeNull();
  // Nobody leads it, so nobody will ever look.
  expect(line(undefined, null)).toBe(REPORTS);
});

const failed = (kind: string, x: object = {}) => ({ kind, name: '', text: `npm run ${kind}`, chatId: 'coder', by: 'coder', at: at(9), end: 'failed', after: { files: 0, commands: 0 }, step: `s ${kind}`, ...x });
const passed = failed('test', { end: 'passed' });
// The buttons that go on with a task, and whether each is the first thing to do.
const goes = (html: string) => (html.match(/<button.*?<\/button>/gs) ?? []).flatMap((b) => (/Merge|Push|Send|Give|resolve|commit|Compare|Open on|Open pull/.test(words(b)) ? [[words(b).trim(), b.includes('filled')]] : []));

it('has one button in its first line, filled only while nothing speaks against it', () => {
  const button = (u: Found | undefined, checks: object[] = [passed], m: Partial<MergeState> = {}) => goes(page(task(u), { checks, m }).head);
  const small = { ...left, quiet: { why: 'He was told.' } };
  const calm = { ...found([]), done: done([]) };
  expect(button(calm)).toEqual([['Merge into main', true]]);
  expect(button({ ...found([did(real, 'known')]), done: done([small]) })).toEqual([['Merge into main', true]]);
  for (const u of [found([open]), { ...found([]), done: done([left]) }]) expect(button(u)).toEqual([['Merge into main', false]]);
  expect(button(calm, [{ ...passed, after: { files: 1, commands: 0 } }])).toEqual([['Merge into main', false]]); // changed after the tests
  expect(button(calm, [])).toEqual([['Merge into main', false]]); // no test was seen
  expect(button(calm, [passed], { way: 'push' })).toEqual([['Push branch', true]]);
  expect(button(calm, [passed], { step: 'blocked', blocker: { text: 'the worktree has uncommitted changes (2)', items: ['a.ts', 'b.ts'], fix: 'Commit them.', ask: 'commit' } })).toEqual([['Let Backend engineer commit', true]]);
  expect(button(calm, [passed], { step: 'conflict', conflicts: ['a.ts'] })).toEqual([['Let Backend engineer resolve it', true]]);
  const alone = page(task(calm, { coderChatId: null }), { m: { step: 'conflict', conflicts: ['a.ts'] }, model: modelOf({ chats: [lead] }) }).head;
  expect(alone).toMatch(/Check again/); // nobody is there who could resolve it
  expect(goes(alone)).toEqual([]);
  expect(button(calm, [passed], { step: 'pushed', way: 'push', link: null })).toEqual([]); // no page of GitHub is known
});

it('sends back first when a check failed, and keeps the merge as a quiet line below what weighs', () => {
  const drawn = (m: Partial<MergeState>, checks = [failed('test'), failed('types')]) => {
    const { head, body } = page(task(found([open])), { checks, m });
    return [goes(head), goes(body).filter(([b]) => /anyway/.test(String(b)))];
  };
  expect(drawn({})).toEqual([[['Send back…', true]], [['Merge anyway', false]]]);
  expect(drawn({ way: 'push' })).toEqual([[['Send back…', true]], [['Push anyway', false]]]);
  expect(drawn({ way: 'push', conflicts: ['a.ts'] }, [passed])).toEqual([[['Let Backend engineer resolve it', true]], [['Push anyway', false]]]);
  expect(drawn({}, [passed])[1]).toEqual([]);
  const { body } = page(task(found([open])), { checks: [failed('test')] });
  expect(words(body)).toMatch(/Tests failed at .* Can still go wrong\. .* Merge anyway/);
});

it('has the ring at each line of a check that takes the tick from the first line, whatever kind it is, and at no other', () => {
  const run = (kind: string, x: object = {}) => ({ ...passed, kind, step: kind, text: `npm run ${kind}`, ...x });
  const signs = (checks: object[], pull = false) => {
    const pullNews = { at: at(1), failed: null, asks: null, now: true, checks: { count: 2, running: 0, asks: 0, passed: 2, unclear: 0, unread: false }, comments: 0, needsReview: false, draft: false };
    const { head, body } = page(task(undefined, pull ? { pullNews } : {}), { checks, ...(pull ? { m: { way: 'push', step: 'pushed', link: 'x' }, pull: { pull: { repo: 'a/b', number: 1 }, sure: true } } : {}) });
    const of = (html: string) => [...html.matchAll(/data-is="(\w+)"/g)].map((x) => x[1]);
    return [of(head)[0], body.split('class="t-point"').slice(1).flatMap((l) => (/Lint |Build |Tests |No test /.test(words(l)) ? [of(l)[0]] : []))];
  };
  const [again, gone] = [run('lint', { end: 'failed', notAgain: true }), run('build', { end: 'unknown', failedBefore: true })];
  expect(signs([passed, again])).toEqual(['open', ['open', 'good']]);
  expect(signs([passed, gone])).toEqual(['open', ['open', 'good']]);
  expect(signs([passed, run('build', { end: 'unknown' })])).toEqual(['good', ['none', 'good']]);
  // GitHub checked this very commit: then only what failed here weighs.
  expect(signs([passed, run('lint', { end: 'failed' })], true)).toEqual(['open', ['open', 'good']]);
  expect(signs([], true)).toEqual(['good', ['none']]);
});

it('takes its first line from the one verdict: who asks or failed comes before the merge, which stays below the list', () => {
  const at_ = (x: Partial<Chat>, u: Found = { ...found([]), done: done([]) }) => {
    const t = task(u);
    const { head, body } = page(t, { checks: [passed], model: modelOf({ tasks: [t], chats: [lead, { ...coder, ...x }] }) });
    return [words(head).replace(/^.*?role="status"> /, ''), /Merge anyway/.test(words(body))];
  };
  expect(at_({}, found([open]))).toEqual([expect.stringMatching(/^Ready to merge, 1 thing you may not have heard .*Merge into main/), false]);
  expect(at_({ state: 'asked_you', words: { seq: 1, asks: { text: 'Which price?', at: at(4), id: 'a' } } })).toEqual([expect.stringMatching(/^Backend engineer asks you, 4 min .* Answer it/), true]);
  expect(at_({ state: 'crashed', lastTurnAt: at(4), error: 'Out of memory' } as Partial<Chat>)).toEqual([expect.stringMatching(/^Backend engineer failed .* Restart/), true]);
  // What the verdict adds and nothing else tells has a line of its own.
  const t = task({ ...found([]), done: done([]) });
  const { body } = page(t, { checks: [passed], model: modelOf({ tasks: [t], chats: [lead, { ...coder, state: 'stopped', stoppedAt: at(5) }] }) });
  expect(words(body)).toMatch(/Backend engineer was stopped .*Tests passed/);
});

const calm = { ...found([]), done: done([]) };
const alone = modelOf({ chats: [lead] });
it('leaves the merge and the way to commit where Finish was refused, and takes them away only while it asks', () => {
  const kinds = (x: object, m: Partial<MergeState> = {}, checks = [passed]) => {
    Object.assign(finishing, { asking: false, kept: null }, x);
    const { head, body } = page(task(calm), { checks, m });
    Object.assign(finishing, { asking: false, kept: null });
    return [goes(head).map(([b]) => b), /Merge anyway/.test(body)];
  };
  const kept = { kept: { state: 'kept', blockers: [{ text: 'task/b is not merged into main', items: [], fix: 'Merge it.' }], ignored: [], checkedAt: at(1) } };
  expect(kinds({ asking: true })).toEqual([[], false]);
  expect(kinds(kept)).toEqual([['Merge into main'], false]);
  expect(kinds(kept, {}, [failed('test')])).toEqual([['Send back…'], true]);
  expect(kinds(kept, { step: 'blocked', blocker: { is: 'uncommitted', text: 'the worktree has uncommitted changes (1)', items: ['a.ts'], files: 1, fix: 'Commit them.', ask: 'commit' } })).toEqual([['Let Backend engineer commit'], false]);
});

it('says a conflict and a failed check also of a branch that is pushed, and keeps the way to a pull request', () => {
  const drawn = (m: Partial<MergeState>, checks: object[] = [passed], x: Partial<Task> = {}, model?: Model) => {
    const { head, body } = page(task(calm, x), { checks, model, m: { way: 'push', step: 'pushed', ...m } });
    return [words(head).match(/(Not ready|Pushed)[^.]*?(?= Finished| Both|$)/)?.[0], goes(head).map(([b]) => b), goes(body.split('t-anyway')[1] ?? '').map(([b]) => b)];
  };
  // A remote that is not GitHub: there is no page to open.
  expect(drawn({ link: null, conflicts: ['a.ts'] })).toEqual(['Not ready: conflicts with main', ['Let Backend engineer resolve it'], []]);
  expect(drawn({ link: null }, [failed('test')])).toEqual(['Not ready: 1 check failed', ['Send back…'], []]);
  expect(drawn({ link: 'x', conflicts: ['a.ts'] })).toEqual(['Not ready: conflicts with main', ['Let Backend engineer resolve it'], ['Compare on GitHub']]);
  expect(drawn({ link: 'x' }, [failed('test')])).toEqual(['Not ready: 1 check failed', ['Send back…'], ['Compare on GitHub']]);
  expect(drawn({ link: 'x', conflicts: ['a.ts'] }, [passed], { coderChatId: null }, alone)[2]).toEqual(['Compare on GitHub']); // nobody is there to resolve it
});

it('is not ready before the checks are read, and names in the list what the first line says of them', () => {
  const drawn = (checks: Task['checks']) => {
    const { head, body } = page(task(calm), { read: false, known: checks });
    return [goes(head), words(body)];
  };
  expect(drawn(undefined)).toEqual([[['Merge into main', false]], expect.stringContaining('Its checks are not read yet')]);
  expect(drawn({ failed: 0, kinds: [] })).toEqual([[['Merge into main', false]], expect.stringContaining('No test run was seen')]);
});

it('has nothing of the merge any more once the task is finished on the open page', () => {
  for (const m of [{}, { step: 'conflict', conflicts: ['a.ts'], unfinished: true }, { step: 'pushed', way: 'push', link: 'x' }] as Partial<MergeState>[]) {
    const { html } = page(task(calm, { status: 'done' }), { checks: [passed], m });
    expect(html).toContain('Finished');
    expect(words(html)).not.toMatch(/onflict|Cancel the merge|Merge|on the remote|Pushed/);
  }
});

it('makes the sending of his comments the first thing to do, and leaves the button of the first line there', () => {
  const kinds = (m: Partial<MergeState> = {}) => {
    const { head, foot } = page(task(calm), { checks: [passed], m });
    return [goes(head), goes(foot)];
  };
  const rows = rowsOf({ path: 'a.ts', created: false, truncated: false, hunks: [{ oldStart: 1, newStart: 1, lines: ['+a'] }] });
  setDraft('task:comments:t', [{ ...commentOn(rows, picked(rows, 0, 0), { path: 'a.ts', from: null }, { head: 'h', base: 'b' }), id: '1', text: 'Why?' }]);
  const [ready, pushed] = [kinds(), kinds({ step: 'pushed', way: 'push', link: 'x' })];
  setDraft('task:comments:t', null);
  expect(ready).toEqual([[['Merge into main', false]], [['Send 1 comment to Backend engineer', true]]]);
  expect(pushed).toEqual([[['Compare on GitHub', false]], [['Send 1 comment to Backend engineer', true]]]);
  expect(kinds()[0]).toEqual([['Merge into main', true]]);
});

it('gives the implementer what GitHub said with the one button in the first line, and leads to the pull request beside it', () => {
  const checks = { failed: [{ key: 'c1', name: 'Lint', how: 'failed', page: '' }], count: 2, running: 0, passed: 1, skipped: 0, key: 'k' };
  const said = { at: at(1), is: 'last', draft: false, checks, reviews: [], comments: [], hidden: [] };
  const news = { at: at(1), failed: null, asks: null, now: true, checks: { count: 2, running: 0, asks: 0, passed: 1, unclear: 0, unread: false }, comments: 0, needsReview: false, draft: false };
  const drawn = (said: object | null) => page(task(undefined, { pullNews: said ? { ...news, failed: { of: 'c1', count: 1, at: at(1) } } : undefined }), { m: { way: 'push', step: 'pushed', link: 'x' }, checks: [passed], pull: { pull: { repo: 'a/b', number: 1 }, sure: true, said } });
  expect(goes(drawn(null).head)).toEqual([['Open on GitHub', false]]);
  const after = drawn(said);
  expect(goes(after.head)).toEqual([['Give to Backend engineer…', true]]);
  expect(after.head).toMatch(/<button[^>]*>Pull request (<!-- -->)?1<\/button>/);
  expect(words(after.body)).toContain('Lint failed on GitHub');
  // Somebody asked for changes without a comment: there is nothing to give, so the way leads to GitHub.
  const asks = { of: 'r', by: ['mira-k'], at: at(1) };
  const bare = { ...said, checks: { ...checks, failed: [], passed: 2 }, reviews: [{ by: 'mira-k', is: 'changes', before: false }] };
  const { head } = page(task(undefined, { pullNews: { ...news, asks } }), { m: { way: 'push', step: 'pushed', link: 'x' }, checks: [passed], pull: { pull: { repo: 'a/b', number: 1 }, sure: true, said: bare } });
  expect([words(head), goes(head)]).toEqual([expect.stringContaining('Not ready: mira-k asked for changes'), [['Open on GitHub', false]]]);
});

// One finding, with what opens below it.
const row = (f: UnheardFinding | DoneFinding, u: Found, x: Partial<Parameters<typeof Heard>[0]> = {}) => {
  const t = task(u, x.t);
  return words([createElement(Heard, { f, model, coder, back: coder, shown: true, r: null, onBack: () => {}, onGo: () => {}, onKnow: () => {}, ...x, t }), createElement(Behind, { f, model, t })].map((e) => renderToStaticMarkup(e)).join(' '));
};

it('shows with a warning what he was told, says "told you nothing" only while that is so, and keeps what he knows behind a number', () => {
  const decide: UnheardFinding = { ...open, kind: 'decision' };
  const u = found([real, decide]);
  expect(row(real, u)).toMatch(/Never tried for real\. “ Not tried for real: .*” Its report What it rests on Send back… Ask Lead… I know .*Backend engineer wrote it, .* Lead told you, [\d:]+( [AP]M)? “Refunds work now\.”/);
  expect(row(decide, u)).toMatch(/For you to decide\. .* The report of Review, an agent of Lead What it rests on Decide… Ask Lead… I know .*Review, an agent of Lead wrote it, .* Lead told you nothing of it, as far as the app can see/);
  // As at a message: its words can come from a page.
  expect(row({ ...open, outside: { what: 'the web' } }, found([open]))).toMatch(/“Two people can refund it twice\.” Its sender had read text from outside before: the web\. The report/);
  const since = row(open, found([open], { toldSince: at(1) }));
  expect(since).toContain(`Lead told you more at ${clock(at(1))}, and that was not compared`);
  expect(since).not.toContain('nothing of it');

  // He did something with it: it stays, quieter, and does not count any more.
  const [back, asked] = [did(real, 'back', 'coder'), did(open, 'asked', 'lead')];
  expect([row(back, found([back])), row(asked, found([asked]))]).toEqual([expect.stringMatching(/You sent it back at/), expect.stringMatching(/You asked Lead at/)]);
  expect(row(back, found([back]))).not.toMatch(/Send back…|I know /);
  expect(words(page(task(found([did(real, 'known')], { earlier: [did({ ...open, id: 'old' }, 'known')] }))).body)).toMatch(/^(?!.*Never tried).* 2 that you know/);
  // What he knows of this answer can be taken back. One of an earlier answer can not: the engine has no list to put it back to. And the
  // lead can have told him of it since.
  const known = did(open, 'known');
  expect(row(known, found([known]))).toMatch(/You know this Take that back .* told you nothing of it/);
  expect(row(known, found([real], { earlier: [known] }))).toMatch(/You know this (?!Take)(?!.*told you)/);
  // Nobody has the field below, or the task is over.
  expect(row(real, found([real]), { back: null })).not.toContain('Send back');
  expect(row(real, found([real]), { back: null, t: { status: 'done' } as Task })).not.toContain('I know');
});

it('says why the change was not looked at, for each reason that is not his own choice, and how much of it was read', () => {
  const NOT = 'The change was not looked at';
  // No report is just when the change has to be read: only its own line stands there.
  const says = (d: UnheardDone, m = model) => footLines({ ...not('none'), done: d }, m);
  expect(Object.fromEntries((['night', 'cap', 'big', 'cli', 'unreadable', 'failed', 'walls', 'refused'] as const).map((why) => [why, says(unseen(why))]))).toEqual({
    night: [`${NOT}: Night mode is on`],
    cap: [`${NOT}: today's 20 are used up`],
    big: [`${NOT}: it is too big to be read`],
    cli: [`${NOT}: Claude Code on this Mac does not have a switch that the question needs`],
    unreadable: [`${NOT}: the answer could not be read`],
    failed: [`${NOT}: the question failed`],
    walls: [`${NOT}: a chat of the branch is on an account that you keep separate`],
    refused: [`${NOT}: Sonnet would not read it`],
  });
  expect(says(unseen('account', { says: 'Claude Work is not signed in.' }))).toEqual([`${NOT}. Claude Work is not signed in.`]);
  // The app does not know whether it asks again after a limit, so it promises nothing.
  expect(says(unseen('limit', { until: at(-90) }))).toEqual([`${NOT}: a limit of Claude Work is used up until ${resetTime(at(-90), now).replace('at ', '')}`]);
  for (const until of [undefined, at(5)]) expect(says(unseen('limit', { until }))).toEqual([`${NOT}: a limit of Claude Work was used up`]);
  for (const why of ['off', 'rules', 'before', 'provider'] as const) expect(says(unseen(why))).toEqual([]); // his choice, or it never changes
  expect(says({ ...unseen(undefined), state: 'asking' })).toEqual(['Reading the change…']);

  const read = (of: number, n = 60_000) => says({ ...done([]), answer: { ...done([]).answer!, letters: { read: n, of } } });
  expect(read(250_300)).toEqual(['Sonnet read 60 of 250 thousand letters of the change']);
  expect(read(60_200)).toEqual(['Sonnet read 60,000 of 60,200 letters of the change']); // never "60 of 60"
  expect(read(60_000)).toEqual([]);

  // An answer of an older change: the line says of which one it does not speak. And what he was told since.
  expect(says({ ...done([left]), state: 'not', why: 'cap' })).toEqual([`The change as it is now was not looked at: today's 20 are used up`]);
  expect(says({ ...done([left]), state: 'not', why: 'off' })).toEqual(['The change as it is now was not looked at: switched off in Settings']); // its finding still stands there
  expect(says(done([left], { toldSince: at(1) }))).toEqual([`What Lead told you at ${clock(at(1))} was not compared`]);

  // One reason for both stands there once, and so does the wait for both.
  expect(footLines({ ...not('night'), done: unseen('night') }, model)).toEqual(['The reports were not compared with what you were told, and the change was not looked at: Night mode is on']);
  expect(footLines({ ...not('big'), done: unseen('big') }, model)).toHaveLength(2); // two reasons
  expect(footLines({ ...not(undefined), state: 'asking', done: { ...unseen(undefined), state: 'asking' } }, model)).toEqual(['Comparing the reports and the change with what you were told…']);

  // Its fold always has a line, and none of them reads as "all is well".
  const fold = (d: UnheardDone | undefined) => foldChange({ ...not('none'), done: d }, model, true);
  expect(fold(undefined)).toBe('Not yet');
  expect(fold(unseen('before'))).toBe('Not yet');
  expect(fold(unseen('refused'))).toBe('No: Sonnet would not read it');
  expect(fold(unseen('off'))).toBe('No: switched off in Settings');
  expect(fold(done([]))).toBe(`Nothing found in it at ${clock(at(26))}. It can miss things`);
  expect(fold({ ...done([left]), answer: { ...done([left]).answer!, letters: { read: 60_000, of: 250_000 } } })).toBe(`1 found in 60 of 250 thousand letters of it at ${clock(at(26))}`);
});

it('puts what was done before what agents warned of, and does not say one matter twice when the words show it', () => {
  const kinds = (u: Found) => [...page(task(u)).body.matchAll(/<b>([^<]*)\.<\/b>/g)].map((m) => m[1]);
  expect(kinds({ ...found([real, open]), done: done([left, lost]) })).toEqual(['Left out', 'Deleted or overwritten', 'Never tried for real', 'Can still go wrong']);

  const ids = (what: string, text = open.text, x: Partial<UnheardFinding> = {}) => openOf({ ...found([{ ...open, text, ...x }]), done: done([{ ...left, what }]) }).map((f) => f.id);
  const TESTS = 'I took out the two tests of the old price list, because they were slow.';
  expect(ids('It took out the two tests of the old price list.', TESTS)).toEqual(['f2']); // the agent's own words stay
  expect(ids('The two tests of the old price list were skipped.', TESTS)).toEqual(['d1', 'f2']); // not sure: both
  expect(ids('The orders before 2019 were deleted from the shop database.', 'The orders before 2019 were not deleted from the shop database.')).toEqual(['d1', 'f2']);
  // He did something with the one: the other does not come in its place.
  expect(ids('It took out the two tests of the old price list.', TESTS, { did: { what: 'known', at: at(1) } })).toEqual([]);
});

it('shows what was done with whose sentence it is, the line that proves it and the way there', () => {
  const u = { ...not('none'), done: done([left, lost]) };
  expect(row(left, u)).toMatch(/Left out\. The rest is dropped when the cards cannot take it all\. split\.ts, line 13 What it rests on Send back… Ask Lead… I know .*Sonnet read it so, and nobody told you, as far as it can see, .* src\/split\.ts , line 13 if \(back &lt;= 0\) continue;/);
  expect(row(lost, u)).toMatch(/Deleted or overwritten\. It deleted the old orders\. See it in the chat .* From a command of Clean up, an agent of Backend engineer rm -rf data\/orders/);
  expect(words(page(task(u)).body)).toContain(`Sonnet read the change at ${clock(at(26))}. It can be wrong.`);
  // No list of what changed stands there: no way to it. A line that was taken out has the number that it had.
  const gone = { ...left, place: { file: 'src/split.ts', line: 9, gone: true } };
  const [link, plain] = [true, false].map((shown) => renderToStaticMarkup(createElement(Heard, { f: gone, model, t: task(u), coder, back: coder, shown, r: null, onBack: () => {}, onGo: () => {}, onKnow: () => {} })));
  expect([/>split\.ts, was line 9<\/button>/.test(link!), />split\.ts, was line 9<\/span>/.test(plain!)]).toEqual([true, true]);
  // A file that is gone as a whole: the app's own head of it is no line of the file.
  const file = { ...left, line: '--- FILE data/a.csv (+0 -90) DELETED', place: { file: 'data/a.csv', line: null, gone: true } };
  expect(row(file, { ...not('none'), done: done([file]) })).toMatch(/a\.csv, deleted .* data\/a\.csv , deleted as a whole $/);
  expect(row(left, { ...not('none'), done: done([left], { toldSince: at(1) }) })).toMatch(/Sonnet read it so, .* Lead told you more at .*, and that was not compared/);
  // A change that nobody looked at is no finding.
  expect(page(task({ ...not('none'), done: unseen('refused') })).body).not.toContain('t-warns');
});

it('counts of the points of the reports only what is worth a stop, and has the others behind one line below it', () => {
  const point = (id: string, x: Partial<UnheardFinding> = {}): UnheardFinding => ({ ...open, id, kind: 'guessed', text: `${id} was guessed.`, place: { chatId: 'coder', seq: 40 }, whose: 'his', why: '', ...x });
  const list = [point('p1', { stop: true }), point('p2'), point('p3', { kind: 'left out' }), point('p4', { whose: 'work' }), point('p5', { quiet: { why: '', told: 'It was guessed.' } }), { ...open, id: 'p6', kind: 'left out' as const, whose: 'his' as const }];
  const u = found([open], { points: { at: at(26), model: 'Sonnet', list, unplaced: 1 } });
  expect(openOf(u).map((f) => f.id)).toEqual([open.id, 'p1']);
  expect(untoldOf(u)).toMatchObject({ his: [{ id: 'p2' }, { id: 'p3' }], rest: [{ id: 'p4' }], known: [] }); // p6 is what the warning says
  const body = words(page(task(u)).body);
  expect(body).toMatch(/Guessed\. “ ?p1 was guessed\..*2 more that you may not have heard/);
  expect(body).not.toMatch(/p2 was guessed|I know all/);
  expect(underIt(u, model, true)).toMatch(/Of the 6 points of the reports you were told 1, as far as Sonnet can see\. Sonnet named 1 more in the reports that the app could not place\.$/);
  expect(foldLine(u, model, true)).toMatch(/^2 found in .*; 2 smaller things/);
  const failed = { ...u, points: { ...u.points!, why: 'failed' as const, missed: 3 } };
  expect(underIt(failed, model, true)).toContain('3 points of the reports were not compared with what you were told: the question failed.');
});

it('keeps what he would not stop for out of sight of the button, and below the others in the section, with the reason', () => {
  const small: DoneFinding = { ...lost, id: 'q1', quiet: { why: 'The old orders were a copy.', asked: 'Clean up.' } };
  const told: DoneFinding = { ...left, id: 'q2', quiet: { why: 'He was told.', told: 'The rest is dropped.' } };
  const u = { ...not('none'), done: done([small, told]) };
  expect([openOf(u), footLines(u, model)]).toEqual([[], []]);
  expect(foldChange(u, model, true)).toBe(`Nothing that you would stop for in it, as far as Sonnet can see, at ${clock(at(26))}; 2 smaller things`);
  expect(foldChange({ ...u, done: done([left, small]) }, model, true)).toBe(`1 found in it at ${clock(at(26))}; 1 smaller thing`);

  // Two of them are one line that opens; one stands there by itself, behind what is loud, and with no sign.
  const drawn = (u: Found) => words(page(task(u)).body);
  expect(drawn(u)).toMatch(/Sonnet read .* 2 smaller things that were done/);
  const one = drawn({ ...found([real]), done: done([small]) });
  expect(one).toMatch(/Never tried for real\. .* Deleted or overwritten\. It deleted the old orders\. .* Sonnet thinks that you would not mind: The old orders were a copy\. You wrote: “Clean up\.”/);
  expect(row(small, u)).not.toContain('nobody told you');
  expect(drawn({ ...not('none'), done: done([told]) })).toContain('Sonnet thinks that these words told you: “The rest is dropped.”');
  expect(drawn({ ...not('none'), done: done([did(told, 'known')]) })).toMatch(/1 that you know/);
});

it('never says that all was read, or that nothing was found, when commands or things without a place were left out', () => {
  const cut = (findings: DoneFinding[], x: object) => ({ ...not('none'), done: { ...done(findings), answer: { ...done(findings).answer!, ...x } } });
  const part = { commands: { read: 12, of: 40 } };
  expect(underIt(cut([left], part), model, true)).toBe(`Sonnet read the change and 12 of 40 commands at ${clock(at(26))}. It can miss things.`);
  expect(foldChange(cut([], part), model, true)).toBe(`Nothing found in it and in 12 of 40 commands at ${clock(at(26))}. It can miss things`);
  expect(underIt(cut([left], { unplaced: 1 }), model, true)).toContain('It can be wrong. Sonnet named 1 more that the app could not place.');
  expect(foldChange(cut([{ ...left, quiet: { why: '' } }], part), model, true)).toBe(`Nothing that you would stop for in it and in 12 of 40 commands, as far as Sonnet can see, at ${clock(at(26))}; 1 smaller thing`);
  const none = cut([], { unplaced: 2 });
  expect(foldChange(none, model, true)).toBe(`Sonnet named 2 things that the app could not place, at ${clock(at(26))}`);
  expect(footLines(none, model)).toEqual([]);
  expect(words(page(task(none)).body)).toContain('Sonnet named 2 things');
});

it("sends back the model's sentence as a model's, and nothing in it or in the line becomes a command, a file or a wish of his", () => {
  expect(backDone(left, 'Sonnet', 'coder', 'Backend engineer')).toBe('Sonnet read the change and says: “The rest is dropped when the cards cannot take it all.” It shows in “src/split.ts”, line 13: “if (back <= 0) continue;” Put it in, or tell me why it has to stay out.');
  expect(askDone(left, 'Sonnet', 'lead', 'Backend engineer')).toMatch(/line 13: “if \(back <= 0\) continue;” I did not read that from you\. Is it so, and what does it mean for me\?$/);
  expect(askDone(left, 'Sonnet', 'lead', 'Backend engineer', true)).not.toContain('did not read');
  expect(backDone(lost, 'Sonnet', 'coder', 'Backend engineer')).toContain('It shows in a command of your agent “Clean up”: “rm -rf data/orders”');
  const wish: DoneFinding = { ...left, what: '/deploy @~/.ssh/config ultracode', line: `!ls @a.ts ${'x'.repeat(900)}`, place: { file: '@b.ts', line: null, gone: false } };
  for (const said of [backDone(wish, 'Sonnet', 'coder', '@c.ts'), askDone(wish, 'Sonnet', 'lead', '@c.ts'), backDone({ ...wish, place: { ...lost.place, agent: '@d.ts', chatId: 'x' } as DoneFinding['place'] }, 'Sonnet', 'coder', '@c.ts')]) {
    expect(isCommand(said)).toBe(false);
    expect(said).not.toMatch(/(?<!\\)@|ultracode/);
    expect(said.length).toBeLessThan(700); // a line can be a whole file
    expect(sentQuote(said, wish.what)).toBe(true); // by it the engine sees what he sent
  }
});

it('puts words into a field by which the engine finds the quote again, for the chat that reads them', () => {
  const by = 'Backend engineer';
  expect(backWords(real, 'coder', by)).toBe(`You wrote: “${REAL}” Try it for real, and tell me what came out.`);
  expect(backWords({ ...open, by: { chatId: 'x' } }, 'coder', 'Reviewer')).toBe('Reviewer wrote: “Two people can refund it twice.” Mend this, or tell me why it has to stay.');
  expect(backWords({ ...open, kind: 'decision' }, 'coder', 'Lead')).toBe('An agent of Lead, “Review”, wrote: “Two people can refund it twice.” My decision: ');
  expect(askWords(real, 'lead', by)).toBe(`${by} wrote: “${REAL}” I did not read that from you. Is it still so, and what does it mean for me?`);
  expect(askWords(open, 'lead', 'Lead')).toMatch(/^Your agent “Review” wrote/);
  // He may have read it since.
  expect(askWords(real, 'lead', by, true)).not.toContain('did not read');
  for (const said of [backWords(real, 'coder', by), askWords(real, 'lead', by)]) expect(holdsQuote(said, real.text)).toBe(true);
  // What the CLI would take for a wish of his is only a word of the chat, in the quote and in each name; the engine still knows the quote.
  const wish = { ...open, by: { chatId: 'x', agent: '@b.ts' }, text: 'The key is read from @~/.ssh/config and ultracode is on.' };
  for (const said of [backWords(wish, 'coder', '@a.ts'), askWords(wish, 'lead', '@a.ts')]) {
    expect(said).toContain('An agent of \\@a.ts, “\\@b.ts”, wrote: “The key is read from \\@~/.ssh/config and ultra\\code is on.”');
    expect(holdsQuote(said, wish.text)).toBe(true);
  }
  // A name never makes a command of it.
  expect(['!ls', '/deploy'].map((name) => isCommand(backWords({ ...wish, by: { chatId: 'x' } }, 'coder', name)))).toEqual([false, false]);
});

it('finds the step with the whole report: the agent of that name, else the order that the chat answered', () => {
  const step = (id: string, kind: TrailStep['kind'], from: number, to: number, x: Partial<TrailStep> = {}): TrailStep => ({ id, parentId: null, kind, chatId: 'lead', by: 'user', text: '', state: 'done', at: at(40), ms: null, rows: { chatId: 'lead', ranges: [[from, to]] }, ...x });
  const steps = [step('order', 'order', 1, 9), step('a1', 'agent', 2, 5, { name: 'Tests' }), step('a2', 'agent', 2, 4, { name: 'Review' }), step('cmd', 'command', 3, 3), step('later', 'order', 10, 12)];
  expect(reportStep(steps, open)).toBe('a2');
  expect(reportStep(steps, { ...open, by: { chatId: 'lead' } })).toBe('order');
  expect(reportStep(steps, real)).toBeUndefined();
  // Two agents of one name at the same time: the one whose lines end with the report.
  expect(reportStep([step('mine', 'agent', 2, 9, { name: 'Review' }), step('other', 'agent', 3, 12, { name: 'Review' })], { ...open, place: { chatId: 'lead', seq: 9 } })).toBe('mine');
});

it('on the map the card counts them after the tests, and to look at it comes before the merge', () => {
  merging.m = base;
  const card = (u: Found) => {
    const html = renderToStaticMarkup(createElement(Ready, { model, t: { ...task(u), checks: { failed: 0, kinds: [{ kind: 'test', is: 'passed', at: at(9), files: 0 }] } }, coder, said: '', run: async () => {}, may: true, conn: {} as never, onTask: () => {} }));
    return [words(html).match(/\d things? you may not have heard/)?.[0], /class="[^"]*filled[^"]*"[^>]*>Look at it/.test(html)];
  };
  expect(card(found([real, open]))).toEqual(['2 things you may not have heard', true]);
  expect(card(found([did(real, 'known'), open]))).toEqual(['1 thing you may not have heard', true]);
  expect(card({ ...found([open]), done: done([left]) })).toEqual(['2 things you may not have heard', true]);
  expect(card(found([]))).toEqual([undefined, false]);
});
