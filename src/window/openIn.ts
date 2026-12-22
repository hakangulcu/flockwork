// What the menus of a task and of a chat offer to open it in. The engine finds the folder, the program and the page itself.
import { useEffect, useState } from 'react';
import type { Id, OpenIn, OpenWith, Task } from '../shared/protocol';
import type { Run } from './components/chat';
import { shortPath } from './model';

export interface OpenLine {
  key: string;
  label: string;
  title: string;
  onPick(): void;
}

export const editorOf = (w: OpenWith | undefined): string | undefined => w?.editors.find((x) => x.id === w.editor)?.name;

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

// The page of a task's branch once it is pushed. Asked again when the task changes, or `again` does, and when the window gets
// the focus: a chat or the user may have pushed it.
export function useLink(run: Run, t: Task | undefined, again: unknown): string | null {
  const [link, setLink] = useState<string | null>(null);
  const id = t?.branch ? t.id : null;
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
  }, [run, id, t, again]);
  return link;
}
