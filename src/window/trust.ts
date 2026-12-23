// The question whether he trusts a project, as the map, Home and the panel of a chat ask it: once for all its chats, about the
// project's own folder. The engine then answers the CLIs (engine/trust.ts). Pure; components/Trust.tsx draws it.
import type { AppState, Chat, Id } from '../shared/protocol';
import { literal } from './literal';
import { shortPath, type Model } from './model';

export interface TrustAsk {
  projectId: Id;
  key: string; // of a press: another project or another folder is another question
  question: string;
  folder: string; // whole, and with all signs that one cannot see
  does: string;
  holds: string; // for which chats
  done: string; // what the app says once he pressed
}

// Null: this chat does not ask it, or not for its whole project.
export function trustAsk(model: Model, c: Chat): TrustAsk | null {
  const project = model.project(c.projectId);
  if (!c.asksTrust || !project || model.offline) return null;
  const n = model.chats.filter((x) => x.projectId === project.id && x.asksTrust).length;
  const name = literal(project.name);
  return {
    projectId: project.id,
    key: `trust:${project.id}:${project.repoPath}`,
    question: `Trust the project ${name}?`,
    folder: literal(shortPath(project.repoPath)),
    does: 'If you do, files in this folder can run code without asking you.',
    holds: `One answer for ${n === 1 ? 'this chat' : `the ${n} chats that wait`} and all later ones of this project.`,
    done: `You trust ${name}. ${n === 1 ? '1 chat starts' : `${n} chats start`} now.`,
  };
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
