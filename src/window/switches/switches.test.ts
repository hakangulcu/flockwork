import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CANCELLED } from '../../shared/mix-words';
import { giveWords } from '../../shared/pull-words';
import type { Id, MixState, MixTask, MixUnfit, TaskPair, TrailStep, UnheardFinding } from '../../shared/protocol';
import { messageOf, type Comment } from '../calm/task/comments';
import { backWords } from '../calm/task/unheardLines';
import { makeDemo } from '../demo/data';
import { OFF } from '../demo/mix';
import { withSwitchesDay } from '../demo/switches-day';
import { homeOf, mergeAsks, type Merges } from '../home';
import { Model } from '../model';
import type { Connection } from '../state/client';
import { initialState, reduce } from '../state/reducer';
import { Product } from './Product';
import { foldedTo, placesOf as placed, Presses, seesAlone, type Press } from './rows';
import { saidOf } from './Row';
import { leftOf } from './Setting';
import { Page } from './SwitchesPage';
import { MostReady, readyIn, ToSwitches, WaysTo } from './ways';
import { footOf, headOf, isReady, lineOf, sinceOf, wordsOf, type Facts, type Foot, type Part } from './words';

const NAMES: Record<Id, string> = { dark: 'Dark mode', cart: 'Small cart', search: 'Search', cargo: 'Kargo sayfası', old: 'Old banner' };
const NOW = Date.now();
const AT = new Date(NOW).toISOString();
const CART = 'src/cart/Cart.tsx';
const task = (taskId: Id, on = false, more: Partial<MixTask> = {}): MixTask => ({ taskId, on, is: 'ready', waits: null, files: [], commit: on ? 'c' : null, newer: null, unfit: null, ...more });
const not = (waits: string): Partial<MixTask> => ({ is: 'not_ready', waits });
const unfit = (with_: MixUnfit['with'], by: MixUnfit['by'], others: Id[] = [], files = [CART]): Partial<MixTask> => ({ unfit: { with: with_, by, others: others.map((taskId) => ({ taskId, files })), files, text: '' } });
const mix = (tasks: MixTask[], more: Partial<MixState> = {}): MixState => ({
  projectId: 'p', at: AT, way: 'merge', base: 'main', folder: '/w/_mixes/shop', commit: 'x', baseAt: AT, tasks, baseNewer: false, gone: [], changed: [], notes: [], problem: null, doing: null, setup: null, merged: null, loses: [], ran: true, run: OFF, ...more,
});
const facts = (m: MixState, more: Partial<Facts> = {}): Facts => ({ mix: m, product: 'shop', name: (id) => NAMES[id] ?? id, asked: () => 'What he asked', pair: () => '', asks: () => '', failed: () => '', comments: () => 0, unheard: () => 0, tests: () => 'read', compared: () => '', ...more });
const placesOf = (was: Parameters<typeof placed>[0], tasks: MixTask[], more?: Partial<Facts>) => placed(was, tasks, (t) => isReady(t, facts(mix(tasks), more)));
const plain = (parts: readonly Part[]) => parts.map((x) => (typeof x === 'string' ? x : 'b' in x ? x.b : 'code' in x ? x.code : x.name)).join('');

it('the heads count as ready only what each row calls so: with a reason behind it too, but not after a failed check, nor before git answered', () => {
  const { app } = withSwitchesDay(makeDemo(NOW), 'usual').events.reduce(reduce, initialState);
  const heads = (failed: Id[], unread: Id[] = []) => {
    const checks = (id: Id) => ({ failed: failed.includes(id) ? 1 : 0, kinds: [] }); // "no test run was seen" where none failed
    const model = new Model({ ...app!, projects: app!.projects.map((p) => ({ ...p, trusted: { at: AT, folder: '/' } })), tasks: app!.tasks.filter((t) => ['fuel', 'engine', 'soft'].includes(t.id)).map((t) => ({ ...t, checks: checks(t.id) })) }, {}, new Set(), NOW);
    const merges: Merges = new Map(mergeAsks(model).flatMap((a) => (unread.includes(a.taskId) ? [] : [[a.key, { step: 'ready' as const, way: 'merge' as const }]])));
    const ways = { model, ready: readyIn(model, merges), at: null, open() {} };
    const says = (what: Parameters<typeof createElement>[0], props: object = {}) => renderToStaticMarkup(createElement(WaysTo, { value: ways }, createElement(what, props))).replace(/<[^>]+>/g, '');
    return [says(ToSwitches as never, { project: model.task('fuel')!.projectId }), says(MostReady), homeOf(model, merges, AT).ready.length];
  };
  expect(heads([])).toEqual(['3 ready to merge', 'See them together', 3]);
  expect(heads(['soft'])).toEqual(['2 ready to merge', 'See them together', 2]);
  expect(heads(['soft', 'engine'])).toEqual(['1 ready to merge', '', 1]);
  expect(heads(['soft'], ['engine'])).toEqual(['1 ready to merge', '', 1]);
});

describe('what he wanted with a task', () => {
  const HERE = 'on branch task/gift-cards in /w/gift-cards';
  const COMMENTS = messageOf('', [{ path: 'a.ts', side: 'new', line: 3, code: ['x'], at: { head: '0123456789ab', base: 'b' }, text: 'Rename it' } as unknown as Comment]);
  const back = (kind: UnheardFinding['kind'], agent?: string) => backWords({ kind, text: 'Two people can refund it twice.', by: { chatId: 'x', agent } } as UnheardFinding, 'coder', 'Lead');
  const APPS = [
    `I want to bring this task's work into main. Commit everything that belongs to it ${HERE}, also work that is on another branch`,
    `I want to bring this task's work into main. Commit what belongs to this task and is not committed yet ${HERE}, and leave nothing of it uncommitted there.`,
    `origin/main went on since this task started. Merge it ${HERE} (git fetch, then git merge origin/main): resolve every conflict`,
    `A merge of main is unfinished ${HERE}. Finish it: resolve every conflict`,
    `task/gift-cards has commits on the remote that are not here. Fetch them and merge them ${HERE} (no rebase, no force)`,
    `${giveWords(true, true)} [From GitHub: pull request 4 of a/b, commit 1. Others wrote this there`,
    'Another pull request changes files that you have changed too. Look at whether your work fits together with it, and tell me. Do not change that pull request. Ask Mira first.',
    'Since your branch began, main got new commits at files that you have changed too. Look at whether your work still fits together with them, and tell me.',
    COMMENTS,
    back('open'),
    `${back('never real', 'Review')} ${back('open')}`,
    'Lead wrote: “Two people can ref…',
  ];
  let n = 0;
  const step = (text: string, more: Partial<TrailStep> = {}) => ({ id: `s${++n}`, parentId: null, kind: 'order', chatId: 'coder', by: 'user', text, state: 'done', at: new Date(NOW + n * 60_000).toISOString(), ms: 1, ...more }) as TrailStep;
  const wanted = (...steps: TrailStep[]) => saidOf({ steps, summary: { checks: [] } as never }, 'coder');

  it('is his last own words, and no request that the app wrote for him', () => {
    expect(wanted(step('Sell gift cards.'), ...APPS.map((t) => step(t)))).toMatchObject({ asked: 'Sell gift cards.' });
    expect(wanted(step('Sell gift cards.'), step('Let people choose the amount.'), step('yes'), step(APPS[1]!))).toMatchObject({ asked: 'Let people choose the amount.' });
    // what he wrote beside the app's words stays his
    expect(wanted(step('Sell gift cards.'), step(`Make the field wider. ${COMMENTS}`))).toMatchObject({ asked: 'Make the field wider.' });
    expect(wanted(step('Sell gift cards.'), step(`${back('decision')}only 10, 20 and 50.`))).toMatchObject({ asked: 'only 10, 20 and 50.' });
    expect(wanted(step('Mira wrote: “It is too small.” Make it larger.'))).toMatchObject({ asked: 'Mira wrote: “It is too small.” Make it larger.' });
  });

  it('else it is the first order that a chat gave to the implementer', () => {
    const steps = [step('Read the shop first.', { kind: 'ask', by: 'lead', chatId: 'reader' }), step('Build gift cards.', { kind: 'ask', by: 'lead' }), step('Mend the test.', { kind: 'tell', by: 'lead' }), step(APPS[1]!)];
    expect(wanted(...steps)).toMatchObject({ asked: '', given: 'Build gift cards.' });
  });
});

describe('the second line of a row', () => {
  const says = (tasks: MixTask[], more?: Partial<Facts>) => tasks.map((t) => wordsOf(lineOf(t, facts(mix(tasks), more))));

  it('names both of two that do not fit, and what he switches off to see the other one', () => {
    expect(says([task('dark', true), task('cart', false, unfit('tasks', 'on', ['dark']))])).toEqual(['Stays on. To see Small cart, switch this off', 'Does not fit while Dark mode is on: both changed cart/Cart.tsx']);
    expect(says([task('dark', true), task('search', true), task('cart', false, unfit('tasks', 'on', ['dark', 'search']))])).toEqual([
      'Stays on. To see Small cart, switch this and Search off',
      'Stays on. To see Small cart, switch this and Dark mode off',
      'Does not fit while Dark mode or Search is on: both changed cart/Cart.tsx',
    ]);
    expect(says([task('dark', true), task('search', true), task('cart', false, unfit('together', 'on', ['dark', 'search'], [CART, 'src/a.ts']))])).toEqual([
      'Stays on. To see Small cart, switch this or Search off',
      'Stays on. To see Small cart, switch this or Dark mode off',
      'Does not fit while Dark mode and Search are both on: Cart.tsx and 1 more',
    ]);
  });

  it('says for every other refusal what happened: at the base, at a file, when it goes out, and with Update', () => {
    expect(says([task('cart', false, unfit('base', 'on'))])).toEqual(['Does not fit with main: both changed cart/Cart.tsx']);
    expect(says([task('cart', false, unfit('files', 'on', [], ['next-env.d.ts']))])).toEqual(['Not put in: it would write over next-env.d.ts, changed where shop runs']);
    // by off: the first one needs it, the others are what that one does not fit with
    expect(says([task('dark', true, unfit('base', 'off', ['cargo', 'search']))])).toEqual(['Stays on: without it Kargo sayfası does not fit any more']);
    expect(says([task('dark', true, unfit('tasks', 'update', ['cargo']))])).toEqual(['Not updated: does not fit any more while Kargo sayfası is on: cart/Cart.tsx']);
    expect(says([task('dark', true, unfit('base', 'update'))])).toEqual(['Not updated: does not fit any more with main: cart/Cart.tsx']);
  });

  it('else the first of these that is true: who asks him, what waits, what failed, what he asked', () => {
    const waits = task('cart', false, { ...not('"Reviewer" is still at it'), files: [CART] });
    expect(says([waits], { asks: () => 'Lead' })).toEqual(['Lead asks you']);
    expect(says([waits], { failed: () => 'npm test failed' })).toEqual(['Reviewer is still at it: cart/Cart.tsx']);
    expect(says([task('dark', true, { newer: 'commits' })])).toEqual(['Has newer commits than you see here']);
    expect(says([task('dark', true)], { failed: () => 'npm test failed' })).toEqual(['npm test failed. What he asked']);
    expect(says([task('dark', true, { is: 'pushed' })])).toEqual(['Pushed. What he asked']);
    expect(says([task('dark', true)])).toEqual(['What he asked']);
    expect(wordsOf(lineOf(task('dark'), facts(mix([])), 'in'))).toBe('Goes in…');
  });

  it('spells out signs of a file name that cannot be seen', () => {
    expect(says([task('cart', false, unfit('base', 'on', [], ['a\u202eb.ts']))])[0]).not.toContain('\u202e');
  });
});

describe('the head', () => {
  const head = (m: MixState) => {
    const h = headOf(facts(m), NOW, true);
    return [h.title, plain(h.line).replace(/as of [^.]*(?=\.|$)/, 'as of NOW'), h.update];
  };
  it('says how many are on, with which base, and what Update would bring', () => {
    expect(head(mix([task('dark', true), task('cart')]))).toEqual(['1 branch is on', 'With main as of NOW', false]);
    expect(head(mix([task('cart')]))).toEqual(['Nothing is on', 'This is main alone, as of NOW', false]);
    expect(head(mix([task('cart')], { folder: null, baseAt: null }))).toEqual(['Nothing is on yet', 'Switch on what you want to see together with main', false]);
    expect(head(mix([task('dark', true, { newer: 'commits' })], { baseNewer: true, gone: [{ taskId: 'old', name: 'Old banner' }] }))).toEqual(['1 branch is on', 'With main as of NOW. Newer: main and 1 branch. Closed: Old banner', true]);
    expect(head(mix([], { gone: [{ taskId: 'old', name: 'Old banner' }] }))[1]).toMatch(/^With main/); // its work lies there still, so it is not main alone
  });
});

describe('what runs is not what is on', () => {
  it('says with what it was started, never what it shows', () => {
    const since = (s: object) => sinceOf({ behind: true, since: { in: [], out: [], newer: [], base: false, ...s } }, { base: 'main' }, (id) => NAMES[id] ?? id);
    expect(since({ in: ['dark'], out: ['search'] })).toBe('Started without Dark mode, and with Search, which is off now.');
    expect(since({ in: ['dark', 'cart', 'search', 'cargo'], newer: ['old'], base: true })).toBe('Started without Dark mode, Small cart and 2 more, with older commits of Old banner, and with an older main.');
    expect(sinceOf({ behind: true, since: null }, { base: 'main' }, String)).toBe('Started with another command.');
    expect(sinceOf({ behind: false, since: null }, { base: 'main' }, String)).toBe('');
  });
});

describe('the foot', () => {
  const foot = (m: MixState, more?: Partial<Facts>, stopping?: boolean): (string | boolean | undefined)[] => {
    const f: Foot = footOf(facts(m, more), NOW, stopping);
    return [f.title, f.lines.map(plain).join(' / '), f.quiet, f.act?.label, ...(f.act?.quiet ? [true] : [])];
  };
  const two = [task('dark', true), task('cart', true), task('search')];

  it('has the button only when all that is on can go as he saw it', () => {
    expect(foot(mix(two))).toEqual(['These 2 fit together with main', '', 'Git found no conflict. Whether it works is for you to see.', 'Merge 2 into main']);
    expect(foot(mix(two.slice(0, 1)))[3]).toBe('Merge into main');
    expect(foot(mix([task('search')]))).toEqual(['Only what is on gets merged', '', '', undefined]);
    expect(foot(mix([...two, task('cargo', true, not('"Reviewer" is still at it'))]))).toEqual(['One branch holds it back', 'Kargo sayfası: Reviewer is still at it.', 'Switch it off to merge the other 2 now, or wait for it.', undefined]);
    expect(foot(mix([task('dark', true, not('"Reviewer" is still at it'))]))[2]).toBe('The button comes when it is ready.');
    expect(foot(mix([task('dark', true, { newer: 'commits' })]))[0]).toBe('Update first, and look again');
    expect(foot(mix(two, { baseNewer: true }))[3]).toBeUndefined();
    expect(foot(mix([task('dark', true, { newer: 'commits', ...unfit('base', 'update') })])).slice(0, 2)).toEqual(['Update did not go', 'Dark mode does not fit any more.']);
    expect(foot(mix(two, { problem: 'Take `a` away.' })).slice(0, 2)).toEqual(['No switch moves now', 'Take a away.']);
  });

  it('stays, but is not the first thing to do, when a test failed or his comments were not sent; and it says what he did not see run', () => {
    expect(foot(mix(two), { failed: (id) => (id === 'dark' ? 'npm test failed' : ''), unheard: (id) => (id === 'dark' ? 1 : 0), comments: (id) => (id === 'cart' ? 2 : 0) })).toEqual([
      'These 2 fit together with main', 'Dark mode: npm test failed. / Dark mode: 1 thing that you may not have heard. / Small cart: your 2 comments are not sent.', 'Git found no conflict. Whether it works is for you to see.', 'Merge 2 into main', true,
    ]);
    expect(foot(mix(two, { ran: false }))[2]).toBe('Git found no conflict. The app has not seen shop run with these 2 together.'); // also right after it fell over
    const confirm = { file: 'package.json', was: 'vite', runs: 'seed && vite', unclear: false };
    expect(foot(mix(two, { ran: false, run: { ...OFF, confirm } }))[2]).toBe('Git found no conflict. npm run dev runs something else with these 2.');
  });

  it('folds away no warning, and counts nothing of one kind as another', () => {
    const four = ['dark', 'cart', 'search', 'cargo'].map((id) => task(id, true));
    const lines = (more: Partial<Facts>, tasks = four) => foot(mix(tasks), more)[1]!.toString().split(' / ');
    const failed = (id: string) => (id === 'cargo' ? '' : 'npm test failed');
    const unheard = (id: string) => ({ dark: 1, cargo: 2 })[id] ?? 0;
    expect(lines({ failed, unheard })).toEqual(['npm test failed in 3 branches: Dark mode, Small cart and Search.', 'Dark mode: 1 thing that you may not have heard.', 'Kargo sayfası: 2 things that you may not have heard.']);
    expect(lines({ failed: (id) => (id === 'dark' ? 'npx vitest failed' : failed(id)), unheard, comments: () => 1 })).toEqual([
      'Checks failed in 3 branches: Dark mode, Small cart and Search.', 'Dark mode: 1 thing that you may not have heard.', 'Kargo sayfası: 2 things that you may not have heard.', 'Your comments in 4 branches are not sent: Dark mode, Small cart and 2 more.',
    ]);
    // more warnings than fit: one line, with a way to each of the tasks, for the words stand there
    const all = footOf(facts(mix([...four, task('old', true)]), { failed: () => 'npm test failed', unheard: () => 2 }), NOW).lines;
    expect(all.map(plain)).toEqual(['npm test failed in 5 branches: Dark mode, Small cart and 3 more.', '10 things that you may not have heard, in 5 branches: Dark mode, Small cart, Search, Kargo sayfası and Old banner.']);
    expect(all[1]!.flatMap((x) => (typeof x === 'object' && 'open' in x ? [x.open] : []))).toEqual(['dark', 'cart', 'search', 'cargo', 'old']);
  });

  it('says what the app does not know yet: how the tests went, and what was not compared', () => {
    const also = (more: Partial<Facts>) => footOf(facts(mix(two), more), NOW).also.map(plain);
    expect(also({ tests: (id) => (id === 'dark' ? 'reading' : 'read') })).toEqual(['Still reading how the tests went…']);
    expect(also({ tests: (id) => (id === 'dark' ? 'unknown' : 'read') })).toEqual(['Dark mode: the app could not read how its tests went.']);
    expect(also({ compared: () => 'Comparing the reports with what you were told…' })).toEqual(['Dark mode and Small cart: Comparing the reports with what you were told…']);
  });

  it('says that he cancelled, how many went, and which did not', () => {
    const merged = { at: AT, way: 'merge' as const, done: ['dark'], stopped: { taskId: 'cart', why: CANCELLED } };
    const rest = [task('cart', true), task('search', true)];
    expect(foot(mix(two, { doing: 'merge', merged: { ...merged, stopped: null } }), {}, true)).toEqual(['Stopping…', '1 of 2 is in.', 'The one that goes now may still get in, and no other one does.', undefined]);
    expect(foot(mix(rest, { merged }))).toEqual(['Merged 1 of 3, then you cancelled', 'Not merged: Small cart and Search.', 'Git found no conflict. Whether it works is for you to see.', 'Merge 2 into main']);
    expect(foot(mix(rest, { merged: { ...merged, done: [] } }))[0]).toBe('You cancelled, so nothing was merged');
  });

  it('counts while it goes, and keeps what was merged and why it stopped', () => {
    const merged = { at: AT, way: 'merge' as const, done: ['dark'], stopped: null };
    expect(foot(mix(two, { doing: 'merge', merged }))).toEqual(['Merging into main…', '1 of 2 is in. Now: Small cart', '', 'Cancel']);
    expect(foot(mix(two, { doing: 'merge' }))[1]).toBe('0 of 2 are in. Now: Dark mode');
    const stopped = { ...merged, stopped: { taskId: 'cart', why: '"Implementer" is still at work' } };
    const rest = (more: Partial<MixTask>) => [task('cart', true, more), task('search', true)];
    expect(foot(mix(rest(not('"Implementer" is still at work')), { merged: stopped }))).toEqual(['Merged 1 of 3, then it stopped', 'Small cart: Implementer is still at work.', 'Switch it off to merge the other one now, or wait for it.', undefined]);
    // it can go again: the reason stays in sight beside the button
    expect(foot(mix(rest({}), { merged: { ...stopped, stopped: { taskId: 'cart', why: 'The remote refused it' } } })).slice(1, 4)).toEqual(['Small cart: The remote refused it.', 'Git found no conflict. Whether it works is for you to see.', 'Merge 2 into main']);
    expect(foot(mix([task('search')], { merged }))[2]).toBe('They stay open until you finish them.');
  });

  it('pushes where there is a remote, and a newer base holds nothing back there', () => {
    const push = { way: 'push' as const, base: 'origin/main', baseNewer: true };
    expect(foot(mix(two, push))).toEqual(['These 2 fit together with origin/main', '', 'Git found no conflict. Each branch goes to the remote, and nothing is merged.', 'Push 2 branches']);
    expect(foot(mix(two.map((t) => ({ ...t, is: 'pushed' as const })), push)).slice(0, 4)).toEqual(['All that is on is pushed', '', 'Open their pull requests in each branch.', undefined]);
  });
});

describe('the rows and the presses', () => {
  it('keep their place and their group while the page is open; what is new comes at the end', () => {
    const first = placesOf(null, [task('dark'), task('cart', false, not('x')), task('search')]);
    expect(first).toEqual({ ready: ['dark', 'search'], not: ['cart'] });
    expect(placesOf(first, [task('search', false, not('x')), task('cart')])).toBe(first); // one got ready, one did not stay so, one is merged
    expect(placesOf(first, [task('old'), task('cart'), task('dark')])).toEqual({ ready: ['dark', 'search', 'old'], not: ['cart'] });
    expect(foldedTo(['a', 'b', 'c', 'd', 'e'], (id) => id === 'e')).toEqual(['a', 'b', 'c', 'e']);
  });

  it('go one after the other, a second press takes out one that waits, and one that failed ends the rest', async () => {
    const sent: Press[] = [];
    const ends: ((ok: boolean) => void)[] = [];
    const p = new Presses((x) => (sent.push(x), new Promise((yes, no) => ends.push((ok) => (ok ? yes(null) : no(new Error('no')))))), () => {});
    const said = () => sent.map((x) => `${x.on ? '+' : '-'}${x.ids}`);
    for (const id of ['a', 'b', 'c']) p.press([id], true, 0);
    p.press(['a'], true, 0); // it goes already
    p.press(['b'], true, 0); // not any more
    expect([said(), !!p.of('a'), !!p.of('b'), !!p.of('c')]).toEqual([['+a'], true, false, true]);
    p.hold(true); // the app is at something else there
    ends[0]!(true);
    await Promise.resolve().then(() => {});
    expect(said()).toEqual(['+a']);
    p.hold(false);
    expect(said()).toEqual(['+a', '+c']);
    p.press(['a', 'c', 'd'], false, 0); // all off: those that are on their way are left alone
    expect(p.waits.map((x) => x.ids)).toEqual([['a', 'd']]);
    ends[1]!(false);
    await new Promise((r) => setTimeout(r));
    expect([p.any, sent.length]).toEqual([false, 2]);
  });
});

describe('the page', () => {
  const page = (m: MixState, pairs: Record<Id, TaskPair> = {}) => {
    const { app } = withSwitchesDay(makeDemo(), 'usual').events.reduce(reduce, initialState);
    const model = new Model({ ...app!, tasks: app!.tasks.map((t) => (pairs[t.id] ? { ...t, pair: pairs[t.id] } : t)), mixes: [m] }, {}, new Set(), NOW);
    vi.stubGlobal('innerWidth', 1440);
    return renderToStaticMarkup(createElement(Page, { model, conn: {} as Connection, run: async () => null, projectId: 'p-lander', covered: 0, onOpen() {}, onBack() {}, onMap() {}, onSetting() {}, mix: m, product: 'Moon lander' }));
  };
  const merged = { at: AT, way: 'merge' as const, done: ['fuel'], stopped: null };
  const ticks = (html: string) => html.split('class="mx-tick"').length - 1;

  it('has a tick for what is merged, and a switch again when the task has something new', () => {
    // while it goes the engine still lists it
    const goes = page(mix([task('fuel', true), task('soft', true)], { doing: 'merge', merged }));
    expect([ticks(goes), goes.includes('data-switch="fuel"')]).toEqual([1, false]);
    // sent back, and committed since; the page opens anew
    const back = page(mix([task('fuel'), task('soft')], { merged }));
    expect([ticks(back), back.includes('data-switch="fuel"'), back.includes('Switch all on')]).toEqual([0, true, true]);
  });

  it('has "Switch all on" only while one more could go in', () => {
    const soft = task('soft', false, unfit('tasks', 'on', ['fuel']));
    const words = (tasks: MixTask[], pairs?: Record<Id, TaskPair>) => /Switch all (on|off)/.exec(page(mix(tasks), pairs))?.[0];
    expect(words([task('fuel', true), soft])).toBeUndefined();
    expect(words([task('fuel', true), task('engine', true), soft])).toBe('Switch all off');
    expect(words([task('fuel'), soft])).toBe('Switch all on');
    // One of two is left out: all that is ready is on.
    const pair: TaskPair = { other: 'soft', question: '', here: 'A', there: 'B', about: { here: '', there: '' }, since: AT, made: false };
    expect(words([task('fuel'), task('engine', true), task('watch', true)], { fuel: pair })).toBe('Switch all off');
  });
});

describe('one of two that build both answers of a question', () => {
  const pair = (id: Id) => ({ dark: 'Dialog', cart: 'Side panel' })[id] ?? '';
  const two = (on: Id[], more: Partial<MixState> = {}) => mix(['dark', 'cart', 'search', 'cargo'].map((id) => task(id, on.includes(id))), more);

  it('is never ready: not in its group, not in its line, and with it on nothing is merged', () => {
    expect(placesOf(null, two([]).tasks, { pair })).toEqual({ ready: ['search', 'cargo'], not: ['dark', 'cart'] });
    const line = (t: MixTask, more: Partial<Facts> = {}) => wordsOf(lineOf(t, facts(mix([t]), { pair, ...more })));
    expect(line(task('dark'))).toBe('One of two: “Dialog”. Keep one before you merge.');
    expect(line(task('dark'), { failed: () => 'npm test failed' })).toBe('npm test failed. One of two: “Dialog”. Keep one before you merge.');
    expect(line(task('dark', false, not('"Implementer" is still at work')))).toBe('Implementer is still at work');
    expect(line(task('dark', true, not('it is one of two: keep one first')))).toBe('One of two: “Dialog”. Keep one before you merge.'); // as the engine says it of one that is on
    const foot = (m: MixState) => {
      const f = footOf(facts(m, { pair }), NOW);
      return [f.title, f.lines.map(plain).join(' / '), f.quiet, f.act];
    };
    expect(foot(two(['dark', 'search', 'cargo']))).toEqual(['Keep one before you merge', 'Dark mode builds “Dialog”, one of two.', 'Or switch it off to merge the other 2 now.', null]);
    expect(foot(two(['dark', 'cart']))).toEqual(['Keep one before you merge', 'Dark mode builds “Dialog”, one of two. / Small cart builds “Side panel”, one of two.', '', null]);
    // Also one whose branch was pushed before the question: GitHub gets no pull request of it.
    expect(foot(mix([task('dark', true, { is: 'pushed' })], { way: 'push' }))[0]).toBe('Keep one before you push');
    expect(foot(mix([task('dark', true, { is: 'pushed' }), task('search', true)], { way: 'push' }))[3]).toMatchObject({ label: 'Push its branch' });
    expect(foot(two(['search', 'cargo']))[3]).toMatchObject({ label: 'Merge 2 into main' });
  });

  it('is seen alone, in the place of the other one, and where anything else is on nothing is switched', () => {
    const sees = (on: Id[], more?: Partial<MixState>) => seesAlone(two(on, more), 'dark', 'cart').map((p) => [p.on, ...p.ids]);
    expect(sees([])).toEqual([[true, 'dark']]);
    expect(sees(['cart'])).toEqual([[false, 'cart'], [true, 'dark']]);
    expect(sees(['dark', 'cart'])).toEqual([[false, 'cart']]);
    expect([sees(['dark']), sees(['search']), sees(['cart', 'search']), sees([], { doing: 'merge' }), sees([], { gone: [{ taskId: 'old', name: 'Old banner' }] })]).toEqual([[], [], [], [], []]);
  });
});

describe('how the product starts', () => {
  const shown = (m: Partial<MixState>, setupCommand = '') =>
    renderToStaticMarkup(createElement(Product, { mix: mix([], m), run: m.run!, product: 'shop', name: String, busy: false, act: async () => null, conn: {} as Connection, onAway() {}, onPlace() {}, setupCommand, now: NOW }));
  const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  const offer = { command: 'npm run dev', runs: 'vite', unclear: false, file: 'package.json' };

  it('shows whole what a script runs before the button takes a press, and says it when the app does not know', () => {
    const first = shown({ run: { ...OFF, command: null, offer } });
    expect(text(first)).toContain('In package.json this stands for vite . When the file changes, this changes with it.');
    expect(first).toMatch(/<button[^>]*disabled=""[^>]*>Start it like this/); // nothing of it was in sight yet
    expect(text(shown({ run: { ...OFF, command: null, offer: { ...offer, runs: '', unclear: true } } }))).toContain('The app cannot tell what this runs.');
    const changed = shown({ run: { ...OFF, is: 'running', confirm: { file: 'package.json', was: 'vite', runs: 'seed && vite', unclear: false } } });
    expect(text(changed)).toContain('npm run dev would run something else now In package.json, with what is on. What runs is still the earlier one, and this does not start before you press. Now seed &amp;&amp; vite Before vite');
    expect(changed).toMatch(/<button[^>]*disabled=""[^>]*>Start it like this/);
    expect(changed).toContain('>Stop<');
  });

  it('says what the setup command does, also before a start command is there', () => {
    const run = { ...OFF, command: null, offer: null };
    const setup = (is: 'running' | 'failed') => ({ command: 'npm ci', is, at: AT, text: 'npm error ERESOLVE' });
    expect(text(shown({ run, folder: null }))).toContain('Nothing runs before you press.');
    const first = text(shown({ run, folder: null }, 'npm ci'));
    expect(first).toContain('Your setup command npm ci runs with the first switch.');
    expect(first).not.toContain('Nothing runs');
    expect(text(shown({ run, setup: setup('running') }, 'npm ci'))).toMatch(/Your setup command npm ci runs, since/);
    expect(text(shown({ run, setup: setup('failed') }, 'npm ci'))).toMatch(/The setup failed , at .*npm ci .*The next switch runs it again\. npm error ERESOLVE/);
  });

  it('has all that it wrote behind a link, also after it ended, when it wrote something', () => {
    const ended = (last: string) => shown({ run: { ...OFF, is: 'ended', at: AT, code: 1, last } });
    expect(ended('Error: no price list')).toMatch(/aria-expanded="false">Output<.*Error: no price list/);
    expect(ended('')).not.toContain('Output');
  });

  it('can be stopped while it only waits for the setup, and an address that is not of this Mac is no way', () => {
    expect(shown({ run: { ...OFF, is: 'waits' }, setup: { command: 'npm ci', is: 'running', at: AT, text: '' } })).toMatch(/<button(?![^>]* disabled=)[^>]*>Stop</);
    const at = (address: string) => shown({ run: { ...OFF, is: 'running', at: AT, address } }).includes('class="mx-at"');
    expect(['http://localhost:5173', 'http://127.0.0.1:80/x', 'https://localhost:5173', 'http://localhost.evil.test/', 'http://localhost@evil.test/'].map(at)).toEqual([true, true, false, false, false]);
  });
});

it('Settings say what becomes of the folder: before Save, and when it stayed', () => {
  const left = (more: Partial<MixState>, saved: boolean, draft: boolean) => {
    const l = leftOf(mix([], more), 'shop', saved, draft);
    return l && [plain(l.words), l.stays];
  };
  expect(left({ run: { ...OFF, is: 'running' } }, true, false)).toEqual(['When you save, shop stops and the folder of Switches goes. Your branches stay as they are.', false]);
  expect(left({}, true, false)![0]).toMatch(/^When you save, the folder of Switches for shop goes\./);
  expect([left({}, true, true), left({ folder: null }, true, false), left({ doing: 'remove' }, false, false)]).toEqual([null, null, null]);
  expect(left({ doing: 'merge' }, false, false)).toEqual(['shop merges now. The folder of Switches goes after that.', false]);
  expect(left({ loses: ['up/a.png', 'b.db'] }, false, false)).toEqual(['The folder of Switches for shop stays: a.png and 1 more are only there.', true]);
  expect(left({ problem: 'x' }, false, false)).toEqual(['The folder of Switches for shop stays: it is not as the app left it.', true]);
});
