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
  return cut(/^[[{]/.test(text) ? fields(text) : sentence(text));
}

const cut = (line: string): string => (line.length > LONGEST ? `${line.slice(0, LONGEST - 1).trimEnd()}…` : line);

function sentence(text: string): string {
  let heading = '';
  let code = false;
  for (const raw of text.slice(0, 8_000).split('\n')) {
    if (/^\s*(```|~~~)/.test(raw)) code = !code;
    if (code || /^[\s`~>|*_=:-]*$/.test(raw)) continue;
    const whole = plain(raw);
    const line = whole.replace(LABEL, '');
    if (!whole) continue;
    if (!line || /^\s*#{1,6}\s/.test(raw)) {
      heading ||= whole;
      continue;
    }
    // The next one too when the first is as short as "Yes."
    const [first = '', ...more] = line.split(ENDS);
    return more.reduce((out, s) => (out.length < 25 ? `${out} ${s}` : out), first);
  }
  return heading;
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
