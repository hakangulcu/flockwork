// "Sort into tasks…" in the demo: no model is asked. The tasks are invented, by words in the names of the chats.
import type { AppState, Id, SortProposal, Sorting, SortLeftOut } from '../../shared/protocol';
import { looseIn } from '../map/next/hands/inNone';
import { Model } from '../model';

const TASKS: [name: string, words: RegExp][] = [
  ['AWS costs', /bill of|cost|picture|server/i],
  ['AI pipeline', /text|model/i],
  ['Checkout faults', /gift|tax|checkout|bank/i],
  ['Delivery', /deliver|address/i],
  ['Refunds', /refund/i],
  ['Words and letters', /letter|mail|word/i],
  ['Search', /search|title|sort/i],
];

export function demoSorts(app: AppState, projectId: Id): { sorting: Sorting; propose(): SortProposal } {
  const project = app.projects.find((p) => p.id === projectId)!;
  const all = looseIn(new Model(app, {}, new Set(), Date.now()), project, app.tasks);
  const apart = (id: Id) => !!app.setup?.accounts[id]?.separate;
  const by = app.accounts.find((a) => a.provider === 'claude' && !apart(a.id));
  const read = all.filter((c) => !apart(c.accountId));
  const leftOut = [...new Set(all.filter((c) => apart(c.accountId)).map((c) => c.accountId))].map((accountId): SortLeftOut => ({ accountId, chats: all.filter((c) => c.accountId === accountId).length, separate: true }));
  const seen = { leftOut, more: 0 };
  const sorting: Sorting = !by ? { can: false, says: 'It needs a Claude account: the app asks a small Claude model.', ...seen } : read.length < 2 ? { can: false, few: true, says: 'There are fewer than two chats to sort.', ...seen } : { can: true, accountId: by.id, model: 'Haiku', chats: read.length, ...seen };
  return {
    sorting,
    propose: () => {
      const taken = new Set<Id>();
      const tasks = TASKS.flatMap(([name, words]) => {
        const chats = read.filter((c) => !taken.has(c.id) && words.test(c.name)).map((c) => c.id);
        const groupId = project.groups?.find((g) => g.name === name)?.id ?? null;
        if (chats.length < (groupId ? 1 : 2)) return [];
        chats.forEach((id) => taken.add(id));
        return [{ groupId, name, chats }];
      }).sort((a, b) => Number(!a.groupId) - Number(!b.groupId));
      return { at: new Date().toISOString(), accountId: by!.id, model: 'Haiku', read: read.length, tasks, rest: read.filter((c) => !taken.has(c.id)).map((c) => c.id), ...seen };
    },
  };
}
