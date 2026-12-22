// What the map shows, worked out from the model alone: its areas and what stands in each, the words on a card, what a chat
// wants from the user, and which chats talk. layout.ts places it, MapView.tsx draws it.
import type { Chat, Id, Message, Project, Task } from '../../shared/protocol';
import { gist } from '../exchanges';
import { preview } from '../markdown';
import { Model, asksThere, foundPlace, inputText, isQuiet, isWorking, span, wantsTo, writePreview, type Shape } from '../model';
import { agentsText, chatsText, countsOf } from '../taskFold';
import { formsOf, isOpen } from './card';
import type { MapArea, MapChat } from './layout';
import type { FarBand, FarItem } from './projects';
import { linesOf } from './tray';

const MIN = 60_000;
export const QUIET_AFTER = 10 * MIN; // nothing for so long: an area folds, a chat outside tasks is only counted
const TALK_FOR = 15 * MIN; // a line between two chats goes so long after their last message
const MOST_TALKS = 6;

/* ---------- a chat ---------- */

// What a chat wants from the user, the most pressing first.
const WANTS = {
  stuck: { is: 'crashed', word: 'Stuck' },
  question: { is: 'waiting', word: 'Asks you' },
  permission: { is: 'waiting', word: 'Asks you' },
  crashed: { is: 'crashed', word: 'Crashed' },
  limit: { is: 'limit', word: 'At its limit' },
  needs: { is: 'waiting', word: 'Needs you' },
} as const satisfies Record<string, { is: Shape; word: string }>;
export type Want = keyof typeof WANTS;
const RANK = Object.keys(WANTS) as Want[];

export function wantOf(model: Model, c: Chat): Want | null {
  if (model.offline) return null;
  if (isQuiet(c)) return 'stuck';
  if (c.state === 'crashed') return 'crashed';
  if (c.state === 'account_limit') return 'limit';
  if (!model.waitsForYou(c) && !model.needsYou(c)) return null;
  if (asksThere(c) || c.state === 'asked_you') return 'question';
  return c.state === 'needs_permission' ? 'permission' : 'needs';
}

export const signOf = (model: Model, c: Chat): Shape => (wantOf(model, c) === 'stuck' ? 'crashed' : model.dot(c));

// The one line on its card: what it does now, waits for or wants. drawn: its agents show under the card.
export function saysOf(model: Model, c: Chat, drawn = false): string {
  if (model.offline) return 'Not known';
  if (isQuiet(c)) return `Nothing new for ${span(model.now - Date.parse(c.quietSince!))}`;
  const p = model.infoOf(c).open[0];
  if (p) {
    const path = writePreview(p.tool, p.input)?.path;
    return `Wants to ${path ? `change ${path.split('/').at(-1)}` : p.tool === 'Bash' ? `run ${inputText(p.input)}` : wantsTo(p.tool)}`;
  }
  if (asksThere(c)) return `Asks you in ${foundPlace(c, 'its')}`;
  const failed = drawn ? 0 : model.failed(c); // else its agents say it
  const { working } = countsOf(c.agents ?? []);
  if (working && !drawn) return `${agentsText(working)} at work${failed ? `, ${failed} failed` : ''}`;
  if (failed && restsSince(model, c) !== null) return `${agentsText(failed)} failed`;
  const does = model.sign(c) === 'chat' ? model.label(c) : (model.does(c) || model.label(c)).replace(/^(Asked you|Done): /, ''); // the whole of it: Waits for Coder
  return `${failed ? `${agentsText(failed)} failed · ` : ''}${does[0]!.toUpperCase()}${does.slice(1)}`;
}

// Since when nothing goes on in it; null while something does.
export function restsSince(model: Model, c: Chat): number | null {
  if (wantOf(model, c) || !['done', 'new', 'unread', 'stopped'].includes(model.sign(c))) return null;
  return Math.max(...[c.lastTurnAt, c.closedAt, c.createdAt].map((at) => (at ? Date.parse(at) : 0)));
}
const isAtRest = (model: Model, c: Chat): boolean => model.now - (restsSince(model, c) ?? Infinity) >= QUIET_AFTER && !model.failed(c);

/* ---------- the areas ---------- */

export interface AreaData {
  key: string; // the task's id, or lone:<project>, term:<project>
  kind: MapArea['kind'];
  name: string;
  project: Project;
  task: Task | null;
  chats: Chat[];
}

export function areasOf(model: Model, project: Project): AreaData[] {
  const tasks = model.tasks.filter((t) => t.projectId === project.id && (t.status === 'open' || t.status === 'suggested'));
  const area = (key: string, kind: AreaData['kind'], name: string, task: Task | null): AreaData => ({ key, kind, name, project, task, chats: [] });
  const byTask = new Map(tasks.map((t) => [t.id, area(t.id, t.status === 'suggested' ? 'offer' : 'task', t.name, t)]));
  const lone = area(`lone:${project.id}`, 'loose', 'Shared chats', null);
  const term = area(`term:${project.id}`, 'loose', 'In your terminals', null);
  for (const c of model.chats) {
    if (c.projectId !== project.id || !model.live(c)) continue;
    const at = model.standsIn(c);
    (byTask.get(at) ?? (at === 'terminals' ? term : lone)).chats.push(c);
  }
  return [...byTask.values(), lone, term].filter((a) => a.task || a.chats.length);
}
export function areaOfChat(model: Model, id: Id | null): string | null {
  const project = model.project(model.chat(id)?.projectId);
  return (project && areasOf(model, project).find((a) => a.chats.some((c) => c.id === id))?.key) ?? null;
}

export interface AreaState {
  is: Shape;
  word: string;
  wants: Chat[]; // who wants something from the user, the most pressing first
  agents: number; // at work
  failed: number; // agents, since the user looked
  since: number | null; // it rests since then; null: it does not
}

export function stateOf(model: Model, { chats, task }: Pick<AreaData, 'chats' | 'task'>): AreaState {
  const wants = chats.filter((c) => wantOf(model, c)).sort((a, b) => RANK.indexOf(wantOf(model, a)!) - RANK.indexOf(wantOf(model, b)!));
  const signs = new Set(chats.map((c) => model.dot(c)));
  const { working } = countsOf(chats.filter(isWorking).flatMap((c) => c.agents ?? []));
  const failed = chats.reduce((n, c) => n + model.failed(c), 0);
  const since = chats.map((c) => restsSince(model, c));
  const first = wants[0] && WANTS[wantOf(model, wants[0])!];
  const is = first?.is ?? (['offline', 'working', 'starting', 'blocked', 'unread', 'done', 'new', 'paused'] as const).find((s) => signs.has(s)) ?? 'new';
  return { is, word: first?.word ?? '', wants, agents: working, failed, since: since.includes(null) ? null : Math.max(task ? Date.parse(task.createdAt) : 0, ...(since as number[])) };
}

// The one line of an area that is folded, or of a task seen from far.
export function areaText(model: Model, a: Pick<AreaData, 'chats' | 'task'>, s: AreaState, ready = ''): string {
  if (model.offline) return 'Not known';
  if (s.word) return s.word;
  if (!a.chats.length) return 'No chats yet';
  if (s.agents) return agentsText(s.agents) + (s.failed ? `, ${s.failed} failed` : '');
  if (s.failed) return `${agentsText(s.failed)} failed`;
  if (s.since === null) return chatsText(a.chats.length);
  if (a.task?.merged) return 'Merged, ready to finish';
  if (ready) return ready;
  const quiet = model.now - s.since;
  return quiet < MIN ? 'Done' : `Quiet for ${span(quiet)}`;
}

// How far a task is: how many of its chats work, else as above.
export function howFar(model: Model, a: Pick<AreaData, 'chats' | 'task'>, s: AreaState): string {
  const working = a.chats.filter(isWorking).length;
  return working && !model.offline ? `${working} of ${a.chats.length} at work` : areaText(model, a, s);
}

// Areas in which nothing goes on for a while: they fold by themselves.
export const quietAreas = (model: Model): Set<string> =>
  new Set(
    model.offline
      ? []
      : model.projects.flatMap((p) => areasOf(model, p).flatMap((a) => (a.kind !== 'offer' && model.now - (stateOf(model, a).since ?? Infinity) >= QUIET_AFTER ? [a.key] : []))),
  );

export type Unfolded = Readonly<Record<Id, readonly Id[]>>; // the agents the user unfolded, per chat: see tray.ts

// The order of the first look: who needs the user, then who works, then the rest; outside tasks last.
export function ranked(model: Model, areas: readonly AreaData[]): AreaData[] {
  const rank = new Map(
    areas.map((a) => {
      const s = stateOf(model, a);
      return [a, (s.wants.length ? 0 : s.since === null ? 2 : 4) + (a.kind === 'task' ? 0 : 1)];
    }),
  );
  return [...areas].sort((a, b) => rank.get(a)! - rank.get(b)!);
}

// For layout.ts.
export function mapAreas(model: Model, areas: readonly AreaData[], folded: ReadonlySet<string>, showAll: ReadonlySet<string>, unfolded: Unfolded = {}, chosen: Id | null = null): MapArea[] {
  return ranked(model, areas).map((a): MapArea => {
    const trees = a.chats.filter((c) => isOpen(c, unfolded)).map((c) => ({ id: c.id, name: c.name, depths: linesOf(c.agents!, unfolded[c.id]).map((l) => l.depth) }));
    return {
      key: a.key,
      name: a.name,
      kind: a.kind,
      slim: a.kind !== 'offer' && folded.has(a.key),
      ...(showAll.has(a.key) ? { all: true } : {}),
      ...(chosen && a.kind === 'loose' && a.chats.some((c) => c.id === chosen) ? { chosen } : {}),
      ...(trees.length ? { trees } : {}),
      chats: a.chats.map(
        (c): MapChat => ({
          id: c.id,
          parent: c.parentId,
          heights: formsOf(model, c, isOpen(c, unfolded)).map((f) => f.h),
          quiet: isAtRest(model, c),
        }),
      ),
    };
  });
}

// A project among all of them, for layout.ts. Of its chats those that need the user come first, then who works, then who waits.
export function farBand(model: Model, project: Id, areas: readonly AreaData[], quiet: ReadonlySet<string>, all: boolean): FarBand {
  const item = (a: AreaData): FarItem => ({ key: a.key, quiet: quiet.has(a.key) });
  const rank = (c: Chat) => (wantOf(model, c) ? 0 : signOf(model, c) === 'working' ? 1 : isAtRest(model, c) ? 3 : 2);
  const chats = areas.flatMap((a) => (a.chats.length ? a.chats.map((c) => ({ ...item(a), key: c.id, rank: rank(c) })) : [{ ...item(a), rank: 2 }]));
  return { key: project, all, loose: areas.every((a) => a.kind === 'loose'), areas: areas.map(item), chats: chats.sort((a, b) => a.rank - b.rank).map(({ rank: r, ...c }) => ({ ...c, rests: r === 3 })) };
}

/* ---------- who talks to whom ---------- */

export interface Talk {
  key: string; // the pair
  from: Id;
  to: Id;
  message: Message;
  text: string; // one sentence of what it is about
  ask: string; // the words themselves, and those of the answer
  answer: string;
}

export const pairOf = (a: Id, b: Id): string => (a < b ? `${a}|${b}` : `${b}|${a}`);
const VERBS: Partial<Record<Message['kind'], string>> = { ask: 'asked', tell: 'told', answer: 'answered', interrupt: 'interrupted' };

// The newest exchange of each two chats that wrote each other lately, and of all of which one waits for the answer. chosen: also
// all that this chat had, however old. A chat and the one it manages have their line already: only what is still open is told.
// project: null for what goes between projects.
export function talksOf(model: Model, project: Id | null, chosen: Id | null = null): Talk[] {
  const out = new Map<string, Talk>();
  const count = { lately: 0, own: 0 };
  for (const e of model.exchanges) {
    const m = (e.ask ?? e.answer)!;
    const [a, b] = [model.chat(m.from), model.chat(m.to)];
    const verb = VERBS[m.kind];
    if (!a || !b || !verb || m.byApp || a.id === b.id || !model.live(a) || !model.live(b)) continue;
    if (project ? a.projectId !== project && b.projectId !== project : a.projectId === b.projectId) continue;
    const waits = e.state === 'waiting' && a.waitingFor === b.id;
    const own = !!chosen && (a.id === chosen || b.id === chosen);
    if (!own && model.now - Date.parse(e.at) > TALK_FOR && !waits) continue;
    if (!own && e.state !== 'waiting' && (a.parentId === b.id || b.parentId === a.id)) continue;
    const key = pairOf(a.id, b.id);
    if (out.has(key) || (!waits && (own ? count.own >= 2 * MOST_TALKS : count.lately >= MOST_TALKS))) continue;
    if (!waits) count[own ? 'own' : 'lately']++;
    const other = a.projectId !== b.projectId ? ` in ${model.project(b.projectId)?.name ?? 'another project'}` : '';
    const who = (a.taskId !== b.taskId && model.task(b.taskId)?.name) || b.name;
    const ask = preview(gist(m));
    out.set(key, { key, from: a.id, to: b.id, message: m, text: `${a.name} ${verb} ${who}${other}: ${ask}`, ask, answer: e.ask && e.answer ? preview(gist(e.answer)) : '' });
  }
  return [...out.values()];
}

// A line on the map: one for all that two areas say to each other, and one for each two chats within an area.
export interface Link {
  key: string;
  from: string; // the areas
  to: string;
  talks: Talk[]; // the one it stands for first
  told: boolean; // its words stand on it: the last words of all, and those of the task of the chosen chat
}

export function linksOf(talks: readonly Talk[], areaOf: (chat: Id) => string | undefined, chosen: Id | null = null): Link[] {
  const out = new Map<string, Link>();
  const at = chosen && areaOf(chosen);
  for (const t of talks) {
    const [from, to] = [areaOf(t.from), areaOf(t.to)];
    if (!from || !to) continue;
    const told = t === talks[0] || from === at || to === at; // the newest is the first
    const key = from === to ? t.key : pairOf(from, to);
    const l = out.get(key);
    if (!l) out.set(key, { key, from, to, talks: [t], told });
    else {
      l.told ||= told;
      // That of the chosen chat stands for the others.
      if (t.from === chosen || t.to === chosen) (l.talks.unshift(t), ([l.from, l.to] = [from, to]));
      else l.talks.push(t);
    }
  }
  return [...out.values()];
}
