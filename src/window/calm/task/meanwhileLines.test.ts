import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { Chat, Meanwhile as Found, MeanwhileBase, MeanwhileCommit, MeanwhilePull, MergeState, SameWork, Task } from '../../../shared/protocol';
import { makeDemo } from '../../demo/data';
import { clock, Model } from '../../model';
import { initialState, reduce } from '../../state/reducer';
import { Meanwhile } from './Meanwhile';
import { baseLine, clashedWith, hereOf, inPlace, itemsOf, lookedLine, newsOf, othersLine, rowOf, underRows, type Here } from './meanwhileLines';

const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const [SPLIT, DOCS, TEST] = [{ path: 'src/split.ts' }, { path: 'docs/a.md' }, { path: 'test/a.test.ts' }];
const BAD = { ...SPLIT, conflict: true as const };
const pull = (number: number, by: string, files: MeanwhilePull['files'], x: Partial<MeanwhilePull> = {}): MeanwhilePull => ({
  ...{ key: `pull ${number}`, state: 's', number, title: `Title ${number}`, by, mine: false, draft: false, branch: 'b', fork: false, into: 'main', commit: 'c', since: at(300), changed: at(30) },
  ...{ files, fileCount: files.length, uncommitted: files.filter((f) => f.uncommitted).length, conflict: files.some((f) => f.conflict) ? 'yes' : 'no', news: { of: [`pull ${number}`], at: at(number) } },
  ...x,
});
const commit = (id: string, by: string, pull: number | null, x: Partial<MeanwhileCommit> = {}): MeanwhileCommit => ({ key: `commit ${id}`, id, text: `Text ${id}`, by, at: at(60), pull, ...x });
const base = (commits: MeanwhileCommit[], files: MeanwhileBase['files'], x: Partial<MeanwhileBase> = {}): MeanwhileBase => ({
  ...{ key: 'base', state: 's', branch: 'main', commits, commitCount: commits.length, files, fileCount: files.length, uncommitted: 0 },
  ...{ conflict: files.some((f) => f.conflict) ? 'yes' : 'no', news: { of: commits.map((c) => c.key), at: at(5) }, ...x },
});
const found = (pulls: MeanwhilePull[], x: Partial<Found> = {}): Found => ({ repo: 'demo/app', at: at(2), late: null, why: null, pulls, pullCount: pulls.length, more: false, base: null, ...x });
const here = (x: Partial<Here> = {}): Here => ({ key: 'here 1', kind: 'tasks', name: 'Price rounding', files: ['src/split.ts'], fileCount: 1, since: at(20), usual: false, thing: null, ...x });
const mira = pull(214, 'mira-k', [BAD, DOCS, TEST]);
const quiet = pull(214, 'mira-k', [DOCS, TEST]);
const own = pull(219, 'me', [BAD], { mine: true });
const more = (n: number, x: Partial<MeanwhilePull> = {}) => Array.from({ length: n }, (_, i) => pull(i + 1, `p${i}`, [TEST], x));
const t = { id: 't', baseBranch: 'main' } as Task;

it('says beside the merge who else is at the same files and how bad it is, and never takes "not known" for "no conflict"', () => {
  const says = (m: Found | undefined, h: Here[] = []) => {
    const line = othersLine(m, h);
    return line && [line.text, line.loud];
  };
  expect(says(found([mira]))).toEqual(["mira-k's pull request #214 changes 3 of the same files, 1 would conflict", true]);
  expect(says(found([pull(1, 'a', [BAD, { ...DOCS, conflict: true }])]))![0]).toBe("a's pull request #1 changes 2 of the same files, all would conflict");
  expect(says(found([own]))).toEqual(['Your pull request #219 changes split.ts too, and would conflict', true]);
  expect(says(found([{ ...quiet, draft: true }]))).toEqual(["mira-k's draft pull request #214 changes 2 of the same files", false]);
  expect(says(found([{ ...quiet, conflict: 'unknown' }]))).toEqual(["mira-k's pull request #214 changes 2 of the same files, not known whether they conflict", false]);
  expect(says(found([mira, own, ...more(18)], { pullCount: 47, more: true }))).toEqual(["mira-k's pull request #214 and your #219 would conflict, at least 45 more change the same files", true]);
  expect(says(found([mira, own, pull(3, 'c', [BAD]), ...more(12)]))![0]).toBe('3 pull requests would conflict, 12 more change the same files');
  expect(says(found(Array.from({ length: 20 }, (_, i) => pull(i, 'a', [BAD])), { pullCount: 24 }))![0]).toBe('At least 20 pull requests would conflict, 4 more change the same files');
  expect(says(found([mira]), [here()])![0]).toBe("mira-k's pull request #214 would conflict, and your task Price rounding changed the same files");
  expect(says(found(more(3)), [here()])).toEqual(['1 task here and 3 pull requests change the same files', false]);
  expect(says(found([...more(1), ...more(1, { conflict: 'unknown' })]))![0]).toBe('2 pull requests change the same files, not known whether they conflict');
  expect(says(found(more(20), { pullCount: 46, more: true }))![0]).toBe('At least 46 pull requests change the same files, not known whether they conflict'); // of 26 nothing more is known
  expect(says(undefined, [here()])).toEqual(['Your task Price rounding changed split.ts too', false]);
  expect(says(undefined, [here({ kind: 'main', name: '“Prices”', fileCount: 2 })])![0]).toBe("Your chat “Prices” changed 2 of the same files, in the project's main folder");
  // GitHub did not answer since: what he reads is from before.
  const [then, now] = [at(140), at(1)];
  expect(says(found([mira], { at: then, late: { at: now } }))![0]).toBe(`mira-k's pull request #214 changes 3 of the same files, 1 would conflict, as of ${clock(then)}`);
  // Files that many change say nothing here, and count nowhere.
  const usual = pull(9, 'z', [TEST], { usual: true });
  expect(says(found([mira, usual]))![0]).toBe(says(found([mira]))![0]);
  expect([says(found([usual]), [here({ usual: true })]), says(found([])), says(undefined)]).toEqual([null, null, null]);
});

it('says what came into the base, and whose lines they are only where that is certain', () => {
  const says = (b: MeanwhileBase, boxed = false) => {
    const line = baseLine(t, b, boxed);
    return line && [line.text, line.loud];
  };
  const [one, two] = [base([commit('1', 'Jonas Weber', 231)], [DOCS, TEST]), base([commit('1', 'Jonas Weber', 231), commit('2', 'Selin Aydın', null)], [BAD, DOCS])];
  expect(says(one)).toEqual(['Jonas Weber changed 2 of the same files on main since this began', false]);
  expect(says(two)).toEqual(['2 commits on main changed 2 of the same files since this began, 1 would conflict', true]);
  expect(says(two, true)).toEqual(['2 commits on main changed 2 of the same files since this began', false]); // the box says that it conflicts
  expect(says({ ...one, commitCount: 200, more: true })![0]).toMatch(/^At least 200 commits on main/);
  expect(says({ ...one, files: [{ path: 'a, b.ts' }], fileCount: 1 })![0]).toBe('Jonas Weber changed a, b.ts too on main since this began');
  expect(says(base([commit('1', 'Me', 7, { taskId: 't' })], [DOCS]))).toBeNull(); // the task's own work, merged before

  const box = (conflicts: string[]): Pick<MergeState, 'step' | 'way' | 'conflicts'> => ({ step: 'conflict', way: 'merge', conflicts });
  const his = base([commit('1', 'Selin Aydın', 187), commit('2', 'Selin Aydın', 187)], [BAD, DOCS]);
  expect(clashedWith(his, box([SPLIT.path]))?.name).toBe('Selin Aydın (pull request #187)');
  expect(clashedWith(his, box([SPLIT.path, 'package-lock.json']))).toBeNull(); // that file could be somebody else's
  expect([clashedWith(two, box([SPLIT.path])), clashedWith({ ...his, commitCount: 12 }, box([SPLIT.path])), clashedWith(null, box([SPLIT.path]))]).toEqual([null, null, null]);
});

it('has a row for each of them: what would conflict first, the base before the others, and in its place while he points at one', () => {
  const m = found([mira, { ...quiet, key: 'quiet' }, pull(9, 'z', [TEST], { usual: true, key: 'usual' })], { base: base([commit('1', 'Jonas Weber', 231)], [DOCS]) });
  const keys = (x: { key: string }[]) => x.map((i) => i.key);
  expect(keys(itemsOf(m, [here()]))).toEqual(['pull 214', 'base', 'here 1', 'quiet', 'usual']);
  expect(keys(itemsOf({ ...m, base: { ...m.base!, conflict: 'yes' } }, []))[0]).toBe('base');
  const later = itemsOf(found([pull(7, 'new', [BAD]), mira]), [here()]);
  expect(keys(inPlace(later, ['here 1', 'gone', 'pull 214'], true))).toEqual(['here 1', 'pull 214', 'pull 7']);
  expect(keys(inPlace(later, ['here 1', 'gone', 'pull 214'], false))).toEqual(['pull 7', 'pull 214', 'here 1']);

  const names = { chat: () => 'Backend engineer', task: () => 'Old limits' };
  const row = (x: Partial<Found>, boxed = false) => rowOf(itemsOf(found([], x), [])[0]!, t, boxed, names);
  const told = { at: at(3), chatId: 'c', same: false };
  expect(row({ pulls: [{ ...quiet, into: 'release-2', told }] })).toEqual({ who: 'mira-k', title: 'Title 214', gist: 'Changes 2 of the same files, no conflict in what is committed', under: `Pull request #214, open since ${clock(quiet.since)}, last change ${clock(quiet.changed)}, into release-2, told to Backend engineer at ${clock(told.at)}, changed since then` });
  expect(row({ pulls: [{ ...own, taskId: 'old' }] }).under).toMatch(/, from your task Old limits, which is not open any more$/);
  expect(row({ base: base([commit('1', 'Selin Aydın', 187)], [BAD, { ...DOCS, conflict: true }]) }, true)).toEqual({ who: 'Selin Aydın', title: 'Text 1', gist: 'Changed 2 of the same files, all conflict', under: 'On main since this began, with pull request #187' });
  expect(row({ base: base([commit('1', 'Selin Aydın', 187)], [DOCS], { conflict: 'unknown' }) }, true).gist).toBe('Changed a.md too');
  // A name or a title of somebody else hides nothing and makes no line of its own.
  expect(row({ pulls: [{ ...quiet, by: 'a\u202eb', title: 'One\nPull request #1' }] })).toMatchObject({ who: 'a⟨U+202E⟩b', title: 'One Pull request #1' });
});

it('says from when it is, and that open pull requests are missing where GitHub never answered', () => {
  const [then, now] = [at(140), at(1)];
  const under = (m: Found) => underRows(m, 'main');
  expect(under(found([mira], { at: then }))).toBe(`As GitHub said at ${clock(then)}. Whoever is merged second has to resolve the conflict.`);
  expect(under(found([{ ...mira, into: 'next' }], { at: then }))).toBe(`As GitHub said at ${clock(then)}.`);
  expect(under(found([], { at: then, late: { at: now } }))).toBe(`No open pull request changes them, as GitHub said at ${clock(then)}. GitHub did not answer at ${clock(now)}.`);
  expect(under(found([], { at: null, late: { at: now }, why: 'gh is not signed in.' }))).toBe('gh is not signed in. So open pull requests are not in this.');
  expect(under(found([], { at: null }))).toBe('GitHub has not answered yet. So open pull requests are not in this.');
  expect(under(found(more(20), { at: then, pullCount: 46, more: true }))).toBe(`As GitHub said at ${clock(then)}. At least 26 more pull requests change the same files. The app did not read all open pull requests.`);
  expect(lookedLine(found([], { at: then }))).toBe(`None changes the same files, as GitHub said at ${clock(then)}`);
  expect(lookedLine(found([], { at: then, more: true }))).toBe(`None of those that the app read changes the same files, as GitHub said at ${clock(then)}`);
  expect(lookedLine(found([], { at: null, why: 'gh is not signed in.' }))).toBe('gh is not signed in.');
});

it('says it on Home in one line for a task, the worst first, and nothing of what is no news', () => {
  const says = (m: Found) => {
    const n = newsOf(m);
    return n && [n.text, n.small];
  };
  const [jonas, both] = [base([commit('1', 'Jonas Weber', 187)], [DOCS]), base([commit('1', 'Jonas Weber', 187), commit('2', 'Selin Aydın', null)], [DOCS])];
  expect(says(found([mira], { base: { ...jonas, conflict: 'yes' } }))).toEqual(['main went on and conflicts', 'Jonas Weber, pull request #187']);
  expect(says(found([mira, quiet], { base: both }))).toEqual(["mira-k's pull request would conflict", '#214 Title 214']);
  expect(says(found([own]))).toEqual(['Your pull request #219 would conflict', 'Title 219']);
  expect(says(found([quiet], { base: both }))).toEqual(['2 commits on main changed the same files', 'Jonas Weber and Selin Aydın']);
  expect(says(found([quiet]))).toEqual(['mira-k changes 2 of the same files', '#214 Title 214']);
  expect(says(found(more(4)))).toEqual(['4 pull requests change the same files', 'p0, p1, p2 and 1 more']);
  expect(says(found([{ ...mira, news: null }], { base: { ...both, news: null } }))).toBeNull();
  expect(newsOf(found([mira, own, { ...quiet, news: { of: ['x'], at: at(0) } }]))!.at).toBe(mira.news!.at); // the newest of those that the words tell of
});

it('shows it while the implementer still works and nothing is committed: the files, not a word of a conflict, and the way to tell it', () => {
  const app = makeDemo(Date.now()).events.reduce(reduce, initialState).app!;
  const coder: Chat = { ...app.chats.find((c) => !c.found && !c.openElsewhere)!, id: 'coder', name: 'Backend engineer', state: 'working', closedAt: null, openRequests: undefined, needs: undefined };
  const early = found([pull(190, 'jonas-w', [{ ...SPLIT, uncommitted: true }], { conflict: 'unknown' })]);
  const task = { ...app.tasks[0]!, id: 't', name: 'Rate limits', status: 'open', baseBranch: 'main', coderChatId: 'coder', meanwhile: early } as Task;
  const model = new Model({ ...app, tasks: [task], chats: [coder], sameWork: [] }, {}, new Set(), Date.now());
  const html = renderToStaticMarkup(createElement(Meanwhile, { model, t: task, coder, m: null, run: async () => {}, going: null, onGo: () => {} }));
  expect(html.replace(/<[^>]+>/g, ' ')).toMatch(/jonas-w\s+Title 190\s+Changes split\.ts too, not committed here yet.*Tell\s+Backend engineer/s);
  expect(html).not.toContain('onflict');
  expect(othersLine(early, [])!.text).toBe("jonas-w's pull request #190 changes split.ts too, not committed here yet");
  expect(newsOf(early)!.text).toBe('jonas-w changes split.ts too');
});

it('knows the others in this app: another task, a chat in the main folder, two chats in one folder', () => {
  const app = makeDemo(Date.now()).events.reduce(reduce, initialState).app!;
  const [a, b] = app.tasks.filter((x) => x.status === 'open') as [Task, Task];
  const [c, d] = app.chats.filter((x) => !x.removedAt) as [Chat, Chat];
  const same = (id: string, kind: SameWork['kind'], sides: SameWork['sides'], x: Partial<SameWork> = {}): SameWork => ({ id, kind, sides, files: ['src/a.ts'], fileCount: 1, since: at(9), ...x });
  const mine = { chatId: null, taskId: a.id };
  const sameWork = [same('1', 'tasks', [mine, { chatId: null, taskId: b.id }], { usual: true }), same('2', 'main', [{ chatId: c.id, taskId: null }, mine]), same('3', 'folder', [{ chatId: c.id, taskId: a.id }, { chatId: d.id, taskId: a.id }], { fileCount: 3 }), same('4', 'tasks', [{ chatId: null, taskId: b.id }, { chatId: null, taskId: 'x' }])];
  const list = hereOf(new Model({ ...app, sameWork }, {}, new Set(), Date.now()), a);
  expect(list.map((x) => [x.key, x.name, x.thing])).toEqual([
    ['here 3', `“${c.name}” and “${d.name}”`, { kind: 'chat', id: c.id }],
    ['here 2', `“${c.name}”`, { kind: 'chat', id: c.id }],
    ['here 1', b.name, { kind: 'task', id: b.id }],
  ]);
  expect(othersLine(undefined, [list[0]!])!.text).toBe(`“${c.name}” and “${d.name}” write in the same folder at the same time`);
});
