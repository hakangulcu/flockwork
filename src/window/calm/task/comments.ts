// What he writes on lines of a task's change, until he sends all of it in one message: which lines a comment is on, where they
// stand once the change went on, and the message itself. Pure.
import { chatsWords } from '../../../shared/others';
import type { FileDiff, MergeCommits, MergeFile } from '../../../shared/protocol';

export type Side = 'old' | 'new';
export interface Comment {
  id: string;
  path: string; // as the file was called at these commits
  was?: string; // its old path, when it was renamed
  side: Side;
  line: number; // the first one, as its side counts
  code: string[]; // each of its lines, whole
  before: string[]; // the lines around them on the same side, to know them again
  after: string[];
  alone: boolean; // no other place of the diff had the same code
  at: MergeCommits;
  into?: string; // the base went on: the new side counts as it will be after the merge with it
  text: string;
}

export interface Row {
  k: ' ' | '+' | '-';
  o: number;
  n: number;
  text: string;
  hunk: number;
}

export function rowsOf(diff: FileDiff): Row[] {
  return diff.hunks.flatMap((h, hunk) => {
    let [o, n] = [h.oldStart, h.newStart];
    return h.lines.map((l): Row => {
      const k = l[0] === '+' || l[0] === '-' ? l[0] : ' ';
      const row = { k, o, n, text: l.slice(1), hunk } as const;
      if (k !== '+') o++;
      if (k !== '-') n++;
      return row;
    });
  });
}

const OTHER = { old: '+', new: '-' } as const;
export const isOf = (r: Row, side: Side): boolean => r.k !== OTHER[side];
const numberOf = (r: Row, side: Side) => (side === 'old' ? r.o : r.n);

export interface Range {
  side: Side;
  from: number; // places in the rows, both ends in it
  to: number;
}

// The lines he means when he goes from one row to another: they stand together, so in one hunk, and are of one side. Where the
// range has lines of both sides, the one that he began on decides.
export function picked(rows: readonly Row[], begin: number, end: number): Range {
  const step = end < begin ? -1 : 1;
  let last = begin;
  while (last !== end && rows[last + step]?.hunk === rows[begin]!.hunk) last += step;
  const [a, b] = [Math.min(begin, last), Math.max(begin, last)];
  const all = rows.slice(a, b + 1);
  const { k } = rows[begin]!;
  const side: Side = k === '-' || (k === ' ' && all.some((r) => r.k === '-') && !all.some((r) => r.k === '+')) ? 'old' : 'new';
  return { side, from: a + all.findIndex((r) => isOf(r, side)), to: a + all.findLastIndex((r) => isOf(r, side)) };
}

const AROUND = 8;
const sideRows = (rows: readonly Row[], side: Side) => rows.map((r, i) => ({ ...r, i })).filter((r) => isOf(r, side));
type Own = ReturnType<typeof sideRows>;
// The rows of its side directly before and after, in the same hunk; the nearest first.
const outward = (own: Own, p: number, step: 1 | -1, most: number): string[] => {
  const out: string[] = [];
  for (let q = p + step; out.length < most && own[q]?.hunk === own[p]!.hunk; q += step) out.push(own[q]!.text);
  return out;
};
const fitsAt = (own: Own, code: readonly string[]): number[] => own.flatMap((r, p) => (r.text === code[0] && code.every((l, j) => own[p + j]?.text === l && own[p + j]!.hunk === r.hunk) ? [p] : []));

export function commentOn(rows: readonly Row[], { side, from, to }: Range, file: Pick<MergeFile, 'path' | 'from'>, at: MergeCommits, into?: string): Omit<Comment, 'id' | 'text'> {
  const own = sideRows(rows, side);
  const [a, b] = [own.findIndex((r) => r.i === from), own.findIndex((r) => r.i === to)];
  const code = own.slice(a, b + 1).map((r) => r.text);
  return {
    path: file.path,
    ...(file.from ? { was: file.from } : {}),
    side,
    line: numberOf(rows[from]!, side),
    code,
    before: outward(own, a, -1, AROUND).reverse(),
    after: outward(own, b, 1, AROUND),
    alone: fitsAt(own, code).length === 1,
    at,
    ...(into && side === 'new' ? { into } : {}),
  };
}

const letters = (l: string) => l.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
const tells = (l: string) => letters(l) >= 3; // a brace or an empty line stands everywhere

// Where its lines stand in the diff as it is now. null when they are not there any more, and also when that is not certain: a
// comment is never shown at a line that it was not written on.
export function placeOf(rows: readonly Row[], c: Comment, at: MergeCommits): Range | null {
  const own = sideRows(rows, c.side);
  const fits = fitsAt(own, c.code);
  const range = (p: number): Range => ({ side: c.side, from: own[p]!.i, to: own[p + c.code.length - 1]!.i });
  // The same files are compared, and of the old side the same base: the number says it.
  if (c.at.base === at.base && (c.side === 'old' || c.at.head === at.head)) {
    const p = fits.find((x) => numberOf(own[x]!, c.side) === c.line);
    return p === undefined ? null : range(p);
  }
  const strong = c.code.reduce((n, l) => n + letters(l), 0) >= 20;
  const up = [...c.before].reverse();
  const seen = fits.flatMap((p) => {
    const now = [outward(own, p, -1, 2 * AROUND), outward(own, p + c.code.length - 1, 1, 2 * AROUND)] as const;
    const sides = ([up, c.after] as const).map((then, s) => {
      const other = then.findIndex((l, i) => now[s]![i] !== l);
      const same = other < 0 ? then : then.slice(0, other); // what still touches it, as it was
      return { joined: same.filter(tells).length, same: same.length, near: then.filter((l) => tells(l) && now[s]!.includes(l)).length };
    });
    const near = sides[0]!.near + sides[1]!.near;
    const joined = sides[0]!.joined + sides[1]!.joined;
    const nothing = ![...up, ...c.after].some(tells); // it had no neighbour that could say more
    // One that had a twin needs more: the twin may be all that is left.
    const sure = joined >= (c.alone ? 1 : 4) || (c.alone && strong && near > 0) || (c.alone && nothing && fits.length === 1 && c.code.some(tells));
    return sure ? [{ p, points: near + sides[0]!.same + sides[1]!.same }] : [];
  });
  const most = Math.max(...seen.map((x) => x.points));
  const best = seen.filter((x) => x.points === most);
  return best.length === 1 ? range(best[0]!.p) : null;
}

/* ---------- the words ---------- */

export const linesOf = (c: Pick<Comment, 'line' | 'code' | 'side'>): string => `${c.code.length === 1 ? `line ${c.line}` : `lines ${c.line} to ${c.line + c.code.length - 1}`}${c.side === 'old' ? ' before the change' : ''}`;
export const countOf = (n: number): string => `${n} comment${n === 1 ? '' : 's'}`;

const QUOTED = 12;
const WIDE = 300;
// The first lines of it; the numbers beside it say how many it was.
export function quoteOf(code: readonly string[]): { lines: string[]; more: number } {
  const lines = (code.length > QUOTED ? code.slice(0, QUOTED - 2) : code).map((l) => (l.length > WIDE ? `${l.slice(0, WIDE)}…` : l));
  return { lines, more: code.length - lines.length };
}

const inOrder = (a: Comment, b: Comment) => a.path.localeCompare(b.path) || a.line - b.line;
const short = (commit: string) => commit.slice(0, 10);

// All that goes to the one who writes the code, in one message: his sentence, then each comment with its place, its code and his
// words. Every line of code has a ">" in front, so that nothing in a file can pass for what he says,
// and is marked like the words of others (others.ts).
export function messageOf(sentence: string, comments: readonly Comment[]): string {
  if (!comments.length) return sentence;
  const heads = comments.map((c) => c.at.head);
  const head = heads.toSorted((a, b) => heads.filter((x) => x === b).length - heads.filter((x) => x === a).length)[0]!;
  const into = comments.find((c) => c.into)?.into;
  const top = `My comments on the change at commit ${short(head)}.${into ? ` Line numbers are those after a merge with ${into}: where yours differ, go by the code.` : ''}`;
  const each = comments.toSorted(inOrder).map((c, i) => {
    const { lines, more } = quoteOf(c.code);
    const file = c.side === 'old' && c.was ? `${c.was} (now ${c.path})` : c.path;
    return [
      `${i + 1}. ${chatsWords(file)}, ${linesOf(c)}${c.at.head === head ? '' : ` (written at commit ${short(c.at.head)})`}`,
      [...lines, ...(more ? [`[… ${more} more lines]`] : [])].map((l) => `> ${chatsWords(l)}`.trimEnd()).join('\n'),
      c.text.trim(),
    ].join('\n\n');
  });
  return [sentence, top, ...each].filter(Boolean).join('\n\n');
}

/* ---------- which file, and what was kept ---------- */

// The file of the change that a comment belongs to now, also when it got another name since.
export const fileOf = (c: Comment, files: readonly MergeFile[]): MergeFile | undefined => files.find((f) => f.path === c.path) ?? files.find((f) => f.from === c.path);

// `value` can be anything a broken or old store holds.
export const commentsIn = (value: unknown): Comment[] => (Array.isArray(value) ? value.filter(isComment) : []);
function isComment(v: unknown): v is Comment {
  const c = v as Comment | null;
  const words = (x: unknown) => Array.isArray(x) && x.every((l) => typeof l === 'string');
  return !!c && [c.id, c.path, c.text, c.at?.head, c.at?.base].every((x) => typeof x === 'string') && (c.side === 'old' || c.side === 'new') && Number.isInteger(c.line) && words(c.code) && c.code.length > 0 && words(c.before) && words(c.after);
}
