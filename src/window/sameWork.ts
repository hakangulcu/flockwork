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
  return `Task ${model.task(other.taskId)?.name ?? 'that is gone'}${other.chatId ? ` (${chat(other)})` : ''} changed ${same} and is not merged yet: ${which}`;
}

// The two of them in one line, for one who is at neither: that line, what stands under it, and which of the two opens. Null: one
// of them is not in the app any more.
export function pairOf(model: Model, s: SameWork, short = (name: string) => name): { text: string; small: string; projectId: Id; thing: Thing } | null {
  const sides = s.sides.map((x, i) => {
    const chat = s.kind === 'folder' || (s.kind === 'main' && !i) ? model.chat(x.chatId) : undefined;
    const task = chat ? undefined : model.task(x.taskId);
    if (chat) return { name: `“${short(nameOf(chat))}”`, projectId: chat.projectId, thing: { kind: 'chat' as const, id: chat.id } };
    return task && { name: short(task.name), projectId: task.projectId, thing: { kind: 'task' as const, id: task.id } };
  });
  const [a, b] = sides;
  if (!a || !b) return null;
  const files = filesOf(s);
  const one = s.fileCount === 1;
  const { projectId, thing } = a;
  if (s.kind === 'folder') return { text: `${a.name} and ${b.name} write in the same folder at the same time`, small: files, projectId, thing };
  if (s.kind === 'main') return { text: `${a.name} changed ${one ? files : `${s.fileCount} files`} in the main folder, and ${b.name} changed ${one ? 'it' : 'them'} too`, small: one ? '' : files, projectId, thing };
  return { text: `${a.name} and ${b.name} both changed ${one ? files : `the same ${s.fileCount} files`}`, small: `${one ? '' : `${files} · `}Neither is merged yet`, projectId, thing };
}
