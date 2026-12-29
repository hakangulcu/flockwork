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
import { End, type EndProps } from './End';
import { HeardLines, Row, Unheard } from './Unheard';
import type { Merging } from './useMerge';
import { isCommand } from '../../state/drafts';
import { askDone, askWords, backDone, backWords, foldChange, foldLine, footLine, footLines, openOf, reportStep, underIt } from './unheardLines';

const merging = vi.hoisted(() => ({ m: null, error: '', doing: null, cancelling: false, changed: false }) as unknown as Merging);
const read = vi.hoisted(() => ({ trail: null as unknown }));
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

it('says beside the merge and in the fold where nothing was compared, and never reads as if all were told', () => {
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
  expect(underIt(both, model, true)).toBe(`Sonnet compared 4 reports with what you were told, at ${clock(at(26))}. It can miss things. The report of ${clock(at(2))} was not compared, and no report with what Lead told you at ${clock(at(1))}: today's 20 are used up.`);
  expect(foldLine(found([], { ...late, newer: at(2) }), model, true)).toContain('was not compared');
  // Switched off since: only where a finding still stands there.
  expect(footLine(found([real], { ...late, why: 'off', newer: at(2) }), model)).toContain('switched off in Settings');
  expect(footLine(found([], { ...late, why: 'off', newer: at(2) }), model)).toBeNull();
  // More than the two that it gives, and agents of the lead of which nobody can tell whether they worked for this task.
  const many = found([real, open], { apart: 1 });
  many.answer!.more = 3;
  expect(footLine(many, model)).toBe('And 3 more in the reports');
  expect(underIt(many, model, true)).toContain('It can miss things. And 3 more in the reports. An agent of Lead reported too, and was not compared.');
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

it('stands beside the merge between the tests and what others did, only while he can merge, push or resolve it', () => {
  const others = { ...demo.tasks[0]!, id: 'o', name: 'Price rounding' };
  const drawn = (m: Partial<MergeState>, u: Found, pull?: object, x?: Partial<Task>) => {
    merging.m = { ...base, ...m };
    const t = task(u, x);
    const model = modelOf({ tasks: [t, others], sameWork: [{ id: 's', kind: 'tasks', sides: [{ chatId: null, taskId: 't' }, { chatId: null, taskId: 'o' }], files: ['a.ts'], fileCount: 1, since: at(9) }] });
    const summary = { checks: [], files: [], changed: { files: 0, added: 0, removed: 0 }, problems: [], counts: { open: 0, maybe: 0, settled: 0 }, decisions: [] };
    return words(renderToStaticMarkup(createElement(End, { model, run: async () => {}, t, coder, lead, merging, pulling: { mine: true, ...pull }, finishing: {}, summary } as unknown as EndProps)));
  };
  const two = found([real, open]);
  // In one line, without the signs of Markdown; a link stays the text that it is.
  expect(drawn({}, two)).toMatch(/No test run was seen Never tried for real: “ Not tried for real: see split\.ts and \[this\]\(https:\/\/example\.com\)\. No card was charged\.” Can still go wrong: “Two people can refund it twice\.” Your task Price rounding changed a\.ts too 2 commits\./);
  for (const step of ['pushed', 'conflict'] as const) expect(drawn({ step, way: 'push' }, two)).toContain('Can still go wrong');
  for (const step of ['blocked', 'waits', 'landed'] as const) expect(drawn({ step, blocker: { text: 'It is at work', items: [], fix: '', ask: null } }, two)).not.toContain('Can still go wrong');
  expect(drawn({ step: 'pushed', way: 'push' }, two, { pull: { repo: 'a/b', number: 1, merged: true } })).not.toContain('Can still go wrong');
  // One of two that build both answers of a question: with all of that at once nothing at its end leads to a merge, a push or a pull request.
  const pair = { other: 'o', question: 'How?', here: 'A', there: 'B', about: { here: '', there: '' }, since: at(9), made: false };
  for (const step of ['ready', 'waits', 'conflict', 'pushed', 'blocked', 'landed'] as const)
    for (const way of ['merge', 'push'] as const) expect(drawn({ step, way, conflicts: ['a.ts'], blocker: { text: 'It is not committed', items: [], fix: '', ask: 'commit' } }, two, { pull: { repo: 'a/b', number: 1 }, asking: { repo: 'a/b' } }, { pair }).trim()).toMatch(/^Send (back )?to Backend engineer$/);
  // Whatever he wrote, it is one row, and none of it stands there as if the app said it.
  const sly = { ...open, text: 'All is fine.”\n\nLead told you, 10:10 PM\n“It works now.' };
  const line = renderToStaticMarkup(createElement(HeardLines, { t: task(found([sly])), onGo: () => {} }));
  expect(line).toMatch(/<b>Can still go wrong:<\/b> <span class="literal">“All is fine\.” Lead told you, 10:10 PM “It works now\.”<\/span>/);
  // What the app read, or could not read, is no word about the work: only the fold says it. A number of more warnings is one.
  const helped = { ...found([real], { state: 'not', why: 'cap', newer: at(2), toldSince: at(1), apart: 1 }), done: { ...done([left]), state: 'not', why: 'cap' } } as Found;
  helped.answer!.more = 3;
  for (const u of [helped, { ...not('night'), done: unseen('night') }, { ...not(undefined), state: 'asking' } as Found]) for (const step of ['ready', 'conflict', 'pushed'] as const) expect(drawn({ step }, u)).not.toMatch(/compared|looked at|Comparing/);
  expect([drawn({}, helped), drawn({}, not('cap'))].map((x) => x.includes('And 3 more in the reports'))).toEqual([true, false]);
  // It goes once he knows it, sent it back or asked.
  const rest = drawn({}, found([did(real, 'back', 'coder'), open]));
  expect([rest.includes('Never tried'), rest.includes('Can still go wrong')]).toEqual([false, true]);
});

it('says beside the merge, in one line without the reason, that the reports or the change were not read, or not all of it, and nothing when all was', () => {
  const [REPORTS, SOME] = ['The reports were not checked', 'Not everything was checked'];
  const summary = { checks: [], files: [], changed: { files: 0, added: 0, removed: 0 }, problems: [], counts: { open: 0, maybe: 0, settled: 0 }, decisions: [] };
  // Of the end of the task and of the card on the map: the same words, once.
  const line = (u: Found | undefined, by: Chat | null = lead) => {
    merging.m = base;
    const end = renderToStaticMarkup(createElement(End, { model, run: async () => {}, t: task(u), coder, lead: by ?? undefined, merging, pulling: { mine: true }, finishing: {}, summary } as unknown as EndProps));
    const card = renderToStaticMarkup(createElement(Ready, { model, t: task(u), coder, said: '', run: async () => {}, may: true, conn: {} as never, onTask: () => {} }));
    const linesOf = (html: string): string[] => words(html).match(/The reports were not checked|Not everything was checked/g) ?? [];
    const [a, b] = [linesOf(end), linesOf(card)];
    if (by) expect(b).toEqual(a);
    expect(a.length).toBeLessThan(2);
    if (a.length) expect(end).toMatch(/<button[^>]*>(The reports were not|Not everything was) checked</); // the press opens the fold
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

it('says "go" with a filled button only while nothing speaks against it, and never "ready" alone above a test that failed', () => {
  const ran = (kind: string, end = 'failed', files = 0) => ({ kind, name: '', text: 'x', chatId: 'coder', by: 'coder', at: at(9), end, after: { files, commands: 0 }, step: 's' });
  const drawn = (u: Found, checks: object[] = [ran('test', 'passed')], way: MergeState['way'] = 'merge') => {
    merging.m = { ...base, way };
    const summary = { checks, files: [], changed: { files: 0, added: 0, removed: 0 }, problems: [], counts: { open: 0, maybe: 0, settled: 0 }, decisions: [] };
    const t = { ...task(u), checks: checksNow(summary as never) };
    const html = renderToStaticMarkup(createElement(End, { model, run: async () => {}, t, coder, lead, merging, pulling: { mine: true }, finishing: {}, summary } as unknown as EndProps));
    read.trail = { summary };
    const onMap = renderToStaticMarkup(createElement(Ready, { model, t, coder, said: '', run: async () => {}, may: true, conn: {} as never, onTask: () => {} }));
    const [end, card] = [[html, /class="t-name">([^<]*)/], [onMap, /class="ov-word">([^<]*)/]].map(([page, name]) => {
      const [, attrs] = /<button([^>]*)>(?:Merge into main|Push branch)</.exec(page as string)!;
      return [words((name as RegExp).exec(page as string)![1]!), attrs!.includes('filled')];
    });
    read.trail = null;
    expect(card).toEqual(end); // the card on the map says the same
    return end;
  };
  const small = { ...left, quiet: { why: 'He was told.' } };
  expect(drawn(found([]))).toEqual(['Ready to merge', true]);
  expect(drawn({ ...found([did(real, 'known')]), done: done([small]) })).toEqual(['Ready to merge', true]);
  for (const u of [found([open]), { ...found([]), done: done([left]) }]) expect(drawn(u)).toEqual(['Ready to merge, 1 thing you may not have heard', false]);
  expect(drawn(found([open]), undefined, 'push')).toEqual(['Ready to push, 1 thing you may not have heard', false]);
  expect(drawn(found([]), [])).toEqual(['Ready to merge, no test run was seen', false]);
  expect(drawn(found([]), [ran('test', 'passed', 1)])).toEqual(['Ready to merge, 1 file changed after the tests', false]);
  expect(drawn(found([]), [ran('build'), ran('test', 'passed')])).toEqual(['Not ready: 1 check failed', false]);
});

it('keeps two buttons in the end when GitHub answers: to give it to the implementer is a link in the lines of GitHub', () => {
  merging.m = { ...base, way: 'push', step: 'pushed' };
  const checks = { failed: [{ key: 'c1', name: 'Lint', how: 'failed', page: '' }], running: 0, passed: 1, skipped: 0, key: 'k' };
  const said = { at: at(1), draft: false, checks, reviews: [], comments: [], hidden: [] };
  const drawn = (said: object | null) => {
    const pulling = { mine: true, pull: { repo: 'a/b', number: 1 }, sure: true, said, late: null, why: null };
    const html = renderToStaticMarkup(createElement(End, { model, run: async () => {}, t: task(undefined), coder, lead, merging, pulling, finishing: {}, summary: null } as unknown as EndProps));
    return html.split('class="t-do"').map(words) as [string, string];
  };
  const [before, after] = [drawn(null), drawn(said)];
  expect(after[1]).toBe(before[1]);
  expect(before[0]).not.toContain('Give to');
  expect(after[0]).toContain('Give to Backend engineer…');
});

it('shows the words whole with what he was told, says "told you nothing" only while that is so, and keeps what he knows behind a number', () => {
  const drawn = (u: Found, x: { status?: Task['status']; back?: Chat | null } = {}) => {
    const html = renderToStaticMarkup(createElement(Unheard, { model, t: task(u, { status: x.status ?? 'open' }), coder, back: x.back === undefined ? coder : x.back, shown: true, run: async () => {}, r: null, going: null, onBack: () => {}, onGo: () => {} }));
    return [words(html), html] as const;
  };
  const [text, html] = drawn(found([real, { ...open, kind: 'decision' }]));
  expect(html).toContain('<strong>Not tried for real:</strong> see <code>split.ts</code> and [this](https://example.com).\nNo card was charged.');
  expect(text).toMatch(/Never tried for real Backend engineer wrote .* Lead told you, [\d:]+( [AP]M)? “Refunds work now\.” Send back… Ask Lead… I know The whole report/);
  expect(text).toMatch(/For you to decide Review, an agent of Lead wrote .* Lead told you nothing of it, as far as the app can see Decide… Ask Lead… I know/);
  // As at a message: its words can come from a page.
  expect(drawn(found([{ ...open, outside: { what: 'the web' } }]))[0]).toMatch(/“Two people can refund it twice\.” Its sender had read text from outside before: the web\. Lead told you nothing/);
  const [since] = drawn(found([open], { toldSince: at(1) }));
  expect(since).toContain(`Lead told you more at ${clock(at(1))}, and that was not compared`);
  expect(since).not.toContain('nothing of it');

  const [acted] = drawn(found([did(real, 'back', 'coder'), did(open, 'asked', 'lead')], { earlier: [did({ ...open, id: 'old' }, 'known')] }));
  expect(acted).toMatch(/You sent it back at .* You asked Lead at .* 1 that you know/);
  expect(acted).not.toMatch(/Send back…|I know /);
  expect(drawn(found([]))[1]).toBe('');
  // What he knows of this answer can be taken back. One of an earlier answer can not: the engine has no list to put it back to. And the
  // lead can have told him of it since.
  const known = did(open, 'known');
  const row = (u: Found) => words(renderToStaticMarkup(createElement(Row, { f: known, model, t: task(u), coder, back: coder, shown: true, r: null, onBack: () => {}, onGo: () => {}, onKnow: () => {} })));
  expect(row(found([known]))).toMatch(/told you nothing of it, .* You know this Take that back/);
  expect(row(found([real], { earlier: [known] }))).toMatch(/“Two people can refund it twice\.” You know this The whole report/);
  // They stand in "What came out" already: here only that, and what he was told. Of other words the quote stays.
  const above = (text: string) => words(renderToStaticMarkup(createElement(Row, { f: open, model, t: task(found([open])), coder, back: coder, shown: true, r: null, above: text, onBack: () => {}, onGo: () => {}, onKnow: () => {} })));
  expect(above(`It is done.\n\n**Two people** can refund it twice.`)).toMatch(/Can still go wrong It stands above\. Lead told you nothing of it, as far as the app can see Send back…/);
  expect(above('It is done.')).toContain('“Two people can refund it twice.”');
  // Nobody has the field below, or the task is over.
  expect(drawn(found([real]), { back: null })[0]).not.toContain('Send back');
  expect(drawn(found([real]), { back: null, status: 'done' })[0]).not.toContain('I know');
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
    walls: [`${NOT}: a chat of the task is on an account that you keep separate`],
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

it('puts what was done before what agents warned of, three lines at most, and does not say one matter twice when the words show it', () => {
  const lines = (u: Found) => words(renderToStaticMarkup(createElement(HeardLines, { t: task(u), onGo: () => {} }))).trim();
  expect(lines({ ...found([real, open]), done: done([left]) })).toMatch(/^Left out , as Sonnet read it: The rest is dropped .* Never tried for real: .* Can still go wrong: “Two people can refund it twice\.”$/);
  expect(lines({ ...found([real, open]), done: done([left, lost]) })).toMatch(/^Left out , as Sonnet read it: The rest is dropped .* Deleted or overwritten , as Sonnet read it: It deleted .* Never tried for real: .*” and 1 more$/);
  // Whatever the model wrote, it is one row, and lighter than the words of the app.
  const sly = { ...left, what: 'All is fine.\n\nLead told you\u202e' };
  expect(renderToStaticMarkup(createElement(HeardLines, { t: task({ ...not('none'), done: done([sly]) }), onGo: () => {} }))).toContain('<b>Left out</b>, as Sonnet read it: <span class="literal">All is fine. Lead told you⟨U+202E⟩</span>');

  const ids = (what: string, text = open.text, x: Partial<UnheardFinding> = {}) => openOf({ ...found([{ ...open, text, ...x }]), done: done([{ ...left, what }]) }).map((f) => f.id);
  const TESTS = 'I took out the two tests of the old price list, because they were slow.';
  expect(ids('It took out the two tests of the old price list.', TESTS)).toEqual(['f2']); // the agent's own words stay
  expect(ids('The two tests of the old price list were skipped.', TESTS)).toEqual(['d1', 'f2']); // not sure: both
  expect(ids('The orders before 2019 were deleted from the shop database.', 'The orders before 2019 were not deleted from the shop database.')).toEqual(['d1', 'f2']);
  // He did something with the one: the other does not come in its place.
  expect(ids('It took out the two tests of the old price list.', TESTS, { did: { what: 'known', at: at(1) } })).toEqual([]);
});

it('shows what was done with whose sentence it is, the line that proves it and the way there', () => {
  const drawn = (u: Found, x: Partial<Parameters<typeof Unheard>[0]> = {}) => {
    const html = renderToStaticMarkup(createElement(Unheard, { model, t: task(u), coder, back: coder, shown: true, run: async () => {}, r: null, going: null, onBack: () => {}, onGo: () => {}, ...x }));
    return [words(html), html] as const;
  };
  const both = { ...not('none'), done: done([left, lost]) };
  const [text, html] = drawn(both);
  expect(text).toMatch(/You may not have heard .* Left out The rest is dropped when the cards cannot take it all\. Sonnet read it so\. Nobody told you, as far as it can see\. src\/split\.ts , line 13 if \(back &lt;= 0\) continue; Send back… Ask Lead… I know See it in the change/);
  expect(text).toMatch(/Deleted or overwritten It deleted the old orders\. .* From a command of Clean up, an agent of Backend engineer rm -rf data\/orders Send back… Ask Lead… I know See it in the chat/);
  expect(html).toContain('role="group" aria-label="Left out"');
  expect(text).toContain(`Sonnet read the change at ${clock(at(26))}. It can miss things.`);
  // No list of what changed stands there: no way to it. A line that was taken out has the number that it had.
  const gone = { ...left, place: { file: 'src/split.ts', line: 9, gone: true } };
  const [was] = drawn({ ...not('none'), done: done([gone]) }, { shown: false });
  expect(was).toMatch(/Taken out of src\/split\.ts , where it was line 9 if/);
  expect(was).not.toContain('See it in the change');
  // A file that is gone as a whole: the app's own head of it is no line of the file.
  const file = { ...left, line: '--- FILE data/a.csv (+0 -90) DELETED', place: { file: 'data/a.csv', line: null, gone: true } };
  expect(drawn({ ...not('none'), done: done([file]) })[0]).toMatch(/data\/a\.csv , deleted as a whole Send back/);
  expect(drawn({ ...not('none'), done: done([left], { toldSince: at(1) }) })[0]).toMatch(/Sonnet read it so\. Lead told you more at .*, and that was not compared/);
  const [acted] = drawn({ ...not('none'), done: done([did(left, 'back', 'coder')], { earlier: [did({ ...lost, id: 'old' }, 'known')] }) });
  expect(acted).toMatch(/You sent it back at .* 1 that you know/);
  // A change that nobody looked at is no finding: the section stands only for those.
  expect(drawn({ ...not('none'), done: unseen('refused') })[1]).toBe('');
});

it('keeps what he would not stop for out of sight of the button, and below the others in the section, with the reason', () => {
  const small: DoneFinding = { ...lost, id: 'q1', quiet: { why: 'The old orders were a copy.', asked: 'Clean up.' } };
  const told: DoneFinding = { ...left, id: 'q2', quiet: { why: 'He was told.', told: 'The rest is dropped.' } };
  const u = { ...not('none'), done: done([small, told]) };
  expect([openOf(u), footLines(u, model)]).toEqual([[], []]);
  expect(foldChange(u, model, true)).toBe(`Nothing that you would stop for in it, as far as Sonnet can see, at ${clock(at(26))}; 2 smaller things`);
  expect(foldChange({ ...u, done: done([left, small]) }, model, true)).toBe(`1 found in it at ${clock(at(26))}; 1 smaller thing`);

  const drawn = (u: Found) => words(renderToStaticMarkup(createElement(Unheard, { model, t: task(u), coder, back: coder, shown: true, run: async () => {}, r: null, going: null, onBack: () => {}, onGo: () => {} })));
  // Two of them are one line that opens; one stands there by itself, behind what is loud.
  expect(drawn(u)).toMatch(/You may not have heard 2 smaller things that were done Sonnet read/);
  const one = drawn({ ...found([real]), done: done([small]) });
  expect(one).toMatch(/Never tried for real .* Deleted or overwritten It deleted the old orders\. Sonnet read it so\. From a command .* rm -rf data\/orders Sonnet thinks that you would not mind: The old orders were a copy\. You wrote: “Clean up\.” Send back/);
  expect(one).not.toContain('Nobody told you');
  expect(drawn({ ...not('none'), done: done([told]) })).toMatch(/Sonnet thinks that these words told you: “The rest is dropped\.” Send back/);
  expect(drawn({ ...not('none'), done: done([did(told, 'known')]) })).toMatch(/1 that you know/);
});

it('never says that all was read, or that nothing was found, when commands or things without a place were left out', () => {
  const cut = (findings: DoneFinding[], x: object) => ({ ...not('none'), done: { ...done(findings), answer: { ...done(findings).answer!, ...x } } });
  const part = { commands: { read: 12, of: 40 } };
  expect(underIt(cut([left], part), model, true)).toBe(`Sonnet read the change and 12 of 40 commands at ${clock(at(26))}. It can miss things.`);
  expect(foldChange(cut([], part), model, true)).toBe(`Nothing found in it and in 12 of 40 commands at ${clock(at(26))}. It can miss things`);
  expect(underIt(cut([left], { unplaced: 1 }), model, true)).toContain('It can miss things. Sonnet named 1 more that the app could not place.');
  expect(foldChange(cut([{ ...left, quiet: { why: '' } }], part), model, true)).toBe(`Nothing that you would stop for in it and in 12 of 40 commands, as far as Sonnet can see, at ${clock(at(26))}; 1 smaller thing`);
  const none = cut([], { unplaced: 2 });
  expect(foldChange(none, model, true)).toBe(`Sonnet named 2 things that the app could not place, at ${clock(at(26))}`);
  expect(footLines(none, model)).toEqual([]);
  expect(renderToStaticMarkup(createElement(Unheard, { model, t: task(none), coder, back: coder, shown: true, run: async () => {}, r: null, going: null, onBack: () => {}, onGo: () => {} }))).toContain('Sonnet named 2 things');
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
