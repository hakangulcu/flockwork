// The jobs of agents on the map (shared/jobs.ts says which, and in what words). A job is no chat and has no card: it is the line of the
// chat that leads it, and that goes on, as a branch does in git. The beads on it are its agents. One looks at it and opens it, and it
// goes along with its lead: it has no place of its own that is kept, and nobody can take it alone. No drawing here (paint.ts).
import { jobsParts, moreLine, type JobNow } from '../../../../shared/jobs';
import { half } from './paths';
import { MIN, isLive, level, one, type Chat, type Model } from './model';

export interface Track {
  is: 'job';
  id: string; // job:<its key>, or jobs:<chat> for those without a line of their own
  lead: Chat;
  now: JobNow | null; // null: it stands for these
  rest: readonly JobNow[];
  /* where it stands: the middle of its line */
  x: number;
  y: number;
  X: number; // where it wants to be
  Y: number;
  vis: number;
  inside: number; // 0: it does not stand whole in a window that cuts the map, so it is only counted
}
export const [JOB, REST] = ['job:', 'jobs:'];
export const isTrack = (id: string): boolean => id.startsWith(JOB) || id.startsWith(REST);
// One without a line of its own is found at the line that stands for it; an agent of a job at that job, as it has no dot.
export const trackAt = (m: Model, id: string | null): Track | undefined => (id && m.jobs.length ? m.jobs.find((t) => t.id === id || t.rest.some((j) => JOB + j.key === id)) : undefined);
export const trackWith = (m: Model, agent: string): Track | undefined => m.jobs.find((t) => (t.now ? [t.now] : t.rest).some((j) => j.agents.some((a) => a.id === agent)));

const MOST = 8; // lines of their own for the jobs of one chat
const goes = (j: JobNow): boolean => j.is === 'asks' || j.is === 'works';
// With more of them the oldest that ended go into one last line, a failed one last. All others stay in the order they started.
export function tracksOf(m: Model, lead: Chat, all: readonly JobNow[], was: ReadonlyMap<string, Track>): Track[] {
  const ended = all.filter((j) => !goes(j)).sort((a, b) => Number(a.is === 'failed') - Number(b.is === 'failed') || ((a.at ?? '') < (b.at ?? '') ? -1 : 1));
  const rest = all.length > MOST ? ended.slice(0, all.length - MOST) : [];
  const track = (id: string, now: JobNow | null): Track => {
    const t = was.get(id) ?? { is: 'job', id, lead, now, rest, x: NaN, y: NaN, X: 0, Y: 0, vis: m.alive ? 0 : 1, inside: 1 };
    return Object.assign(t, { lead, now, rest: now ? [] : rest });
  };
  return [...all.filter((j) => !rest.includes(j)).map((j) => track(JOB + j.key, j)), ...(rest.length ? [track(REST + lead.id, null)] : [])];
}

/* ---------- how it stands, and its words ---------- */

export type Way = JobNow['is'] | 'unknown'; // unknown: the engine is gone, and it was at work or asked
// Those without a line of their own have the tick only when nothing else is among them.
export const wayOf = (m: Model, t: Track): Way => (!t.now ? (t.rest.every((j) => j.is === 'finished' || j.is === 'merged') ? 'finished' : 'silent') : m.offline && goes(t.now) ? 'unknown' : t.now.is);
export const wordOf = (m: Model, t: Track): string => (!t.now ? '' : wayOf(m, t) === 'unknown' ? 'Not known' : t.now.word);
export const nameOf = (t: Track): string => t.now?.name ?? moreLine(t.rest).text;
// What it asks stands in the words of the card of its lead, where it is answered.
const asked = (s: string): string => s.replace(/^It wants to run([^:]*): /, 'Wants to run a command$1: ').replace(/^It wants /, 'Wants ');
export function doesIn(t: Track): { s: string; bad?: boolean }[] {
  const more = moreLine(t.rest);
  const does = t.now?.does ?? '';
  return (t.now ? [{ s: t.now.is === 'asks' ? asked(does) : does }] : [{ s: more.failed, bad: true }, { s: more.rest }]).filter((b) => b.s);
}
export const doesOf = (t: Track): string => doesIn(t).map((b) => b.s).join(' · ');
export const branchOf = ({ now }: Track): string => now?.branch ?? (now?.job.unnamed && !now.job.gone ? 'Its branch has no name yet' : '');
export const allOf = (c: Chat): JobNow[] => (c.jobs.length ? c.jobs.flatMap((t) => t.now ?? t.rest) : []);
export const atWorkIn = (m: Model, c: Chat): boolean => !m.offline && c.jobs.some((t) => t.now?.is === 'works');
// When those of its agents that gave no sign for long gave their last one.
export const silentIn = (m: Model, t: Track): number[] =>
  m.offline ? [] : (t.now?.agents ?? []).flatMap((a) => (a.state === 'working' && a.lastAt && m.now - Date.parse(a.lastAt) > one(m, 'silent') * MIN ? [Date.parse(a.lastAt)] : []));
export const failedIn = (c: Chat): number => allOf(c).filter((j) => j.is === 'failed').length;
// Those that he has not seen fail yet: only these count in a number of the whole map (Model.saw).
export const brokenIn = (m: Model, c: Chat): JobNow[] => (m.offline ? [] : allOf(c).filter((j) => j.is === 'failed' && !j.agents.some((a) => m.saw.has(a.id))));
export const brokenJobs = (m: Model): { id: string }[] => m.chats.flatMap((c) => brokenIn(m, c).map((j) => ({ id: JOB + j.key })));
export const liveIn = (c: Chat): number => c.agents.filter(isLive).length + c.jobs.reduce((n, t) => n + (t.now?.atWork ?? 0), 0);
// All of them in the row of their lead: "5 jobs: 3 at work, 1 finished, 1 failed". bad: red. joined: a comma stands before it, and no point.
export function leadsLine(m: Model, jobs: readonly JobNow[]): { s: string; bad?: boolean; joined?: boolean }[] {
  if (m.offline && jobs.some(goes)) return [{ s: `${jobs.length} ${jobs.length === 1 ? 'job' : 'jobs'}` }];
  const { text, failed, pulls } = jobsParts(jobs);
  return [...(text ? [{ s: text }] : []), ...(failed ? [{ s: failed, bad: true, joined: !!text }] : []), ...(pulls ? [{ s: pulls }] : [])];
}
// What a screen reader says of it, after its lead. lead: as that is called there.
export const readerOf = (m: Model, t: Track, lead = t.lead.name): string =>
  [nameOf(t), wordOf(m, t), doesOf(t), t.now?.pull?.text, `For ${lead}`].filter((s) => !!s).map((s) => s!.replace(/[.]$/, '')).join('. ');

/* ---------- its room, in px of the map ---------- */

export const [UP, DOWN] = [38, 62]; // of its ground, above the line and below it
const [STEP, LAST] = [116, 92]; // from one line to the next, and between two that stand for the others: half of each counts
type Box = readonly [x0: number, y0: number, x1: number, y1: number];
// How far the room of one goes up and down in its column: with the room between two (--m-gap) the lines stand STEP apart.
export const roomOf = (m: Model, t: Track): number => ((t.now ? STEP : LAST) * m.Z - level(m, 'gap')) / 2;
export const groundOf = (m: Model, t: Track, x = t.x, y = t.y): Box => [x - half(m), y - UP * m.Z, x + half(m), y + (t.now ? DOWN : UP) * m.Z];
