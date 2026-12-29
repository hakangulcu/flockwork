// What a task changed, cut to the room that a question to a model has (unheard.ts), and where each line of it stands. Git compares two
// commits: no program of the repository runs, and nothing is written. A change can be large, so it is read in parts, and no part of the
// work takes long: the engine serves the chats in between.
// - Every file keeps its name and its counts. One that is made of data keeps the head and the end of each piece. Then all files get the
//   same room, small ones whole; in one that is too long the pieces with taken-away lines come first. When that is too little to show
//   anything, some files get enough and the others only their name. What is left of the room shows more of the data.
// - Keys, passwords and environment values that hide.ts knows do not go along, as in the record: `[secret]` and `[value]` stand in their
//   place. What it finds by its name in any part of the change, also in one that is not shown, it hides in all of it.
import type { Id, IsoTime } from '../shared/protocol.js';
import { hide, listed, secretsIn } from './hide.js';
import { filesBetween } from './merge.js';
import { pauses } from './sayings.js';
import { git, GIT_LIMITS, type GitOptions } from './worktrees.js';

export const CHANGE_LETTERS = 60_000; // with 30,000 two of three good findings were lost in the trial
const MOST_FILES = 2_000;
const MOST_BYTES = 200 * 1024 * 1024; // of all files on both sides
const FILE_BYTES = 4 * 1024 * 1024; // a longer one stays out, with its name
const PART = { bytes: 8 * 1024 * 1024, files: 200 }; // read at once
const LINE = 2_000; // letters
const DATA = /\.(?:jsonl?|csv|tsv|txt|lock|svg|snap)$/i;
const DATA_LINES = { from: 60, piece: 40, head: 24, end: 8 };
const DATA_LETTERS = { whole: 4_000, more: 12_000 }; // so long it stays as it is; and so much of the room that is left goes to longer ones, of all together
const LEAST = 200; // letters that a piece needs
const REAL = 1_500; // letters of a file that say something, when there are too many files for each to show some
const LOST_LINE = 45; // letters of the line that says how much of a file is not shown

// A line as the model got it. Of the change: gone: it was taken out. Of a command, or of what it printed: in which line of a chat it stands.
export interface ShownLine {
  text: string;
  place: { file: string; line: number | null; gone: boolean } | { chatId: Id; seq: number; agent?: string };
  changed: boolean; // no line that only stands around the change
  at?: IsoTime; // of a command
  doubt?: true; // of a command that nobody can place: it can be of another branch
  index: number; // among all lines of its part, for what stands around it
}
export interface Change {
  text: string;
  lines: ShownLine[];
  read: number; // letters of the change that are in `text`
  of: number; // letters of all of it
}

interface Piece {
  old: number; // its first line on each side
  now: number;
  lines: string[]; // each with its sign in front
  gone: number;
  size: number;
}
interface FilePart {
  file: string;
  was: string; // its path before
  head: string;
  deleted: boolean;
  pieces: Piece[];
  letters: number; // before anything was left out
  size: number; // with all pieces that it had
  whole: boolean; // nothing is left out yet
  wide?: { pieces: Piece[]; size: number; whole: boolean }; // of data: as much as there may be room for
  lost: number; // lines
}

// Null: it is too much to be read here. Throws when git fails, or at `signal`. known: values to hide; those of the change come to them.
export async function readChange(repo: string, base: string, head: string, known: Set<string>, signal?: AbortSignal, most = CHANGE_LETTERS): Promise<Change | null> {
  const opts: GitOptions = { limitMs: GIT_LIMITS.write, signal };
  const fork = await git(repo, ['merge-base', base, head], opts);
  if (!fork.ok || !fork.out) throw new Error('git does not say where the branch began');
  const files = await filesBetween(repo, fork.out, head, {});
  if (files.length > MOST_FILES) return null;
  const sizes = await sizesOf(repo, files.flatMap((f) => [f.was, f.is]), opts);
  const bytes = files.map((f) => sizes(f.was) + sizes(f.is));
  if (bytes.reduce((a, b) => a + b, 0) > MOST_BYTES) return null;
  const parts = new Map<string, FilePart>();
  const pause = pauses();
  const out = (i: number, why: string) => {
    const f = files[i]!;
    parts.set(f.path, { file: f.path, was: f.from ?? f.path, head: `--- FILE ${f.path} (${why})${marks(f.kind, f.from)}`, deleted: f.kind === 'deleted', pieces: [], letters: bytes[i]!, size: 0, whole: false, lost: 0 });
  };
  let group: number[] = [];
  let left = PART.bytes;
  const read = async () => {
    const all = group.map((i) => files[i]!);
    [group, left] = [[], PART.bytes];
    if (!all.length) return;
    const names = [...new Set(all.flatMap((f) => [f.path, ...(f.from ? [f.from] : [])]))];
    const r = await git(repo, ['--literal-pathspecs', 'diff-tree', '-r', '-M', '--raw', '-z', '-p', '--no-abbrev', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', fork.out, head, '--', ...names], opts);
    if (!r.ok) throw new Error('git could not read the change');
    await secretsIn(r.raw, known, pause);
    for (const p of await split(r.raw, pause)) if (!parts.has(p.file)) parts.set(p.file, p);
  };
  for (const [i, size] of bytes.entries()) {
    if (size > FILE_BYTES) {
      out(i, files[i]!.lines ? `+${files[i]!.lines!.added} -${files[i]!.lines!.removed}, too long to be shown` : 'not text');
      continue;
    }
    if (size > left || group.length >= PART.files) await read();
    group.push(i);
    left -= size;
  }
  await read();
  // In git's order. What a part did not name, as when it takes a file for renamed that the whole did not, stays named.
  for (const i of files.keys()) if (!parts.has(files[i]!.path)) out(i, 'not shown');
  return join(files.map((f) => parts.get(f.path)!), listed(known), most, pause);
}

const marks = (kind: string, from: string | null): string => (kind === 'new' ? ' NEW' : kind === 'deleted' ? ' DELETED' : from ? ` RENAMED from ${from}` : '');

async function sizesOf(repo: string, sides: string[], opts: GitOptions): Promise<(side: string) => number> {
  const hashes = [...new Set(sides.filter((s) => !s.startsWith('160000')).map((s) => s.slice(7)))].filter((h) => !/^0+$/.test(h));
  if (!hashes.length) return () => 0;
  const r = await git(repo, ['cat-file', '--batch-check=%(objectname) %(objectsize)'], { ...opts, input: hashes.map((h) => `${h}\n`).join('') });
  if (!r.ok) throw new Error('git could not read the sizes of the files');
  const all = new Map(r.out.split('\n').map((l) => l.split(' ') as [string, string]).map(([hash, n]) => [hash, Number(n) || 0]));
  return (side) => all.get(side.slice(7)) ?? 0;
}

// What `diff-tree --raw -z -p` printed: the files, and behind them their patches in the same order.
async function split(raw: string, pause: () => Promise<void> | void): Promise<FilePart[]> {
  const out: FilePart[] = [];
  let at = 0;
  const next = () => {
    const end = raw.indexOf('\0', at);
    const s = raw.slice(at, end < 0 ? raw.length : end);
    at = end < 0 ? raw.length : end + 1;
    return s;
  };
  const files: { path: string; from: string | null; kind: string; patches: number }[] = [];
  while (raw[at] === ':') {
    const status = next().split(' ')[4]!;
    const from = status.startsWith('R') ? next() : null;
    // One that became a link, or stopped being one, has two patches: it goes, and comes.
    files.push({ path: next(), from, kind: status[0] === 'A' ? 'new' : status[0] === 'D' ? 'deleted' : 'changed', patches: status[0] === 'T' ? 2 : 1 });
  }
  at = raw.indexOf('diff --git ', at);
  for (const f of files) {
    const part: FilePart = { file: f.path, was: f.from ?? f.path, head: '', deleted: f.kind === 'deleted', pieces: [], letters: 0, size: 0, whole: true, lost: 0 };
    let [plus, minus, text] = [0, 0, true];
    for (let n = 0; n < f.patches && at >= 0; n++) {
      const end = raw.indexOf('\ndiff --git ', at);
      const to = end < 0 ? raw.length : end + 1;
      part.letters += to - at;
      let piece: Piece | null = null;
      for (let i = at; i < to; ) {
        const stop = raw.indexOf('\n', i);
        const line = raw.slice(i, stop < 0 || stop >= to ? to : stop);
        i = stop < 0 || stop >= to ? to : stop + 1;
        const begins = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
        if (begins) part.pieces.push((piece = { old: Number(begins[1]), now: Number(begins[2]), lines: [], gone: 0, size: line.length + 1 }));
        else if (!piece) text &&= !line.startsWith('Binary files ');
        else if (line !== '' || i < to) {
          piece.lines.push(line);
          piece.size += Math.min(line.length, LINE) + 1;
          if (line[0] === '+') plus++;
          else if (line[0] === '-') (minus++, piece.gone++);
        }
        await pause();
      }
      at = end < 0 ? -1 : to;
    }
    part.head = `--- FILE ${f.path} (${text ? `+${plus} -${minus}` : 'not text'})${marks(f.kind, f.from)}`;
    if (DATA.test(f.path) && plus + minus > DATA_LINES.from) {
      const all = part.pieces;
      const size = (pieces: Piece[]) => part.head.length + 1 + pieces.reduce((n, p) => n + p.size, 0);
      if (size(all) > DATA_LETTERS.whole) {
        let room = DATA_LETTERS.more;
        part.pieces = all.map((p) => shortened(p));
        const wide = all.map((p, i) => {
          const w = shortened(p, room);
          room -= w.size - part.pieces[i]!.size;
          return w;
        });
        part.wide = { pieces: wide, size: size(wide), whole: wide.every((p, i) => p === all[i]) };
        part.whole = part.pieces.every((p, i) => p === all[i]);
      }
    }
    part.size = part.head.length + 1 + part.pieces.reduce((n, p) => n + p.size, 0);
    // No file gets more room than there is in all: what cannot come along is not kept.
    if (part.size > CHANGE_LETTERS) cutFile(part, CHANGE_LETTERS);
    out.push(part);
  }
  return out;
}

const LEFT_OUT = '\\…'; // the sign in front of a line that git did not write
// room: letters for more lines behind the head.
function shortened(p: Piece, room = 0): Piece {
  const { piece, end } = DATA_LINES;
  if (p.lines.length <= piece) return p;
  let { head } = DATA_LINES;
  for (let left = room; head < p.lines.length - end; head++) if ((left -= Math.min(p.lines[head]!.length, LINE) + 1) < 0) break;
  if (head >= p.lines.length - end) return p;
  const lines = [...p.lines.slice(0, head), `${LEFT_OUT}${p.lines.slice(head, -end).filter((l) => l[0] !== '-').length},${p.lines.slice(head, -end).filter((l) => l[0] !== '+').length}`, ...p.lines.slice(-end)];
  return { ...p, lines, size: lines.reduce((n, l) => n + Math.min(l.length, LINE) + 1, 20) };
}

// The pieces of a file that have room, in their order: those with the most taken-away lines first, each up to where the room ends.
function cutFile(f: FilePart, room: number): void {
  const order = [...f.pieces.keys()].sort((a, b) => f.pieces[b]!.gone - f.pieces[a]!.gone || a - b);
  const got = new Map<number, Piece>();
  let left = room - f.head.length - 1;
  f.whole = false;
  for (const i of order) {
    const p = f.pieces[i]!;
    if (left <= LEAST) f.lost += p.lines.length;
    else if (p.size <= left) got.set(i, p);
    else {
      let [n, size] = [0, 20];
      while (n < p.lines.length && size + Math.min(p.lines[n]!.length, LINE) + 1 <= left) size += Math.min(p.lines[n++]!.length, LINE) + 1;
      f.lost += p.lines.length - n;
      if (n) got.set(i, { ...p, lines: p.lines.slice(0, n), size });
    }
    left -= got.get(i)?.size ?? 0;
  }
  f.pieces = [...got.keys()].sort((a, b) => a - b).map((i) => got.get(i)!);
}

async function join(files: FilePart[], secrets: readonly string[], most: number, pause: () => Promise<void> | void): Promise<Change | null> {
  // Names alone fill the room: nothing of the change would stand there.
  if (files.reduce((n, f) => n + f.head.length + 1, 0) > most / 2) return null;
  const room = new Map<FilePart, number>();
  let left = most;
  for (const f of files.toSorted((a, b) => a.size - b.size)) {
    room.set(f, Math.min(Math.max(f.size, f.head.length + 1), Math.floor(left / (files.length - room.size))));
    left -= room.get(f)!;
  }
  // Too many files: a share that shows nothing is of no use. Of these some get enough, first those where something was taken away, then the
  // smaller ones. The others keep their name and their counts.
  const names = (f: FilePart) => f.head.length + 1;
  const poor = files.filter((f) => f.size > room.get(f)! && room.get(f)! - names(f) <= LEAST);
  if (poor.length) {
    for (const f of poor) {
      left += room.get(f)! - names(f) - LOST_LINE;
      room.set(f, names(f));
    }
    const isGone = (f: FilePart) => f.pieces.some((p) => p.gone > 0);
    for (const f of poor.sort((a, b) => Number(isGone(b)) - Number(isGone(a)) || a.size - b.size)) {
      const gets = Math.min(f.size - names(f), REAL, left);
      if (gets <= LEAST && gets < f.size - names(f)) break;
      room.set(f, names(f) + gets);
      left -= gets;
    }
  }
  let more = Math.max(0, Math.min(left, DATA_LETTERS.more));
  for (const f of files.filter((x) => x.wide && x.size <= room.get(x)!).sort((a, b) => a.wide!.size - b.wide!.size)) {
    const grows = f.wide!.size - f.size;
    if (grows > more) continue;
    more -= grows;
    Object.assign(f, f.wide);
    room.set(f, f.size);
  }
  const text: string[] = [];
  const lines: ShownLine[] = [];
  let read = 0;
  const add = (line: string, sign: string, place: ShownLine['place'], changed: boolean) => {
    lines.push({ text: line, place, changed, index: text.length });
    text.push(sign + line);
  };
  for (const f of files) {
    const name = hide(f.head, secrets).replace(/\s+/g, ' ');
    add(name, '', { file: f.file, line: null, gone: f.deleted }, true);
    if (f.size > room.get(f)!) cutFile(f, room.get(f)!);
    read += f.whole ? f.letters : f.pieces.reduce((n, p) => n + p.size, 0);
    for (const p of f.pieces) {
      text.push(`… from line ${f.deleted ? p.old : p.now} …`);
      let [old, now] = [p.old, p.now];
      const shown = hidden(p.lines, secrets);
      for (const [i, line] of p.lines.entries()) {
        const sign = line[0] ?? ' ';
        if (line.startsWith(LEFT_OUT)) {
          const [a, b] = line.slice(LEFT_OUT.length).split(',').map(Number) as [number, number];
          text.push(`… ${Math.max(a, b)} lines not shown …`);
          [now, old] = [now + a, old + b];
          continue;
        }
        if (sign === '\\') continue; // no newline at the end of the file
        const gone = sign === '-';
        add(shown[i]!, sign, { file: gone ? f.was : f.file, line: gone ? old : now, gone }, sign !== ' ');
        if (sign !== '+') old++;
        if (sign !== '-') now++;
      }
      await pause();
    }
    if (f.lost) text.push(`… ${f.lost} lines of this file not shown …`);
  }
  const of = files.reduce((n, f) => n + f.letters, 0);
  return { text: text.join('\n'), lines, read: Math.min(read, of), of };
}

// The lines without their signs and without secrets, each still in its place.
function hidden(lines: string[], secrets: readonly string[]): string[] {
  let inKey = false; // a key goes over many lines
  const bare = lines.map((l) => {
    const line = l.length > LINE ? `${l.slice(1, LINE).replace(/[\w.+/=-]{1,200}$/, '')} …` : l.slice(1);
    const begins = /-----BEGIN [A-Z ]{0,40}PRIVATE KEY/.test(line);
    const ends = /-----END [A-Z ]{0,40}PRIVATE KEY/.test(line);
    const key = inKey || begins;
    inKey = key && !ends;
    return key ? '[secret]' : line;
  });
  const all = hide(bare.join('\n'), secrets).split('\n');
  return all.length === bare.length ? all : bare.map((l) => hide(l, secrets).replace(/\n/g, ' '));
}
