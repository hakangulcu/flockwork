// The new map as the app shows it: the painted one (wings), with what he can do on it by hand: the menus, and what stands on the
// card of a task that is ready or suggested, moving and groups (useHands), and the tasks without a chat.
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type Ref } from 'react';
import { createPortal } from 'react-dom';
import type { BranchLook, Id, Task } from '../../../../shared/protocol';
import { chatSays } from '../../../../shared/says';
import type { Run } from '../../../components/chat';
import { countOf, seenFailures } from '../../../counts';
import { foundIn, signOf } from '../../../home-new/brought';
import { Menu } from '../../../components/parts';
import { useOpenTrail } from '../../../components/TrailButton';
import { mergeAsks, readyTasks, verdictsOf, type Merges } from '../../../home';
import { sortNow } from '../../../side/sorting';
import { looksIn, type Thing } from '../../../side/thing';
import type { Connection } from '../../../state/client';
import { useMerges } from '../../../state/merges';
import { onLookOpened, openedLooks } from '../../../state/opened';
import { loudIn, newLooks, wordsIn } from '../../../told';
import type { TaskActs } from '../../taskItems';
import { inShort, overChat } from '../over/Over';
import { lastSaid, type OverActs } from '../over/state';
import { Wings, type WingsHandle, type WingsProps } from '../wings';
import type { Told } from '../wings/model';
import { Loose } from './Loose';
import { Offer, offersBy, type Offers } from './Offer';
import type { Model } from '../../../model';
import { LooksWait } from '../../../components/Trust';
import { looksAsk, taskAsk, type TrustAsk } from '../../../trust';
import { Ready } from './Ready';
import { pairOf, pairThing } from '../../../both/words';
import { leadOf, menuOf, type MenuOf } from './menu';
import { PAIR, isPair } from './places';
import { useHands } from './useHands';
import './hands.css';

export type MapNextProps = Omit<WingsProps, 'ref' | 'wants' | 'wantsInShort' | 'told' | 'onMenu' | 'keeps' | 'arranged' | 'onDrop' | 'onGroup' | 'onPlaced' | 'tools' | 'more' | 'under' | 'children'> & {
  ref?: Ref<MapHandle>;
  acts: OverActs & TaskActs;
  offers: Offers;
  run: Run;
  onTrust(ask: TrustAsk): void; // opens the question whether he trusts the project
  conn: Connection;
  since: string; // when he looked last
  shows: boolean; // it is in front: only then git is asked what is ready
  names: boolean; // New task was pressed: the field for its name comes, as soon as the map stands there
  onNamed(): void;
  onNewChat(task?: Id): void; // in that task; without: where he looks
  onNewBranch(): void;
  onMerges(known: Merges): void;
  onUndoable(text: string, undo: () => Promise<boolean>): () => void; // says that something is done, with Undo beside it, and returns what takes these words away
};
export interface MapHandle extends WingsHandle {
  undo(): void; // the last thing he moved or grouped here
  on(): Id | null; // the task that stands there alone
  sort(): void; // makes the tasks of the answer to Sort into tasks…
}
type At = MenuOf & { x: number; y: number; from: HTMLElement | null };

export interface OnCard extends Pick<MapNextProps, 'acts' | 'offers' | 'run' | 'conn'> {
  ready: ReadonlyMap<Id, Id>; // the task that is ready, by the chat that leads it
  offered: ReadonlyMap<Id, readonly Task[]>; // by the chat that suggested them
}
// Its suggested tasks, where nothing else waits on its card: what asks him, failed or is ready comes first, and they never stand beside it.
function offeredOn({ acts, ready, offered }: Pick<OnCard, 'acts' | 'ready' | 'offered'>, id: Id): readonly Task[] | undefined {
  return ready.has(id) || acts.model.offline || acts.model.chat(id)?.asksTrust || overChat(acts, id) ? undefined : offered.get(id);
}
export function onCard(x: OnCard, id: Id, folded: boolean): ReactNode {
  const { acts, offers, ready, run, conn } = x;
  const { model } = acts;
  const over = overChat(acts, id, folded);
  if (folded) return over;
  const t = model.task(ready.get(id) ?? null);
  const all = offeredOn(x, id);
  if (all) return <Offer key={all[0]!.id} all={all} name={model.chat(id)?.name ?? ''} offers={offers} onTask={acts.onPickTask} />;
  if (!t) return over;
  return (
    <>
      {over}
      <Ready key={t.id} model={model} t={t} coder={model.chat(t.coderChatId)} said={over ? '' : lastSaid(model, id)} run={run} may={!taskAsk(model, model.project(t.projectId))} conn={conn} onTask={acts.onPickTask} />
    </>
  );
}

// What nobody told him, where nothing else of the chat stands on its card: a question, what failed or stands still, a task that is ready or
// suggested, and one that ended with a question to him come first. Home has it meanwhile.
export function toldOn(x: OnCard, looks: readonly BranchLook[], id: Id): Told | null {
  const look = looks.find((l) => l.chatId === id);
  const c = look && x.acts.model.chat(id);
  if (!c || c.asksTrust || chatSays(c)?.asks || onCard(x, id, false)) return null;
  return { look: look.id, text: wordsIn(loudIn(look)[0]!) };
}

// The tasks that are not over although their chats finished, with the sign that they have in the list at the left (calm/list/pieces.ts).
export const signsOf = (model: Model, merges: Merges): Map<Id, 'open' | 'failed'> => {
  const verdicts = verdictsOf(model, merges);
  return new Map(model.app.tasks.flatMap((t) => {
    const verdict = t.status === 'open' && !pairOf(model, t) ? verdicts.get(t.id) : undefined;
    const is = verdict?.sign === 'cross' ? 'failed' : foundIn(t) ? 'open' : verdict ? signOf(verdict) : 'done';
    return is === 'done' ? [] : [[t.id, is] as const];
  }));
};

export function MapNext({ ref, acts, offers, run, onTrust, conn, since, shows, names, onNamed, onNewChat, onNewBranch, onMerges, onUndoable, onOpen, ...map }: MapNextProps) {
  const { model } = acts;
  const wings = useRef<WingsHandle>(null);
  const hands = useHands(model, map.project, run, wings, onUndoable, (loose) => {
    void sortNow(conn, map.project, loose);
    onOpen({ kind: 'sort', projectId: map.project });
  }, onNewChat);
  const his = useRef(hands);
  his.current = hands;
  // The map that stands there when it is asked: it can be another one of the same project.
  useImperativeHandle(ref, () => {
    const now = () => wings.current!;
    return { fit: (way) => now().fit(way), zoom: (by) => now().zoom(by), show: (id) => now().show(id), toNew: (id) => now().toNew(id), stay: () => now().stay(), anew: () => now().anew(), looks: () => now().looks(), goBack: (to) => now().goBack(to), focus: (what) => now().focus(what), point: (id) => now().point(id), model: () => now().model(), draw: () => now().draw(), back: () => !!wings.current?.back(), undo: () => his.current.undo(), on: () => now().model().on?.id ?? null, sort: () => his.current.sort() };
  }, []);
  const named = useRef(onNamed);
  named.current = onNamed;
  useEffect(() => {
    if (!names) return;
    const look = () => {
      if (!wings.current?.model().alive) return void (timer = setTimeout(look, 50));
      named.current();
      his.current.add();
    };
    let timer = setTimeout(look);
    return () => clearTimeout(timer);
  }, [names]);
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
  const held = [...signsOf(model, merges)];
  const signs = useMemo(() => new Map(held), [held.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  const { arranged } = hands.props;
  const known = [...seenFailures(model)];
  const saw = useMemo(() => new Set(known), [known.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  const offered = offersBy(countOf(model, map.project).tasks);
  const suggest = [...offered.keys()].join();
  const keeps = useMemo(() => new Set([...ready.keys(), ...suggest.split(','), ...(arranged ? [...arranged.places.keys(), ...arranged.groups.flatMap((g) => g.chats)] : [])]), [ready, suggest, arranged]);

  const cards: OnCard = { acts, offers, ready, offered, run, conn };
  const opened = useSyncExternalStore(onLookOpened, openedLooks, openedLooks);
  const looks = newLooks(model, opened, looksIn(map.opened));
  const short = (id: Id) => {
    const [t] = offeredOn(cards, id) ?? [];
    return t ? `Suggests a branch: ${t.name}` : inShort(acts, id);
  };
  const onMenu = (what: Thing, at: { x: number; y: number }, from: HTMLElement | null) => {
    const show = (m: MenuOf) => setMenu({ ...m, ...at, from });
    const m = menuOf({ ...acts, onOpen, openTrail, moves: hands.moves }, what, show);
    if (m) show(m);
  };
  const onGroup = (id: Id, at: { x: number; y: number }, from: HTMLElement | null) => {
    if (isPair(id)) {
      const two = pairOf(model, model.task(id.slice(PAIR.length)));
      return two ? onOpen(pairThing(two[0])) : undefined;
    }
    const m = hands.ofGroup(id);
    if (m) setMenu({ ...m, ...at, from });
  };
  const onGround = (at: { x: number; y: number }, on: { x: number; y: number }) =>
    setMenu({
      label: 'More of the map', ...at, from: null,
      items: [
        { label: 'New chat', onPick: () => onNewChat() },
        { label: 'New task', title: 'Puts chats that belong together under one name', onPick: () => his.current.add(on) },
        'line',
        { label: 'New branch…', title: 'A chat that writes code, on a branch and a copy of the code of its own', onPick: onNewBranch },
      ],
    });
  const more = <Loose model={model} project={map.project} acts={acts} onMenu={(m, at, from) => setMenu({ ...m, ...at, from })} />;
  const under = <LooksWait key={map.project} ask={looksAsk(model, model.project(map.project))} onAsk={onTrust} />;
  const shut = useCallback((back: boolean) => {
    if (back) menu?.from?.focus({ preventScroll: true });
    setMenu(null);
  }, [menu]);
  return (
    <>
      <Wings ref={wings} {...map} {...hands.props} onOpen={onOpen} wants={(id, folded) => onCard(cards, id, folded)} wantsInShort={short} told={(id) => toldOn(cards, looks, id)} onMenu={onMenu} onGround={model.offline ? undefined : onGround} onGroup={onGroup} keeps={keeps} signs={signs} saw={saw} more={more} under={under} />
      {hands.dialog && createPortal(hands.dialog, document.body)}
      {menu && createPortal(<Menu key={menu.label} label={menu.label} at={menu} items={menu.items} onClose={shut} />, document.body)}
    </>
  );
}
