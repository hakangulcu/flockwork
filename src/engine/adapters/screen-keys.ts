// What goes from a terminal to a CLI, taken apart: keys, pastes, and what the terminal sends by itself.

const PASTE = /^\x1b\[200~([\s\S]*?)(?:\x1b\[201~|$)/;
// The terminal's own answers and reports, and the mouse: not typed.
const NOT_TYPED = /^(?:\x1b\[<[\d;]*[Mm]|\x1b\[M[\s\S]{3}|\x1b\[[IO]|\x1b\[[?>]?[\d;]*(?:c|R|n|t|\$y)|\x1b\[\?\d*u|\x1b\][\s\S]*?(?:\x07|\x1b\\)|\x1b[P_][\s\S]*?\x1b\\)/;
const KEY = /^\x1b(?:\[[\d;:]*[A-Za-z~]|O[A-Za-z]|[^\x1b[\]OP])/;

export const CLICK = /^\x1b\[(?:<0;|M )/;

// The "/command" or "!command" that a line starts with.
export const commandOf = (text: string): string | null => /^[/!]\S*/.exec(text.trim())?.[0] ?? null;

// Newer terminals (Ghostty, kitty, iTerm2) send a key as its number once a CLI asks for that: ESC[27u, ESC[99;5u, ESC[27;5;99~.
const BY_NUMBER = /^\x1b\[(?:(\d+)(?::\d*)?(?::(\d+))?(?:;(\d+)(?::(\d))?)?(?:;[\d:]*)?u|27;(\d+);(\d+)~)$/;
const WITH_LOCKS = /^\x1b\[(\d+);(\d+)(?::(\d))?([A-Z~])$/; // arrows and such, where Caps Lock counts and a key let go is told
const [SHIFT, ALT, CTRL, LOCKS] = [1, 2, 4, 64 | 128];
const PLAIN: Record<number, string> = { 9: '\t', 13: '\r', 27: '\x1b', 127: '\x7f' };
const OTHERS: Record<string, string> = { [`9:${SHIFT}`]: '\x1b[Z', [`13:${SHIFT}`]: '\x1b\r', [`127:${SHIFT}`]: '\x7f', [`127:${CTRL}`]: '\x17', [`13:${ALT}`]: '\x1b\r', [`127:${ALT}`]: '\x1b\x7f' };

// The key as terminals always sent it. Empty: it was let go. One that has no such form stays as it is.
function usual(key: string): string {
  const other = WITH_LOCKS.exec(key);
  if (other && other[1] !== '27') {
    const held = (Number(other[2]) - 1) & ~LOCKS;
    if (other[3] === '3') return '';
    return held ? `\x1b[${other[1]};${held + 1}${other[4]}` : `\x1b[${other[1] === '1' && other[4] !== '~' ? '' : other[1]}${other[4]}`;
  }
  const by = BY_NUMBER.exec(key);
  if (!by) return key;
  if (by[4] === '3') return '';
  const sent = Number(by[1] ?? by[6]);
  const n = sent < 128 ? sent : Number(by[2] ?? sent); // Cyrillic and such: the letter that this key has on a Latin keyboard
  const held = (Number(by[3] ?? by[5] ?? 1) - 1) & ~LOCKS;
  const letter = n < 128 && /[a-z]/i.test(String.fromCharCode(n)) ? String.fromCharCode(n).toLowerCase() : '';
  if (letter === 'z' && held & CTRL) return '\x1a';
  if (letter && held === CTRL && !'im'.includes(letter)) return String.fromCharCode(n & 0x1f); // Ctrl+I and Ctrl+M are keys of their own here
  if (letter && held === ALT) return `\x1b${letter}`;
  return (held ? OTHERS[`${n}:${held}`] : PLAIN[n]) ?? key;
}

export interface Key {
  key: string; // as it was sent
  usual: string; // the same key as terminals always sent it, for all that asks which one it was. Empty: it was let go
  paste: string | null; // the pasted text
  typed: boolean; // false: the mouse, or an answer of the terminal
}

export function* keysOf(data: string): Generator<Key> {
  for (let rest = data; rest; ) {
    const other = NOT_TYPED.exec(rest);
    const paste = other ? null : PASTE.exec(rest);
    const key = other?.[0] ?? paste?.[0] ?? KEY.exec(rest)?.[0] ?? String.fromCodePoint(rest.codePointAt(0)!);
    rest = rest.slice(key.length);
    yield { key, usual: other || paste ? key : usual(key), paste: paste ? paste[1]! : null, typed: !other };
  }
}
