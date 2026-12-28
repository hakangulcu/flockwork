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

// The words that the app's markers begin with, as they are compared: small letters, without the spaces.
const MARKERS = ['fromchat', 'notefromtheapp', 'fromtheapp', 'answertoyourask', 'youraskticket', 'outputofthelocalmodel', 'endofoutput', 'endofthenotesfromtheapp', 'replytoyourmessage', 'noreplytoyourmessage', 'noreplyyettoyourmessage', 'beforeithadeveryanswer', 'thenitsfinalreply', 'fromgithub', 'endofgithub'];

// Cyrillic and Greek letters that look like the Latin ones in the markers, and brackets that look like square ones.
const ALIKE = new Map<string, string>();
for (const [from, to] of [
  ['\u0430\u0410\u0441\u0421\u0501\u0435\u0415\u04bb\u041d\u0456\u0406\u043a\u041a\u04cf\u04c0\u043c\u041c\u043f\u043e\u041e\u0440\u0420\u0433\u0455\u0405\u0442\u0422\u051d\u051c\u0443\u0423', 'aaccdeehhiikkllmmnoopprssttwwyy'],
  ['\u03b1\u0391\u03b5\u0395\u0397\u03b9\u0399\u03ba\u039a\u039c\u03b7\u039d\u03bf\u039f\u03c1\u03a1\u03c4\u03a4\u03c5\u03a5', 'aaeehiikkmnnooppttuy'],
  ['\u3010\u3014\u3016\u3018\u301a\u27e6\u2045\u2772', '[[[[[[[['],
  ['\u3011\u3015\u3017\u3019\u301b\u27e7\u2046\u2773', ']]]]]]]]'],
] as const) [...from].forEach((c, i) => ALIKE.set(c, to[i]!));
const BRACKET = /[[\uff3b\ufe47\ufe5d\u2045\u2772\u27e6\u3010\u3014\u3016\u3018\u301a]/g;
const isBreak = (code: number): boolean => (code >= 10 && code <= 13) || code === 0x85 || code === 0x2028 || code === 0x2029;

// What a character is to a marker, as a chat reads over odd forms and characters that do not show: a small letter, "?" for a
// letter that no marker has, "0" for a number, a bracket, a quote or comma, "*" for what only styles text, else a space.
const kinds = new Map<number, string>();
function kindOf(code: number): string {
  let kind = kinds.get(code);
  if (kind === undefined) {
    kind = '';
    for (const c of String.fromCodePoint(code).normalize('NFKD').replace(HIDDEN, '')) {
      const l = (ALIKE.get(c) ?? c).toLowerCase();
      kind += /^[a-z[\]"',]$/.test(l) ? l : /\p{L}/u.test(l) ? '?' : /\p{N}/u.test(l) ? '0' : /[*_~`\\]/.test(l) ? '*' : ' ';
    }
    if (kinds.size < 10_000) kinds.set(code, kind);
  }
  return kind;
}

// A reply, behind what the same chat replied before it had every answer.
export const inOrder = (said: ReadonlySet<string>, reply: string): string =>
  said.size ? `[Before it had every answer it waited for]\n${[...said].join('\n\n')}\n\n[Then, its final reply]\n${reply}` : reply;

// Where the marker ends that the line at `start` opens like: its words first in a square bracket, with no word before it. It can
// be broken over lines. Else -1, known at the first letter that no marker goes on with: a long text costs one look at each line.
function markerEnd(text: string, start: number): number {
  let open = false;
  let broken = false; // over a line break
  let words = '';
  let whole = false;
  let blank = true; // nothing but spaces so far
  for (let at = start; at < text.length; at++) {
    const code = text.codePointAt(at)!;
    if (isBreak(code)) {
      if (whole) return at;
      if (!open) return -1;
      broken = true;
      continue;
    }
    if (blank && code === 62) return -1; // ">": one already quoted is left alone
    if (blank && code !== 32) blank = !String.fromCodePoint(code).trim();
    const kind = kindOf(code);
    for (let i = 0; i < kind.length; i++) {
      const k = kind[i]!;
      if ((k >= 'a' && k <= 'z') || k === '?' || k === '0') {
        if (whole) return -1; // "from the apps"
        if (!words && k === '0') continue; // "1. ["
        if (!open) return -1;
        words += k;
        if (!MARKERS.some((m) => m.startsWith(words))) return -1;
        whole = MARKERS.includes(words);
      } else if (whole) {
        if (k !== '*') return at;
      } else if (words) {
        if (k === '"' || k === "'" || (k === ',' && words !== 'yourask' && words !== 'then')) return -1;
      } else if (k === '[' || k === ']') {
        if (broken) return -1; // the later line is looked at by itself
        open = k === '[';
      }
    }
    if (code > 0xffff) at++;
  }
  return whole ? text.length : -1;
}

// A chat's own text as another chat gets it: a line that opens like a marker becomes a quote, with the lines that the marker
// goes on over. The rest stays as it is.
export function quoteMarkers(text: string): string {
  const nextBreak = (from: number): number => {
    let at = from;
    while (at < text.length && !isBreak(text.charCodeAt(at))) at++;
    return at;
  };
  let out = '';
  let done = 0; // up to here it is in `out`
  let line = 0; // the start of a line; all before it is looked at
  for (;;) {
    BRACKET.lastIndex = line;
    const bracket = BRACKET.exec(text);
    if (!bracket) return out + text.slice(done);
    for (let at = nextBreak(line); at < bracket.index; at = nextBreak(line)) line = at + 1;
    const end = markerEnd(text, line);
    const stop = nextBreak(Math.max(end, bracket.index));
    if (end >= 0) {
      out += text.slice(done, line) + text.slice(line, stop).replace(/[^\n\r\v\f\x85\u2028\u2029]+/g, '> $&');
      done = stop;
    }
    line = stop;
  }
}
