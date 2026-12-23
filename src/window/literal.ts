import { OWN_REQUESTS } from '../shared/protocol';
import { readRequest } from '../shared/request';
import { asksToo, underIt } from './model';

// A command as it really is, for a place where the user allows it: what cannot be seen (a control sign, a space that is no
// plain one) or turns the reading direction is written out, so nothing hides or stands elsewhere than where it runs.
// With the class `literal`, which keeps its lines and spaces and the order of its signs.
const HIDDEN = /(?![ \n\t])[\p{Cc}\p{Cf}\p{Cs}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/gu;

export const literal = (text: string): string => text.replace(HIDDEN, (c) => `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`);

// Whether the text of a request (inputText) is all that it asks for: of the app's own requests and of a command, when the app
// knows every field of it. Of any other tool more is to be seen: its name, or what it writes.
export function textIsAll(tool: string, input: unknown): boolean {
  const { whole, command } = readRequest(tool, input);
  return whole && (OWN_REQUESTS.includes(tool) || command !== null) && !underIt(tool, input).length && !asksToo(tool, input).length;
}
