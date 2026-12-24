import { OWN_REQUESTS } from '../shared/protocol';
import { readRequest } from '../shared/request';
import { asksToo, underIt } from './model';

export { literal } from '../shared/literal';

// Whether the text of a request (inputText) is all that it asks for: of the app's own requests and of a command, when the app
// knows every field of it. Of any other tool more is to be seen: its name, or what it writes.
export function textIsAll(tool: string, input: unknown): boolean {
  const { whole, command } = readRequest(tool, input);
  return whole && (OWN_REQUESTS.includes(tool) || command !== null) && !underIt(tool, input).length && !asksToo(tool, input).length;
}
