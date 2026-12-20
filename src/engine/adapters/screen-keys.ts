// What goes from a terminal to a CLI, taken apart: keys, pastes, and what the terminal sends by itself.

const PASTE = /^\x1b\[200~([\s\S]*?)(?:\x1b\[201~|$)/;
// The terminal's own answers and reports, and the mouse: not typed.
const NOT_TYPED = /^(?:\x1b\[<[\d;]*[Mm]|\x1b\[M[\s\S]{3}|\x1b\[[IO]|\x1b\[[?>]?[\d;]*(?:c|R|n|t|\$y)|\x1b\[\?\d*u|\x1b\][\s\S]*?(?:\x07|\x1b\\)|\x1b[P_][\s\S]*?\x1b\\)/;
const KEY = /^\x1b(?:\[[\d;]*[A-Za-z~]|O[A-Za-z]|[^\x1b[\]OP])/;

export const CLICK = /^\x1b\[(?:<0;|M )/;

// The "/command" or "!command" that a line starts with.
export const commandOf = (text: string): string | null => /^[/!]\S*/.exec(text.trim())?.[0] ?? null;

export interface Key {
  key: string; // as it was sent
  paste: string | null; // the pasted text
  typed: boolean; // false: the mouse, or an answer of the terminal
}

export function* keysOf(data: string): Generator<Key> {
  for (let rest = data; rest; ) {
    const other = NOT_TYPED.exec(rest);
    const paste = other ? null : PASTE.exec(rest);
    const key = other?.[0] ?? paste?.[0] ?? KEY.exec(rest)?.[0] ?? String.fromCodePoint(rest.codePointAt(0)!);
    rest = rest.slice(key.length);
    yield { key, paste: paste ? paste[1]! : null, typed: !other };
  }
}
