import { withoutNote } from './own-words.js';

// What an agent brought back, in one line: the first sentence of its answer, without the signs of Markdown. An answer in
// fields, as a workflow asks for, says what it holds.
const LONGEST = 200;
// What only names the answer, before it. "Yes." or "Blocked." says something: that stays.
const LABEL = /^(?:answer|result|summary|report|findings|conclusion|verdict|outcome|cevap|sonuç|özet|rapor)\s*[.:](?:\s+|$)/iu;
const SAYS_IT = 'result|summary|verdict|answer|conclusion|outcome'; // the field that holds what came out
const ENDS = /(?<=[.!?…])\s+(?=["'(“]?[\p{Lu}\p{N}])/u;

// What Claude Code writes as the result of a call that started an agent when it is not the agent's answer: it only began, or
// its report came as a message, and stands in its own last call.
const NO_ANSWER = /^\s*(?:Async agent launched|This agent's report was delivered to you as a message)/;
export const isAnswer = (result: string): boolean => !NO_ANSWER.test(result);

export function resultLine(answer: string): string {
  const text = withoutNote(answer).trim();
  if (!text && answer.trim()) return 'No answer in words';
  return cut(/^[[{]/.test(text) ? unmarked(shortPaths(fields(text))) : sentence(text));
}

const cut = (line: string): string => (line.length > LONGEST ? `${line.slice(0, LONGEST - 1).trimEnd()}…` : line);

/* ---------- where something lies ---------- */

// A folder of this Mac. Between backticks all is the path, also with spaces; else a full stop behind it is not part of it.
const MAC = String.raw`(?:~|\/(?:Users|private|tmp|var|Volumes))\/`;
const PATH = new RegExp(String.raw`\`(${MAC}[^\`\n]*)\`|(?<![\w/.~)}\]>-])(${MAC}(?:[^\s\`'"<>()[\]{}|,;]*[^\s\`'"<>()[\]{}|,;.:!?…*])?)`, 'g');
// It is cut to its last part, and stands between two of these signs until the line is found: so one knows what was a path.
const MARK = '\u0001';
const unmarked = (line: string): string => line.replaceAll(MARK, '').trim();
function shortPaths(row: string): string {
  const last = (path: string, n: number): string => {
    const parts = path.split('/').filter(Boolean);
    return parts.slice(/[\p{L}\p{N}~]/u.test(parts.at(-1)!) ? -n : -n - 1).join('/');
  };
  const all = new Set([...row.matchAll(PATH)].map((m) => (m[1] ?? m[2])!.replace(/\/+$/, '')));
  const names = [...all].map((path) => last(path, 1));
  return row.replace(PATH, (_all, quoted?: string, bare?: string) => {
    const name = last((quoted ?? bare)!, 1);
    return MARK + (names.filter((x) => x === name).length > 1 ? last((quoted ?? bare)!, 2) : name) + MARK; // two that would read the same
  });
}

// In brackets behind a name that says the same (capitals, spaces and hyphens do not count) a place goes. Two signs stay where the name is all that stood in front of it.
const named = (row: string): string =>
  row.replace(/\s*\(\u0001([^\u0001]*)\u0001\)/g, (place, name: string, at: number) => {
    const same = name.replace(/[\s-]+/g, '').toLowerCase();
    const words = row.slice(0, at).toLowerCase().split(/[\s-]+/);
    let said = '';
    while (words.length && said.length < same.length) said = words.pop()! + said;
    return said !== same ? place : words.length ? '' : MARK + MARK;
  });

// Does it say only where something lies: a path, and else words of place or nothing? Or is it only a name with its place?
const ONLY_PLACE = /^(?:[\s.,:;()…–—-]|\b(?:the|all|these|files?|folders?|paths?|director(?:y|ies)|roots?|repos?|worktrees?|projects?|locations?|is|are|lies|lie|under|in|at|below|from|relative|absolute|to)\b)*$/i;
const onlyPlace = (s: string): boolean => /^[^\u0001]+\u0001\u0001[.:]?$/.test(s) || (s.includes(MARK) && ONLY_PLACE.test(s.replace(/\u0001[^\u0001]*\u0001/g, ' ')));
// A row in bold and nothing else, but a colon or a place in brackets, is a heading too. Not one that says how it ended: a whole
// sentence, or the answer itself. What stands behind a LABEL is none either.
const BOLD = /^\s*(?:\*\*([^*]+)\*\*|__([^_]+)__):?\s*(?:\((?:`[^`]*\/[^`]*`|`?(?:[~.]*\/[^\s`()]*|[^\s`()]*(?:\/|\.[a-z]\w{0,4}(?::\d+)?))`?)\))?\s*:?\s*$/;
const ENDED = /[.?!]\s*$|^\s*(?:yes|no|done|blocked|failed|passed|approved)\s*:?\s*$/i;
const onlyBold = (row: string): boolean => {
  const [, stars, lines] = BOLD.exec(row) ?? [];
  const said = stars ?? lines;
  return said !== undefined && !ENDED.test(said);
};
const ASIDE = /^([^()]*)\((\p{Lu}[^()]*[.!?])\)(.*)$/u; // a whole sentence in brackets

function sentence(text: string): string {
  let heading = '';
  let place = ''; // the first row that says only where, and what stood in brackets behind such a one
  let aside = '';
  let code = false;
  for (const raw of text.slice(0, 8_000).split('\n')) {
    if (/^\s*(```|~~~)/.test(raw)) code = !code;
    if (code || /^[\s`~>|*_=:-]*$/.test(raw)) continue;
    const whole = named(plain(shortPaths(raw)));
    let line = whole.replace(LABEL, '');
    if (!whole) continue;
    if (!line || /^\s*#{1,6}\s/.test(raw) || (line === whole && onlyBold(raw))) {
      if (whole.includes(MARK)) place ||= whole;
      else heading ||= whole;
      continue;
    }
    const label = whole.slice(0, whole.length - line.length);
    const [, front = '', inside = '', behind = ''] = ASIDE.exec(line) ?? [];
    if (onlyPlace(front.trim())) {
      aside ||= inside;
      line = front.trim() + behind;
    }
    const says = line.split(ENDS);
    while (says.length && onlyPlace(says[0]!)) {
      const only = label + says.shift()!; // taken out also when there is a place already, else this never ends
      place ||= only;
    }
    if (!says.length) continue;
    // The next one too when the first is as short as "Yes."
    const [first = '', ...more] = says;
    return unmarked(more.reduce((out, s) => (out.length < 25 ? `${out} ${s}` : out), first));
  }
  return unmarked(aside || place || heading);
}

const plain = (line: string): string =>
  line
    .replace(/^\s*(?:>\s*)*(?:#{1,6}\s+|[-*+]\s+(?:\[[ x]\]\s+)?|\d+[.)]\s+)?/i, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|`|~~/g, '')
    .replace(/(^|[\s(])[*_](?=\S)([^*_]+)[*_](?=$|[\s.,;:!?)])/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();

// The field that says it, else how many of what: "3 findings", else its first text of some length.
function fields(text: string): string {
  let all: unknown;
  try {
    all = JSON.parse(text);
  } catch {
    // Cut before its end, or no fields after all.
    const said = (new RegExp(String.raw`"(?:${SAYS_IT})"\s*:\s*("(?:[^"\\\n]|\\.)+")`, 'i').exec(text) ?? /:\s*("(?:[^"\\\n]|\\.){20,}")/.exec(text))?.[1];
    return sentence(said ? unquoted(said) : text);
  }
  if (Array.isArray(all)) return count(all.length, 'results');
  const list = Object.entries(all as Record<string, unknown>);
  const textOf = (fits: (key: string, value: string) => boolean) => list.find(([k, v]) => typeof v === 'string' && v.trim() && fits(k, v.trim()))?.[1] as string | undefined;
  const says = textOf((k) => new RegExp(`^(?:${SAYS_IT})$`, 'i').test(k));
  const counts = list.flatMap(([k, v]) => (Array.isArray(v) ? [count(v.length, words(k))] : []));
  const short = list.flatMap(([k, v]) => (['string', 'number', 'boolean'].includes(typeof v) && String(v).trim() ? [`${words(k)}: ${String(v).trim()}`] : []));
  if (says) return sentence(says);
  if (list.some(([, v]) => Array.isArray(v) && v.length)) return counts.join(', ');
  const long = textOf((_, v) => v.length >= 20);
  return long ? sentence(long) : (counts.length ? counts : short).join(', ');
}

// It can have signs that JSON does not allow.
function unquoted(said: string): string {
  try {
    return JSON.parse(said) as string;
  } catch {
    return said.slice(1, -1);
  }
}

const words = (key: string): string => key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase();
const count = (n: number, what: string): string => `${n || 'no'} ${n === 1 ? what.replace(/s$/, '') : what}`;
