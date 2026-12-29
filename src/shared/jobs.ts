// The jobs of agents (Project.jobs) as every page shows them: which stand with their lead, in what words, and which agents stay with the
// chat itself. A view only: a job is no chat, is in no count of chats, and nothing can be sent, allowed or merged at it. Pure.
import { clock } from './clock.js';
import type { MapState } from './map-data.js';
import type { AgentJob, AgentJobState, Chat, ChatAgent, Id, IsoTime } from './protocol.js';

export interface JobNow {
  key: string; // project and first agent: the branch can get another name while he looks
  job: AgentJob;
  leadId: Id;
  name: string;
  is: 'asks' | 'works' | 'failed' | 'silent' | 'finished' | 'merged'; // silent: ended without a report, or stopped
  word: string; // "At work", "Asks you", "Failed 1:33 PM", "Ended 1:44 PM", "Finished 1:46 PM", "Merged 1:50 PM"
  at: string | null; // since when it stands so
  does: string | null; // its step, what it asks, why it failed, the first sentence of its report
  agents: ChatAgent[]; // the one that does the job first, then the others in the order they started
  atWork: number; // of its agents
  pull: { text: string; url: string | null } | null; // "Pull request 231 open", "Pushed"
  branch: string | null; // null: it has no name of its own yet (job.unnamed), or git does not have it any more (job.gone)
}

const IS: Record<AgentJobState, JobNow['is']> = { asks: 'asks', working: 'works', merged: 'merged', failed: 'failed', stopped: 'silent', no_report: 'silent', pull_open: 'finished', pushed: 'finished', finished: 'finished' };
const WORD = { asks: 'Asks you', works: 'At work', failed: 'Failed', silent: 'Ended', finished: 'Finished', merged: 'Merged' } as const;
const NO_REPORT = 'It ended without a report.';

export const jobKey = (projectId: Id, { agents, doer }: AgentJob): string => `${projectId}/${agents[0]?.id ?? doer}`;

/* ---------- one job ---------- */

// What it asks stands in the words of the card of its lead, where it is answered.
const asked = (s: string): string => s.replace(/^It wants to run([^:]*): /, 'Wants to run a command$1: ').replace(/^It wants /, 'Wants ');
function doesNow(is: JobNow['is'], job: AgentJob, agents: readonly ChatAgent[], doer: ChatAgent | undefined): string | null {
  if (is === 'asks') return job.asks ? asked(job.asks) : null;
  if (is === 'works') {
    const busy = agents.filter((a) => a.state === 'working');
    return (doer?.state === 'working' ? doer : busy.sort((a, b) => ((a.wokenAt ?? a.startedAt) < (b.wokenAt ?? b.startedAt) ? 1 : -1))[0])?.step ?? null;
  }
  return doer?.result || (is === 'silent' ? NO_REPORT : is === 'failed' ? 'It did not finish.' : null);
}

function pullOf({ pull, pushed, state }: AgentJob): JobNow['pull'] {
  if (!pull) return pushed ? { text: 'Pushed', url: null } : null;
  // That it is merged is the state already, unless somebody is at work on the branch again.
  return { text: `Pull request ${pull.number}${pull.state && state !== 'merged' ? ` ${pull.state}` : ''}`, url: pull.url };
}

function nowOf({ projectId, job }: Placed, agentIn: Index['agentIn']): JobNow {
  const is = IS[job.state];
  const all = job.agents.flatMap(({ chatId, id }) => agentIn(chatId, id) ?? []);
  const doer = all.find((a) => a.id === job.doer);
  const agents = doer ? [doer, ...all.filter((a) => a !== doer)] : all;
  return {
    ...{ key: jobKey(projectId, job), job, leadId: job.leadId, name: job.name, is },
    word: is === 'asks' || is === 'works' ? WORD[is] : `${WORD[is]} ${clock(job.since)}`,
    at: job.since,
    does: doesNow(is, job, agents, doer),
    agents,
    atWork: agents.filter((a) => a.state === 'working').length,
    pull: pullOf(job),
    branch: job.unnamed || job.gone ? null : job.branch,
  };
}

/* ---------- which stand where ---------- */

interface Placed {
  projectId: Id;
  job: AgentJob;
}
interface Index {
  chats: Map<Id, MapState['chats'][number]>;
  byLead: Map<Id, Placed[]>;
  taken: Map<Id, Set<Id>>; // by chat: its agents that belong to a job
  agentIn(chatId: Id, id: Id): ChatAgent | undefined;
}
const indexed = new WeakMap<MapState['chats'], { projects: MapState['projects']; index: Index }>();
// A page asks for each of its chats: the whole state is gone through once.
function indexOf(s: MapState): Index {
  const was = indexed.get(s.chats);
  if (was && was.projects === s.projects) return was.index;
  const [chats, listed] = [new Map<Id, MapState['chats'][number]>(), new Map<Id, Map<Id, ChatAgent>>()];
  const agentIn = (chatId: Id, id: Id) => {
    let agents = listed.get(chatId);
    if (!agents) listed.set(chatId, (agents = new Map(((chats.get(chatId)?.agents ?? []) as readonly ChatAgent[]).map((a) => [a.id, a]))));
    return agents.get(id);
  };
  const index: Index = { chats, byLead: new Map(), taken: new Map(), agentIn };
  if (s.projects?.some((p) => p.jobs?.length)) for (const c of s.chats) chats.set(c.id, c);
  for (const { id: projectId, jobs = [] } of s.projects ?? [])
    for (const job of jobs) {
      if (!chats.has(job.leadId)) continue; // nobody would show it: its agents stay with their chats
      const of = index.byLead.get(job.leadId);
      if (of) of.push({ projectId, job });
      else index.byLead.set(job.leadId, [{ projectId, job }]);
      for (const { chatId, id } of job.agents) {
        const ids = index.taken.get(chatId);
        if (ids) ids.add(id);
        else index.taken.set(chatId, new Set([id]));
      }
    }
  indexed.set(s.chats, { projects: s.projects, index });
  return index;
}

const sameDay = (at: IsoTime, now: number): boolean => new Date(at).toDateString() === new Date(now).toDateString();

// stand: at work or asking; ended since the user's last order to the lead; ended today with a pull request that is still open. A failed
// one goes with his next order. more: all others. Both in the order they started: no job changes its place with its state.
export function jobsOf(s: MapState, leadId: Id, now = Date.now()): { stand: JobNow[]; more: JobNow[] } {
  const { byLead, chats, agentIn } = indexOf(s);
  const out: { stand: JobNow[]; more: JobNow[] } = { stand: [], more: [] };
  const { orderAt, orderBy, userAt } = chats.get(leadId)?.words ?? {};
  const order = (orderBy === 'chat' ? userAt : orderAt) ?? orderAt ?? '';
  for (const placed of byLead.get(leadId) ?? []) {
    const { job } = placed;
    const j = nowOf(placed, agentIn);
    const stands = j.is === 'asks' || j.is === 'works' || job.since > order || (j.is !== 'failed' && job.pull?.state === 'open' && sameDay(job.since, now));
    out[stands ? 'stand' : 'more'].push(j);
  }
  return out;
}

export function jobAt(s: MapState, key: string): JobNow | null {
  const { byLead, agentIn } = indexOf(s);
  for (const jobs of byLead.values()) for (const placed of jobs) if (jobKey(placed.projectId, placed.job) === key) return nowOf(placed, agentIn);
  return null;
}

// Those that belong to no job, in their order: they stay dots of the chat.
export function agentsBeside(s: MapState, c: Pick<Chat, 'id' | 'agents'>): ChatAgent[] {
  const taken = indexOf(s).taken.get(c.id);
  return taken ? (c.agents ?? []).filter((a) => !taken.has(a.id)) : (c.agents ?? []);
}

/* ---------- several in one line ---------- */

const many = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;
const openPulls = (jobs: readonly JobNow[]): number => jobs.filter((j) => j.job.pull?.state === 'open').length;

// The same line in parts, for a page that shows the failed ones in red: "5 jobs: 3 at work, 1 finished", "1 failed". When all of them
// failed, `text` is '' and `failed` the whole. pulls: only once all of them finished.
export function jobsParts(jobs: readonly JobNow[]): { text: string; failed: string; pulls: string } {
  if (!jobs.length) return { text: '', failed: '', pulls: '' };
  const count = (...is: JobNow['is'][]) => jobs.filter((j) => is.includes(j.is)).length;
  const kinds: [number, string][] = [
    [count('asks'), count('asks') === 1 ? 'asks you' : 'ask you'],
    [count('works'), 'at work'],
    [count('finished', 'merged'), 'finished'],
    [count('silent'), 'without a report'],
  ];
  const [parts, bad, all] = [kinds.filter(([n]) => n), count('failed'), many(jobs.length, 'job')];
  if (bad === jobs.length) return { text: '', failed: `${all} failed`, pulls: '' };
  if (bad || parts.length > 1) return { text: `${all}: ${parts.map(([n, word]) => `${n} ${word}`).join(', ')}`, failed: bad ? `${bad} failed` : '', pulls: '' };
  const open = count('finished', 'merged') ? openPulls(jobs) : 0;
  return { text: `${all} ${count('silent') ? 'ended ' : ''}${parts[0]![1]}`, failed: '', pulls: open ? `${many(open, 'pull request')} open` : '' };
}

// "5 jobs: 3 at work, 1 finished, 1 failed". "4 jobs finished · 3 pull requests open". '' for none.
export function jobsLine(jobs: readonly JobNow[]): string {
  const { text, failed, pulls } = jobsParts(jobs);
  return [[text, failed].filter(Boolean).join(', '), pulls].filter(Boolean).join(' · ');
}

// Of those that have no line of their own on the map: "9 more jobs ended", then "1 failed", which is red, and the rest of that line:
// "1 without a report · 4 pull requests open · 3 merged".
export function moreLine(jobs: readonly JobNow[]): { text: string; failed: string; rest: string } {
  const [failed, silent] = (['failed', 'silent'] as const).map((is) => jobs.filter((j) => j.is === is).length);
  const rest = [silent && `${silent} without a report`, pullsOf(jobs)].filter(Boolean).join(' · ');
  return { text: moreOf(jobs), failed: failed ? `${failed} failed` : '', rest };
}
const moreOf = (jobs: readonly JobNow[]): string => (jobs.length ? `${jobs.length} more ${jobs.length === 1 ? 'job' : 'jobs'} ended` : '');
function pullsOf(jobs: readonly JobNow[]): string {
  const [open, merged] = [openPulls(jobs), jobs.filter((j) => j.is === 'merged').length];
  return [open && `${many(open, 'pull request')} open`, merged && (open ? `${merged} merged` : `${many(merged, 'pull request')} merged`)].filter(Boolean).join(' · ');
}

// Of those that are folded on a page: "6 more jobs finished · 2 pull requests open". '' for none.
export function moreFinished(jobs: readonly JobNow[]): string {
  const [text, pulls] = [moreOf(jobs), pullsOf(jobs.filter((j) => j.is !== 'merged'))];
  return [jobs.every((j) => j.is === 'finished' || j.is === 'merged') ? text.replace(/ended$/, 'finished') : text, pulls].filter(Boolean).join(' · ');
}
