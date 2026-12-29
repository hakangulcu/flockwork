// What weighs in a task, for the one who judges it: one list under the verdict, the heaviest first, each thing once. What each line rests
// on opens in its place (Points.tsx). Pure.
import type { Chat, MergeState, PullLate, PullSaid, Task, TrailSummary } from '../../../shared/protocol';
import { allPassed, failedOf, speaksFor } from '../../../shared/verdict';
import { clock, type Model } from '../../model';
import { checkRows, noTest, type CheckRow } from '../../trail';
import { isBoxed, itemLine, itemsOf, hereOf, type Item } from './meanwhileLines';
import { checksLine, commentsLine, failedLine, reviewLines, whenLine } from './pullLines';
import { rowsOf, type Finding } from './unheardLines';
import { baseGone } from './useMerge';
import type { Is } from './words';

// stops: it is not ready. heard: he may not have heard it. open: ready, but something is not proven. clash: somebody else's pull request
// would conflict. quiet: good to know, and never in the verdict.
export type Weight = 'stops' | 'heard' | 'open' | 'clash' | 'quiet' | 'passed';
const ORDER: readonly Weight[] = ['stops', 'heard', 'open', 'clash', 'quiet', 'passed'];

export type Point = { key: string; weight: Weight; is?: Is; text: string } & (
  | { of: 'words' } // nothing opens
  | { of: 'blocker' | 'conflict' | 'checks' | 'comments' | 'behind' | 'unchecked' | 'wrong' }
  | { of: 'check'; row: CheckRow }
  | { of: 'others'; item: Item }
  | { of: 'heard'; finding: Finding }
);

export interface Facts {
  model: Model;
  t: Task;
  coder: Chat | undefined;
  m: MergeState | null;
  summary: TrailSummary | null; // null: nothing is known of its work
  said: PullSaid | null; // GitHub, of its open pull request
  late: PullLate | null;
  why: string | null;
  unchecked: string | null; // that the reports or the change were not read, or not all of it (uncheckedLine)
  adds: readonly string[]; // what the verdict adds to "Ready" (shared/verdict.ts)
}

export function pointsOf(f: Facts): Point[] {
  const all = [...gitPoints(f), ...addPoints(f), ...(f.summary ? checkPoints(f.summary, f.m?.step === 'pushed' && !!f.t.pull && !f.t.pull.merged && allPassed(f.t.pullNews)) : []), ...hubPoints(f), ...heardPoints(f), ...otherPoints(f), ...(f.summary ? wayPoints(f.summary) : [])];
  return ORDER.flatMap((w) => all.filter((p) => p.weight === w));
}

const up = (s: string): string => s[0]!.toUpperCase() + s.slice(1);
const words = (key: string, weight: Weight, text: string, is?: Is): Point => ({ key, weight, text, of: 'words', ...(is ? { is } : {}) });

function gitPoints({ t, m, coder }: Facts): Point[] {
  if (!m) return [];
  const { blocker } = m;
  const works = !!coder && ['working', 'starting'].includes(coder.state);
  const gone = baseGone(t, m);
  return [
    ...(m.step === 'blocked' && blocker ? [works ? words('blocker', 'quiet', `${up(blocker.text)}. ${blocker.fix}`) : ({ key: 'blocker', weight: 'stops', is: 'open', text: up(blocker.text), of: 'blocker' } as const)] : []),
    ...(isBoxed(m) ? [{ key: 'conflict', weight: 'stops', is: 'bad', text: m.unfinished ? `A merge of ${m.base} is not finished` : `It conflicts with ${m.base}`, of: 'conflict' } as const] : []),
    ...(gone ? [words('gone', 'open', gone, 'open')] : []),
    ...(m.way === 'merge' && m.step === 'ready' && m.behind ? [{ key: 'behind', weight: 'quiet', text: `${m.base} has newer commits. No test has run on both together`, of: 'behind' } as const] : []),
  ];
}

// Of these nothing else in the list tells; of its checks nothing does while the page has not read, or cannot read, what happened.
const ALONE = /^\d+ agents? failed$| was stopped$|^its checks are not read yet$/;
const LISTED = / you may not have heard$|reports were (not )?checked$/;
const addPoints = ({ adds, summary }: Facts): Point[] => adds.filter((a) => ALONE.test(a) || (!summary && !LISTED.test(a))).map((a) => words(a, 'open', up(a), 'open'));

// A tick only for what passed with nothing changed after it. Of the tests everything else is open; of types and build it is only said. A
// line has the ring where it takes the tick from the first line. there: GitHub checked this very commit, so only what failed here does.
function checkPoints(s: TrailSummary, there: boolean): Point[] {
  const rows = checkRows(s);
  const wide = rows.some((r) => r.test && !r.name);
  const speaks = speaksFor(s.checks, 'test'); // the run that the verdict goes by
  const partly = speaks?.is === 'some' ? rows.find((r) => r.test && r.step === speaks.run.step && r.name === speaks.run.name) : undefined;
  const unread = ', but not all of the work was read';
  let said = false; // that not all was read: once
  const once = (text: string) => (s.partial && !said ? ((said = true), text + unread) : text);
  // What is settled, and a run of one file that went stale beside a run of all, stand only in the list of all checks.
  const points = rows.filter((r) => !r.covered && !(wide && r.test && r.name && r.is === 'done' && r.after && r !== partly)).map((row, i): Point => {
    const timed = row.is === 'working' ? row.words : `${row.words} at ${clock(row.at)}`;
    const after = row.after && `${row.after[0]!.toLowerCase()}${row.after.slice(1)}`;
    const point = (weight: Weight, text: string, is?: Is): Point => ({ key: `check ${i} ${row.step}`, weight, text, of: 'check', row, ...(is ? { is } : {}) });
    if (row.is === 'crashed') return point(there ? 'open' : 'stops', after ? `${timed}, and ${after}` : timed, there ? 'open' : 'bad');
    if (row.unsettled) return point('open', timed, 'open');
    const open = (text: string, is: Is) => (!there && row.test && (!row.name || row === partly || row.is === 'working') ? point('open', text, is) : point('quiet', text));
    if (row === partly) return open(`${timed}, but no run of all tests ${speaks!.run.folder ? 'there ' : ''}was seen`, 'open');
    if (row.is === 'working') return open(timed, 'open');
    if (row.is === 'paused') return open(timed, 'unknown');
    if (after) return row.name ? point('quiet', `${timed}, but ${after}`) : open(`${timed}, but ${after}`, 'open');
    if (s.partial) return row.name || !row.test ? point('quiet', timed) : open(once(timed), 'open');
    return point('passed', timed, 'good');
  });
  if (!rows.some((r) => r.test)) {
    points.unshift(there ? words('no test', 'quiet', noTest(s)) : words('no test', 'open', noTest(s), 'open'));
    said = true;
  }
  return s.partial && !said ? [...points, there ? words('partial', 'quiet', 'Not all of the work was read') : words('partial', 'open', 'Not all of the work was read', 'open')] : points;
}

function hubPoints({ m, said, late, why }: Facts): Point[] {
  if (m?.way !== 'push' || m.step !== 'pushed') return [];
  const since = late ? [words('late', 'quiet', whenLine(said?.at, late, why))] : [];
  if (!said) return since;
  const checks = checksLine(said);
  if (checks.is === 'bad' && said.is !== 'last') checks.is = 'open'; // of an earlier commit
  const weight: Weight = checks.is === 'bad' ? 'stops' : checks.is === 'good' ? 'passed' : checks.is ? 'open' : 'quiet';
  const reviews = reviewLines(said);
  const comments = said.comments.length > 0 || said.more || said.hidden.includes('comments') ? commentsLine(said) : '';
  const asks = reviews.findIndex((l) => l.asks);
  const first = (text: string) => text[0]!.toLowerCase() + text.slice(1);
  return [
    { key: 'hub checks', weight, text: said.checks.failed.length ? failedLine(said) : checks.text, of: said.checks.failed.length ? 'checks' : 'words', ...(checks.is ? { is: checks.is } : {}) },
    ...reviews.map((l, i): Point => {
      const with_ = i === asks && comments;
      return { key: `hub review ${i}`, weight: l.asks ? 'stops' : l.is === 'good' ? 'passed' : l.is ? 'open' : 'quiet', text: with_ ? `${l.text}, ${first(comments)}` : l.text, of: with_ && said.comments.length ? 'comments' : 'words', ...(l.is ? { is: l.is } : {}) };
    }),
    ...(comments && asks < 0 ? [said.comments.length ? ({ key: 'hub comments', weight: 'open', is: 'open', text: `${comments} on GitHub`, of: 'comments' } as const) : words('hub comments', 'quiet', comments)] : []),
    ...since,
  ];
}

// Where a rule forbids to look, or nobody wrote a report, it is no reason to wait, and still said.
const heardPoints = ({ t, unchecked, adds }: Facts): Point[] => [
  ...rowsOf(t.unheard).map((finding): Point => ({ key: finding.id, weight: 'heard', is: 'open', text: '', of: 'heard', finding })),
  ...(!unchecked ? [] : adds.some((a) => /reports were (not )?checked$/.test(a)) ? [{ key: 'unchecked', weight: 'open', is: 'open', text: unchecked, of: 'unchecked' } as const] : [{ key: 'unchecked', weight: 'quiet', text: unchecked, of: 'unchecked' } as const]),
];

const otherPoints = ({ model, t, m }: Facts): Point[] =>
  itemsOf(t.meanwhile, hereOf(model, t)).map((item) => {
    const clash = item.loud && !(item.base && isBoxed(m)); // the first line says that it conflicts with the base
    return { key: item.key, weight: clash ? 'clash' : 'quiet', text: itemLine(item, isBoxed(m)), of: 'others', item, ...(clash ? { is: 'open' as const } : {}) };
  });

// What failed on the way and is no check: the list of it stands under "On the way".
function wayPoints({ checks, problems, counts }: TrailSummary): Point[] {
  const above = new Set(failedOf(checks).map((c) => c.step));
  const n = counts.open + counts.maybe - problems.filter((p) => !p.settled && above.has(p.step)).length;
  return n > 0 ? [{ key: 'wrong', weight: 'quiet', text: `${n} ${n === 1 ? 'thing' : 'things'} went wrong on the way, not settled`, of: 'wrong' }] : [];
}
