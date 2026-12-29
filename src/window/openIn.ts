// What the menus of a task and of a chat offer to open it in. The engine finds the folder, the program and the page itself.
import { useEffect, useState } from 'react';
import { opensAsFile } from '../shared/plain-file';
import type { Id, MergeCommits, OpenIn, OpenWith, Task, WindowCommandBody } from '../shared/protocol';
import type { Run } from './components/chat';
import type { MenuItem } from './components/parts';
import { shortPath } from './model';
import { useWork } from './verdict';

export interface OpenLine {
  key: string;
  label: string;
  title: string;
  onPick(): void;
}

const editorOf = (w: OpenWith | undefined): string | undefined => w?.editors.find((x) => x.id === w.editor)?.name;

// folder: null when there is none, as after Finish. link: from useLink.
export function openLines(w: OpenWith | undefined, run: Run, of: { taskId: Id } | { chatId: Id }, folder: string | null, link: string | null): OpenLine[] {
  if (!w) return [];
  const line = (what: OpenIn, label: string, title: string): OpenLine => ({ key: `open ${what}`, label, title, onPick: () => void run({ type: 'open_in', of, what }).catch(() => {}) });
  const [editor, terminal] = [editorOf(w), w.terminals.find((x) => x.id === w.terminal)?.name];
  return [
    ...(folder && editor ? [line('editor', `Open in ${editor}`, shortPath(folder))] : []),
    ...(folder ? [line('finder', 'Show in Finder', shortPath(folder))] : []),
    ...(folder && terminal ? [line('terminal', `Open in ${terminal}`, shortPath(folder))] : []),
    ...(link ? [line('github', 'Open on GitHub', link)] : []),
  ];
}

// A changed file, by its place in the list that shows it. One that an editor could take for a project is shown in Finder.
export function fileLine(w: OpenWith | undefined, run: (body: WindowCommandBody) => Promise<unknown>, taskId: Id, name: string, file: { at: MergeCommits; no: number }): OpenLine | null {
  if (!w) return null;
  const editor = opensAsFile(name) ? editorOf(w) : undefined;
  const what = editor ? 'editor' : 'finder';
  return { key: what, label: editor ? `Open in ${editor}` : 'Show in Finder', title: name, onPick: () => void run({ type: 'open_in', of: { taskId }, what, file }).catch(() => {}) };
}

// The menu of a task with these lines in it. They come last: one that comes or goes while it is open moves no other.
export const withOpen = (items: readonly MenuItem[], opens: readonly MenuItem[]): MenuItem[] => [...items, ...(items.length && opens.length ? (['line'] as const) : []), ...opens];

// The page of a task's branch once it is pushed. Asked again when the task changes, or `again` does, and when the window gets
// the focus: a chat or the user may have pushed it.
export function useLink(run: Run, t: Task | undefined, again: unknown): string | null {
  const [link, setLink] = useState<string | null>(null);
  const work = useWork(t);
  // Of one of two only the page of a pull request that is open already: the other page starts a new one.
  const id = t?.branch && (!t.pair || (t.pull && !t.pull.merged)) ? t.id : null;
  useEffect(() => {
    if (!id) return setLink(null);
    let gone = false;
    const look = () =>
      void run({ type: 'get_link', taskId: id }, false).then(
        (x) => gone || setLink(x as string | null),
        () => {}, // no line then
      );
    look();
    window.addEventListener('focus', look);
    return () => {
      gone = true;
      window.removeEventListener('focus', look);
    };
  }, [run, id, work, again]);
  return link;
}
