// "Sort into tasks…": who asks and when, what he changes of the answer, and what is done with it in one act.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, test } from 'vitest';
import { arrange, OTHER } from '../../shared/arranged';
import type { Chat, Project, SortProposal, Sorting, WindowCommandBody } from '../../shared/protocol';
import { makeDemo } from '../demo/data';
import { toKeep } from '../map/next/hands/arranged';
import { intoTasks, looseIn } from '../map/next/hands/inNone';
import { Model } from '../model';
import type { SideProps } from './parts';
import { SortSide } from './SortSide';
import { called, moved, setSort, sortNow, sortOf, type Answer, type Sort } from './sorting';
import { isThere, type Thing } from './thing';

const first = makeDemo().events[0]!;
if (first.type !== 'snapshot') throw new Error('the demo begins with a snapshot');
const APP = first.state;
const chat = (id: string, x: Partial<Chat> = {}): Chat => ({ id, name: id, projectId: 'p', taskId: null, parentId: null, accountId: 'acc-work', state: 'idle', createdAt: '2026-12-30T10:00:00Z', ...x }) as Chat;
const chats = [chat('a'), chat('b'), chat('c'), chat('d'), chat('led', { parentId: 'a' }), chat('deep', { parentId: 'led' }), chat('far', { projectId: 'q', parentId: 'a' })];
const modelOf = (project: Partial<Project> = {}, all = chats) => new Model({ ...APP, chats: all, tasks: [], removedChats: [], projects: [{ id: 'p', name: 'Shop', repoPath: '/p', ...project } as Project] }, {}, new Set(), Date.now());
const can: Sorting = { can: true, accountId: 'acc-work', model: 'Haiku', chats: 4, leftOut: [], more: 0 };
const proposal = (x: Partial<SortProposal> = {}): SortProposal => ({ at: '2026-12-30T12:00:00Z', accountId: 'acc-work', model: 'Haiku', read: 4, tasks: [{ groupId: null, name: 'Costs', chats: ['a', 'b'] }], rest: ['c', 'd'], leftOut: [], more: 0, ...x });

const THING: Extract<Thing, { kind: 'sort' }> = { kind: 'sort', projectId: 'p' };
let asked: string[];
let reply: (x: unknown) => void;
const conn = (sorting: Sorting = can) => ({ send: (body: WindowCommandBody): Promise<unknown> => (asked.push(body.type), body.type === 'can_sort' ? Promise.resolve(sorting) : new Promise((r) => (reply = r))) });
const says = (model = modelOf()) => renderToStaticMarkup(createElement(SortSide, { s: { model, conn: conn(), room: { min: 300, max: 900 }, width: 520 } as unknown as SideProps, thing: THING })).replace(/<[^>]*>/g, ' ').replaceAll(/\s+/g, ' ');
const soon = () => new Promise((r) => setTimeout(r, 0));
const answer = (): Answer => (sortOf('p') as Extract<Sort, { is: 'answer' }>).answer;
beforeEach(() => {
  asked = [];
  setSort('p', null);
});

test('only his press asks: what is drawn asks nobody, a second press starts no second question, and after a restart nothing of it stands there', async () => {
  expect(isThere(modelOf(), THING)).toBe(false); // the way at the side is kept over a restart, the question is not
  const press = (ids = ['a', 'b', 'c', 'd']) => sortNow(conn(), 'p', ids);
  void press();
  await soon();
  expect(says()).toContain('Haiku on Claude Work reads the names and first orders of 4 chats.');
  void press();
  await soon();
  expect(asked).toEqual(['can_sort', 'sort_chats']);
  reply(proposal());
  await soon();
  expect(says()).toMatch(/Haiku on Claude Work read the names and first orders of 4 chats\. Nothing moves until you say so\. Costs a with the 2 chats it leads .* Stays in Other chats c .* Make 1 task /);
  // It waits for him: the same chats are not read twice, others are.
  await press(['d', 'c', 'b', 'a']);
  expect(asked).toHaveLength(2);
  void press(['a', 'b']);
  await soon();
  expect(asked).toHaveLength(4);
  // He left it while it read: an answer that comes now is nobody's.
  setSort('p', null);
  reply(proposal());
  await soon();
  expect([sortOf('p'), asked.length]).toEqual([null, 4]);
});

test('says why it cannot be, who was not read and that names can come from outside', async () => {
  await sortNow(conn({ can: false, says: 'It needs a Claude account: the app asks a small Claude model.', leftOut: [{ accountId: 'acc-personal', chats: 2, separate: true }], more: 0 }), 'p', ['a', 'b']);
  expect(asked).toEqual(['can_sort']);
  expect(says()).toMatch(/Nobody was asked\. It needs a Claude account.* Not read: 2 chats on Claude Personal, kept separate\. Close/);
  await sortNow({ send: (b) => (b.type === 'can_sort' ? Promise.resolve(can) : Promise.reject(new Error('A limit of the account is used up.'))) }, 'p', ['a', 'b']);
  expect(says()).toMatch(/A limit of the account is used up\. Ask again Close/);
  const from = proposal({ tasks: [], rest: ['a'], outside: { what: 'the web' }, more: 12, leftOut: [{ accountId: null, chats: 1, separate: false }] });
  setSort('p', { of: '', is: 'answer', sorting: can, answer: { from, tasks: [], stays: ['a'], kept: [] } });
  expect(says()).toMatch(/text from outside \(the web\): names can come from there\. Nothing here belongs together.*Not read: 1 chat on an account that the app does not know, .* Not read: 12 older chats, too many for one question\./);
});

test('what he changed of the answer is done in one act, with whom each chat leads, and who went elsewhere meanwhile stays there', async () => {
  const groups = [{ id: 'g', name: 'Search', at: null }];
  void sortNow(conn(), 'p', ['a', 'b', 'c', 'd']);
  await soon();
  reply(proposal({ tasks: [{ groupId: 'g', name: 'Search', chats: ['d'] }, { groupId: null, name: 'Costs', chats: ['a', 'b'] }], rest: ['c'] }));
  await soon();
  const [, costs] = answer().tasks;
  let mine = called(answer(), costs!.id, 'Bills');
  mine = moved(mine, 'c', null, { id: 'n', name: 'New task' }, groups);
  mine = moved(mine, 'b', OTHER, { id: '', name: '' }, groups);
  expect(mine.tasks.map((t) => [t.name, t.isNew, t.chats])).toEqual([['Search', false, ['d']], ['Bills', true, ['a']], ['New task', true, ['c']]]);

  const doneOn = (project: Partial<Project>, all = chats) => {
    const model = modelOf({ groups, ...project }, all);
    const p = structuredClone(model.project('p')!);
    const made = intoTasks(model, mine, looseIn(model, p, []), p.groups!)!;
    arrange(p, [], toKeep(model, made.act), new Set(all.map((c) => c.id)));
    return { p, text: made.text };
  };
  const { p, text } = doneOn({});
  expect(text).toBe('2 tasks made from 4 chats, 1 chat moved into Search');
  expect(p.groups!.map((g) => g.name)).toEqual(['Search', 'Bills', 'New task']);
  expect(p.inGroup).toEqual({ 'chat:d': 'g', 'chat:a': costs!.id, 'chat:led': costs!.id, 'chat:deep': costs!.id, 'chat:c': 'n' });
  expect(p.free!.none).toEqual(['chat:b']); // he said so himself

  // Meanwhile d left, he put c somewhere by hand, and the task Search is gone.
  const later = doneOn({ groups: [{ id: 'h', name: 'Other', at: null }], inGroup: { 'chat:c': 'h' } }, chats.filter((c) => c.id !== 'd'));
  expect(later.p.groups!.map((g) => g.name)).toEqual(['Other', 'Bills']);
  expect(later.p.inGroup).toMatchObject({ 'chat:c': 'h', 'chat:a': costs!.id });
  expect(later.text).toBe('1 task made from 3 chats');
});
