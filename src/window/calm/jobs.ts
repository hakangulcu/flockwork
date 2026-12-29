// The jobs of agents (shared/jobs.ts) for Home, All projects and the list: which stand below which chat, in what turn, and how they stand
// still while he looks. No look; jobRows.tsx draws them. Pure.
import { asksHim } from '../../shared/map-data';
import { agentsBeside, jobsOf, jobsParts, type JobNow } from '../../shared/jobs';
import type { AppState, Chat, ChatAgent, Id } from '../../shared/protocol';
import type { Model } from '../model';
import type { Thing } from '../side/thing';
import type { WorkIs } from './work';

/* ---------- which there are ---------- */

type JobsOf = ReturnType<typeof jobsOf>;
const NONE: ReadonlyMap<Id, JobsOf> = new Map();
const known = new WeakMap<AppState, { day: string; all: ReadonlyMap<Id, JobsOf> }>();

// By the chat that leads them. Without jobs nothing is worked out here, and while the app is not connected nobody knows them.
export function jobsIn(model: Model): ReadonlyMap<Id, JobsOf> {
  const { app } = model;
  if (model.offline || !app.projects.some((p) => p.jobs?.length)) return NONE;
  const day = new Date(model.now).toDateString(); // some of them stand there only on the day on which they ended
  const had = known.get(app);
  if (had?.day === day) return had.all;
  const leads = new Set(app.projects.flatMap((p) => (p.jobs ?? []).map((j) => j.leadId)));
  const all = new Map([...leads].map((id) => [id, jobsOf(app, id, model.now)]));
  known.set(app, { day, all });
  return all;
}
export const standOf = (model: Model, chats: readonly Chat[]): JobNow[] => {
  const all = jobsIn(model);
  return all.size ? chats.flatMap((c) => all.get(c.id)?.stand ?? []) : [];
};
// The agents of a chat that belong to no job.
export const besideJobs = (model: Model, c: Chat): readonly ChatAgent[] => (c.agents?.length && jobsIn(model).size ? agentsBeside(model.app, c) : (c.agents ?? []));

/* ---------- how they stand ---------- */

export const goesOn = (j: JobNow): boolean => j.is === 'works' || j.is === 'asks';
const isDone = (j: JobNow): boolean => j.is === 'finished' || j.is === 'merged';
export const JOB_SIGN: Record<JobNow['is'], WorkIs> = { asks: 'asks', failed: 'failed', works: 'works', finished: 'done', merged: 'done', silent: 'stopped' };
export const jobSays = (j: JobNow): string | undefined => (j.is === 'silent' ? 'Ended without a report' : j.is === 'merged' ? 'Merged' : undefined); // where its sign has another word

const RANK: Record<JobNow['is'], number> = { asks: 0, failed: 1, works: 2, silent: 3, finished: 4, merged: 4 };
export const inTurn = (jobs: readonly JobNow[]): JobNow[] => jobs.toSorted((a, b) => RANK[a.is] - RANK[b.is] || (b.at ?? '').localeCompare(a.at ?? '') || (a.key < b.key ? -1 : 1));

export interface JobsWord {
  says: string;
  bad?: string;
  is: 'jobs';
}
// "5 jobs: 3 at work, 1 finished, 1 failed", then "3 pull requests open", as parts of a line. bad: the end of one that is red.
export function jobsWords(jobs: readonly JobNow[]): JobsWord[] {
  const { text, failed, pulls } = jobsParts(jobs);
  return [...(text || failed ? [{ says: text && failed ? `${text}, ` : text, ...(failed && { bad: failed }), is: 'jobs' as const }] : []), ...(pulls ? [{ says: pulls, is: 'jobs' as const }] : [])];
}

const DONE = 3; // so many finished ones stand there
// The others are behind one line, always the last: "6 more jobs finished", and how many of these still wait on GitHub.
export function behindOf(jobs: readonly JobNow[]): JobNow[] {
  return inTurn(jobs).filter(isDone).slice(DONE);
}
export function behindWords(jobs: readonly JobNow[]): string {
  const pulls = jobs.filter((j) => j.job.pull?.state === 'open').length;
  return `${jobs.length} more ${jobs.length === 1 ? 'job' : 'jobs'} finished${pulls ? ` · ${pulls} pull ${pulls === 1 ? 'request' : 'requests'} open` : ''}`;
}
export interface JobsShown {
  rows: { job: JobNow; tall: boolean }[]; // tall: with a second line
  behind: JobNow[];
}
// held: he points there. Then each row keeps its place and its height, and says what is so now; who comes waits until he looks away.
export function shownOf(jobs: readonly JobNow[], was: JobsShown | null, held: boolean): JobsShown {
  if (was && held) {
    const now = new Map(jobs.map((j) => [j.key, j]));
    return { rows: was.rows.map((r) => ({ ...r, job: now.get(r.job.key) ?? r.job })), behind: was.behind.map((j) => now.get(j.key) ?? j) };
  }
  const behind = behindOf(jobs);
  return { rows: inTurn(jobs).filter((j) => !behind.includes(j)).map((job) => ({ job, tall: job.is !== 'silent' && !isDone(job) })), behind };
}

// What he asked it stands with the chat, whole and with Allow: a press on a job that asks leads there.
export function opensJob(model: Model, j: JobNow): Thing {
  if (j.is !== 'asks') return { kind: 'job', key: j.key };
  const asks = [j.leadId, ...j.job.agents.map((a) => a.chatId)].map((id) => model.chat(id)).find((c) => c && asksHim(c));
  return { kind: 'chat', id: asks?.id ?? j.leadId };
}
