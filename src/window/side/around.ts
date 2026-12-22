// The words under the name of what is open: who is around it, and since when. Each that names somebody is a way to go there. Pure.
import { nameOf } from '../../shared/says';
import type { Chat, ChatAgent, Id, IsoTime } from '../../shared/protocol';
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

export const lastSign = (a: ChatAgent): IsoTime => a.lastAt ?? a.wokenAt ?? a.startedAt;
export const isSilent = (a: ChatAgent, now: number): boolean => a.state === 'working' && now - Date.parse(lastSign(a)) >= SILENT_MS;
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

// Its project, its task, and where it runs: beside the account.
export function placeOf(model: Model, c: Chat): string {
  const place = c.closedAt ? 'closed' : c.found || c.openElsewhere ? `in ${foundPlace(c, 'your')}` : null;
  return [model.project(c.projectId)?.name, model.task(c.taskId)?.name, place].filter(Boolean).join(' · ');
}

function originOf(model: Model, c: Chat): Word[] {
  const up = model.chat(c.parentId) ?? model.named(c.startedBy?.chatId);
  const name = up ? nameOf(up) : c.startedBy?.name;
  return name ? [{ key: 'up', text: `For ${name}`, ...(up && model.chat(up.id) ? { to: { kind: 'chat' as const, id: up.id } } : {}) }] : [];
}

// For whom it works, whom it leads, its agents by how it stands with them, and with whom it writes.
export function aroundOf(model: Model, c: Chat): Word[] {
  const kids = model.chats.filter((k) => k.id !== c.id && (k.parentId === c.id || (!k.parentId && k.startedBy?.chatId === c.id)));
  const agents = c.agents ?? [];
  const team = (key: string, name: string, of: ChatAgent[], text: string): Word[] => (of.length ? [{ key, text, to: { kind: 'team', chatId: c.id, name, agentIds: of.map((a) => a.id) } }] : []);
  const [work, done, stopped, failed] = (['working', 'done', 'stopped', 'failed'] as const).map((s) => agents.filter((a) => a.state === s)) as [ChatAgent[], ChatAgent[], ChatAgent[], ChatAgent[]];
  const silent = work.filter((a) => isSilent(a, model.now));
  const near = new Set([c.id, ...kids.map((k) => k.id), c.parentId, c.startedBy?.chatId]);
  const talks = lettersWith(model, c.id);
  return [
    ...originOf(model, c),
    ...some(kids.map((k): Word => ({ key: k.id, text: nameOf(k), to: { kind: 'chat', id: k.id } })), 'Leads '),
    ...team('work', `${many(work.length, 'agent')} at work`, work, `${many(work.length, 'agent')} at work`),
    ...(silent.length ? [{ key: 'silent', text: `${silent.length} silent`, to: { kind: 'silent' as const, chatId: c.id } }] : []),
    ...(failed.length ? [{ key: 'failed', text: `${failed.length} failed`, is: 'failed' as const, to: { kind: 'failed' as const, chatId: c.id } }] : []),
    ...team('done', `${done.length} finished`, done, `${done.length} finished`),
    ...team('stopped', `${stopped.length} stopped`, stopped, `${stopped.length} stopped`),
    ...some(
      [...talks].sort((a, b) => Number(near.has(b.id)) - Number(near.has(a.id)) || b.lastAt.localeCompare(a.lastAt)).map(({ id, n }): Word => ({ key: `talk ${id}`, text: `${many(n, 'letter')} with ${nameOf(model.named(id)!)}`, to: { kind: 'talk', a: c.id, b: id } })),
    ),
  ];
}

function some(words: Word[], before = ''): Word[] {
  const shown = words.slice(0, words.length === NAMED + 1 ? NAMED + 1 : NAMED);
  const left = words.length - shown.length;
  return [...shown.map((w, i) => (i ? w : { ...w, text: before + w.text })), ...(left ? [{ key: `${before}more`, text: `${left} more` }] : [])];
}

// With whom a chat wrote letters, and how many.
export const lettersWith = (model: Model, id: Id): { id: Id; n: number; lastAt: IsoTime }[] =>
  model.app.pairs.flatMap((p) => {
    const other = p.a === id ? p.b : p.b === id ? p.a : null;
    const n = (p.sent ?? 0) + (p.got ?? 0);
    return other && n && model.named(other) ? [{ id: other, n, lastAt: p.lastAt ?? '' }] : [];
  });

// "At work for 37 min, last sign 13:28", "Finished at 13:40, after 12 min".
export function standsOf(a: ChatAgent, now: number): string {
  const from = Date.parse(a.wokenAt ?? a.startedAt);
  if (a.state === 'working') return `At work for ${lasted(now - from)}${isSilent(a, now) ? `, no sign since ${clockOf(lastSign(a))}` : ''}`;
  const how = { done: 'Finished', failed: 'Failed', stopped: 'Stopped' }[a.state];
  return a.endedAt ? `${how} at ${clockOf(a.endedAt)}, after ${lasted(Date.parse(a.endedAt) - from)}` : how;
}
