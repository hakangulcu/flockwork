// Tasks that no chat stands for on the map, under its head: open ones without a chat, and those that a chat suggested.
import type { Id, Task } from '../../../../shared/protocol';
import type { Model } from '../../../model';
import { taskItems, type TaskActs } from '../../taskItems';
import type { MenuOf } from './menu';

export function Loose({ model, project, acts, onMenu }: { model: Model; project: Id; acts: TaskActs; onMenu(m: MenuOf, at: { x: number; y: number }, from: HTMLElement | null): void }) {
  const all = model.tasks.filter((t) => t.projectId === project && (t.status === 'suggested' || (t.status === 'open' && !model.chats.some((c) => c.taskId === t.id))));
  if (!all.length) return null;
  const offers = all.filter((t) => t.status === 'suggested').length;
  const bare = all.length - offers;
  const words = [bare && `${bare} ${bare === 1 ? 'task' : 'tasks'} without a chat`, offers && `${offers} suggested`].filter(Boolean).join(' · ');
  const ofTask = (t: Task): MenuOf => ({ label: `More of ${t.name}`, items: t.status === 'suggested' ? taskItems(acts, t, []).slice(0, 1) : taskItems(acts, t, []) });
  const list = (then: (t: Task) => void): MenuOf => ({ label: words, items: all.map((t) => ({ label: t.name, title: t.status === 'suggested' ? 'Suggested' : 'Without a chat', onPick: () => then(t) })) });
  const under = (el: HTMLElement) => ({ x: el.getBoundingClientRect().left, y: el.getBoundingClientRect().bottom + 6 });
  return (
    <button
      className="c-link"
      title={all.map((t) => t.name).join('\n')}
      onClick={(e) => (all.length === 1 ? acts.onPickTask(all[0]!.id) : onMenu(list((t) => acts.onPickTask(t.id)), under(e.currentTarget), e.currentTarget))}
      onContextMenu={(e) => {
        e.preventDefault();
        const [at, from] = [under(e.currentTarget), e.currentTarget];
        const show = (t: Task) => onMenu(ofTask(t), at, from);
        if (all.length === 1) show(all[0]!);
        else onMenu(list(show), at, from);
      }}
    >
      {words}
    </button>
  );
}
