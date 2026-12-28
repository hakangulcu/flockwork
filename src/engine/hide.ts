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

const named = (text: string): string =>
  replaced(text, TERM, SECRET, (m) => {
    const behind = m.index + m[0].length;
    const rest = at(AFTER, text, behind)![0];
    if (!isTerm(m[0], rest)) return behind;
    const end = behind + rest.length;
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

// A script gives values to its own names in the same form: `s=open(p).read()`. That is no setting, and without it nobody can read what the
// script did. But a line of a shell looks the same, and what goes out once cannot be taken back. So only the body of a script counts: what a
// heredoc gives to its interpreter or writes to its file, or the argument of `python -c` and the like, and only as far as its quotes are clear.
interface Quote extends Span {
  sign: number; // letters of the quote on each side
}
interface Script extends Span {
  quotes: Quote[]; // its texts and comments
  ends: Map<number, number>; // of each bracket outside of them
}
const RUNS = String.raw`(?:python[\d.]{0,5}|node|deno|bun|tsx|ts-node|ruby)`;
const READS = new RegExp(String.raw`^\s*(?:\w{1,40}=\S{1,200}\s+|(?:env|time|npx|uv run)\s+)*(?:[\w./~-]*/)?${RUNS}(?:\s+run)?(?:\s+-\w+)*(?:\s+-(?:\s.*)?)?\s*$`);
const WRITES = /^\s*(?:cat|tee)\s(?:.*[\s>])?["']?[^\s"'>]+\.(?:py|rb|[cm]?[jt]sx?)["']?(?:\s|$)/;
const HERE = /<<-?[ \t]{0,4}(["']?)([A-Za-z_]\w{0,40})\1/g;
const GIVEN = new RegExp(String.raw`(?<![\w.-])${RUNS}(?:[ \t]+-[\w-]{1,30}){0,6}?[ \t]+(?:-[a-zA-Z]{0,4}[cep]|--eval|--print|eval)[ \t]+(["'])`, 'g');

function scriptsIn(text: string): Script[] {
  const found: Span[] = [];
  const open = new Set<string>(); // words that end nothing from here on
  for (const m of text.matchAll(HERE)) {
    if (m.index < (found.at(-1)?.to ?? 0) || open.has(m[2]!)) continue;
    const line = { from: text.lastIndexOf('\n', m.index) + 1, to: lineEnd(text, m.index) };
    if (line.to - line.from > 2_000 || text.slice(line.from, line.to).split('<<').length > 2) continue;
    const before = text.slice(line.from, m.index).split(/[;|&(]/).at(-1)!;
    const behind = text.slice(m.index + m[0].length, line.to).split(/[;|&)]/)[0]!;
    if (!READS.test(before) && !WRITES.test(`${before} ${behind}`)) continue;
    const end = new RegExp(`\\n\\t*${m[2]!}(?=\\n|$)`, 'g');
    end.lastIndex = line.to;
    const to = end.exec(text)?.index;
    if (to === undefined) open.add(m[2]!);
    else found.push({ from: line.to, to });
  }
  for (const m of text.matchAll(GIVEN)) {
    const from = m.index + m[0].length;
    const to = text.indexOf(m[1]!, from);
    // Where the quote goes on behind its end, or one of its own stands in it, nobody can tell.
    if (to > 0 && text[to - 1] !== '\\' && /[\s;|&)]|^$/.test(text[to + 1] ?? '')) found.push({ from, to });
  }
  found.sort((a, b) => a.from - b.from);
  return found.filter((s, i) => !found.slice(0, i).some((x) => x.to > s.from)).map((s) => quotesIn(text, s));
}

// What of it stands in quotes, or is a comment. It ends where that cannot be told, as at a quote that its line does not close.
function quotesIn(text: string, { from, to }: Span): Script {
  const quotes: Quote[] = [];
  const ends = new Map<number, number>();
  let open: number[] = [];
  const add = (at: number, end: number, sign: number) => (quotes.push({ from: at, to: end, sign }), end);
  for (let i = from; i < to; ) {
    const c = text[i]!;
    if (c === '#' || (c === '/' && text[i + 1] === '/')) i = add(i, Math.min(to, lineEnd(text, i)), 0);
    else if (c === '/' && /[/(,=:[!&|?{};\n]/.test(text.slice(Math.max(from, i - 80), i).trimEnd().at(-1) ?? '\n')) return { from, to: i, quotes, ends }; // a pattern: any quote can stand in it
    else if (/["'`]/.test(c)) {
      const sign = c !== '`' && text.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
      let end = i + sign.length;
      while (end < to && !text.startsWith(sign, end) && (sign !== c || c === '`' || text[end] !== '\n')) end += text[end] === '\\' ? 2 : 1;
      if (end + sign.length > to || !text.startsWith(sign, end)) return { from, to: i, quotes, ends };
      i = add(i, end + sign.length, sign.length);
    } else {
      if ('([{'.includes(c)) open.push(i);
      else if (')]}'.includes(c)) {
        const at = open.pop();
        if (at !== undefined && '([{'.indexOf(text[at]!) === ')]}'.indexOf(c)) ends.set(at, i);
        else open = [];
      }
      i++;
    }
  }
  return { from, to, quotes, ends };
}

// Where the call or the brackets that begin here end. Null: it is neither, or something else goes on behind it.
function codeAt(text: string, from: number, script: Script): number | null {
  let i = from + /^(?:[A-Za-z_$][\w$]*(?:\??\.[\w$]+)*)?/.exec(text.slice(from, from + 300))![0].length;
  if (!(i > from ? /[([]/ : /[([{]/).test(text[i] ?? '')) return null;
  for (;;) {
    const end = script.ends.get(i);
    if (end === undefined) return null;
    i = end + 1;
    i += /^(?:\??\.[\w$]+)*/.exec(text.slice(i, i + 300))![0].length;
    if (!/[([]/.test(text[i] ?? '')) return i >= script.to || /[\s;,)\]}:]/.test(text[i]!) ? i : null;
  }
}

// Who signs in somewhere, or a secret by a short name.
const SIGNS = /connect|log_?[io]n|sign_?[io]n|auth(?!or(?!i))|pass(?:w|phrase|code)|pwd|(?<![a-z])pw|pw(?![a-z])|user(?!ef|educer)|cred|secret|token|session|smtp|imap|ssh|crypt|hmac|seed|mnemonic|api_?key/i;
const SIGNS_SET = new RegExp(String.raw`(?:${SIGNS.source})\w{0,20}\\?["']?\s{0,3}[:=(]`, 'i');
const SHORT_NAME = /(?:pw|pwd|pass|creds?|login|auth|seed|mnemonic)s?\d*$/i;
const A_PATH = /^[\w@~.-]*\/[\w@./-]*\.[a-z]{1,5}$/i;

// Which parts of such a value may be a secret: in doubt all of it, or each text in it.
function secretsOf(text: string, from: number, to: number, quotes: readonly Quote[]): Span[] {
  const said = (q: Quote) => text.slice(q.from + q.sign, q.to - q.sign);
  const spaced = (s: string) => /\s/.test(s) || s.length > 200;
  // The line that it stands in, without its long texts.
  let [bare, line] = ['', text.slice(Math.max(text.lastIndexOf('\n', from) + 1, from - 1_000), from)];
  let at = from;
  for (const q of [...quotes, { from: to, to, sign: 0 }]) {
    bare += `${text.slice(at, q.from)} `;
    line += text.slice(at, q.from) + (spaced(said(q)) || A_PATH.test(said(q)) ? ' ' : ` ${said(q)} `);
    at = q.to;
  }
  line += text.slice(to, Math.min(lineEnd(text, to), to + 1_000));
  if (bare.split(/[^\w$@!%&*+~^-]+/).some((w) => isValue(w, false))) return [{ from, to }];
  const signs = SIGNS.test(line) || quotes.some((q) => /^(?:admin|root|postgres)$/i.test(said(q)));
  const may = (s: string): boolean => {
    if (signs) return true;
    const words = s.split(/[\s"'`()[\]{}<>,;=]+/);
    if (spaced(s)) return SIGNS_SET.test(s) || words.some((w) => isValue(w, false) && ((/\d/.test(w) && /[!@#$%^&*+~]/.test(w)) || (/\d.*\d.*\d/.test(w) && /[a-z]/.test(w) && /[A-Z]/.test(w))));
    if (A_PATH.test(s)) return false;
    return SIGNS.test(s) || words.some((w) => isValue(w, false) || /^(?=.*\d)(?=.*[a-z])[\w!@#$%^&*+~-]{6,}$/i.test(w) || (/^[^\s:/]+:[^\s:/]+$/.test(w) && /\d/.test(w)));
  };
  return quotes.flatMap((q) => (q.to - q.from > 2 * q.sign && may(said(q)) ? [{ from: q.from + q.sign, to: q.to - q.sign }] : []));
}

function assignments(text: string): string {
  const scripts = scriptsIn(text);
  const find = /(?<![\w$.-])([A-Za-z_]\w{0,80})=(?![=>\s]|$)/g;
  let out = '';
  let last = 0; // so far it is in `out`
  let chain = 0; // what stands right behind this is an assignment too
  let n = 0;
  const hides = ({ from, to }: Span) => {
    out += text.slice(last, from) + VALUE;
    last = to;
  };
  for (let m = find.exec(text); m; m = find.exec(text)) {
    let b = m.index;
    while (b > 0 && m.index - b < 200 && /[ \t]/.test(text[b - 1]!)) b--;
    const first = b === 0 || /[\n;|(`"'{]/.test(text[b - 1]!) || (text[b - 1] === '&' && b < m.index) || text.slice(Math.max(0, b - 2), b) === '&&';
    const from = m.index + m[0].length;
    const sets = /^[A-Z][A-Z0-9_]*$/.test(m[1]!) || SETS.test(text.slice(Math.max(0, b - 16), b));
    if (!sets && !first && !(chain > 0 && b <= chain)) continue;
    const v = valueAt(text, from, false);
    while (n < scripts.length && scripts[n]!.to <= m.index) n++;
    const script = scripts[n];
    if (script) while (script.quotes[0] && script.quotes[0].to <= m.index) script.quotes.shift();
    const inside = script && m.index >= script.from && from < script.to && !(script.quotes[0] && script.quotes[0].from < from);
    const code = inside && !sets && !isNamed(m[1]!) && !SHORT_NAME.test(m[1]!) ? codeAt(text, from, script) : null;
    if (code && script) {
      // What follows without a space, up to the next one that is set: a shell would take it for the same value.
      find.lastIndex = code;
      let to = v.to > code ? Math.min(v.to, find.exec(text)?.index ?? v.to) : code;
      const quotes = script.quotes.filter((q) => q.from >= from && q.from < to);
      to = Math.max(to, quotes.at(-1)?.to ?? 0);
      for (const s of secretsOf(text, from, to, quotes)) hides(s);
      chain = Math.max(v.to, wordEnd(text, code));
      find.lastIndex = to;
    } else if (v.to > v.from) {
      hides(v);
      chain = v.to;
      find.lastIndex = Math.max(v.to, m.index + 1);
    }
  }
  return last ? out + text.slice(last) : text;
}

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
      named(piece);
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

export function hide(text: string, known: readonly string[] = []): string {
  let out = text;
  for (const v of known) out = out.replaceAll(v, SECRET);
  out = out.replace(/-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----|$)/g, SECRET);
  // By name first: the name of a value can begin like a key, as secret_access_key and npm_config_password do.
  out = addresses(commands(headers(blocks(out.replace(HOOKS, SECRET)))));
  out = named(tables(pairs(printed(otherShells(assignments(out))))));
  out = out.replace(FORMS, (s) => (/^(?:secret|npm|hf|gsk|lin_api)_[a-z_]+=?$/.test(s) ? s : SECRET));
  out = out
    .replace(/(?<!\w)(bearer|basic)[ \t]{1,4}[\w.~+/=-]{6,}/gi, `$1 ${SECRET}`)
    .replace(/(?<![\w/+.-])[A-Za-z0-9/+]{40}(?![\w/+.-])/g, (s) => (random(s, 0.37) ? SECRET : s)) // AWS
    .replace(/[A-Za-z0-9_+-]{24,}/g, (s) => (random(s) ? SECRET : s))
    .replace(/(?<!\w)[0-9a-f]{32,39}(?!\w)/gi, SECRET);
  return withoutSecrets(out);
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
