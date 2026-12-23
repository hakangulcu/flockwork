// What stands with a request wherever he can allow it: where it runs, and every line of what the app knows that it does.
import { NOT_ALL, OWN_REQUESTS, type RequestAbout } from '../shared/protocol';
import { folderIn } from '../shared/request';
import { literal } from './literal';
import { shortPath, type Pending } from './model';

export interface ReadWith {
  place: string;
  facts: readonly string[];
}

export const aboutOf = ({ place, branch, facts, tellsAll }: RequestAbout): ReadWith => ({
  place: literal(place + (branch ? `, on ${branch}` : '')),
  facts: [...facts, ...(tellsAll ? [] : [NOT_ALL])].map(literal),
});

// The engine says nothing about the app's own requests, and an older one about none. A folder that the request names shows all the same.
type Of = Pick<Pending, 'tool' | 'input' | 'about'>;
const inFolder = (folder: string): ReadWith => ({ place: literal(`In ${shortPath(folder)}`), facts: [] });
export function aboutIt({ tool, input, about }: Of): ReadWith | undefined {
  const folder = folderIn(tool, input);
  return about ? aboutOf(about) : folder ? inFolder(folder) : undefined;
}
// cwd: of its chat.
export const readWith = (cwd: string, p: Of): ReadWith => aboutIt(p) ?? (OWN_REQUESTS.includes(p.tool) ? { place: '', facts: [] } : inFolder(cwd));
