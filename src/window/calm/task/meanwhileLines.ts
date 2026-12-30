// What others did meanwhile at the files of a task, in words: a line for each among what weighs, what it opens to, and what the app
// looked at. Names, titles, branches and paths in it were written by others. "unknown" is never "no conflict",
// and no words say that nobody works there. Pure.
import type { Id, IsoTime, Meanwhile, MeanwhileAt, MeanwhileBase, MeanwhileFile, MeanwhilePull, MergeState, Task } from '../../../shared/protocol';
import { literal } from '../../../shared/literal';
import { nameOf } from '../../../shared/says';
import { cutTo, named } from '../../../shared/text';
import { clock, type Model } from '../../model';
import type { Thing } from '../../side/thing';
import { whenLine } from './pullLines';

const oneLine = (text: string, most: number): string => {
  const line = text.replace(/\s*[\n\r\t]\s*/g, ' ');
  return literal(line.length > most ? `${cutTo(line, most)}…` : line);
};
export const titleOf = (text: string): string => oneLine(text, 300);
export const personOf = (name: string): string => oneLine(name, 60);
const fileOf = (path: string): string => titleOf(path.slice(path.lastIndexOf('/') + 1));
const sum = (n: number, one: string, more?: boolean): string => `${more ? 'at least ' : ''}${n} ${one}${n === 1 ? '' : 's'}`;
const up = (s: string): string => s[0]!.toUpperCase() + s.slice(1);

/* ---------- others in this app ---------- */

// Another task, a chat in the project's main folder, or two chats in one folder.
export interface Here {
  key: string;
  kind: 'tasks' | 'main' | 'folder';
  name: string;
  files: string[];
  fileCount: number;
  since: IsoTime;
  usual: boolean;
  thing: Thing | null; // null: it is not in the app any more
}

export function hereOf(model: Model, t: Task): Here[] {
  const chat = (id: Id | null | undefined) => {
    const c = id ? model.named(id) : undefined;
    return c ? `“${nameOf(c)}”` : null;
  };
  return (model.app.sameWork ?? [])
    .filter((s) => s.sides.some((x) => x.taskId === t.id))
    .sort((a, b) => Number(!!a.usual) - Number(!!b.usual) || b.fileCount - a.fileCount)
    .map((s) => {
      const other = s.sides.find((x) => x.taskId !== t.id) ?? s.sides[0];
      const task = s.kind === 'tasks' ? model.task(other.taskId) : undefined;
      const name = s.kind === 'tasks' ? (task?.name ?? 'that is not in the app any more') : s.kind === 'main' ? (chat(other.chatId) ?? 'that is gone') : `${chat(s.sides[0].chatId) ?? 'A chat'} and ${chat(s.sides[1].chatId) ?? 'a chat'}`;
      const at = model.chat(other.chatId);
      const thing: Thing | null = s.kind === 'tasks' ? (task ? { kind: 'task', id: task.id } : null) : at ? { kind: 'chat', id: at.id } : null;
      return { key: `here ${s.id}`, kind: s.kind, name, files: s.files, fileCount: s.fileCount, since: s.since, usual: !!s.usual, thing };
    });
}

const WHAT = { tasks: 'branch', main: 'chat' };
const files = (x: Pick<Here, 'files' | 'fileCount'>): string => (x.fileCount === 1 ? `${fileOf(x.files[0]!)} too` : `${x.fileCount} of the same files`);
const did = (h: Here): string => (h.kind === 'folder' ? 'write in the same folder at the same time' : `changed ${files(h)}${h.kind === 'main' ? ", in the project's main folder" : ''}`);
const whoIs = (h: Here): string => (h.kind === 'folder' ? h.name : `your ${WHAT[h.kind]} ${h.name}`);

/* ---------- how bad ---------- */

// Nothing is known of a conflict, because none of it is committed yet.
const isEarly = (x: MeanwhileAt): boolean => x.conflict === 'unknown' && x.fileCount > 0 && x.uncommitted === x.fileCount;

// "changes 3 of the same files, 1 would conflict". near: in the section. boxed: the box of the merge says already that it conflicts.
type Common = MeanwhileAt & { number?: number; more?: true };
export const shares = (x: Common, verb: string, how?: { near?: boolean; boxed?: boolean }): string => partsOf(x, verb, how).join('');
function partsOf(x: Common, verb: string, { near, boxed }: { near?: boolean; boxed?: boolean } = {}): [what: string, howBad: string] {
  const least = x.number !== undefined && !!x.more; // of the base the commits are counted so, not the files
  const one = x.fileCount === 1 && !least;
  const bad = x.files.filter((f) => f.conflict).length;
  const some = bad === x.fileCount && !least ? 'all' : `${bad === x.files.length && x.fileCount > bad ? 'at least ' : ''}${bad}`;
  const end = () => {
    if (x.conflict === 'yes') return one ? `, and ${boxed ? 'conflicts' : 'would conflict'}` : `, ${some} ${!boxed ? 'would conflict' : some === '1' ? 'conflicts' : 'conflict'}`;
    if (boxed) return '';
    if (isEarly(x)) return ', not committed here yet';
    if (x.conflict === 'unknown') return `, not known whether ${one ? 'it conflicts' : 'they conflict'}`;
    return near ? ', no conflict in what is committed' : '';
  };
  return [`${verb} ${one ? `${fileOf(x.files[0]!.path)} too` : `${least ? 'at least ' : ''}${x.fileCount} of the same files`}`, end()];
}

/* ---------- one line for each ---------- */

const pullOf = (p: MeanwhilePull): string => (p.mine ? `Your ${p.draft ? 'draft ' : ''}pull request ${p.number}` : `${p.draft ? 'Draft pull request' : 'Pull request'} ${p.number} of ${personOf(p.by)}`);

// boxed: the first line of the task says that it conflicts with its base, and here not a word of it.
export function itemLine({ pull: p, base: b, here: h }: Item, boxed: boolean): string {
  if (h) return up(`${whoIs(h)} ${did(h)}`);
  if (b) return baseLine(b, boxed);
  const bad = p!.files.filter((f) => f.conflict);
  if (p!.conflict !== 'yes' || !bad.length) return `${pullOf(p!)} ${shares(p!, 'changes')}`;
  const rest = bad.length - 1;
  const least = bad.length === p!.files.length && p!.fileCount > bad.length ? 'at least ' : '';
  return `${pullOf(p!)} would conflict: both change ${fileOf(bad[0]!.path)}${rest ? ` and ${least}${rest} more` : ''}`;
}

// Whose commits these are, where that is certain: one, or all of one author with one pull request, and none unread.
export function cameFrom(b: MeanwhileBase): { by: string; pull: number | null } | null {
  const [c] = b.commits;
  if (!c || b.more || b.commitCount > b.commits.length || b.commits.some((x) => x.by !== c.by || x.pull !== c.pull) || (b.commits.length > 1 && c.pull === null)) return null;
  return { by: personOf(c.by), pull: c.pull };
}

function baseLine(b: MeanwhileBase, boxed: boolean): string {
  const [what, howBad] = partsOf(boxed ? { ...b, conflict: 'no' } : b, 'changed');
  const who = cameFrom(b)?.by;
  const on = `on ${titleOf(b.branch)}`;
  return `${who ? `${who} ${what} ${on}` : `${up(sum(b.commitCount, 'commit', b.more))} ${on} ${what}`} since this began${howBad}`;
}

type Box = Pick<MergeState, 'step' | 'way' | 'conflicts'>;
export const isBoxed = (m: Box | null): boolean => !!m && (m.step === 'conflict' || (m.way === 'push' && m.conflicts.length > 0));

// Who changed the same lines in all files that the box names; null: that is not certain, or not known.
export function clashedWith(b: MeanwhileBase | null | undefined, m: Box): { key: string; name: string } | null {
  const from = b && cameFrom(b);
  if (!from || !m.conflicts.length || !m.conflicts.every((path) => b.files.some((f) => f.conflict && f.path === path))) return null;
  return { key: b.key, name: `${from.by}${from.pull === null ? '' : ` (pull request #${from.pull})`}` };
}

/* ---------- what it opens to ---------- */

export interface Item {
  key: string;
  at: IsoTime;
  loud: boolean;
  usual: boolean;
  pull?: MeanwhilePull;
  base?: MeanwhileBase;
  here?: Here;
}

export function itemsOf(m: Meanwhile | undefined, here: readonly Here[]): Item[] {
  const all: Item[] = [
    ...(m?.base ? [{ key: m.base.key, at: m.base.commits[0]!.at, loud: m.base.conflict === 'yes', usual: !!m.base.usual, base: m.base }] : []),
    ...here.map((h) => ({ key: h.key, at: h.since, loud: false, usual: h.usual, here: h })),
    ...(m?.pulls ?? []).map((p) => ({ key: p.key, at: p.changed, loud: p.conflict === 'yes', usual: !!p.usual, pull: p })),
  ];
  const rank = (x: Item) => (x.loud ? 0 : x.usual ? 2 : 1);
  return all.sort((a, b) => rank(a) - rank(b));
}

// While he points at one of them every row keeps its place, and what is new comes last.
export function inPlace<T extends { key: string }>(items: readonly T[], was: readonly string[], held: boolean): T[] {
  if (!held) return [...items];
  const kept = was.flatMap((key) => items.find((x) => x.key === key) ?? []);
  return [...kept, ...items.filter((x) => !was.includes(x.key))];
}

export const filesOf = (x: Item): { files: MeanwhileFile[]; left: number } => {
  const { files, fileCount } = x.pull ?? x.base ?? { files: x.here!.files.map((path) => ({ path })), fileCount: x.here!.fileCount };
  return { files, left: fileCount - files.length };
};

export interface RowWords {
  who: string;
  title: string;
  gist: string;
  under: string;
}
export function rowOf(x: Item, t: Pick<Task, 'id' | 'baseBranch'>, boxed: boolean, name: { chat(id: Id): string; task(id: Id): string }): RowWords {
  const { pull: p, base: b, here: h } = x;
  const sent = (p ?? b)?.told;
  const told = sent ? `, told to ${name.chat(sent.chatId)} at ${clock(sent.at)}${sent.same ? '' : ', changed since then'}` : '';
  if (p) {
    const of = p.taskId ? `, from your branch ${name.task(p.taskId)}, which is not open any more` : p.mine ? ', not from a branch in the app' : '';
    const into = p.into === t.baseBranch ? '' : `, into ${titleOf(p.into)}`;
    return { who: p.mine ? 'You' : personOf(p.by), title: titleOf(p.title), gist: up(shares(p, 'changes', { near: true })), under: `${p.draft ? 'Draft pull request' : 'Pull request'} #${p.number}, open since ${clock(p.since)}, last change ${clock(p.changed)}${into}${of}${told}` };
  }
  if (b) {
    const one = b.commitCount === 1 && !b.more ? b.commits[0]! : null;
    const from = one?.taskId ? (one.taskId === t.id ? ', from this branch' : `, from your branch ${name.task(one.taskId)}`) : '';
    const by = [...new Set(b.commits.map((c) => personOf(c.by)))];
    const others = b.more || b.commitCount > b.commits.length; // whose these are is not known here
    const pull = one ? one.pull : cameFrom(b)?.pull;
    const withPull = pull ? `, with pull request #${pull}` : '';
    return {
      who: one ? personOf(one.by) : titleOf(b.branch),
      title: one ? titleOf(one.text) : `${sum(b.commitCount, 'commit', b.more)} since this began`,
      gist: up(shares(b, 'changed', { near: true, boxed })),
      under: `${one ? `On ${titleOf(b.branch)} since this began` : `By ${others ? `${by.slice(0, 3).join(', ')} and maybe others` : named(by)}`}${withPull}${from}${told}`,
    };
  }
  const what = { tasks: 'Your branch on this Mac, not merged yet', main: 'Your chat on this Mac', folder: 'Your chats on this Mac' }[h!.kind];
  return { who: h!.name, title: '', gist: up(did(h!)), under: `${what}, since ${clock(h!.since)}` };
}

// Is something of GitHub not in it? Then underRows stands below the lines too, not only in what they open to.
export const lacksSome = (m: Meanwhile): boolean => !m.at || !!m.late || m.more || m.pullCount > m.pulls.length;
// From when GitHub's part is, and what is not in it.
export function underRows(m: Meanwhile, baseBranch: string): string {
  const late = m.late ? whenLine(undefined, m.late, m.why) : '';
  const none = !m.at || m.pullCount ? '' : `${m.more ? 'None of the open pull requests that the app read changes them' : 'No open pull request changes them'}, as GitHub said at ${clock(m.at)}.`;
  const left = m.pullCount - m.pulls.length;
  return [
    ...(!m.at ? [late || m.why || 'GitHub has not answered yet.', 'So open pull requests are not in this.'] : none ? [none, late] : [whenLine(m.at, m.late, m.why)]),
    left > 0 && `${m.more ? 'At least ' : ''}${left} more pull ${left === 1 ? 'request changes' : 'requests change'} the same files.`,
    m.more && !none && 'The app did not read all open pull requests.',
    m.pulls.some((p) => p.conflict === 'yes' && p.into === baseBranch) && 'Whoever is merged second has to resolve the conflict.',
  ]
    .filter(Boolean)
    .join(' ');
}

// Among the facts of the task: what the app looked at, also when it found nothing.
export function lookedLine(m: Meanwhile): string {
  if (!m.at) return m.why ?? (m.late ? whenLine(undefined, m.late) : 'GitHub has not answered yet');
  const n = m.pullCount;
  const says = n ? `${m.more ? 'At least ' : ''}${n} ${n === 1 ? 'changes' : 'change'} the same files` : m.more ? 'None of those that the app read changes the same files' : 'None changes the same files';
  return `${says}, as GitHub said at ${clock(m.at)}`;
}

/* ---------- Home ---------- */

export interface News {
  of: string[]; // all that is news of this task, so that a line comes back only for something new
  text: string; // before the task's name
  small: string;
  at: IsoTime; // when the app saw the newest of what the words tell
}

// The worst gives the words. Null: nothing is news, or not any more.
export function newsOf(m: Meanwhile | undefined): News | null {
  const pulls = m?.pulls.filter((p) => p.news) ?? [];
  const base = m?.base?.news ? m.base : null;
  const all = [...pulls, ...(base ? [base] : [])];
  if (!all.length) return null;
  const say = (told: readonly MeanwhileAt[], text: string, small: string): News => ({ of: all.flatMap((x) => x.news!.of).map(short), text, small, at: told.map((x) => x.news!.at).sort().at(-1)! });
  const ofBase = (text: string) => {
    const from = cameFrom(base!);
    return say([base!], text, from ? `${from.by}${from.pull === null ? '' : `, pull request #${from.pull}`}` : named([...new Set(base!.commits.map((c) => personOf(c.by)))]));
  };
  const branch = base && titleOf(base.branch);
  const ofPulls = (list: readonly MeanwhilePull[], one: (p: MeanwhilePull) => string, many: string) => {
    const [p] = list;
    if (list.length === 1) return say(list, one(p!), `${p!.mine ? '' : `#${p!.number} `}${oneLine(p!.title, 80)}`);
    return say(list, `${m!.more || m!.pullCount > m!.pulls.length ? 'At least ' : ''}${list.length} pull requests ${many}`, named([...new Set(list.map((x) => (x.mine ? 'you' : personOf(x.by))))]));
  };
  if (base?.conflict === 'yes') return ofBase(`${branch} went on and conflicts`);
  const bad = pulls.filter((p) => p.conflict === 'yes');
  if (bad.length) return ofPulls(bad, (p) => `${p.mine ? `Your pull request #${p.number}` : `${personOf(p.by)}'s pull request`} would conflict`, 'would conflict');
  if (base) return ofBase(`${up(sum(base.commitCount, 'commit', base.more))} on ${branch} changed the same files`);
  return ofPulls(pulls, (p) => `${p.mine ? `Your pull request #${p.number}` : personOf(p.by)} ${shares({ ...p, conflict: 'no' }, 'changes')}`, 'change the same files');
}

// Many long words, kept each time that he opens the line: a few letters of each are enough to know it again (FNV-1a).
function short(word: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < word.length; i++) h = Math.imul(h ^ word.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}
