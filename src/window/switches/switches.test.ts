import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { giveWords } from '../../shared/pull-words';
import type { Id, MixState, MixTask, MixUnfit, TrailStep, UnheardFinding } from '../../shared/protocol';
import { messageOf, type Comment } from '../calm/task/comments';
import { backWords } from '../calm/task/unheardLines';
import { OFF } from '../demo/mix';
import type { Connection } from '../state/client';
import { Product } from './Product';
import { foldedTo, placesOf, Presses, type Press } from './rows';
import { saidOf } from './Row';
import { leftOf } from './Setting';
import { footOf, headOf, lineOf, sinceOf, wordsOf, type Facts, type Foot, type Part } from './words';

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
const facts = (m: MixState, more: Partial<Facts> = {}): Facts => ({ mix: m, product: 'shop', name: (id) => NAMES[id] ?? id, asked: () => 'What he asked', asks: () => '', failed: () => '', comments: () => 0, unheard: () => 0, ...more });
const plain = (parts: readonly Part[]) => parts.map((x) => (typeof x === 'string' ? x : 'b' in x ? x.b : 'to' in x ? x.name : x.code)).join('');

describe('what he wanted with a task', () => {
  const HERE = 'on branch task/gift-cards in /w/gift-cards';
  const COMMENTS = messageOf('', [{ path: 'a.ts', side: 'new', line: 3, code: ['x'], at: { head: '0123456789ab', base: 'b' }, text: 'Rename it' } as unknown as Comment]);
  const back = (kind: UnheardFinding['kind'], agent?: string) => backWords({ kind, text: 'Two people can refund it twice.', by: { chatId: 'x', agent } } as UnheardFinding, 'coder', 'Lead');
  const APPS = [
    `I want to bring this task's work into main. Commit everything that belongs to it ${HERE}, also work that is on another branch`,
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
    expect(head(mix([task('dark', true), task('cart')]))).toEqual(['1 task is on', 'With main as of NOW', false]);
    expect(head(mix([task('cart')]))).toEqual(['Nothing is on', 'This is main alone, as of NOW', false]);
    expect(head(mix([task('cart')], { folder: null, baseAt: null }))).toEqual(['Nothing is on yet', 'Switch on what you want to see together with main', false]);
    expect(head(mix([task('dark', true, { newer: 'commits' })], { baseNewer: true, gone: [{ taskId: 'old', name: 'Old banner' }] }))).toEqual(['1 task is on', 'With main as of NOW. Newer: main and 1 task. Closed: Old banner', true]);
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
  const foot = (m: MixState, more?: Partial<Facts>): (string | boolean | undefined)[] => {
    const f: Foot = footOf(facts(m, more), NOW);
    return [f.title, f.lines.map(plain).join(' / '), f.quiet, f.act?.label, ...(f.act?.quiet ? [true] : [])];
  };
  const two = [task('dark', true), task('cart', true), task('search')];

  it('has the button only when all that is on can go as he saw it', () => {
    expect(foot(mix(two))).toEqual(['These 2 fit together with main', '', 'Git found no conflict. Whether it works is for you to see.', 'Merge 2 into main']);
    expect(foot(mix(two.slice(0, 1)))[3]).toBe('Merge into main');
    expect(foot(mix([task('search')]))).toEqual(['Only what is on gets merged', '', '', undefined]);
    expect(foot(mix([...two, task('cargo', true, not('"Reviewer" is still at it'))]))).toEqual(['One task holds it back', 'Kargo sayfası: Reviewer is still at it.', 'Switch it off to merge the other 2 now, or wait for it.', undefined]);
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
    expect(foot(mix(two, { ran: false }))[2]).toBe('Git found no conflict. shop never started with these 2 together.');
    const confirm = { file: 'package.json', was: 'vite', runs: 'seed && vite', unclear: false };
    expect(foot(mix(two, { ran: false, run: { ...OFF, confirm } }))[2]).toBe('Git found no conflict. npm run dev runs something else with these 2.');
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
    expect(foot(mix(two.map((t) => ({ ...t, is: 'pushed' as const })), push)).slice(0, 4)).toEqual(['All that is on is pushed', '', 'Open their pull requests in each task.', undefined]);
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

describe('how the product starts', () => {
  const shown = (m: Partial<MixState>) =>
    renderToStaticMarkup(createElement(Product, { mix: mix([], m), run: m.run!, product: 'shop', name: String, busy: false, act: async () => null, conn: {} as Connection, onAway() {}, onPlace() {}, now: NOW }));
  const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  const offer = { command: 'npm run dev', runs: 'vite', unclear: false, file: 'package.json' };

  it('shows whole what a script runs before the button takes a press, and says it when the app does not know', () => {
    const first = shown({ run: { ...OFF, command: null, offer } });
    expect(text(first)).toContain('In package.json this stands for vite . When the file changes, this changes with it.');
    expect(first).toMatch(/<button[^>]*disabled=""[^>]*>Start it like this/); // nothing of it was in sight yet
    expect(text(shown({ run: { ...OFF, command: null, offer: { ...offer, runs: '', unclear: true } } }))).toContain('The app cannot tell what this runs.');
    const changed = shown({ run: { ...OFF, is: 'running', confirm: { file: 'package.json', was: 'vite', runs: 'seed && vite', unclear: false } } });
    expect(text(changed)).toContain('npm run dev would run something else now In package.json, with what is on. What runs is still the earlier one, and nothing runs before you press. Now seed &amp;&amp; vite Before vite');
    expect(changed).toMatch(/<button[^>]*disabled=""[^>]*>Start it like this/);
    expect(changed).toContain('>Stop<');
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
  expect(left({ run: { ...OFF, is: 'running' } }, true, false)).toEqual(['When you save, shop stops and the folder of Switches goes. No task and no branch is touched.', false]);
  expect(left({}, true, false)![0]).toMatch(/^When you save, the folder of Switches for shop goes\./);
  expect([left({}, true, true), left({ folder: null }, true, false), left({ doing: 'remove' }, false, false)]).toEqual([null, null, null]);
  expect(left({ doing: 'merge' }, false, false)).toEqual(['shop merges now. The folder of Switches goes after that.', false]);
  expect(left({ loses: ['up/a.png', 'b.db'] }, false, false)).toEqual(['The folder of Switches for shop stays: a.png and 1 more are only there.', true]);
  expect(left({ problem: 'x' }, false, false)).toEqual(['The folder of Switches for shop stays: it is not as the app left it.', true]);
});
