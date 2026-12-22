// What an agent brought back, in one line: the first sentence of its answer, without the signs of Markdown. An answer in
// fields, as a workflow asks for, says what it holds.
const LONGEST = 200;
const ENDS = /(?<=[.!?…])\s+(?=["'(“]?[\p{Lu}\p{N}])/u;

export function resultLine(answer: string): string {
  const text = answer.trim();
  return cut(/^[[{]/.test(text) ? fields(text) : sentence(text));
}

const cut = (line: string): string => (line.length > LONGEST ? `${line.slice(0, LONGEST - 1).trimEnd()}…` : line);

function sentence(text: string): string {
  let heading = '';
  let code = false;
  for (const raw of text.slice(0, 8_000).split('\n')) {
    if (/^\s*(```|~~~)/.test(raw)) code = !code;
    if (code || /^[\s`~>|*_=:-]*$/.test(raw)) continue;
    const line = plain(raw);
    if (!line) continue;
    if (/^\s*#{1,6}\s/.test(raw)) {
      heading ||= line;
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

// Its first text of some length, else how many of what: "3 findings".
function fields(text: string): string {
  let all: unknown;
  try {
    all = JSON.parse(text);
  } catch {
    // Cut before its end, or no fields after all.
    const said = /:\s*("(?:[^"\\\n]|\\.){20,}")/.exec(text)?.[1];
    return sentence(said ? unquoted(said) : text);
  }
  if (Array.isArray(all)) return count(all.length, 'results');
  const list = Object.entries(all as Record<string, unknown>);
  const said = list.find(([, v]) => typeof v === 'string' && v.trim().length >= 20)?.[1] as string | undefined;
  const counts = list.flatMap(([k, v]) => (Array.isArray(v) ? [count(v.length, words(k))] : []));
  const short = list.flatMap(([k, v]) => (['string', 'number', 'boolean'].includes(typeof v) && String(v).trim() ? [`${words(k)}: ${String(v).trim()}`] : []));
  return said ? sentence(said) : (counts.length ? counts : short).join(', ');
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
