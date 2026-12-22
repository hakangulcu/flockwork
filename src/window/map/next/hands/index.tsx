// The new map as the app shows it: the painted one (wings), with what he can do on it by hand: the menus, and what stands on the
// card of a task that is ready.
import { useCallback, useEffect, useMemo, useState, type ReactNode, type Ref } from 'react';
import { createPortal } from 'react-dom';
import type { Id } from '../../../../shared/protocol';
import type { Run } from '../../../components/chat';
import { Menu } from '../../../components/parts';
import { useOpenTrail } from '../../../components/TrailButton';
import { mergeAsks, readyTasks, type Merges } from '../../../home';
import type { Thing } from '../../../side/thing';
import type { Connection } from '../../../state/client';
import { useMerges } from '../../../state/merges';
import type { TaskActs } from '../../taskItems';
import { overChat } from '../over/Over';
import { lastSaid, type OverActs } from '../over/state';
import { Wings, type WingsHandle, type WingsProps } from '../wings';
import { Ready } from './Ready';
import { leadOf, menuOf, type MenuOf } from './menu';

export type MapNextProps = Omit<WingsProps, 'ref' | 'wants' | 'onMenu' | 'keeps'> & {
  ref?: Ref<WingsHandle>;
  acts: OverActs & TaskActs;
  run: Run;
  conn: Connection;
  since: string; // when he looked last
  shows: boolean; // it is in front: only then git is asked what is ready
  onMerges(known: Merges): void;
};
type At = MenuOf & { x: number; y: number; from: HTMLElement | null };

export function MapNext({ ref, acts, run, conn, since, shows, onMerges, onOpen, ...map }: MapNextProps) {
  const { model } = acts;
  const openTrail = useOpenTrail();
  const [menu, setMenu] = useState<At | null>(null);
  const merges = useMerges(conn, useMemo(() => mergeAsks(model), [model]), shows && !model.offline, since);
  useEffect(() => void (merges.size && onMerges(merges)), [merges, onMerges]);
  // By the chat that leads it. The same map while it says the same.
  const now = readyTasks(model, merges).flatMap((r): [Id, Id][] => {
    const c = r.projectId === map.project && leadOf(model, r.taskId);
    return c ? [[c.id, r.taskId]] : [];
  });
  const ready = useMemo(() => new Map(now), [JSON.stringify(now)]); // eslint-disable-line react-hooks/exhaustive-deps
  const keeps = useMemo(() => new Set(ready.keys()), [ready]);

  const wants = (id: Id): ReactNode => {
    const over = overChat(acts, id);
    const t = model.task(ready.get(id) ?? null);
    if (!t) return over;
    return (
      <>
        {over}
        <Ready key={t.id} t={t} coder={model.chat(t.coderChatId)} said={over ? '' : lastSaid(model, id)} run={run} conn={conn} onTask={acts.onPickTask} />
      </>
    );
  };
  const onMenu = (what: Thing, at: { x: number; y: number }, from: HTMLElement | null) => {
    const show = (m: MenuOf) => setMenu({ ...m, ...at, from });
    const m = menuOf({ ...acts, onOpen, openTrail }, what, show);
    if (m) show(m);
  };
  const shut = useCallback((back: boolean) => {
    if (back) menu?.from?.focus({ preventScroll: true });
    setMenu(null);
  }, [menu]);
  return (
    <>
      <Wings ref={ref} {...map} onOpen={onOpen} wants={wants} onMenu={onMenu} keeps={keeps} />
      {menu && createPortal(<Menu key={menu.label} label={menu.label} at={menu} items={menu.items} onClose={shut} />, document.body)}
    </>
  );
}
