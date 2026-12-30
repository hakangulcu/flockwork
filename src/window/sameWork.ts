// Who else works on the same files, in one line each: for a task's panel and merge box, for a chat outside any task, and for Home.
import type { Chat, Id, SameWork, Task } from '../shared/protocol';
import { nameOf } from '../shared/says';
import { clock, type Model } from './model';
import type { Thing } from './side/thing';

const LINES = 3;
const NAMES = 3;

export interface SameWorkLine {
  key: string;
  text: string;
  files: string; // all that are known, for the tooltip
}

export function sameWorkOf(model: Model, of: Task | Chat): SameWorkLine[] {
  const mine = (model.app.sameWork ?? []).filter((s) => s.sides.some((x) => x.chatId === of.id || x.taskId === of.id));
  mine.sort((a, b) => Number(!!a.usual) - Number(!!b.usual) || b.fileCount - a.fileCount);
  const lines = mine.slice(0, LINES).map((s) => ({ key: s.id, text: words(model, of, s), files: s.files.join('\n') }));
  const more = mine.length - lines.length;
  if (more) lines.push({ key: 'more', text: `And ${more} more like ${more === 1 ? 'this' : 'these'}.`, files: '' });
  return lines;
}

function filesOf(s: SameWork): string {
  const names = s.files.slice(0, NAMES).map((f) => f.slice(f.lastIndexOf('/') + 1));
  const rest = s.fileCount - names.length;
  return `${names.join(', ')}${rest > 0 ? ` and ${rest} more` : ''}`;
}

function words(model: Model, of: Task | Chat, s: SameWork): string {
  const which = `${filesOf(s)}, since ${clock(s.since, model.now)}.`;
  const same = s.fileCount === 1 ? 'the same file' : `the same ${s.fileCount} files`;
  const chat = (x: SameWork['sides'][number]) => (x.chatId ? `“${model.named(x.chatId)?.name ?? 'A chat'}”` : 'A chat');
  if (s.kind === 'folder') return `${chat(s.sides[0])} and ${chat(s.sides[1])} write in the same folder at the same time: ${which}`;
  const other = s.sides.find((x) => x.chatId !== of.id && x.taskId !== of.id) ?? s.sides[0];
  if (s.kind === 'main' && other === s.sides[0]) return `${chat(other)} changed ${same} in the project's main folder: ${which}`;
  const name = model.task(other.taskId)?.name;
  return `${name ? `Branch ${name}` : 'A branch that is not in the app any more'}${other.chatId ? ` (${chat(other)})` : ''} changed ${same} and is not merged yet: ${which}`;
}

// The two of them, for one who is at neither: their names, what both did, and which of them opens. Null: one of them is not in the
// app any more.
export function pairOf(model: Model, s: SameWork): { names: string[]; says: string; projectId: Id; thing: Thing } | null {
  const sides = s.sides.map((x, i) => {
    if (s.kind === 'folder' || (s.kind === 'main' && !i)) {
      const chat = model.chat(x.chatId);
      return chat && { name: nameOf(chat), projectId: chat.projectId, thing: { kind: 'chat' as const, id: chat.id } };
    }
    const task = model.task(x.taskId);
    return task && { name: task.name, projectId: task.projectId, thing: { kind: 'task' as const, id: task.id } };
  });
  const [a, b] = sides;
  if (!a || !b) return null;
  const same = s.fileCount === 1 ? filesOf(s) : `the same ${s.fileCount} files: ${filesOf(s)}`;
  const says = {
    folder: `Both write in the same folder at the same time: ${filesOf(s)}.`,
    main: `Both changed ${same}. The first one did it in the main folder.`,
    tasks: `Both changed ${same}. Neither is merged yet.`,
  }[s.kind];
  return { names: [a.name, b.name], says, projectId: a.projectId, thing: a.thing };
}
