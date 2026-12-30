// The map as the user arranged it: places and groups, kept by the engine.
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { Chat, Id, Project, Task, TaskGroup } from '../../src/shared/protocol.js';
import { git, startHarness, type Harness } from './harness.js';


let h: Harness;
afterEach(async () => {
  await h?.close();
});

const project = (id: Id): Project => h.engine.snapshot().projects.find((p) => p.id === id)!;
const task = (id: Id): Task => h.engine.snapshot().tasks.find((t) => t.id === id)!;
const create = (projectId: Id, name: string) => h.cmd<Task>({ type: 'create_task', projectId, name });
const group = (projectId: Id, name: string) => h.cmd<TaskGroup>({ type: 'make_group', projectId, name, place: { x: 90, y: 10 } });
const map = (projectId: Id) => ({ places: project(projectId).places, groups: project(projectId).groups, tasks: Object.fromEntries(h.engine.snapshot().tasks.map((t) => [t.name, t.groupId ?? null])) });

it('what the user arranged reaches every window in one step and is there after a restart; Tidy up keeps the groups', async () => {
  h = await startHarness();
  const { projectId } = await h.setup({});
  const [pay, refunds] = [await create(projectId, 'Card payment'), await create(projectId, 'Refunds')];
  const { id } = await group(projectId, ' Checkout ');
  expect(project(projectId).groups).toEqual([{ id, name: 'Checkout', at: { x: 90, y: 10 } }]);

  h.events.length = 0;
  const places = { [pay.id]: { x: 91.5, y: 12 }, [refunds.id]: { x: -40, y: 0 }, [`lone:${projectId}`]: { x: 0, y: 30 } };
  await h.cmd({ type: 'arrange_map', projectId, places, tasks: { [pay.id]: id } });
  await h.cmd({ type: 'rename_group', projectId, groupId: id, name: 'Paying' });
  // Only what changed is told, the task before the frame that stands around it now.
  expect(h.events.map((e) => (e.type === 'task' ? e.task.name : e.type === 'project' ? e.project.groups?.[0]?.name : e.type))).toEqual(['Card payment', 'Checkout', 'Paying']);
  const arranged = { places, groups: [{ id, name: 'Paying', at: null }], tasks: { 'Card payment': id, Refunds: null } };
  expect(map(projectId)).toEqual(arranged);

  await h.close(true);
  h = await startHarness({ dataDir: h.dataDir });
  expect(map(projectId)).toEqual(arranged);

  await h.cmd({ type: 'tidy_map', projectId });
  expect(map(projectId)).toEqual({ ...arranged, places: {} });
});

it('a group or a task that goes leaves nothing behind, and its group stays where it was', async () => {
  h = await startHarness();
  const { projectId } = await h.setup({ Lead: 'Claude Work' });
  const [pay, refunds] = [await create(projectId, 'Card payment'), await create(projectId, 'Refunds')];
  h.engine.toolNewTask(h.chat('Lead').id, { name: 'Receipts', reason: 'r' });
  const receipts = h.engine.snapshot().tasks.find((t) => t.name === 'Receipts')!;
  const [money, rest] = [await group(projectId, 'Money'), await group(projectId, 'Rest')];
  const places = { [pay.id]: { x: 1, y: 1 }, [refunds.id]: { x: 50, y: 1 }, [receipts.id]: { x: 99, y: 1 } };
  await h.cmd({ type: 'arrange_map', projectId, places, tasks: { [pay.id]: money.id, [refunds.id]: rest.id, [receipts.id]: money.id } });

  await h.cmd({ type: 'finish_task', taskId: pay.id, anyway: true });
  expect(project(projectId).groups).toEqual([{ ...money, at: null }, { ...rest, at: null }]); // Receipts is still in it
  await h.cmd({ type: 'dismiss_task', taskId: receipts.id });
  expect(map(projectId)).toEqual({
    places: { [refunds.id]: { x: 50, y: 1 } },
    groups: [{ ...money, at: { x: 99, y: 1 } }, { ...rest, at: null }],
    tasks: { 'Card payment': null, Refunds: rest.id, Receipts: null },
  });

  await h.cmd({ type: 'remove_group', projectId, groupId: rest.id });
  expect(map(projectId)).toMatchObject({ places: { [refunds.id]: { x: 50, y: 1 } }, groups: [{ name: 'Money' }], tasks: { Refunds: null } });
});

it('a suggested task keeps the group that it got while its worktree was made', async () => {
  h = await startHarness();
  const { projectId } = await h.setup({ Lead: 'Claude Work' });
  h.engine.toolNewTask(h.chat('Lead').id, { name: 'Receipts', reason: 'r' });
  const { id } = h.engine.snapshot().tasks[0]!;
  const money = await group(projectId, 'Money');
  const started = h.cmd({ type: 'start_suggested_task', taskId: id });
  await h.cmd({ type: 'arrange_map', projectId, tasks: { [id]: money.id } });
  await started;
  expect(task(id)).toMatchObject({ status: 'open', groupId: money.id });
});

it('refuses what cannot be, and then moves nothing at all', async () => {
  h = await startHarness();
  const { projectId } = await h.setup({});
  const pay = await create(projectId, 'Card payment');
  const own = await group(projectId, 'Checkout');
  git(path.dirname(h.repo), 'clone', '--quiet', h.origin, 'other');
  const other = await h.cmd<Project>({ type: 'create_project', name: 'Other', repoPath: path.join(path.dirname(h.repo), 'other'), baseBranch: 'main' });
  const foreign = await create(other.id, 'Elsewhere');
  const theirs = await group(other.id, 'Theirs');
  const before = map(projectId);

  const good = { [pay.id]: { x: 5, y: 5 } };
  const arrange = (what: object) => h.cmd({ type: 'arrange_map', projectId, tasks: { [pay.id]: own.id }, ...what });
  for (const bad of [{ x: Number.NaN, y: 0 }, { x: '3', y: 0 }, { y: 1 }, 7]) {
    await expect(arrange({ places: { [`term:${projectId}`]: bad } }), JSON.stringify(bad)).rejects.toThrow('a place on the map is two numbers');
    await expect(h.cmd({ type: 'make_group', projectId, name: 'New', place: bad as never })).rejects.toThrow('two numbers');
  }
  for (const far of [100_001, -1e300]) {
    await expect(arrange({ places: { [pay.id]: { x: far, y: 0 } } })).rejects.toThrow('too far out');
    await expect(arrange({ groups: { [own.id]: { x: 0, y: far } } })).rejects.toThrow('too far out');
  }
  for (const id of [foreign.id, `lone:${other.id}`, 'gone']) await expect(arrange({ places: { ...good, [id]: { x: 1, y: 1 } } }), id).rejects.toThrow('Nothing was moved: there is no branch');
  await expect(arrange({ places: good, tasks: { [foreign.id]: own.id } })).rejects.toThrow('there is no branch');
  for (const what of [{ tasks: { [pay.id]: theirs.id } }, { groups: { [theirs.id]: { x: 1, y: 1 } } }]) await expect(arrange({ places: good, ...what })).rejects.toThrow('That group is not on the map of "Demo" any more.');
  for (const name of [' ', 'a\nb']) await expect(h.cmd({ type: 'rename_group', projectId, groupId: own.id, name })).rejects.toThrow(/name/);
  expect(map(projectId)).toEqual(before);

  for (let n = 1; n < 200; n++) await group(projectId, `Group ${n}`);
  await expect(group(projectId, 'One more')).rejects.toThrow('has 200 groups');
  expect(project(projectId).groups).toHaveLength(200);
});

it('a chat outside a task keeps its place and its group after a restart, and leaves nothing behind when it is removed', async () => {
  h = await startHarness();
  const { projectId } = await h.setup({ Lead: 'Claude Work', Other: 'Claude Work' });
  const [lead, other] = [`chat:${h.chat('Lead').id}`, `chat:${h.chat('Other').id}`];
  await h.cmd({ type: 'arrange_map', projectId, places: { [lead]: { x: 1, y: 2 }, [other]: { x: 3, y: 4 } }, tasks: { [lead]: 'g', [other]: 'g' }, names: { g: 'Release' } });
  await h.close(true);
  h = await startHarness({ dataDir: h.dataDir });
  expect(project(projectId)).toMatchObject({ places: { [lead]: { x: 1, y: 2 }, [other]: { x: 3, y: 4 } }, inGroup: { [lead]: 'g', [other]: 'g' }, groups: [{ id: 'g', name: 'Release' }] });
  await h.cmd({ type: 'remove_chat', chatId: other.slice('chat:'.length) });
  await h.cmd({ type: 'arrange_map', projectId, places: { [lead]: { x: 5, y: 2 } } });
  expect(project(projectId)).toMatchObject({ places: { [lead]: { x: 5, y: 2 } }, inGroup: { [lead]: 'g' } });
  expect(Object.keys(project(projectId).places!)).toEqual([lead]);
});

it('the free map: names, cards, the order and "in none, by hand" are there after a restart, and what the app placed first stays', async () => {
  h = await startHarness();
  const { projectId } = await h.setup({ Lead: 'Claude Work', Other: 'Claude Work', Third: 'Claude Work' });
  const [lead, other, third] = ['Lead', 'Other', 'Third'].map((name) => `chat:${h.chat(name).id}`) as [string, string, string];
  const pay = await create(projectId, 'Card payment');
  const free = () => project(projectId).free;
  const arrange = (what: object) => h.cmd({ type: 'arrange_map', projectId, ...what });

  // Without a group there is nothing to keep of it.
  await arrange({ tasks: { [lead]: null }, free: { first: true, names: { other: { x: 1, y: 1 } } } });
  expect(free()).toBeUndefined();

  await arrange({ names: { a: 'Release', b: 'Search' }, tasks: { [lead]: 'a', [pay.id]: 'a', [other]: 'b' }, free: { names: { a: { x: 10, y: 5, turn: 1 } }, cards: { [lead]: { x: 30, y: -4, of: 'a' } }, order: { a: [pay.id, lead] } } });
  await arrange({ free: { first: true, names: { a: { x: 99, y: 99, mid: { chat: pay.id, y: 2 } }, b: { x: 60, y: 5 }, other: { x: 10, y: 40 }, gone: { x: 0, y: 0 } }, order: { a: [lead], b: [other], other: [third] } } });
  await arrange({ tasks: { [other]: null } });
  const stands = {
    said: true, // no group before, so nothing to tell
    names: { a: { x: 10, y: 5, turn: 1, mid: { chat: pay.id, y: 2 } }, b: { x: 60, y: 5 }, other: { x: 10, y: 40 } },
    cards: { [lead]: { x: 30, y: -4, of: 'a' } },
    order: { a: [pay.id, lead], other: [third] },
    none: [other],
  };
  expect(free()).toEqual(stands);
  for (const [bad, why] of [
    [{ names: { b: { x: 'a', y: 1 } } }, 'two numbers'],
    [{ names: { b: { x: 1, y: 1, turn: 0.5 } } }, 'whole number'],
    [{ cards: { [third]: { x: 1, y: 1, of: 'gone' } } }, 'not on the map'],
    [{ order: { b: ['nobody'] } }, 'there is no branch'],
  ] as const) await expect(arrange({ names: { b: 'Find' }, tasks: { [third]: 'b' }, free: bad }), why).rejects.toThrow(why);
  await h.close(true);
  h = await startHarness({ dataDir: h.dataDir });
  expect(free()).toEqual(stands);
  expect(project(projectId).groups!.map((g) => g.name)).toEqual(['Release', 'Search']);

  // Who goes leaves nothing behind, and who comes into another group stands in its column.
  await h.cmd({ type: 'finish_task', taskId: pay.id, anyway: true });
  await arrange({ tasks: { [lead]: 'b', [other]: 'b' } });
  expect(free()).toEqual({ said: true, names: { ...stands.names, a: { x: 10, y: 5, turn: 1 } }, order: { other: [third] } });
  await arrange({ free: { cards: { [lead]: { x: 1, y: 1, of: 'b' } }, none: { [third]: true } } });
  await h.cmd({ type: 'tidy_map', projectId, free: true });
  expect(free()).toEqual({ said: true, none: [third] });
});

it('a chat that is opened under another one, or leads the first work on a branch, comes into its group, and a project without a group stays as it is', async () => {
  h = await startHarness();
  const { projectId } = await h.setup({ Lead: 'Claude Work', Loose: 'Claude Work' });
  const open = async (name: string, parent: string | null, taskId: Id | null = null) => {
    const account = h.account('Claude Work');
    const { id } = await h.cmd<{ id: Id }>({ type: 'open_chat', projectId, taskId, parentId: parent && h.chat(parent).id, name, accountId: account.id, model: account.models[0]!.id, effort: null, permissionMode: 'auto', firstMessage: null });
    return `chat:${id}`;
  };
  const settled = () => new Promise((r) => setTimeout(r, 50));
  await open('Before', 'Lead');
  await settled();
  expect(project(projectId)).not.toHaveProperty('inGroup');

  const lead = `chat:${h.chat('Lead').id}`;
  await h.cmd({ type: 'arrange_map', projectId, names: { a: 'Release' }, tasks: { [lead]: 'a' } });
  const [pay, own] = [await create(projectId, 'Card payment'), await create(projectId, 'Refunds')];
  const kid = await open('Kid', 'Lead');
  await open('Coder', 'Lead', pay.id);
  await open('Beside', 'Loose', own.id);
  await h.waitFor(() => project(projectId).inGroup?.[kid] && task(pay.id).groupId, 'both in the group');
  await settled();
  expect(project(projectId).inGroup).toEqual({ [lead]: 'a', [kid]: 'a' });
  expect([task(pay.id).groupId, task(own.id).groupId ?? null]).toEqual(['a', null]);
});

it('a branch that is finished stays in its group, at its place and in its row, and comes back there when it is opened again', async () => {
  h = await startHarness();
  const { projectId } = await h.setup({ Other: 'Claude Work' });
  const account = h.account('Claude Work');
  const open = async (name: string, taskId: Id, parentId: Id | null = null, coder = false) =>
    (await h.cmd<{ id: Id }>({ type: 'open_chat', projectId, taskId, parentId, name, accountId: account.id, model: account.models[0]!.id, effort: null, permissionMode: 'auto', firstMessage: null, coder })).id;
  const [pay, out, twice] = [await create(projectId, 'Card payment'), await create(projectId, 'Out'), await create(projectId, 'Twice')];
  const lead = await open('Lead', pay.id);
  const led = await open('Led', pay.id, lead);
  const alone = await open('Alone', out.id);
  const [coder, both, found] = [await open('Coder', pay.id, lead, true), await open('Finished twice', twice.id), await open('In a terminal', twice.id)];
  (h.engine as unknown as { chats: Map<Id, Chat> }).chats.get(found)!.found = 'terminal'; // Finish takes it out of the task: it goes on there
  const other = `chat:${h.chat('Other').id}`;
  const at = (key: string) => ({ names: { a: { x: 10, y: 5, turn: 1, mid: { chat: key, y: 2 } } }, cards: { [key]: { x: 30, y: -4, of: 'a' } }, order: { a: [key, other] } });
  await h.cmd({ type: 'arrange_map', projectId, names: { a: 'Release' }, tasks: { [pay.id]: 'a', [twice.id]: 'a', [other]: 'a', [out.id]: null }, places: { [pay.id]: { x: 7, y: 7 } }, free: at(pay.id) });
  const open1 = { ...at(pay.id), said: true, none: [out.id] };
  expect(project(projectId).free).toEqual(open1);

  for (const { id: taskId } of [pay, out, twice]) await h.cmd({ type: 'finish_task', taskId, anyway: true });
  const done = () => {
    expect(project(projectId).free).toEqual({ ...at(`chat:${lead}`), said: true, none: [`chat:${alone}`] });
    expect(project(projectId)).toMatchObject({ places: { [`chat:${lead}`]: { x: 7, y: 7 } }, inGroup: { [`chat:${lead}`]: 'a', [`chat:${led}`]: 'a', [`chat:${both}`]: 'a', [`chat:${found}`]: 'a', [other]: 'a' } });
  };
  done();
  // Both save a task that is done already.
  await h.cmd({ type: 'remove_chat', chatId: coder });
  expect(await h.cmd({ type: 'finish_task', taskId: twice.id })).toMatchObject({ removed: true });
  done();
  await h.close(true);
  h = await startHarness({ dataDir: h.dataDir });
  done();
  for (const { id: taskId } of [pay, out]) await h.cmd({ type: 'reopen_task', taskId });
  expect([project(projectId).free, project(projectId).places, project(projectId).inGroup, task(pay.id).groupId]).toEqual([open1, { [pay.id]: { x: 7, y: 7 } }, Object.fromEntries([other, ...[both, found, coder].map((c) => `chat:${c}`)].map((key) => [key, 'a'])), 'a']);
});
