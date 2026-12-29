// The words under the name of what is open: who is around it, and since when. Each that names somebody is a way to go there. Pure.
import { isPresent, nameOf } from '../../shared/says';
import type { Chat, ChatAgent, Id, IsoTime, Watched } from '../../shared/protocol';
import { buildsOf, pairOf, pairThing, whoBuilds } from '../both/words';
import { besideJobs, jobsIn } from '../calm/jobs';
import { clockOf, lasted } from '../calm/parts';
import { foundPlace, type Model } from '../model';
import type { Thing } from './thing';

export interface Word {
  key: string;
  text: string;
  to?: Thing;
  is?: 'failed';
}

export const SILENT_MS = 6 * 60_000;
const NAMED = 2; // of those that it leads or writes with; the rest is a number

// all: the agents of its chat. One that waits for its own agents is as silent as they are.
export function lastSign(a: ChatAgent, all: readonly ChatAgent[] = []): IsoTime {
  let at = a.lastAt ?? a.wokenAt ?? a.startedAt;
  const below = new Set([a.id]);
  for (let n = 0; n < below.size; ) {
    n = below.size;
    for (const x of all) if (x.state === 'working' && x.parentId && below.has(x.parentId) && !below.has(x.id)) (below.add(x.id), (at = [at, x.lastAt ?? x.startedAt].sort()[1]!));
  }
  return at;
}
export const isSilent = (a: ChatAgent, now: number, all?: readonly ChatAgent[]): boolean => a.state === 'working' && now - Date.parse(lastSign(a, all)) >= SILENT_MS;
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

// Its project, its task, and where it runs: beside the account.
export function placeOf(model: Model, c: Chat): string {
  const place = c.closedAt ? 'closed' : c.found || c.openElsewhere ? `in ${foundPlace(c)}` : null;
  return [model.project(c.projectId)?.name, model.task(c.taskId)?.name, place].filter(Boolean).join(' · ');
}

function originOf(model: Model, c: Chat): Word[] {
  const up = model.chat(c.parentId) ?? model.named(c.startedBy?.chatId);
  const name = up ? nameOf(up) : c.startedBy?.name;
  return name ? [{ key: 'up', text: `Works for ${name}`, ...(up && model.chat(up.id) ? { to: { kind: 'chat' as const, id: up.id } } : {}) }] : [];
}

// For whom it works, whom it leads, its agents by how it stands with them, and with whom it writes.
export function aroundOf(model: Model, c: Chat): Word[] {
  const kids = model.chats.filter((k) => k.id !== c.id && (k.parentId === c.id || (!k.parentId && k.startedBy?.chatId === c.id)));
  const agents = c.agents ?? [];
  const { stand = [], more = [] } = jobsIn(model).get(c.id) ?? {};
  const jobs = [...stand, ...more];
  const beside = besideJobs(model, c); // as on the pages: those of a job stand with it. What failed or is silent is never left out
  // Its name stays true when they go on: how it stands with them says the line below it.
  const team = (key: string, of: ChatAgent[], text: string): Word[] => (of.length ? [{ key, text, to: { kind: 'team', chatId: c.id, name: many(of.length, 'agent'), agentIds: of.map((a) => a.id) } }] : []);
  const [work, done, stopped] = (['working', 'done', 'stopped'] as const).map((s) => beside.filter((a) => a.state === s)) as [ChatAgent[], ChatAgent[], ChatAgent[]];
  const failed = agents.filter((a) => a.state === 'failed');
  const silent = agents.filter((a) => isSilent(a, model.now, agents));
  const near = new Set([c.id, ...kids.map((k) => k.id), c.parentId, c.startedBy?.chatId]);
  const talks = lettersWith(model, c.id);
  const pair = pairOf(model, model.task(c.taskId))?.find((t) => whoBuilds(t) === c.id);
  return [
    ...originOf(model, c),
    ...(pair ? [{ key: 'builds', text: buildsOf(pair.pair), to: { kind: 'task' as const, id: pair.id } }, { key: 'pair', text: 'Side by side', to: pairThing(pair) }] : []),
    ...some(kids.map((k): Word => ({ key: k.id, text: nameOf(k), to: { kind: 'chat', id: k.id } })), 'Leads '),
    ...(jobs.length ? [{ key: 'jobs', text: jobs.length === 1 ? '1 job' : `All ${jobs.length} jobs`, to: { kind: 'jobs' as const, chatId: c.id } }] : []),
    ...team('work', work, `${many(work.length, 'agent')} at work`),
    ...(silent.length ? [{ key: 'silent', text: `${silent.length} silent`, to: { kind: 'silent' as const, chatId: c.id } }] : []),
    ...(failed.length ? [{ key: 'failed', text: `${failed.length} failed`, ...(failed.some((a) => isPresent(c, a)) ? { is: 'failed' as const } : {}), to: { kind: 'failed' as const, chatId: c.id } }] : []),
    ...team('done', done, `${done.length} finished`),
    ...team('stopped', stopped, `${stopped.length} stopped`),
    ...(c.agentsMore ? team('ended', agents, `${c.agentsMore} more ended today`) : []),
    ...some(
      [...talks].sort((a, b) => Number(near.has(b.id)) - Number(near.has(a.id)) || b.lastAt.localeCompare(a.lastAt)).map(({ id, n }): Word => ({ key: `talk ${id}`, text: `${many(n, 'message')} with ${nameOf(model.named(id)!)}`, to: { kind: 'talk', a: c.id, b: id } })),
    ),
  ];
}

function some(words: Word[], before = ''): Word[] {
  const shown = words.slice(0, words.length === NAMED + 1 ? NAMED + 1 : NAMED);
  const left = words.length - shown.length;
  return [...shown.map((w, i) => (i ? w : { ...w, text: before + w.text })), ...(left ? [{ key: `${before}more`, text: `${left} more` }] : [])];
}

// Where one of Chat.watched shows: the agent whose it is, as long as it is listed, or the line in the chat.
export function watchedAt(c: Chat, w: Watched): Thing {
  const a = w.agent && c.agents?.find((x) => x.callId === w.agent!.callId);
  return a ? { kind: 'agent', chatId: c.id, agentId: a.id } : { kind: 'chat', id: c.id, seq: w.seq };
}

// With whom a chat wrote letters, and how many.
export const lettersWith = (model: Model, id: Id): { id: Id; n: number; lastAt: IsoTime }[] =>
  model.app.pairs.flatMap((p) => {
    const other = p.a === id ? p.b : p.b === id ? p.a : null;
    const n = (p.sent ?? 0) + (p.got ?? 0);
    return other && n && model.named(other) ? [{ id: other, n, lastAt: p.lastAt ?? '' }] : [];
  });

// '' for today, else "yesterday" or "12 Dec".
export function dayOf(at: IsoTime, now: number): string {
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86_400_000);
  return days <= 0 ? '' : days === 1 ? 'yesterday' : new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}
export const whenAt = (at: IsoTime, now: number): string => `${dayOf(at, now)} ${clockOf(at)}`.trim();

// "At work for 37 min, silent since 13:28", "Finished yesterday at 13:40, after 12 min".
export function standsOf(a: ChatAgent, now: number, all?: readonly ChatAgent[]): string {
  const from = Date.parse(a.wokenAt ?? a.startedAt);
  if (a.state === 'working') return `At work for ${lasted(now - from)}${isSilent(a, now, all) ? `, silent since ${whenAt(lastSign(a, all), now)}` : ''}`;
  const how = { done: 'Finished', failed: 'Failed', stopped: 'Stopped' }[a.state];
  return a.endedAt ? `${[how, dayOf(a.endedAt, now), 'at', clockOf(a.endedAt)].filter(Boolean).join(' ')}, after ${lasted(Date.parse(a.endedAt) - from)}` : how;
}
