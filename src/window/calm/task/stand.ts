// What the first line of a task says, and which button stands beside it. Pure. A stand-in for one rule that Home and this page share:
// that comes with the state of the checks from the engine.
import type { Chat, CoderJob, PullRequest, Task, TaskPair } from '../../../shared/protocol';
import { endedAsking } from '../../../shared/says';
import { called, saysBoth, standing, standsOf, whoBuilds, type Half } from '../../both/words';
import { clock, type Model } from '../../model';
import type { TrustAsk } from '../../trust';
import type { Point } from './weighs';
import { hasMerge, type Merging } from './useMerge';
import type { Pulling } from './usePull';
import { stillAt, type Is } from './words';

export interface Next {
  does: 'cancel' | 'finish' | 'finish again' | 'check' | 'ask' | 'back' | 'give' | 'pull' | 'merge';
  filled: boolean; // the first thing to do, and nothing speaks against it
  job?: CoderJob; // for ask
}
export interface Stand {
  words: string;
  is?: Is | 'asks' | 'works';
  under: string;
  counts?: true; // what the merge brings stands behind it
  pull?: PullRequest; // named first below the words, as the way to it
  next: Next | null;
  anyway: 'merge' | 'pull' | null; // what would go on, where something else comes first
}

export interface StandFacts {
  model: Model;
  t: Task;
  coder: Chat | undefined;
  points: readonly Point[];
  merging: Pick<Merging, 'm' | 'error' | 'doing'>;
  pulling: Pick<Pulling, 'pull' | 'sure' | 'said' | 'late'>;
  trust: TrustAsk | null;
  back: boolean; // somebody can take it back now
  asking: boolean; // "Finish this task?" or what kept it stands first on the page
  ended: string; // "Finished 12:20 PM", ''
  two: readonly (Task & { pair: TaskPair })[] | null; // it is one of two that build both answers to a question
}

// Does it speak against a merge? A finding that he sent back, or asked about, does not any more.
const weighs = (p: Point): boolean => (p.of === 'heard' ? !p.finding.did : p.weight === 'stops' || p.weight === 'open');

export function standOf(f: StandFacts): Stand {
  const { t, points, asking } = f;
  if (f.two && t.status !== 'done') return ofTwo(f.model, t, f.two);
  const s = stand(f);
  const has = (key: string) => points.some((p) => p.key === key && p.weight === 'stops');
  // What Finish asks has buttons of its own, and one of two ends by its Keep alone.
  if (asking || (t.pair && t.status !== 'done')) return { ...s, next: null, anyway: null };
  const goes = s.next?.does;
  if (goes === 'ask' && !f.coder) return { ...s, next: { does: 'check', filled: false } }; // nobody is there to do it
  if (goes !== 'merge' && goes !== 'pull') return s;
  if (has('conflict')) return { ...s, next: f.coder ? { does: 'ask', job: 'merge', filled: true } : null, anyway: goes === 'merge' ? 'merge' : null };
  const failed = points.filter((p) => p.of === 'check' && p.weight === 'stops').length;
  if (failed) return { ...s, is: 'bad', words: `Not ready: ${failed} ${failed === 1 ? 'check' : 'checks'} failed`, next: f.back ? { does: 'back', filled: true } : null, anyway: f.pulling.pull ? null : goes };
  if (goes === 'pull' && f.back && f.coder && points.some((p) => p.weight === 'stops')) return { ...s, next: { does: 'give', filled: true } };
  const proven = !points.some(weighs) && !(goes === 'pull' && f.pulling.pull && !f.pulling.said);
  return { ...s, next: { does: goes, filled: proven }, ...(s.is ? { is: proven ? 'good' : 'open' } : {}) };
}

// How the two stand, in the words of Home. Never "ready": which one is right is his choice, and Keep alone ends it.
const SIGNS: Partial<Record<Half, Stand['is']>> = { asks: 'asks', failed: 'bad', works: 'works' };
function ofTwo(model: Model, t: Task, two: NonNullable<StandFacts['two']>): Stand {
  const half = (x: Task & { pair: TaskPair }): Half => {
    const c = model.chat(whoBuilds(x));
    return standing(x, standsOf(c), !!(c && endedAsking(c)));
  };
  return { words: saysBoth(two.map((x) => ({ name: called(x.pair.here), is: half(x) }))).replace(/\.$/, ''), is: SIGNS[half(two.find((x) => x.id === t.id)!)], under: '', next: null, anyway: null };
}

function stand({ t, points, merging: { m, error, doing }, pulling: { pull, sure, said, late }, trust, ended, model }: StandFacts): Stand {
  const plain = { under: '', next: null, anyway: null } as const;
  if (t.status === 'done') return t.worktreePath ? { ...plain, is: 'open', words: 'Finished, its worktree is still there', under: t.log.at(-1)?.text ?? '', next: { does: 'finish again', filled: false } } : { ...plain, is: 'good', words: 'Finished', under: t.log.at(-1)?.text ?? '' };
  if (!hasMerge(t)) return { ...plain, words: 'Nothing to merge yet', under: 'It has no branch. Finish it when you are done.' };
  if (trust) return { ...plain, is: 'open', words: `Not ready: you do not trust ${model.project(t.projectId)?.name ?? 'its project'} yet` };
  if (!m) return error ? { ...plain, is: 'open', words: 'The app cannot say where its branch stands', under: error, next: { does: 'check', filled: false } } : { ...plain, is: 'open', words: ended || 'Reading its branch…', under: ended && 'Reading its branch…' };
  const running = doing === 'merge' || doing === 'push' ? doing : m.running;
  if (running) return { ...plain, is: 'works', words: running === 'merge' ? `Merging into ${m.base}…` : 'Pushing…', under: m.branch, next: { does: 'cancel', filled: false } };
  const commits = `${m.commits} commit${m.commits === 1 ? '' : 's'}`;
  const work = [ended, commits].filter(Boolean).join(' · ');
  switch (m.step) {
    case 'empty':
      return { ...plain, words: `Nothing to ${m.way} yet`, under: `${m.branch} has no work of its own.` };
    case 'blocked': {
      const stops = points.find((p) => p.key === 'blocker')?.weight === 'stops';
      if (!stops) return { ...plain, is: 'works', words: 'At work' };
      const text = m.blocker!.text;
      return { ...plain, is: 'open', words: `Not ready: ${text[0]!.toLowerCase()}${text.slice(1)}`, under: work, next: m.blocker!.ask ? { does: 'ask', job: m.blocker!.ask, filled: true } : { does: 'check', filled: false } };
    }
    case 'conflict':
      return { ...plain, is: 'bad', words: `Not ready: ${m.unfinished ? `a merge of ${m.base} is not finished` : `conflicts with ${m.base}`}`, under: work, next: { does: 'ask', job: 'merge', filled: true } };
    case 'landed':
      return { ...plain, is: 'good', words: t.merged ? `Merged ${clock(t.merged.at, model.now)}` : `It is in ${m.base}`, under: 'Finish stops its chats and removes its own copy of the code. The branch stays.', next: { does: 'finish', filled: true } };
    case 'waits':
      return { ...plain, is: 'works', words: stillAt(m.waitsFor.length), under: work };
    case 'ready':
      return { ...plain, is: 'open', words: `Ready to ${m.way}`, under: work, counts: true, next: { does: 'merge', filled: false } };
    case 'pushed': {
      if (!pull) return { ...plain, is: 'open', words: 'Pushed, no pull request yet', under: work, counts: true, next: m.link ? { does: 'pull', filled: false } : null };
      const when = said && !late ? `· as of ${clock(said.at, model.now)}` : '';
      if (pull.merged) return { ...plain, is: 'good', words: 'Its pull request was merged', pull, under: `The app looks for it in ${t.baseBranch} on the remote.`, next: { does: 'finish', filled: true } };
      return { ...plain, is: 'open', words: said?.draft ? `Pull request ${pull.number} is a draft` : `Pull request ${pull.number}${sure ? ' is open' : ''}`, pull, under: when, next: { does: 'pull', filled: false } };
    }
  }
}
