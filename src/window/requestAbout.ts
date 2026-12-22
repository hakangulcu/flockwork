// What stands with a request wherever he can allow it: where it runs, and every line of what the app knows that it does.
import { OWN_REQUESTS, type Chat } from '../shared/protocol';
import { literal } from './literal';
import { shortPath, type Model, type Pending } from './model';

export interface ReadWith {
  place: string;
  facts: readonly string[];
}
// What the engine says about a request (RequestAbout, protocol 49); missing with an older one and for the app's own requests.
interface About {
  place: string;
  branch: string | null;
  facts: string[];
  tellsAll: boolean;
}
const NOT_ALL = 'The app cannot tell all that this does.';

export function readWith(model: Model, c: Chat, { requestId, tool }: Pending): ReadWith {
  // The newest one: git may answer after the request came (the line permission_about).
  const items = model.linesOf(c.id).map((e) => e.item as { requestId?: string; about?: About });
  const about = items.findLast((i) => i.requestId === requestId && i.about)?.about;
  const place = about ? about.place + (about.branch ? `, on ${about.branch}` : '') : OWN_REQUESTS.includes(tool) ? '' : `In ${shortPath(c.cwd)}`;
  return { place: literal(place), facts: about ? [...about.facts, ...(about.tellsAll ? [] : [NOT_ALL])].map(literal) : [] };
}
