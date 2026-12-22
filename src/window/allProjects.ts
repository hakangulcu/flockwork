// What All projects shows, worked out from the model alone: for each project a card for each of its tasks and of its chats
// outside tasks, and how much of it fits so that what needs the user is in sight. AllProjects.tsx draws it.
import type { Account, Chat, Id, Project } from '../shared/protocol';
import { QUIET_AFTER, areaText, areasOf, saysOf, signOf, stateOf, type AreaData } from './map/scene';
import { failedAgents, isWorking, type Model, type Shape } from './model';
import { agentsText } from './taskFold';

export interface MiniCard {
  key: Id; // the task's, or the chat's
  taskId: Id | null; // null: it stands for one chat
  name: string;
  is: Shape;
  says: string;
  needs: boolean;
  who: { account: Pick<Account, 'id' | 'name' | 'look'>; chats: number }[];
}
export interface ProjectBox {
  id: Id;
  name: string;
  found: boolean;
  needs: number; // chats, as in the two below
  works: number;
  quiet: number; // chats outside tasks in which nothing goes on: only counted
  problems: number; // of those, the ones in which something failed
  cards: MiniCard[]; // what needs the user first, then what works
}

function whoOf(model: Model, chats: readonly Chat[]): MiniCard['who'] {
  const n = new Map<Id, number>();
  for (const c of chats) n.set(c.accountId, (n.get(c.accountId) ?? 0) + 1);
  return [...n].map(([id, chats]) => ({ account: model.account(id), chats }));
}

function taskCard(model: Model, a: AreaData, ready: string | undefined): MiniCard {
  const state = stateOf(model, a);
  const needs = a.chats.filter((c) => model.needsYou(c)).length;
  const works = a.chats.filter(isWorking).length;
  const [only] = a.chats;
  // At rest, and not all of it went well. What was merged is settled.
  const problem = !needs && !works && ['done', 'unread'].includes(state.is) && !a.task?.merged ? model.problem(a.chats) : '';
  const failed = failedAgents(a.chats);
  // On a small card the end of its line is cut: what failed stands first.
  const says =
    a.kind === 'offer'
      ? 'Suggested'
      : only && a.chats.length === 1 && (needs || works)
        ? saysOf(model, only)
        : needs
          ? `${needs} ${needs === 1 ? 'needs' : 'need'} you`
          : works && !model.offline
            ? `${failed ? `${agentsText(failed)} failed, ` : ''}${works} of ${a.chats.length} at work`
            : problem
              ? ready
                ? `${problem}, ${ready.replace(/^R/, 'r')}`
                : `Done, ${problem}`
              : areaText(model, a, state, ready);
  return { key: a.key, taskId: a.task!.id, name: a.name, is: problem ? 'problem' : state.is, says, needs: needs > 0, who: whoOf(model, a.chats) };
}

export function boxOf(model: Model, project: Project, ready: ReadonlyMap<Id, string>): ProjectBox {
  const areas = areasOf(model, project);
  const chats = areas.flatMap((a) => a.chats);
  const loose = areas.filter((a) => !a.task).flatMap((a) => a.chats);
  const rests = (c: Chat) => !model.offline && !model.needsYou(c) && !isWorking(c) && model.now - (stateOf(model, { chats: [c], task: null }).since ?? Infinity) >= QUIET_AFTER;
  const cards = [
    ...areas.flatMap((a) => (a.task ? [taskCard(model, a, ready.get(a.key))] : [])),
    ...loose.filter((c) => !rests(c)).map((c): MiniCard => ({ key: c.id, taskId: null, name: c.name, ...(model.problem([c]) ? { is: 'problem', says: model.outcome(c).label } : { is: signOf(model, c), says: saysOf(model, c) }), needs: model.needsYou(c), who: whoOf(model, [c]) })),
  ];
  const rank = (c: MiniCard) => (c.needs ? 0 : c.is === 'working' ? 1 : 2);
  return {
    id: project.id,
    name: project.name,
    found: !!project.found,
    needs: chats.filter((c) => model.needsYou(c)).length,
    works: chats.filter((c) => isWorking(c) && !model.needsYou(c)).length,
    quiet: loose.filter(rests).length,
    problems: loose.filter((c) => rests(c) && model.problem([c])).length,
    cards: cards.sort((a, b) => rank(a) - rank(b)),
  };
}

/* ---------- how much fits ---------- */

// The sizes are those of all.css: a card with its gap, the title of a project with its padding and the gap to the next one.
export const CARD_W = 240;
export const GAP = 12;
const AIRY = { edge: 24, top: 52, card: 126, gap: GAP, end: 32 };
const TIGHT = { edge: 12, top: 40, card: 74, gap: 8, end: 20 };

export interface Fold {
  tight: boolean; // smaller cards
  rows: number[]; // of each project's cards that show
}

// All of it, while what needs the user is in sight that way. Else smaller cards, and of each project as many rows as leave it
// in sight: those that need the user, then one of every project, then the next ones.
export function foldOf(boxes: readonly { cards: readonly Pick<MiniCard, 'needs'>[] }[], cols: number, height: number): Fold {
  const needing = boxes.map((b) => Math.ceil(b.cards.filter((c) => c.needs).length / cols));
  const all = boxes.map((b) => Math.ceil(b.cards.length / cols));
  const inSight = (rows: readonly number[], s: typeof AIRY) => {
    let y = s.edge;
    return boxes.every((_, i) => {
      const cards = (n: number) => n * (s.card + s.gap) - (n ? s.gap : 0);
      const seen = !needing[i] || y + s.top + cards(needing[i]) <= height;
      y += s.top + cards(rows[i]!) + s.end;
      return seen;
    });
  };
  if (inSight(all, AIRY)) return { tight: false, rows: all };
  const rows = [...needing];
  for (let n = 1; n <= Math.max(...all); n++)
    boxes.forEach((_, i) => {
      if (rows[i]! >= Math.min(n, all[i]!)) return;
      rows[i]!++;
      if (!inSight(rows, TIGHT)) rows[i]!--;
    });
  return { tight: true, rows };
}
