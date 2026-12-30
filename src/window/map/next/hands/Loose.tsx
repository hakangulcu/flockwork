// Tasks that no chat stands for on the map, under its head: those that a chat suggested, which wait for him, and open ones
// without a chat.
import type { Id, Task } from '../../../../shared/protocol';
import { suggestedWait } from '../../../counts';
import type { Model } from '../../../model';
import { taskItems, type TaskActs } from '../../taskItems';
import type { MenuOf } from './menu';

export function Loose({ model, project, acts, onMenu }: { model: Model; project: Id; acts: TaskActs; onMenu(m: MenuOf, at: { x: number; y: number }, from: HTMLElement | null): void }) {
  const here = model.tasks.filter((t) => t.projectId === project);
  const offers = here.filter((t) => t.status === 'suggested');
  const bare = here.filter((t) => t.status === 'open' && !model.chats.some((c) => c.taskId === t.id));
  const ofTask = (t: Task): MenuOf => ({ label: `More of ${t.name}`, items: t.status === 'suggested' ? taskItems(acts, t, []).slice(0, 1) : taskItems(acts, t, []) });
  const under = (el: HTMLElement) => ({ x: el.getBoundingClientRect().left, y: el.getBoundingClientRect().bottom + 6 });
  const link = (all: readonly Task[], words: string, asks?: 'asks') => {
    const list = (then: (t: Task) => void): MenuOf => ({ label: words, items: all.map((t) => ({ label: t.name, title: asks ? 'Suggested' : 'Without a chat', onPick: () => then(t) })) });
    return (
      <button
        className="c-link"
        data-is={asks}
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
  };
  return (
    <>
      {offers.length > 0 && link(offers, suggestedWait(offers.length, 'branch'), 'asks')}
      {bare.length > 0 && link(bare, `${bare.length} ${bare.length === 1 ? 'branch' : 'branches'} without a chat`)}
    </>
  );
}
