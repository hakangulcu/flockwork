// The question whether he trusts a project, as the map, Home and the panel of a chat ask it, and a task before git works for it:
// once for all of them, about the project's own folder. He can also ask for it himself, in the project's settings and on its page.
// The engine then answers the CLIs (engine/trust.ts). Pure; components/Trust.tsx draws it.
import type { AppState, Chat, Id, Project, WindowCommandBody } from '../shared/protocol';
import { literal } from './literal';
import { accountBlocked, effectiveRules, type Model } from './model';
import { shown } from './requestAbout';

export interface TrustAsk {
  projectId: Id;
  name: string;
  key: string; // of a press: another project or another folder is another question
  question: string;
  again?: string; // why the app asks once more
  folder: string; // whole, and with all signs that one cannot see
  does: string;
  holds: string; // for which chats
  done: string; // what the app says once he pressed
}

// Null: this chat does not ask it, or not for its whole project.
export function trustAsk(model: Model, c: Chat): TrustAsk | null {
  const project = model.project(c.projectId);
  if (!c.asksTrust || !project || model.offline) return null;
  const n = waiting(model, project.id);
  return askOf(project, n, `${n === 1 ? 'this chat' : `the ${n} chats that wait`} and all later ones`);
}

// Can he answer it in the app now, for all of them? Else only the terminal of each chat takes an answer.
export const trustsHere = (model: Model, c: Chat): boolean => !!trustAsk(model, c) && canAsk(model, model.project(c.projectId)!);

// The same question at one of the project's tasks. Null: it is answered, or there is none, as in the home folder.
export function taskAsk(model: Model, project: Project | undefined, those = 'this branch'): TrustAsk | null {
  if (!project || !canAsk(model, project)) return null;
  const n = waiting(model, project.id);
  return askOf(project, n, `${those}${n ? `, the ${n === 1 ? 'chat that waits' : `${n} chats that wait`}` : ''} and all later ones`);
}

// The same question when he asks for it himself, in the project's settings: no task stands behind it.
export const ownAsk = (model: Model, project: Project): TrustAsk | null => (canAsk(model, project) ? askOf(project, waiting(model, project.id), 'all branches and chats') : null);

// That one on the project's page, while his trust is the one thing missing for the look at the branches that its chats push (engine/
// unheard-branches.ts), as far as the window knows. Of the company's rules it has only the words, so with these it does not say it.
// What only holds a look up for a while (Night mode, a full account, the number of the day) does not count.
export function looksAsk(model: Model, project: Project | undefined): TrustAsk | null {
  const { unheard, policy, rules } = model.app;
  if (!project || !unheard?.on || unheard.fixed || policy) return null;
  const may = effectiveRules(rules, project.id, null);
  const runs = model.usableAccounts.some((a) => unheard.ways.some((w) => w.provider === a.provider) && !accountBlocked(may, a));
  return runs ? ownAsk(model, project) : null;
}

const canAsk = (model: Model, p: Project): boolean => !p.trusted && !p.tooWide && !p.found && !model.offline;

export const OTHER_FOLDER = 'This is not the folder that you trusted, as far as the app can tell.';

const waiting = (model: Model, projectId: Id): number => model.chats.filter((x) => x.projectId === projectId && x.asksTrust).length;

function askOf(project: Project, n: number, holdsFor: string): TrustAsk {
  const name = literal(project.name);
  return {
    projectId: project.id,
    name,
    key: `trust:${project.id}:${project.repoPath}${project.otherFolder ? ':again' : ''}`,
    question: `Trust the project ${name}?`,
    ...(project.otherFolder ? { again: OTHER_FOLDER } : {}),
    folder: literal(shown(project.repoPath)),
    does: 'If you do, files in this folder can run code without asking you.',
    holds: `One answer for ${holdsFor} of this project.`,
    done: `You trust ${name}.${n ? ` ${n === 1 ? '1 chat starts' : `${n} chats start`} now.` : ''}`,
  };
}

// One question at a time, one for each project: who asks again for that one meanwhile gets the same answer. show: the one that
// stands there now, or none.
export interface Asked {
  ask: TrustAsk;
  said(yes: boolean): void;
}
export function inTurn(show: (now: Asked | null) => void): (ask: TrustAsk) => Promise<boolean> {
  const open = new Map<Id, Asked & { answer: Promise<boolean> }>();
  const next = () => show([...open.values()][0] ?? null);
  return (ask) => {
    const there = open.get(ask.projectId);
    if (there) return there.answer;
    let given!: (yes: boolean) => void;
    const answer = new Promise<boolean>((r) => (given = r));
    open.set(ask.projectId, { ask, answer, said: (yes) => (open.delete(ask.projectId), next(), given(yes)) });
    if (open.size === 1) next();
    return answer;
  };
}

// Where he asks for the question himself, his Trust in it is what sends something, and nothing else is.
export async function giveTrust(ask: TrustAsk, asks: (ask: TrustAsk) => Promise<boolean>, run: (body: WindowCommandBody, done: string) => Promise<unknown>): Promise<void> {
  if (await asks(ask)) await run({ type: 'trust_project', projectId: ask.projectId, on: true }, ask.done);
}

// What he presses that lets git work in a project: the question comes first, and what he pressed goes on after it (App's run).
const GIT_WORKS: readonly WindowCommandBody['type'][] = ['create_task', 'start_suggested_task', 'finish_task', 'keep_one', 'merge_task', 'push_task', 'cancel_merge', 'ask_coder'];
export function askBefore(model: Model, body: WindowCommandBody): TrustAsk | null {
  if (!GIT_WORKS.includes(body.type) || ((body.type === 'finish_task' || body.type === 'keep_one') && body.anyway)) return null;
  const task = 'taskId' in body && body.taskId ? model.task(body.taskId) : undefined;
  return taskAsk(model, model.project(task?.projectId ?? ('projectId' in body ? body.projectId : undefined)));
}

// A chat that he removed is hidden until Undo is over, and the engine knows nothing of it yet. Held it the question, the next one
// of its project has that meanwhile.
export function passedOn(app: AppState, hidden: ReadonlySet<Id>): AppState {
  const gone = app.chats.filter((c) => c.asksTrust?.first && hidden.has(c.id));
  const next = new Map(
    gone.flatMap(({ projectId, screenWaits }): [Id, Partial<Chat>][] => {
      const [c] = app.chats.filter((c) => c.projectId === projectId && c.asksTrust && !hidden.has(c.id)).sort((a, b) => a.asksTrust!.since.localeCompare(b.asksTrust!.since));
      return c ? [[c.id, { screenWaits, asksTrust: { ...c.asksTrust!, first: true } }]] : [];
    }),
  );
  return next.size ? { ...app, chats: app.chats.map((c) => (next.has(c.id) ? { ...c, ...next.get(c.id) } : c)) } : app;
}
