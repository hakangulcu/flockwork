// Night mode in words: what the question says before he turns it on, what stands on Home in the morning, and what it did. Pure.
import { MORE_AGENTS, GO_ON, RING_GO_ON, type Chat, type Id, type IsoTime, type LetGo, type Task } from '../shared/protocol';
import { permissionRank } from '../shared/local';
import { nameOf } from '../shared/says';
import { countOf } from './counts';
import { clock, isWorking, type Model } from './model';
import { dayOf } from './projects/columns';

export const nightOn = (model: Model): boolean => !!model.app.night?.since;

// The line that turns it on, which asks first, or off, which does it at once.
export const nightLine = (on: boolean): string => (on ? 'Turn off Night mode' : 'Night mode…');

// "23:40", "yesterday, 23:40", "Tuesday, 23:40"
function when(at: IsoTime, now: number): string {
  const day = dayOf(at, now, clock);
  return day === clock(at) ? day : `${day === 'Yesterday' ? 'yesterday' : day}, ${clock(at)}`;
}
export const nightHint = (model: Model): string => `Since ${when(model.app.night!.since!, model.now)}. Chats go on without the app's questions, and the Mac stays awake while one works.`;

// The Mac stays awake for this too: a chat stands at its limit and goes on after the reset, which somebody has named and which is
// not days away. A minute longer, as no chat works yet at the reset itself.
const AWAKE_MS = 12 * 60 * 60_000;
export const waitsForReset = (model: Model): boolean =>
  model.chats.some((c) => {
    const at = c.state === 'account_limit' && model.live(c) && model.goesOnAtNight(c) ? model.limitReset(c) : null;
    const left = at ? Date.parse(at) - model.now : Infinity;
    return left > -60_000 && left <= AWAKE_MS;
  });

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : one.endsWith('ch') ? 'es' : 's'}`;
const BRAKES = [GO_ON, RING_GO_ON, MORE_AGENTS];
const NAMES = 3;

// The chats that can stop for a permission in the night: those that the app runs itself, and that are not in Auto. works: who of
// them does now, each to be opened. more: how many beyond these.
export function notInAuto(model: Model): { says: string; works: Chat[]; more: number } | null {
  const all = model.chats.filter((c) => model.live(c) && !c.found && !c.openElsewhere);
  if (!all.length) return null;
  const can = all.filter((c) => permissionRank(c.permissionMode) < permissionRank('auto'));
  if (!can.length) return { says: 'Every chat is in Auto.', works: [], more: 0 };
  const works = can.filter(isWorking);
  const now = !works.length ? '' : can.length === 1 ? ' It works now: ' : ` ${works.length} of them ${works.length === 1 ? 'works' : 'work'} now: `;
  return { says: `${many(can.length, 'chat')} ${can.length === 1 ? 'is' : 'are'} not in Auto and can stop for a permission.${now}`, works: works.slice(0, NAMES), more: Math.max(0, works.length - NAMES) };
}

// What asks him now and is not let go on. Not the chats that only a brake holds.
export function stillWaits(model: Model): string {
  const { asks, tasks } = countOf(model);
  const held = (c: Chat) => {
    const { open, asks } = model.infoOf(c);
    return !!open.length && open.every((p) => BRAKES.includes(p.tool)) && !asks.length && !c.needs?.length;
  };
  const chats = asks.filter((c) => !held(c)).length;
  const what = [chats && many(chats, 'chat'), tasks.length && many(tasks.length, 'suggested branch')].filter(Boolean);
  return what.length ? `${what.join(' and ')} ${chats + tasks.length === 1 ? 'waits' : 'wait'} for you now, and will still wait in the morning.` : '';
}

// Under the title of Home while it is on, from the first time that he comes back. lookedAt: when he last had the window in front.
export function morning(model: Model, lookedAt: string): string {
  const { since, asks = 0 } = model.app.night ?? {};
  if (!since || model.offline || lookedAt < since) return '';
  const tasks = model.app.tasks.filter((t) => t.night?.did === 'started' && t.night.at >= since).length;
  const asked = asks ? `asked you ${many(asks, 'time')}` : 'asked you nothing';
  return [
    `Night mode is on since ${when(since, model.now)}.`,
    tasks && `It started ${many(tasks, 'suggested branch')}.`,
    (asks || !tasks) && `Without it, the app would ${tasks ? 'also have' : 'have'} ${asked}.`,
  ].filter(Boolean).join(' ');
}

// In place of what a Start does: why a task that was suggested while it was on waits all the same.
export function notStarted({ night }: Pick<Task, 'night'>): string {
  if (night?.did === 'outside') return 'Night mode did not start it, because its words came from outside this Mac.';
  if (night?.did === 'held') return `Night mode did not start it: ${night.why ?? 'the app does not know why'}.`;
  return night?.did === 'failed' ? `Night mode could not start it: ${(night.why ?? '').replace(/[.\s]+$/, '')}.` : '';
}

// Who wrote to each other, always in the same order.
export function whoOf(model: Model, { chatIds }: LetGo, cut: (name: string) => string = (x) => x): string[] {
  const at = (id: Id) => (model.app.chats.findIndex((c) => c.id === id) + 1 || Infinity);
  return [...chatIds].sort((a, b) => at(a) - at(b) || a.localeCompare(b)).map((id) => {
    const c = model.named(id);
    return c ? cut(nameOf(c)) : 'a closed chat';
  });
}

// Night mode let this chat go on where a brake held it, and nothing came from it since. When that was.
export function letGoOn(model: Model, chatId: Id): IsoTime | null {
  const lines = model.linesOf(chatId);
  const n = lines.findLastIndex(({ item }) => item.type === 'permission_closed' && item.by === 'night');
  return n < 0 || lines.slice(n + 1).some(({ item }) => ['assistant_text', 'thinking', 'tool_call', 'turn_end', 'user_text', 'permission_request'].includes(item.type)) ? null : lines[n]!.at;
}
export const LET_GO_ON = 'Night mode let it go on.';
