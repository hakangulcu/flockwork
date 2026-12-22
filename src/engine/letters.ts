// What keeps a chat from writing as the app. The app marks what it puts into a chat with lines like "[Note from the app]"
// and "[From chat ...]", and chats are told that those count: a name or a message must not be able to hold one.

// Signs that do not show and still belong to what is written: in the flags of England, Scotland and Wales, in a keycap, and
// between two letters of a script that joins its letters (Persian, Hindi).
const JOINED = '[\\p{scx=Arab}\\p{scx=Syrc}\\p{scx=Deva}\\p{scx=Beng}\\p{scx=Guru}\\p{scx=Gujr}\\p{scx=Orya}\\p{scx=Taml}\\p{scx=Telu}\\p{scx=Knda}\\p{scx=Mlym}\\p{scx=Sinh}]';
const KEPT = `\\u{1f3f4}\\u{e0067}\\u{e0062}(?:\\u{e0065}\\u{e006e}\\u{e0067}|\\u{e0073}\\u{e0063}\\u{e0074}|\\u{e0077}\\u{e006c}\\u{e0073})\\u{e007f}|[0-9#*]\\ufe0f\\u20e3|(?<=${JOINED})[\\u200c\\u200d](?=${JOINED})`;
// Not in a name: control characters and line breaks, the brackets and double quotes the app puts around names, and
// characters that do not show, but for those that join or colour an emoji.
const NOT_IN_A_NAME = /[\p{Cc}\u2028\u2029[\]"\u201c-\u201f\uff02\uff3b\uff3d]|(?<!\p{Extended_Pictographic}[\u{1f3fb}-\u{1f3ff}\ufe0f]?)[\u200d\ufe0f]|(?![\u200d\ufe0f])[\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
const ODD = new RegExp(`(${KEPT})|${NOT_IN_A_NAME.source}`, 'gu');
const withoutOdd = (name: string): string => name.replace(ODD, (_odd, kept?: string) => kept ?? ' ');
const HIDDEN = /[\p{Cf}\p{Default_Ignorable_Code_Point}]+/gu;

// Why a chat, task, project or account cannot have this name, or null.
export function nameProblem(name: string): string | null {
  return withoutOdd(name) === name ? null : 'A name cannot hold line breaks, square brackets, double quotes or characters that do not show.';
}

// A name from elsewhere (a session's title, accounts.json, from before names were checked), safe inside a marker line.
export const plainName = (name: string): string => withoutOdd(name).replace(/ +/g, ' ').trim();

// A first message as a name: without the paths, the links and the slash commands that it begins with. One that holds nothing
// else is called after the first of them: the file, the last part of the link, the command.
export function wordsOf(message: string): string {
  let rest = message.trim();
  let first = '';
  for (;;) {
    const quoted = /^(['"`])(@?(?:~|\.{0,2})\/[^\n]*?|https?:[^\n]*?)\1(?=[\s.,:;!?)]|$)/.exec(rest);
    const lead = quoted ?? /^[<(]?((?:\\.|[^\s\\])+)/.exec(rest);
    const what = quoted ? quoted[2]! : (lead?.[1] ?? '');
    if (!lead || !(quoted || /^(?:[a-z][a-z\d+.-]*:\/\/\S|@?(?:~|\.{0,2})\/\S|@[\w-]+[./]\S|[\w.@-]+(?:\/[\w.@-]+)+\.\w{1,8}[,:;.]?$)/i.test(what))) break;
    first ||= what;
    rest = rest.slice(lead[0].length).replace(/^[\s'"`>)\].,:;\u2013\u2014-]+/, '');
  }
  if (!first) return rest;
  if (/[\p{L}\p{N}]/u.test(rest)) return rest;
  const parts = first.replace(/^[a-z][a-z\d+.-]*:\/\//i, '').replace(/[?#].*$/, '').replace(/\\(.)/g, '$1').replace(/[/,:;.)>]+$/, '');
  return parts.split('/').at(-1)!.replace(/^@/, '') || first;
}

// Whether a title or a name is only the beginning of this message, also when it was cut and ends in dots or a part of them.
export function onlyBegins(title: string, message: string): boolean {
  const flat = (text: string) => plainName(text.replace(/\s+/g, ' '));
  const bare = flat(title).replace(/[\s.…]+$/, '');
  return !!bare && flat(message).startsWith(bare);
}

// Two names that look the same have the same key.
export const nameKey = (name: string): string => name.normalize('NFKC').replace(HIDDEN, '').replace(/\s+/g, ' ').trim().toLowerCase();

const MARKER = /^(?:from ?chat|note ?from ?the ?app|from ?the ?app|answer ?to ?your ?ask|your ?ask,? ?ticket|output ?of ?the ?local ?model|end ?of ?output)(?![\p{L}\p{N}])/u;

// Does a line open like one of the app's markers: the marker's words first in a square bracket, with no word before it?
// Compared in a plain form, as a chat reads over odd spaces, marks and characters that do not show.
function looksLikeMarker(line: string): boolean {
  if (!/[[\uff3b]/.test(line) || /^\s*>/.test(line)) return false; // one already quoted is left alone
  const plain = line.normalize('NFKD').replace(HIDDEN, '');
  const word = plain.search(/\p{L}/u);
  const open = plain.lastIndexOf('[', word);
  if (word < 0 || open < 0 || plain.slice(open, word).includes(']')) return false;
  // Marks can stand inside a word ("No**te") or between two ("app](x)"): those that only style text go first.
  const words = plain.slice(word).toLowerCase();
  const styled = words.replace(/[*_~`\\]+/g, '');
  return [words.replace(/[^\p{L}\p{N}\s"',]+/gu, ''), styled.replace(/[^\p{L}\p{N}\s"',]+/gu, ' ')].some((w) => MARKER.test(w.replace(/\s+/g, ' ')));
}

// A chat's own text as another chat gets it: such a line becomes a quote, the rest stays as it is.
export const quoteMarkers = (text: string): string => text.replace(/[^\n\r\v\f\x85\u2028\u2029]+/g, (line) => (looksLikeMarker(line) ? `> ${line}` : line));
