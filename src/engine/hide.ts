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

// While secretsIn reads: gets each value that is found by its name.
let caught: ((value: string, quoted: boolean, behind?: string) => void) | null = null;

// Goes over the text once. find: where a value may begin; what: the value behind it, or null: none is there.
function replaced(text: string, find: RegExp, sign: string, what: (m: RegExpExecArray, last: number) => Span | number | null): string {
  let out = '';
  let last = 0;
  find.lastIndex = 0;
  for (let m = find.exec(text); m; m = find.exec(text)) {
    const v = what(m, last);
    if (typeof v === 'number') find.lastIndex = Math.max(v, m.index + 1); // nothing here: go on from there
    else if (v && v.to > v.from && v.from >= last) {
      caught?.(text.slice(v.from, v.to), /["'`]/.test(text[v.from - 1] ?? ''), text.slice(Math.max(0, m.index - 12), m.index + m[0].length));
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
const TAG = /(?:\s[^<>\n]{0,200})?>/y; // <password>…</password>
const NEXT = /["'`*]{0,3}[ \t]{1,4}/y;

const at = (re: RegExp, text: string, i: number): RegExpExecArray | null => {
  re.lastIndex = i;
  return re.exec(text);
};
// password, passwords, DB_PASS and passwordHash name a secret; compass and tokenizer do not.
const isTerm = (term: string, rest: string): boolean => !rest || /[sş]ifre|parola/iu.test(term) || /^(?:s(?![\p{Ll}])|[-_\d\p{Lu}])/u.test(rest);
const isNamed = (name: string): boolean =>
  /(?<![A-Za-z])[A-Z][A-Z0-9]*_[A-Z0-9_]+/.test(name) || [...name.matchAll(TERM)].some((m) => isTerm(m[0], at(AFTER, name, m.index + m[0].length)![0]));
// The quote that a name stands behind, as in "x-api-key: …"; and whether the name is a flag, as in --db-password.
function before(text: string, i: number): { quote: string; flag: boolean; tag: boolean } {
  let b = i;
  while (b > 0 && i - b < 60 && /[\w-]/.test(text[b - 1]!)) b--;
  return { quote: /["'`]/.test(text[b - 1] ?? '') ? text[b - 1]! : '', flag: text[b] === '-', tag: text[b - 1] === '<' };
}

// Names of branches that git knows, as map-pins and sort-key: what follows on `map-pins:` is an order. Only where the name has `pin` or `key` in
// it beside another word, and no word such as password or token: behind those a secret can be made of plain words. And only a sentence shows: a
// word in it that could be a PIN or a key is hidden before (`sentences`). All else is hidden as behind any other name.
const isWork = (name: string): boolean => {
  const terms = [...name.matchAll(TERM)].map((m) => m[0].toLowerCase());
  return terms.length > 0 && terms.every((t) => t === 'pin' || t === 'key') && !/(?:^|\/)(?:pin|key)s?[-_\d]*$|(?:api|secret|private|access|master|crypt\w*|sign\w*)[-_ ]?key/i.test(name);
};
// Where the one ends that stands around this place, as a word of its own. -1: none does.
function branchEnd(text: string, i: number, branches: readonly string[]): number {
  for (const b of branches) {
    const from = Math.max(0, i - b.length);
    const n = text.slice(from, i + b.length).lastIndexOf(b);
    const end = from + n + b.length;
    if (n >= 0 && end > i && !/[\w./-]/.test(text[from + n - 1] ?? '') && !/^(?:[\w-]|[./]\w)/.test(text.slice(end, end + 2))) return end;
  }
  return -1;
}
const isPlain = (word: string): boolean => {
  if (word.length > 60) return false;
  if (/^[^\p{L}\d]{1,3}$/u.test(word) || /^\W{0,3}\[(?:secret|value)\]\W{0,3}$/.test(word)) return true;
  const bare = word.replace(/^["'“‘`*_([{<-]+|["'”’`*_)\]}>.,;:!?…/-]+$/g, '');
  return /^(?:\p{L}+(?:['’./_,-]+\p{L}+)*|\d{1,2})$/u.test(bare) && !/\p{Ll}\p{Lu}|\p{Lu}{8}/u.test(bare);
};
const FEW = 200; // letters in which the three words of a sentence must stand
const isSentence = (text: string, from: number, to: number): boolean =>
  text.slice(from, Math.min(to, from + FEW)).split(/\s+/).filter((w) => /\p{L}/u.test(w) && !/\[(?:secret|value)\]/.test(w) && isPlain(w)).length > 2;
const FOLLOWS = /[`*]{0,3}(?::[ \t]{0,40}(?=[^\s"'`]|\n)|[ \t]{1,4}(is|was|are)[ \t]{1,4}(?=\p{L}))/uy;
// shown: where such a sentence begins, and its end.
function sentences(text: string, branches: readonly string[]): { text: string; shown: Map<number, number> } {
  const shown = new Map<number, number>();
  let out = '';
  let last = 0;
  for (const m of branches.length ? text.matchAll(TERM) : []) {
    const end = m.index < last ? -1 : branchEnd(text, m.index, branches);
    const f = end < 0 ? null : at(FOLLOWS, text, end);
    if (!f || f[1]) continue;
    const { from, to } = valueAt(text, end + f[0].length, true);
    if (!isSentence(text, from, to)) continue;
    out += text.slice(last, from);
    const start = out.length;
    out += text.slice(from, to).replace(/\S+/g, (w) => (isPlain(w) ? w : SECRET));
    shown.set(start, out.length);
    last = to;
  }
  return { text: out + text.slice(last), shown };
}

const named = ({ text, shown }: { text: string; shown?: ReadonlyMap<number, number> }, branches: readonly string[] = []): string => {
  let safe = 0; // so far the words of a sentence go that is shown
  return replaced(text, TERM, SECRET, (m) => {
    const behind = m.index + m[0].length;
    const rest = at(AFTER, text, behind)![0];
    if (!isTerm(m[0], rest)) return behind;
    const end = behind + rest.length;
    const name = branches.length ? branchEnd(text, m.index, branches) : -1;
    const follows = name < 0 ? null : at(FOLLOWS, text, name);
    if (follows) {
      const from = name + follows[0].length;
      safe = Math.max(safe, shown?.get(from) ?? 0);
      const word = text.slice(from, wordEnd(text, from));
      if (follows[1] ? isPlain(word) && word.search(TERM) < 0 && isSentence(text, from, lineEnd(text, from)) : from < safe) return from;
    }
    const { quote, flag, tag } = before(text, m.index);
    const inTag = tag ? at(TAG, text, end) : null;
    if (inTag) {
      const from = end + inTag[0].length;
      const to = text.slice(from, from + 1_000).indexOf('</');
      return to < 0 ? from : { from, to: from + to };
    }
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
};

// { "name": "password", "value": "…" } in either order, also in YAML and as attributes.
const QUOTE = String.raw`\\{0,8}["'\x60]?`;
const IS_SET = String.raw`${QUOTE}[ \t]{0,10}[:=][ \t]{0,10}`;
const NAME = String.raw`(?<!\w)(?:name|key|field|header|title|label)${IS_SET}${QUOTE}([\p{L}\p{N}_ .-]{1,80})${QUOTE}`;
const NAME_VALUE = new RegExp(String.raw`${NAME}[,\s]{1,40}${QUOTE}(?:value|val|default)${IS_SET}`, 'giu');
const VALUE_OF = new RegExp(String.raw`(?<!\w)(?:value|val)${IS_SET}`, 'gi');
const NAME_BEHIND = new RegExp(String.raw`${QUOTE}[,\s]{1,40}${QUOTE}${NAME}`, 'iuy');
const pairs = (text: string): string => {
  const out = replaced(text, NAME_VALUE, SECRET, (m) => (isNamed(m[1]!) ? valueAt(text, m.index + m[0].length, true) : m.index + 1));
  return replaced(out, VALUE_OF, SECRET, (m) => {
    const v = valueAt(out, m.index + m[0].length, true);
    const name = at(NAME_BEHIND, out, v.to)?.[1];
    return name && isNamed(name) ? v : null;
  });
};

// A table: what stands behind a password in its row, and what stands below one in its column.
const RULE = /^[\s|│:+-]{3,}$/;
function tables(text: string): string {
  if (!/[|│]/.test(text)) return text;
  const rows = text.split('\n');
  const isRule = (row: string | undefined): boolean => !!row && row.length < LOOK && row.includes('--') && RULE.test(row);
  let secret: boolean[] = [];
  return rows
    .map((row, n) => {
      if (isRule(row)) return row;
      if (row.length > LOOK || !/[|│]/.test(row)) {
        secret = [];
        return row;
      }
      const parts = row.split(/([|│])/); // every other one is the line between two cells
      const says = parts.map((p, i) => (i % 2 ? '' : p.replace(/[*`"']/g, '').trim()));
      const names = says.map((p) => !!p && p.length <= 80 && isNamed(p));
      const isHead = isRule(rows[n + 1]);
      // A line of a shell has these signs too: there a name is one word at most.
      const from = says[0] ? (names[0] && !/\s/.test(says[0]) ? 0 : -1) : names.indexOf(true);
      const out = parts.map((p, i) => {
        if (!says[i] || !(secret[i] || (from >= 0 && i > from && (!isHead || /[\d!@#$%^&*+=]/.test(says[i]!))))) return p;
        caught?.(says[i]!, false);
        return ` ${SECRET} `;
      });
      if (isHead) secret = names;
      return out.join('');
    })
    .join('\n');
}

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
const commands = (text: string): string => COMMANDS.reduce((t, [where, what]) => t.replace(where, (part) => part.replace(what, (all: string, name: string) => {
  for (const word of all.slice(name.length).split(/\s+/)) caught?.(word, false);
  return name + SECRET;
})), text);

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

/* ---------- the same value in other places ---------- */

const PIECE = { most: 32_000, over: 500 }; // letters read at once, and how many of these once more when a line had to be cut

// Is it a secret and not a word, or a name of code? `token: string` and `password: userPassword` would else blot out half a change.
function isValue(v: string, quoted: boolean): boolean {
  if (v.length < 8 || v.length > 500 || v.includes('\n') || !/\p{L}/u.test(v)) return false;
  if (/\$\{|^\$|^<|^\[(?:secret|value)\]|^[/~.]|^[a-z][\w+.-]*:\/\/|^[\w@./-]+\.[a-z]{2,5}$/i.test(v)) return false; // a variable, a path, an address, a file
  if (!quoted && (/[(){}[\]<>;,|`"'\\]/.test(v) || /^[\w$]+(?:\??\.[\w$]+)+$/.test(v) || (/^[\p{L}_$][\p{L}\d_$]*$/u.test(v) && v.search(TERM) >= 0))) return false; // code
  const digits = v.replace(/\D/g, '').length;
  if (/[^\p{L}\d\s_./:$,'-]/u.test(v)) return true;
  // row-item-12
  return digits > 2 || (digits > 0 && !/^(?:[a-z]+\d*|[A-Z]+\d*|\d+)(?:[-_./:](?:[a-z]+\d*|[A-Z]+\d*|\d+))+$/.test(v));
}

// Adds to `known` the values in this text that `hide` knows by the name in front of them, so that it hides them also where nothing announces
// them. A long text is read in pieces: `pause` lets others work in between.
export async function secretsIn(text: string, known: Set<string>, pause: () => Promise<void> | void): Promise<void> {
  const add = (value: string, quoted: boolean) => {
    if (!isValue(value, quoted)) return;
    known.add(value);
    // The sign at its end may be that of the sentence.
    const bare = value.replace(/[!?]$/, '');
    if (!quoted && isValue(bare, false)) known.add(bare);
  };
  const words = (value: string) => {
    for (const w of value.split(/[\s;,]+/)) add(w.replace(/^[^=\s"']{1,80}=(?=.)/, '').replace(/^["']+|["'.]+$/g, ''), false);
  };
  for (let from = 0; from < text.length; await pause()) {
    let to = Math.min(text.length, from + PIECE.most);
    const line = to < text.length ? text.lastIndexOf('\n', to) : to;
    const whole = line > from;
    if (whole) to = line + (to < text.length ? 1 : 0);
    const piece = text.slice(from, to);
    from = whole || to === text.length ? to : to - PIECE.over;
    // Each by itself on the text as it stands: what one hides, the next would not see.
    try {
      caught = (value, quoted, behind = '') => {
        // `key` alone names all kinds of things.
        if (/(?:^|[^\p{L}])keys?$/iu.test(behind) && !/(?:api|secret|private|access|master|crypt\w*|sign\w*)[-_ ]?keys?$/i.test(behind) && !/[!@#%^&*+=~]/.test(value)) return;
        add(quoted ? value : value.trim().split(/\s+/)[0]!.replace(/^["'`]+|["'`,;:.)]+$/g, ''), quoted);
      };
      named({ text: piece });
      pairs(piece);
      caught = (value, quoted) => add(value.trim(), quoted);
      tables(piece);
      caught = words;
      headers(piece);
      commands(piece);
      caught = (value) => add(value.slice(value.indexOf(':') + 1), true); // user:password
      addresses(piece);
    } finally {
      caught = null;
    }
  }
}
// The longest first: one can stand in another.
export const listed = (known: ReadonlySet<string>): string[] => [...known].sort((a, b) => b.length - a.length);

// branches: the names of those that git knows in this project, and their folders, where the text is about work on them.
export function hide(text: string, known: readonly string[] = [], branches: readonly string[] = []): string {
  const works = branches.filter(isWork);
  let out = text;
  for (const v of known) out = out.replaceAll(v, SECRET);
  out = out.replace(/-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----|$)/g, SECRET);
  // By name first: the name of a value can begin like a key, as secret_access_key and npm_config_password do.
  out = addresses(commands(headers(blocks(out.replace(HOOKS, SECRET)))));
  out = named(sentences(tables(pairs(printed(otherShells(assignments(out))))), works), works);
  out = out.replace(FORMS, (s) => (/^(?:secret|npm|hf|gsk|lin_api)_[a-z_]+=?$/.test(s) ? s : SECRET));
  out = out
    .replace(/(?<!\w)(bearer|basic)[ \t]{1,4}[\w.~+/=-]{6,}/gi, `$1 ${SECRET}`)
    .replace(/(?<![\w/+.-])[A-Za-z0-9/+]{40}(?![\w/+.-])/g, (s) => (random(s, 0.37) ? SECRET : s)) // AWS
    .replace(/[A-Za-z0-9_+-]{24,}/g, (s) => (random(s) ? SECRET : s))
    .replace(/(?<!\w)[0-9a-f]{32,39}(?!\w)/gi, SECRET);
  if (!works.length) return withoutSecrets(out);
  // That one hides a word behind each `key:` once more, also the first one of a sentence that shows.
  for (const b of works) {
    out = out.replaceAll(`${b}:`, (all, i: number) => {
      const f = at(FOLLOWS, out, i + b.length);
      const from = i + b.length + (f?.[0].length ?? 0);
      return f && isPlain(out.slice(from, wordEnd(out, from))) && isSentence(out, from, lineEnd(out, from)) ? `${b}\u0001:` : all;
    });
  }
  return withoutSecrets(out).replaceAll('\u0001:', ':');
}

// Takes these names out of a text, where they stand as whole words. It looks each word up, so thousands of names cost no
// more than one.
export function leaveOut(names: readonly string[]): (text: string) => string {
  const WORD = /[\p{L}\p{N}]+/gu;
  const by = new Map<string, Map<number, Set<string>>>(); // by the first word, then by length
  for (const n of new Set(names)) {
    const name = n.slice(Math.max(0, n.search(/[\p{L}\p{N}]/u)));
    const first = name.match(WORD)?.[0].toLowerCase();
    if (!first) continue;
    const lengths = by.get(first) ?? new Map<number, Set<string>>();
    by.set(first, lengths.set(name.length, (lengths.get(name.length) ?? new Set()).add(name.toLowerCase())));
  }
  const sizes = new Map([...by].map(([first, l]) => [first, [...l.keys()].sort((a, b) => b - a)]));
  if (!by.size) return (text) => text;
  return (text) =>
    replaced(text, WORD, '[left out]', (m) => {
      const first = m[0].toLowerCase();
      for (const size of sizes.get(first) ?? []) {
        const to = m.index + size;
        if (to <= text.length && by.get(first)!.get(size)!.has(text.slice(m.index, to).toLowerCase()) && !/^[\p{L}\p{N}]/u.test(text.slice(to, to + 2))) return { from: m.index, to };
      }
      return null;
    });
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
