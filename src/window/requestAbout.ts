// What stands with a request wherever he can allow it: where it runs, and every line of what the app knows that it does.
import { NOT_ALL, OWN_REQUESTS, type RequestAbout } from '../shared/protocol';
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

// cwd: of its chat. The engine says nothing about the app's own requests, and an older one about none.
export const readWith = (cwd: string, { tool, about }: Pick<Pending, 'tool' | 'about'>): ReadWith =>
  about ? aboutOf(about) : { place: OWN_REQUESTS.includes(tool) ? '' : literal(`In ${shortPath(cwd)}`), facts: [] };
