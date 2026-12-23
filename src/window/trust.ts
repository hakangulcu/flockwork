// The question whether he trusts a project, as the map, Home and the panel of a chat ask it: once for all its chats, about the
// project's own folder. The engine then answers the CLIs (engine/trust.ts). Pure; components/Trust.tsx draws it.
import type { Chat, Id } from '../shared/protocol';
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
