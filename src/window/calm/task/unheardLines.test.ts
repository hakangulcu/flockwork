import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { AppState, Chat, MergeState, Task, TrailStep, Unheard as Found, UnheardFinding, UnheardSetting } from '../../../shared/protocol';
import { holdsQuote } from '../../../shared/quote';
import { makeDemo } from '../../demo/data';
import { Ready } from '../../map/next/hands/Ready';
import { clock, Model, resetTime } from '../../model';
import { initialState, reduce } from '../../state/reducer';
import { End, type EndProps } from './End';
import { HeardLines, Row, Unheard } from './Unheard';
import type { Merging } from './useMerge';
import { isCommand } from '../../state/drafts';
import { askWords, backWords, foldLine, footLine, reportStep, underIt } from './unheardLines';

const merging = vi.hoisted(() => ({ m: null, error: '', doing: null, cancelling: false, changed: false }) as unknown as Merging);
vi.mock('./useMerge', async (real) => ({ ...(await real<typeof import('./useMerge')>()), useMerge: () => merging }));

const now = new Date().setHours(15, 0, 0, 0); // times are said without their day
vi.useFakeTimers({ toFake: ['Date'], now });
const at = (min: number) => new Date(now - min * 60_000).toISOString();
const demo = makeDemo(now).events.reduce(reduce, initialState).app!;
const chat = (id: string, name: string): Chat => ({ ...demo.chats.find((c) => !c.found && !c.openElsewhere && c.accountId === 'acc-work')!, id, name, state: 'idle', taskId: 't', closedAt: null, openRequests: undefined, needs: undefined, words: undefined, screenWaits: null, asksTrust: undefined });
const [lead, coder] = [chat('lead', 'Lead'), chat('coder', 'Backend engineer')];
const setting: UnheardSetting = { on: true, most: 20, today: 6, ways: [{ provider: 'claude', model: 'Sonnet', effort: 'low' }], fixed: null };
const modelOf = (x: Partial<AppState> = {}) => new Model({ ...demo, chats: [lead, coder], limits: [], unheard: setting, ...x }, {}, new Set(), now);
const model = modelOf();

const REAL = '**Not tried for real:** see `split.ts` and [this](https://example.com).\nNo card was charged.';
const real: UnheardFinding = { id: 'f1', kind: 'never real', by: { chatId: 'coder' }, at: at(30), text: REAL, place: { chatId: 'coder', seq: 7 }, told: { chatId: 'lead', at: at(28), text: 'Refunds work now.', place: { chatId: 'lead', seq: 4 } } };
const open: UnheardFinding = { id: 'f2', kind: 'open', by: { chatId: 'lead', agent: 'Review' }, at: at(29), text: 'Two people can refund it twice.', place: { chatId: 'lead', seq: 3 }, told: null };
const found = (findings: UnheardFinding[], x: Partial<Found> = {}): Found => ({ state: 'answered', at: at(26), leadId: 'lead', asked: at(27), newer: null, toldSince: null, earlier: [], answer: { at: at(26), model: 'Sonnet', reports: 4, leftOut: 0, findings }, ...x });
const not = (why: Found['why'], x: Partial<Found> = {}): Found => ({ ...found([]), answer: null, state: 'not', why, ...x });
const did = (f: UnheardFinding, what: 'known' | 'back' | 'asked', chatId?: string): UnheardFinding => ({ ...f, did: { what, at: at(5), chatId } });
const words = (html: string) => html.replaceAll('&#x27;', "'").replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

it('says beside the merge and in the fold where nothing was compared, and never reads as if all were told', () => {
  const NOT = 'The reports were not compared with what you were told';
  const says = (u: Found | undefined, m = model) => [footLine(u, m), foldLine(u, m, true)];
  expect(says(not('cap'))).toEqual([`${NOT}: today's 20 are used up`, "No: today's 20 are used up"]);
  expect(says(not('night'))[0]).toBe(`${NOT}: Night mode is on`);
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
  expect(underIt(both, model, true)).toBe(`Sonnet compared 4 reports with what you were told, at ${clock(at(26))}. It can miss things. ${footLine(both, model)}.`);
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
  const line = renderToStaticMarkup(createElement(HeardLines, { model, t: task(found([sly])), onGo: () => {} }));
  expect(line).toMatch(/<b>Can still go wrong:<\/b> <span class="literal">“All is fine\.” Lead told you, 10:10 PM “It works now\.”<\/span>/);
  // It goes once he knows it, sent it back or asked.
  const rest = drawn({}, found([did(real, 'back', 'coder'), open]));
  expect([rest.includes('Never tried'), rest.includes('Can still go wrong')]).toEqual([false, true]);
});

it('shows the words whole with what he was told, says "told you nothing" only while that is so, and keeps what he knows behind a number', () => {
  const drawn = (u: Found, x: { status?: Task['status']; back?: Chat | null } = {}) => {
    const html = renderToStaticMarkup(createElement(Unheard, { model, t: task(u, { status: x.status ?? 'open' }), coder, back: x.back === undefined ? coder : x.back, run: async () => {}, r: null, going: null, onBack: () => {}, onGo: () => {} }));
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
  const row = (u: Found) => words(renderToStaticMarkup(createElement(Row, { f: known, model, t: task(u), coder, back: coder, r: null, onBack: () => {}, onGo: () => {}, onKnow: () => {} })));
  expect(row(found([known]))).toMatch(/told you nothing of it, .* You know this Take that back/);
  expect(row(found([real], { earlier: [known] }))).toMatch(/“Two people can refund it twice\.” You know this The whole report/);
  // Nobody has the field below, or the task is over.
  expect(drawn(found([real]), { back: null })[0]).not.toContain('Send back');
  expect(drawn(found([real]), { back: null, status: 'done' })[0]).not.toContain('I know');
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
    const html = renderToStaticMarkup(createElement(Ready, { t: task(u), coder, said: '', run: async () => {}, may: true, conn: {} as never, onTask: () => {} }));
    return [words(html).match(/\d things? that you may not have heard/)?.[0], /class="[^"]*filled[^"]*"[^>]*>Look at it/.test(html)];
  };
  expect(card(found([real, open]))).toEqual(['2 things that you may not have heard', true]);
  expect(card(found([did(real, 'known'), open]))).toEqual(['1 thing that you may not have heard', true]);
  expect(card(found([]))).toEqual([undefined, false]);
});
