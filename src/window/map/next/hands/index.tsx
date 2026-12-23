// The new map as the app shows it: the painted one (wings), with what he can do on it by hand: the menus, and what stands on the
// card of a task that is ready, moving and groups (useHands), and the tasks without a chat.
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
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
import { inShort, overChat } from '../over/Over';
import { lastSaid, type OverActs } from '../over/state';
import { Wings, type WingsHandle, type WingsProps } from '../wings';
import { Loose } from './Loose';
import { taskAsk } from '../../../trust';
import { Ready } from './Ready';
import { leadOf, menuOf, type MenuOf } from './menu';
import { useHands } from './useHands';
import './hands.css';

export type MapNextProps = Omit<WingsProps, 'ref' | 'wants' | 'wantsInShort' | 'onMenu' | 'keeps' | 'arranged' | 'onDrop' | 'onGroup' | 'tools' | 'more' | 'children'> & {
  ref?: Ref<MapHandle>;
  acts: OverActs & TaskActs;
  run: Run;
  conn: Connection;
  since: string; // when he looked last
  shows: boolean; // it is in front: only then git is asked what is ready
  onMerges(known: Merges): void;
  onUndoable(text: string, undo: () => Promise<boolean>): () => void; // says that something is done, with Undo beside it, and returns what takes these words away
};
export interface MapHandle extends WingsHandle {
  undo(): void; // the last thing he moved or grouped here
}
type At = MenuOf & { x: number; y: number; from: HTMLElement | null };

export function MapNext({ ref, acts, run, conn, since, shows, onMerges, onUndoable, onOpen, ...map }: MapNextProps) {
  const { model } = acts;
  const wings = useRef<WingsHandle>(null);
  const hands = useHands(model, map.project, run, wings, onUndoable);
  const undo = useRef(hands.undo);
  undo.current = hands.undo;
  useImperativeHandle(ref, () => ({ ...wings.current!, undo: () => undo.current() }), [map.project]);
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
  const { arranged } = hands.props;
  const keeps = useMemo(() => new Set([...ready.keys(), ...(arranged ? [...arranged.places.keys(), ...arranged.groups.flatMap((g) => g.chats)] : [])]), [ready, arranged]);

  const wants = (id: Id, folded: boolean): ReactNode => {
    const over = overChat(acts, id, folded);
    const t = model.task(ready.get(id) ?? null);
    if (!t || folded) return over;
    return (
      <>
        {over}
        <Ready key={t.id} t={t} coder={model.chat(t.coderChatId)} said={over ? '' : lastSaid(model, id)} run={run} may={!taskAsk(model, model.project(t.projectId))} conn={conn} onTask={acts.onPickTask} />
      </>
    );
  };
  const onMenu = (what: Thing, at: { x: number; y: number }, from: HTMLElement | null) => {
    const show = (m: MenuOf) => setMenu({ ...m, ...at, from });
    const m = menuOf({ ...acts, onOpen, openTrail, moves: hands.moves }, what, show);
    if (m) show(m);
  };
  const onGroup = (id: Id, at: { x: number; y: number }, from: HTMLElement | null) => {
    const m = hands.ofGroup(id);
    if (m) setMenu({ ...m, ...at, from });
  };
  const more = <Loose model={model} project={map.project} acts={acts} onMenu={(m, at, from) => setMenu({ ...m, ...at, from })} />;
  const shut = useCallback((back: boolean) => {
    if (back) menu?.from?.focus({ preventScroll: true });
    setMenu(null);
  }, [menu]);
  return (
    <>
      <Wings ref={wings} {...map} {...hands.props} onOpen={onOpen} wants={wants} wantsInShort={(id) => inShort(acts, id)} onMenu={onMenu} onGroup={onGroup} keeps={keeps} more={more} />
      {menu && createPortal(<Menu key={menu.label} label={menu.label} at={menu} items={menu.items} onClose={shut} />, document.body)}
    </>
  );
}
