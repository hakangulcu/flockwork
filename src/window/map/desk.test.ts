import { beforeEach, expect, it } from 'vitest';
import { arrange, makeGroup, nextTurn, removeGroup, renameGroup, tidy } from '../../shared/arranged';
import type { Project, Task, WindowCommandBody } from '../../shared/protocol';
import { Desk, Teller, type Before } from './desk';
import type { Kept } from './layout';

// An engine that keeps what it is told, or refuses it, once `answer` is called.
let project: Project;
let tasks: Task[];
let away: boolean;
let waiting: (() => void)[];
const kept = (name: string) => ({ order: [name] }) as unknown as Kept;
const view = { scale: 1, tx: 0, ty: 0 };
let backs: Before[];
let desk: Desk;
const shows = () => desk.now(project, tasks);
const answer = async () => {
  for (const f of waiting.splice(0)) f();
  await new Promise((r) => setTimeout(r));
};
const engine = (body: WindowCommandBody) => {
  if (body.type === 'arrange_map') arrange(project, tasks, body);
  else if (body.type === 'rename_group') renameGroup(project, body.groupId, body.name);
  else if (body.type === 'remove_group') removeGroup(project, tasks, body.groupId);
  else if (body.type === 'make_group') makeGroup(project, 'new', body.name, body.place);
  else if (body.type === 'tidy_map') tidy(project, body.free);
};
const at = (x: number, y = 0) => ({ x, y });
const placed = () => shows().project.places;

beforeEach(() => {
  project = { id: 'p', name: 'P', groups: [{ id: 'g', name: 'Paying', at: null }] } as unknown as Project;
  tasks = [{ id: 'a', groupId: 'g' }, { id: 'b' }, { id: 'c' }] as unknown as Task[];
  [away, waiting, backs] = [false, [], []];
  desk = new Desk(
    (body) =>
      new Promise((ok, no) =>
        waiting.push(() => {
          if (away) return no(new Error('Not connected to the engine.'));
          engine(structuredClone(body));
          ok(null);
        }),
      ),
    () => {},
    (to) => backs.push(to),
  );
});

it('undo gives back only what is still as the act left it', async () => {
  void desk.put(shows(), { places: { a: at(1), b: at(2), c: at(3) } }, kept('first'));
  await answer();
  engine({ type: 'arrange_map', projectId: 'p', places: { b: at(20, -30) }, tasks: { c: 'g' } }); // another window
  void desk.undo(shows(), { kept: kept('now') });
  await answer();
  expect(project.places).toEqual({ b: at(20, -30) });
  expect(tasks[2]!.groupId).toBe('g');
  expect(desk.undo(shows(), { kept: kept('now') })).toBeNull();
});

it('Tidy up is taken back with all that came after it', async () => {
  void desk.put(shows(), { places: { a: at(1), b: at(2) } }, kept('1'));
  void desk.tidy(shows(), kept('2'), view);
  const act = desk.last('p')!;
  void desk.put(shows(), { places: { b: at(9) } }, kept('3'));
  await answer();
  expect(desk.undo(shows(), { kept: kept('4') }, act)!.to).toMatchObject({ kept: kept('2'), view });
  await answer();
  expect(project.places).toEqual({ a: at(1), b: at(2) });
});

it('a group that was removed comes back with its name, its place and its tasks, and a name too', async () => {
  void desk.put(shows(), { groups: { g: at(5) }, tasks: { a: null, b: 'g' } }, kept('1'));
  void desk.rename(shows(), 'g', 'Money', kept('2'));
  void desk.remove(shows(), 'g', kept('3'), '');
  await answer();
  expect([project.groups, tasks[1]!.groupId]).toEqual([[], null]);
  void desk.undo(shows(), { kept: kept('4') });
  await answer();
  expect(project.groups).toEqual([{ id: 'g', name: 'Money', at: null }]);
  expect(tasks[1]!.groupId).toBe('g');
  void desk.undo(shows(), { kept: kept('4') });
  await answer();
  expect(project.groups![0]!.name).toBe('Paying');
});

it('what is refused stands as before, and an undo that was refused can be tried again', async () => {
  void desk.put(shows(), { places: { a: at(1) } }, kept('1'));
  await answer();
  away = true;
  const [one, two] = [desk.put(shows(), { places: { a: at(7), b: at(8) } }, kept('2')), desk.remove(shows(), 'g', kept('3'), '')];
  expect(placed()).toEqual({ a: at(7), b: at(8) });
  await answer();
  expect(await Promise.all([one, two])).toEqual([false, false]);
  expect([placed(), shows().project.groups!.length]).toEqual([{ a: at(1) }, 1]);
  expect(backs).toEqual([{ projectId: 'p', kept: kept('2') }]); // as it stood before the first of them

  const undo = desk.undo(shows(), { kept: kept('4') })!;
  expect(placed()).toEqual({});
  await answer();
  expect(await undo.done).toBe(false);
  expect([placed(), backs.at(-1)]).toEqual([{ a: at(1) }, { projectId: 'p', kept: kept('4') }]);
  away = false;
  void desk.undo(shows(), { kept: kept('4') });
  await answer();
  expect(project.places).toEqual({});
});

it('takes a new group back before the move that came before it, and leaves one that somebody filled', async () => {
  void desk.put(shows(), { places: { b: at(2) } }, kept('1'));
  await answer();
  const make = () => {
    engine({ type: 'make_group', projectId: 'p', name: 'Group 1', place: null });
    desk.made(shows(), 'new', kept('2'));
  };
  make();
  void desk.undo(shows(), { kept: kept('3') });
  await answer();
  expect([project.groups!.map((g) => g.id), project.places]).toEqual([['g'], { b: at(2) }]);
  make();
  engine({ type: 'arrange_map', projectId: 'p', tasks: { c: 'new' } }); // another window
  void desk.undo(shows(), { kept: kept('3') });
  await answer();
  expect([project.groups!.map((g) => g.id), project.places]).toEqual([['g', 'new'], {}]);
});

it('undo of new groups with chats and tasks gives each its place back and leaves no empty group', async () => {
  project.places = { b: at(5) };
  void desk.put(shows(), { places: { b: at(9), 'chat:x': at(9, 20) }, tasks: { b: 'n', 'chat:x': 'n' }, names: { n: 'Before the release', m: 'Empty' } }, kept('first'), undefined, ['n', 'm']);
  await answer();
  expect(shows().project).toMatchObject({ groups: [{ id: 'g' }, { id: 'n', name: 'Before the release' }, { id: 'm' }], inGroup: { 'chat:x': 'n' } });
  void desk.undo(shows(), { kept: kept('now') });
  await answer();
  expect(shows().project).toMatchObject({ places: { b: at(5) }, inGroup: {}, groups: [{ id: 'g', name: 'Paying' }] });
  expect(shows().project.groups).toHaveLength(1);
  expect(shows().tasks.find((t) => t.id === 'b')!.groupId ?? null).toBeNull();
});

it('each step on the free map is taken back, also when the app placed something since', async () => {
  const free = () => shows().project.free;
  project.groups = [{ id: 'g', name: 'Paying', at: null }, { id: 'h', name: 'Search', at: null }];
  void desk.first(shows(), { names: { g: at(0), h: at(50), other: at(0, 60) }, order: { g: ['a'], other: ['b', 'c'] }, said: true }, kept('0'));
  await answer();
  expect(desk.last('p')).toBeUndefined(); // it is no act of his
  const steps: (() => unknown)[] = [
    () => desk.put(shows(), { tasks: { a: 'h', b: 'h' }, free: { names: { h: { ...at(52), turn: nextTurn(shows().project) } }, cards: { a: { ...at(9, 3), of: 'h' } }, order: { h: ['b', 'a'] } } }, kept('1')),
    () => desk.put(shows(), { tasks: { a: null } }, kept('2')),
    () => desk.remove(shows(), 'g', kept('3'), ''),
    () => desk.tidy(shows(), kept('4'), view, true),
  ];
  const stood: unknown[] = [];
  const all = () => structuredClone([{ ...free(), gone: undefined, none: free()?.none ?? [] }, shows().project.groups, shows().tasks.map((t) => t.groupId ?? null)]);
  for (const step of steps) {
    stood.push(all());
    void step();
    await answer();
  }
  expect(free()).toEqual({ said: true, none: ['a'], gone: ['g', 'h'] });
  void desk.first(shows(), { names: { h: at(7), other: at(8) }, order: { h: ['b'] } }, kept('5')); // the app places all anew
  await answer();
  for (const was of stood.reverse()) {
    void desk.undo(shows(), { kept: kept('now') });
    await answer();
    expect(all()).toEqual(was);
  }
});
it('what the app placed is told again when the connection is back or the engine keeps something else, and not before', async () => {
  const sent: string[] = [];
  let answers = false;
  let on = 'one';
  const map = () => teller.tell(sent.length > 90 ? 'enough' : 'places', on); // as the map asks it again and again
  const teller: Teller<string> = new Teller(async (what: string) => (sent.push(what), answers), () => map());
  const looks = async () => { for (let i = 0; i < 20; i++) (map(), await Promise.resolve()); };
  await looks();
  expect(sent.length).toBe(1);
  on = 'two'; // still refused
  await looks();
  expect(sent.length).toBe(2);
  [on, answers] = ['three', true];
  await looks();
  expect(sent.length).toBe(3);
  on = 'four'; // it has them
  await looks();
  expect(sent.length).toBe(3);
  teller.forget(); // Tidy up: all get the same places as the time before
  await looks();
  expect(sent.length).toBe(4);
});
it('with the last task its places go and what was said stays; taken back, all stand where they stood', async () => {
  const stands = { names: { g: at(3), other: at(0, 60) }, cards: { b: { ...at(9, 3), of: 'other' } }, order: { g: ['a'], other: ['c', 'b'] }, said: true };
  void desk.put(shows(), { free: { ...stands, said: true } }, kept('1'));
  await answer();
  void desk.remove(shows(), 'g', kept('2'), '');
  await answer();
  expect(project.free).toEqual({ said: true, gone: ['g'] });
  void desk.undo(shows(), { kept: kept('3') });
  await answer();
  expect([project.free, project.groups!.map((g) => g.id), tasks[0]!.groupId]).toEqual([{ ...stands, gone: ['g'] }, ['g'], 'g']);
});
