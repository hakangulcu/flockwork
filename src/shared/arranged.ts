// How the user arranged a project's map: where its areas stand, and the groups of its tasks. Pure, for the engine and the
// demo: each function checks a command as a whole before it changes the project and the tasks it is given.
// `tasks` are those that the map shows: the open and the suggested ones of the project.
import type { Id, Place, Project, Task, TaskGroup, WindowCommandBody } from './protocol.js';

export type Arrange = Omit<Extract<WindowCommandBody, { type: 'arrange_map' }>, 'type' | 'projectId'>;

const FAR = 100_000; // rem, any way: nobody gets there by hand
const GROUPS = 200; // in a project

// Returns the tasks that came into a group or left one.
export function arrange(project: Project, tasks: readonly Task[], what: Arrange): Task[] {
  const { places, groups, tasks: into, names } = { places: what.places ?? {}, groups: what.groups ?? {}, tasks: what.tasks ?? {}, names: what.names ?? {} };
  const known = new Map(tasks.map((t) => [t.id, t]));
  const loose = [`lone:${project.id}`, `term:${project.id}`];
  for (const id of [...Object.keys(places).filter((k) => !loose.includes(k)), ...Object.keys(into)]) {
    if (!known.has(id)) throw new Error(`Nothing was moved: there is no task ${id} on the map of "${project.name}".`);
  }
  // Of groups: one that had gone comes back by its name, and any other one gets a new one.
  const all = (project.groups ?? []).map((g) => (g.id in names ? { ...g, name: names[g.id]! } : g));
  for (const [id, name] of Object.entries(names)) if (!all.some((g) => g.id === id)) all.push({ id, name, at: null });
  roomFor(project, all.length);
  for (const id of [...Object.keys(groups), ...Object.values(into)]) if (id !== null) groupOf({ ...project, groups: all }, id);
  const at = Object.fromEntries(Object.entries(places).map(([id, p]) => [id, placeOf(p)]));
  const frames = Object.fromEntries(Object.entries(groups).map(([id, p]) => [id, placeOf(p)]));

  if (Object.keys(names).length) project.groups = all;
  const moved = tasks.filter((t) => t.id in into && (t.groupId ?? null) !== into[t.id]);
  regroup(project, tasks, frames, () => {
    for (const t of moved) t.groupId = into[t.id]!;
    project.places = Object.fromEntries(Object.entries({ ...project.places, ...at }).filter((e): e is [string, Place] => e[1] !== null));
  });
  return moved;
}

export function makeGroup(project: Project, id: Id, name: string, at: Place | null): TaskGroup {
  const group: TaskGroup = { id, name, at: placeOf(at) };
  roomFor(project, (project.groups?.length ?? 0) + 1);
  project.groups = [...(project.groups ?? []), group];
  return group;
}

export function renameGroup(project: Project, id: Id, name: string): void {
  groupOf(project, id);
  project.groups = project.groups!.map((g) => (g.id === id ? { ...g, name } : g));
}

// Returns the tasks that were in it.
export function removeGroup(project: Project, tasks: readonly Task[], id: Id): Task[] {
  groupOf(project, id);
  const own = tasks.filter((t) => t.groupId === id);
  for (const t of own) t.groupId = null;
  project.groups = project.groups!.filter((g) => g.id !== id);
  return own;
}

export function tidy(project: Project): void {
  project.places = {};
  project.groups = project.groups?.map((g) => ({ ...g, at: null }));
}

// One that is finished or dismissed, so not among `tasks` any more, leaves nothing behind. False: there was nothing.
export function leaveMap(project: Project, tasks: readonly Task[], task: Task): boolean {
  if (!task.groupId && !project.places?.[task.id]) return false;
  regroup(project, [...tasks, task], {}, () => {
    task.groupId = null;
    project.places = Object.fromEntries(Object.entries(project.places ?? {}).filter(([id]) => id !== task.id));
  });
  return true;
}

// Only an empty group has a place of its own. One whose last task leaves stays where that task was, unless `frames` says
// where.
function regroup(project: Project, tasks: readonly Task[], frames: Record<Id, Place | null>, change: () => void): void {
  const was = new Map(tasks.flatMap((t): [Id, Place][] => (t.groupId && project.places?.[t.id] ? [[t.groupId, project.places[t.id]!]] : [])));
  change();
  const full = new Set(tasks.map((t) => t.groupId));
  project.groups = project.groups?.map((g) => ({ ...g, at: full.has(g.id) ? null : g.id in frames ? frames[g.id]! : (g.at ?? was.get(g.id) ?? null) }));
}

function groupOf(project: Project, id: Id): TaskGroup {
  const group = project.groups?.find((g) => g.id === id);
  if (!group) throw new Error(`That group is not on the map of "${project.name}" any more.`);
  return group;
}

function roomFor(project: Project, groups: number): void {
  if (groups > GROUPS) throw new Error(`"${project.name}" has ${GROUPS} groups already: remove one first.`);
}

function placeOf(p: Place | null): Place | null {
  if (p === null) return null;
  if (!Number.isFinite(p?.x) || !Number.isFinite(p?.y)) throw new Error('Nothing was moved: a place on the map is two numbers.');
  if (Math.abs(p.x) > FAR || Math.abs(p.y) > FAR) throw new Error('Nothing was moved: that place is too far out.');
  return { x: p.x, y: p.y };
}
