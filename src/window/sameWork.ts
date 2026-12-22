// Who else works on the same files, in one line each: for a task's panel and merge box, and for a chat outside any task.
import type { Chat, SameWork, Task } from '../shared/protocol';
import { clock, type Model } from './model';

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

function words(model: Model, of: Task | Chat, s: SameWork): string {
  const names = s.files.slice(0, NAMES).map((f) => f.slice(f.lastIndexOf('/') + 1));
  const rest = s.fileCount - names.length;
  const today = new Date(s.since).toDateString() === new Date(model.now).toDateString();
  const day = today ? '' : `${new Date(s.since).toLocaleDateString('en', { weekday: 'short', day: 'numeric', month: 'short' })}, `;
  const which = `${names.join(', ')}${rest > 0 ? ` and ${rest} more` : ''}, since ${day}${clock(s.since)}.`;
  const same = s.fileCount === 1 ? 'the same file' : `the same ${s.fileCount} files`;
  const chat = (x: SameWork['sides'][number]) => (x.chatId ? `“${model.named(x.chatId)?.name ?? 'A chat'}”` : 'A chat');
  if (s.kind === 'folder') return `${chat(s.sides[0])} and ${chat(s.sides[1])} write in the same folder at the same time: ${which}`;
  const other = s.sides.find((x) => x.chatId !== of.id && x.taskId !== of.id) ?? s.sides[0];
  if (s.kind === 'main' && other === s.sides[0]) return `${chat(other)} changed ${same} in the project's main folder: ${which}`;
  return `Task ${model.task(other.taskId)?.name ?? 'that is gone'}${other.chatId ? ` (${chat(other)})` : ''} changed ${same} and is not merged yet: ${which}`;
}
