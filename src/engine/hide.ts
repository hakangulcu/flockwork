// A text of a chat without its passwords, keys and environment values, for a file that the user may give to somebody
// (record.ts). It goes by the form of a secret and by what stands in front of it, and when it is not sure it hides: rather a
// lost word than a key that goes out. A secret in the middle of a sentence that nothing announces is not known as one.
// Texts can be long, without a space, and in any script. So nothing here looks back or ahead without a limit: each pass goes
// over a text once.
import { withoutSecrets } from '../shared/clean.js';

const SECRET = '[secret]';
const VALUE = '[value]';
const LOOK = 20_000; // characters in which the end of a quoted value must stand

/* ---------- the value that begins at a place ---------- */

interface Span {
  from: number;
  to: number;
}

const lineEnd = (text: string, at: number): number => {
  const n = text.indexOf('\n', at);
  return n < 0 ? text.length : n;
};
const wordEnd = (text: string, at: number): number => {
  let i = at;
  while (i < text.length && (!/\s/.test(text[i]!) || (text[i - 1] === '\\' && i > at && text[i] === ' '))) i++;
  return i;
};
// line: without quotes it goes to the end of the line, or, when nothing stands there, over the lines that follow and belong
// to it. Else to the next space. quote: the whole of name and value stands in these quotes, so it ends there.
function valueAt(text: string, at: number, line: boolean, quote = ''): Span {
  const open = /(\\{0,8})("""|'''|["'`])/y;
  open.lastIndex = at;
  const q = open.exec(text);
  if (q && q[0] !== quote) {
    const from = at + q[0].length;
    const part = text.slice(from, from + LOOK);
    for (let i = part.indexOf(q[0]); i >= 0; i = part.indexOf(q[0], i + 1)) {
      if (part[i - 1] === '\\') continue;
      const end = from + i + q[0].length;
      // In a shell a value goes on behind its quote: 'a'"b".
      return line || end >= text.length || /[\s,;:)}\]>&|\\]/.test(text[end]!) ? { from, to: from + i } : { from, to: wordEnd(text, end) };
    }
    return { from, to: lineEnd(text, at) };
  }
  if (!line) return { from: at, to: wordEnd(text, at) };
  let to = lineEnd(text, at);
  const own = quote ? text.slice(at, to).indexOf(quote) : -1;
  if (own >= 0) return { from: at, to: at + own };
  if (/^[|>*]{0,3}[+-]?\s*$/.test(text.slice(at, Math.min(to, at + 80))) && to - at < 80) {
    // Below it: one line, or a block that is set in.
    let next = to + 1;
    while (next < text.length && text[next] === '\n') next++;
    const block = /[ \t]/.test(text[next] ?? '');
    to = lineEnd(text, next);
    while (block && /[ \t]/.test(text[to + 1] ?? '')) to = lineEnd(text, to + 1);
  }
  return { from: at, to: Math.min(to, text.length) };
}

// Goes over the text once. find: where a value may begin; what: the value behind it, or null: none is there.
function replaced(text: string, find: RegExp, sign: string, what: (m: RegExpExecArray, last: number) => Span | number | null): string {
  let out = '';
  let last = 0;
  find.lastIndex = 0;
  for (let m = find.exec(text); m; m = find.exec(text)) {
    const v = what(m, last);
    if (typeof v === 'number') find.lastIndex = Math.max(v, m.index + 1); // nothing here: go on from there
    else if (v && v.to > v.from && v.from >= last) {
      out += text.slice(last, v.from) + sign;
      last = v.to;
      find.lastIndex = Math.max(v.to, m.index + 1);
    } else if (find.lastIndex <= m.index) find.lastIndex = m.index + 1;
  }
  return last ? out + text.slice(last) : text;
}

/* ---------- what is named as a secret ---------- */

const TERM = /(?:pass(?:word|wort|phrase|code|wd)?|pwd|secret|token|api[-_ ]?key|credential|signature|auth(?:orization)?|session[-_]?id|jwt|csrf|kennwort|wachtwoord|contrase[nñ]a|senha|mot de passe|[sş]ifre|parola|key|(?<![\p{L}\p{N}])(?:pin|otp|cvv))/giu;
const AFTER = /[\p{L}\p{N}_-]{0,40}/uy; // the rest of the name: passwordHash, token_2, şifresi
const SEPARATOR = /\\{0,8}["'`*\]]{0,3}[ \t]{0,40}(=>|:=|={1,3}|:)([ \t]{0,40})/y;
const IS = /["'`*]{0,3}[ \t]{1,4}(?:is|was|are|ist|est|es|olarak)[ \t:]{1,4}/iy;
const NEXT = /["'`*]{0,3}[ \t]{1,4}/y;

const at = (re: RegExp, text: string, i: number): RegExpExecArray | null => {
  re.lastIndex = i;
  return re.exec(text);
};
// The quote that a name stands behind, as in "x-api-key: …"; and whether the name is a flag, as in --db-password.
function before(text: string, i: number): { quote: string; flag: boolean } {
  let b = i;
  while (b > 0 && i - b < 60 && /[\w-]/.test(text[b - 1]!)) b--;
  return { quote: /["'`]/.test(text[b - 1] ?? '') ? text[b - 1]! : '', flag: text[b] === '-' };
}

const named = (text: string): string =>
  replaced(text, TERM, SECRET, (m) => {
    const behind = m.index + m[0].length;
    const rest = at(AFTER, text, behind)![0];
    const turkish = /[sş]ifre|parola/iu.test(m[0]);
    if (rest && !turkish && !/^(?:s(?![\p{Ll}])|[-_\d\p{Lu}])/u.test(rest)) return behind;
    const end = behind + rest.length;
    const { quote, flag } = before(text, m.index);
    const sep = at(SEPARATOR, text, end);
    if (sep) {
      const from = end + sep[0].length;
      const tight = sep[1] === '=' && !sep[2] && !/[ \t]$/.test(text.slice(end, from - 1));
      return valueAt(text, from, !tight, quote && text[end] !== quote ? quote : '');
    }
    const is = at(IS, text, end) ?? (flag ? at(NEXT, text, end) : null);
    if (is) return valueAt(text, end + is[0].length, false);
    const next = at(NEXT, text, end);
    if (!next) return end;
    const word = valueAt(text, end + next[0].length, false);
    const says = text.slice(word.from, Math.min(word.to, word.from + 200)).replace(/[.,;:!?)]+$/, '');
    return /\p{L}/u.test(says) && /[\d!@#$%^&*+=]/.test(says) ? word : end;
  });

// Headers whose whole line counts.
const headers = (text: string): string =>
  replaced(text, /(?<![\w-])(?:(?:set-)?cookies?2?|(?:proxy-)?authorization)\\{0,8}["']?[ \t]{0,20}[:=][ \t]{0,20}/gi, SECRET, (m) => {
    const { quote } = before(text, m.index);
    return valueAt(text, m.index + m[0].length, true, quote && !m[0].includes(quote) ? quote : '');
  });

/* ---------- environment ---------- */

const SETS = /(?:^|\s)(?:export|env|set|setenv|declare|typeset|local|readonly|sudo|cross-env|then|do|-e|--env|--build-arg|--set|-[a-z]*x|[$%#>])$/;

const assignments = (text: string): string =>
  replaced(text, /(?<![\w$.-])([A-Za-z_]\w{0,80})=(?![=>\s]|$)/g, VALUE, (m, last) => {
    let b = m.index;
    while (b > 0 && m.index - b < 200 && /[ \t]/.test(text[b - 1]!)) b--;
    const first = b === 0 || /[\n;|(`"'{]/.test(text[b - 1]!) || (text[b - 1] === '&' && b < m.index) || text.slice(Math.max(0, b - 2), b) === '&&';
    if (/^[A-Z][A-Z0-9_]*$/.test(m[1]!) || first || (last > 0 && b <= last) || SETS.test(text.slice(Math.max(0, b - 16), b))) return valueAt(text, m.index + m[0].length, false);
    return null;
  });

// fish, csh and PowerShell.
const otherShells = (text: string): string =>
  replaced(text, /(?<![\w-])(?:set(?:env|[ \t]{1,4}-[a-zA-Z-]{1,12})[ \t]{1,4}\w{1,80}[ \t]{1,4}|\$env:\w{1,80}[ \t]{0,20}=[ \t]{0,20})/gi, VALUE, (m) => valueAt(text, m.index + m[0].length, true));

// UPPER_CASE: value, as Node prints an environment.
const printed = (text: string): string =>
  replaced(text, /(?<!\w)[A-Z][A-Z0-9]{0,40}_[A-Z0-9_]{0,60}\\{0,8}["']?[ \t]{0,10}:[ \t]{0,10}/g, VALUE, (m) => valueAt(text, m.index + m[0].length, true));

// "env": { … }, and what is set in below env: in YAML.
const blocks = (text: string): string =>
  replaced(text, /(?<!\w)env(?:ironment)?(?:[-_ ]?var(?:iable)?s)?\\{0,8}["']?[ \t]{0,20}[:=][ \t]{0,20}/gi, VALUE, (m) => {
    const from = m.index + m[0].length;
    if (text[from] !== '{' && text[from] !== '[') {
      const v = valueAt(text, from, true);
      if (text[from] !== '\n') return v;
      // A list may stand as far left as its name.
      let to = v.to;
      while (/[ \t-]/.test(text[to + 1] ?? '')) to = lineEnd(text, to + 1);
      return { from, to };
    }
    let depth = 0;
    let quote = '';
    for (let i = from; i < text.length; i++) {
      const c = text[i]!;
      if (c === '\\') i += text[i + 1] === '"' || text[i + 1] === '\\' ? 1 : 0;
      else if (quote) quote = c === quote ? '' : quote;
      else if (c === '"' || c === "'") quote = c;
      else if (c === '{' || c === '[') depth++;
      else if ((c === '}' || c === ']') && --depth === 0) return { from: from + 1, to: i };
    }
    return { from: from + 1, to: text.length };
  });

/* ---------- commands that take a secret ---------- */

const ARG = `(?:"[^"\\n]{0,300}"|'[^'\\n]{0,300}'|\\S{1,2000})`;
const COMMANDS: [RegExp, RegExp][] = [
  [/(?<![\w-])(?:curl|wget|https?|xh)(?!\w)[^\n]{0,4000}/g, new RegExp(`(\\s(?:-[a-zA-Z]{0,8}[uUab]|--(?:proxy-)?user|--cookie|--auth)[ =]{0,3})${ARG}`, 'g')],
  [/(?<![\w-])(?:mysql|mariadb|mycli|xtrabackup)[\w-]{0,14}[^\n]{0,4000}/g, new RegExp(`(\\s-p)${ARG}`, 'g')],
  [/(?<![\w-])(?:sshpass|login|mongo\w{0,8}|ldap\w{0,10}|7za?|zip|unzip|rar|unrar|redis-cli|sqlcmd|smbclient|lftp|psql|gpg|openssl)(?!\w)[^\n]{0,4000}/g, new RegExp(`(\\s-(?:p|P|w|a|k|K|U)\\s{0,3})${ARG}`, 'g')],
  [/(?<![\w-])ssh-keygen(?!\w)[^\n]{0,4000}/g, new RegExp(`(\\s-[NP]\\s{0,3})${ARG}`, 'g')],
  [/(?<![\w-])htpasswd(?!\w)[^\n]{0,4000}/g, /(htpasswd\s)[^\n]{1,4000}/g],
  // What is piped into a login.
  [/(?<![\w-])(?:echo|printf)\s[^\n|]{1,500}\|[^\n]{0,300}(?:-stdin|--with-token|sudo\s+-S|passwd)/g, /^((?:echo|printf)\s)[^|]{1,500}/g],
  // .netrc
  [/(?<![\w-])(?:machine|login)\s{1,20}\S{1,200}\s[^\n]{0,2000}/g, new RegExp(`(\\s(?:password|account)\\s{1,20})${ARG}`, 'g')],
  [/^[ \t]{0,20}(?:password|account)[ \t]{1,20}\S[^\n]{0,2000}/gm, /((?:password|account)[ \t]{1,20})[^\n]{1,2000}/g],
];
const commands = (text: string): string => COMMANDS.reduce((t, [where, what]) => t.replace(where, (part) => part.replace(what, `$1${SECRET}`)), text);

/* ---------- by their own form ---------- */

const FORMS =
  /(?<![A-Za-z0-9])(?:sk-|pk-|[srp]k_(?:live|test)_|whsec_|AIza|ya29\.|1\/\/0|gh[a-z]_|github_pat_|gl[a-z]{2,8}-|xox[a-z]-|xapp-|eyJ|npm_|pypi-|hf_|gsk_|r8_|SG\.|shp[a-z]{2}_|dop_v1_|lin_api_|fig[a-z]_|ATATT|ntn_|secret_|AGE-SECRET-KEY-|hvs\.|dckr_pat_|(?:AKIA|ASIA|AROA|AIDA)(?=[A-Z0-9]{12}))[\w.~+/=-]{6,}/g;
const HOOKS = /(?:hooks\.slack\.com|webhook\.office\.com|discord(?:app)?\.com\/api\/webhooks|api\.telegram\.org\/bot|hooks\.zapier\.com|chat\.googleapis\.com)[^\s"'<>)]{1,2000}/g;

// Random letters and digits change their kind all the time; the words of a long name do not.
function random(s: string, least = 0.42): boolean {
  const kinds = [/[a-z]/, /[A-Z]/, /\d/].filter((k) => k.test(s)).length;
  if (kinds < 2 || !/\d/.test(s) || /^(?:[0-9a-f]{40}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(s)) return false; // a commit or an id
  const kind = (c: string) => (c >= '0' && c <= '9' ? 0 : c >= 'a' && c <= 'z' ? 1 : c >= 'A' && c <= 'Z' ? 2 : 3);
  let turns = 0;
  for (let i = 1; i < s.length; i++) if (kind(s[i]!) !== kind(s[i - 1]!)) turns++;
  return turns / s.length > (kinds === 3 ? least : /[-_+]/.test(s) ? 0.42 : 0.25);
}

// user:password@ in an address, also when the password holds a slash or an @.
const addresses = (text: string): string =>
  replaced(text, /:\/\//g, SECRET, (m) => {
    const from = m.index + 3;
    let end = from;
    while (end < text.length && !/[\s"'`<>]/.test(text[end]!)) end++;
    const word = text.slice(from, end);
    const slash = word.search(/[/?#]/);
    const host = slash < 0 ? word : word.slice(0, slash);
    const last = word.lastIndexOf('@');
    if (last < 0 || !(host.includes('@') || /:(?!\d{1,5}$)/.test(host))) return end;
    return { from, to: from + last };
  });

// The values of this process's own environment that are named like a secret: a chat may have printed one.
export const ownSecrets = (): string[] =>
  Object.entries(process.env).flatMap(([k, v]) => (v && v.length >= 8 && /key|token|secret|pass|pwd|credential|auth/i.test(k) && !/^[/~]/.test(v) ? [v] : []));

export function hide(text: string, known: readonly string[] = []): string {
  let out = text;
  for (const v of known) out = out.replaceAll(v, SECRET);
  out = out.replace(/-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----|$)/g, SECRET);
  out = out.replace(HOOKS, SECRET).replace(FORMS, SECRET);
  out = addresses(commands(headers(blocks(out))));
  out = named(printed(otherShells(assignments(out))));
  out = out
    .replace(/(?<!\w)(bearer|basic)[ \t]{1,4}[\w.~+/=-]{6,}/gi, `$1 ${SECRET}`)
    .replace(/(?<![\w/+.-])[A-Za-z0-9/+]{40}(?![\w/+.-])/g, (s) => (random(s, 0.37) ? SECRET : s)) // AWS
    .replace(/[A-Za-z0-9_+-]{24,}/g, (s) => (random(s) ? SECRET : s))
    .replace(/(?<!\w)[0-9a-f]{32,39}(?!\w)/gi, SECRET);
  return withoutSecrets(out);
}

// Of a text that was cut, the last word can be the beginning of a key, which nobody would know as one: it goes.
export function uncut(text: string): string {
  let out = '';
  let last = 0;
  for (let i = text.indexOf('…'); i >= 0; i = text.indexOf('…', i + 1)) {
    const cutHere = text[i - 1] === '\n' && text.startsWith('… cut here', i);
    if (!cutHere && i + 1 < text.length && !/\s/.test(text[i + 1]!)) continue;
    let from = cutHere ? i - 1 : i;
    while (from > last && !/\s/.test(text[from - 1]!)) from--;
    out += text.slice(last, from) + (cutHere ? '\n' : '');
    last = i;
  }
  return last ? out + text.slice(last) : text;
}
