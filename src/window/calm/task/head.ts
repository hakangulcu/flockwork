// What the page of a task adds to its verdict (window/verdict.ts) in the first line: the line below the words, whom its button is about, and
// what would go on where something else comes first. Of one of two that build both answers it says how the two stand. Pure.
import { asksHim } from '../../../shared/map-data';
import type { Chat, PullRequest, Task, TaskPair } from '../../../shared/protocol';
import { endsAsking, nameOf, planSays } from '../../../shared/says';
import type { Verdict } from '../../../shared/verdict';
import { workingAgents } from '../../agents';
import { called, saysBoth, standing, standsOf, whoBuilds, type Half } from '../../both/words';
import { isSilent } from '../../counts';
import { needCards, type NeedCard } from '../../home';
import { clock, lastStep, type Model } from '../../model';
import { waitsSince } from '../../waitsSince';
import { agentsAtWork } from '../../../shared/describe';
import type { Merging } from './useMerge';
import type { Pulling } from './usePull';
import { stillAt } from './words';

export interface Head {
  verdict: Verdict;
  under: string;
  line?: true; // it can be long, as a command: only its first line shows, and the whole stands below
  counts?: true; // what the merge brings stands behind it
  pull?: PullRequest; // named first below the words, as the way to it
  whom: NeedCard | null; // the chat that its button is about
  anyway: 'merge' | 'pull' | null; // what would go on, where something else comes first
}

export interface HeadFacts {
  model: Model;
  t: Task;
  chats: readonly Chat[]; // of the task
  coder: Chat | undefined;
  verdict: Verdict;
  merging: Pick<Merging, 'm' | 'error'>;
  pulling: Pick<Pulling, 'pull' | 'said' | 'late'>;
  asking: boolean; // "Finish this branch?" stands first on the page, with its buttons. Not once it was refused: what kept it says to commit or to merge
  ended: string; // "Finished 12:20 PM", ''
  two: readonly (Task & { pair: TaskPair })[] | null; // it is one of two that build both answers to a question
}

export function headOf(f: HeadFacts): Head {
  const { model, t, verdict, merging: { m }, pulling: { pull }, two } = f;
  const none = { under: '', whom: null, anyway: null };
  if (two && t.status !== 'done') return { ...none, verdict: ofTwo(model, t, two) };
  const whom = whomOf(f);
  const head = { ...none, verdict, whom, ...underOf(f, whom) };
  if (f.asking || (t.pair && t.status !== 'done')) return { ...head, verdict: { ...verdict, button: null } };
  // Today's page lets him merge what git has nothing against, whatever else is with the task. So does this one, below what weighs.
  const goes = m?.step === 'ready' ? 'merge' : m?.step === 'pushed' && !pull && m.link ? 'pull' : null;
  return { ...head, anyway: ['ready', 'pushed', 'finished', 'untrusted', 'runs'].includes(verdict.kind) ? null : goes };
}

function whomOf({ model, chats, verdict: { kind } }: HeadFacts): NeedCard | null {
  const since = (c: Chat) => waitsSince(c, false, model.transcripts[c.id]) ?? Infinity;
  const [c] = {
    asks: () => chats.filter((c) => asksHim(c) && !model.cutOff(c)).sort((a, b) => since(a) - since(b)),
    failed: () => chats.filter((c) => c.state === 'crashed' && model.needsYou(c)),
    cut: () => chats.filter((c) => model.cutOff(c)),
    limit: () => chats.filter((c) => c.state === 'account_limit' && !c.closedAt),
    silent: () => chats.filter((c) => isSilent(c) && !c.closedAt),
  }[kind as 'asks']?.() ?? [];
  return c ? needCards(model, [c])[0]! : null;
}

function underOf({ model, t, chats, coder, verdict, merging: { m, error }, pulling: { pull, said, late }, ended }: HeadFacts, whom: NeedCard | null): Pick<Head, 'under'> & Partial<Head> {
  const chat = whom && model.chat(whom.id);
  const commits = m ? `${m.commits} commit${m.commits === 1 ? '' : 's'}` : '';
  const work = [ended, commits].filter(Boolean).join(' · ');
  switch (verdict.kind) {
    case 'finished':
      return { under: t.log.at(-1)?.text ?? '' };
    case 'asks':
      return { under: !whom ? '' : whom.kind === 'question' && whom.text ? whom.text : `It ${whom.word[0]!.toLowerCase()}${whom.word.slice(1)}`, line: true };
    case 'failed':
      return { under: whom?.text ?? '', line: true };
    case 'cut':
    case 'silent':
      return { under: chat ? lastStep(chat) : '', line: true };
    case 'limit':
      return { under: chat ? nameOf(chat) : '' };
    case 'runs':
      return { under: m?.branch ?? '' };
    case 'works':
      return { under: worksOf(chats, coder) || (m?.waitsFor.length ? stillAt(m.waitsFor.length) : '') };
    case 'merged':
      if (pull?.merged && m?.step !== 'landed' && !t.merged) return { under: `The app looks for it in ${t.baseBranch} on the remote.`, pull };
      return { under: 'Finish stops its chats and removes its own copy of the code. In git the branch stays.' };
    case 'conflict': {
      const [first, ...more] = m?.conflicts ?? [];
      return { under: m?.unfinished ? `The merge of ${t.baseBranch} is not finished` : first ? `Both changed ${first.slice(first.lastIndexOf('/') + 1)}${more.length ? ` and ${more.length === 1 ? 'one more file' : `${more.length} more files`}` : ''}` : work };
    }
    case 'blocked':
      return { under: m?.blocker?.fix ?? '' };
    case 'unknown':
      return { under: error };
    case 'reading':
      return { under: ended ? 'Reading its branch…' : '' };
    case 'empty':
      return { under: !t.branch ? 'It has no branch. Finish it when you are done.' : m ? `${m.branch} has no work of its own.` : '' };
    case 'checks':
    case 'ready':
    case 'pushed': {
      const tests = t.checks?.kinds.find((c) => c.kind === 'test');
      return { under: verdict.sign === 'tick' && tests ? `All tests passed at ${clock(tests.at, model.now)} · ${commits}` : work, counts: true };
    }
    case 'untrusted':
      return { under: '' };
    default: // of its open pull request
      return pull ? { under: said && !late ? `· as of ${clock(said.at, model.now)}` : '', pull } : { under: work };
  }
}

// How far its own plan is, else how many are at it.
function worksOf(chats: readonly Chat[], coder: Chat | undefined): string {
  const at = chats.filter((c) => ['working', 'starting', 'waiting_for_chat'].includes(c.state) && !isSilent(c));
  const agents = chats.flatMap(workingAgents).length;
  if (!at.length && !agents) return '';
  return [coder && planSays(coder), at.length && `${at.length} of ${chats.length} ${chats.length === 1 ? 'chat' : 'chats'} at work`, agents && agentsAtWork(agents)].filter(Boolean).join(' · ');
}

// How the two stand, in the words of Home. Never "ready": which one is right is his choice, and Keep alone ends it.
function ofTwo(model: Model, t: Task, two: NonNullable<HeadFacts['two']>): Verdict {
  const half = (x: Task & { pair: TaskPair }): Half => {
    const c = model.chat(whoBuilds(x));
    return standing(x, standsOf(c), !!(c && endsAsking(c)));
  };
  const is = half(two.find((x) => x.id === t.id)!);
  const words = saysBoth(two.map((x) => ({ name: called(x.pair.here), is: half(x) }))).replace(/\.$/, '');
  return { kind: 'works', words, sign: ({ asks: 'triangle', failed: 'cross', works: 'dot' } as const)[is as 'asks'] ?? null, colour: is === 'asks' ? 'waits' : is === 'failed' ? 'failed' : 'ink', button: null, adds: [] };
}
