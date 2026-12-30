// What he does to the new map by hand: moving, groups, taking it back, and the order of the app again. What is kept and how it is
// taken back is that of the earlier map (useArranged, desk).
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { OTHER, nextTurn, type Arrange } from '../../../../shared/arranged';
import type { FreeAct, Id } from '../../../../shared/protocol';
import type { Run } from '../../../components/chat';
import type { MenuItem } from '../../../components/parts';
import type { Model } from '../../../model';
import { Teller, type Act, type Before } from '../../desk';
import type { Kept } from '../../layout';
import { useArranged } from '../../useArranged';
import type { View } from '../../view';
import type { WingsHandle, WingsProps } from '../wings';
import type { Model as Painted } from '../wings/model';
import { arrangedOf, freeToKeep, toKeep } from './arranged';
import type { MenuOf } from './menu';
import { BUNCH, dropped, isPair, newGroup } from './places';
import { lookNow, type Seen } from '../wings/camera';
import { droppedFree, intoTask, newTask, wordsForTask } from './tasks';
import { AddChats } from './AddChats';
import { added, intoTasks, looseIn } from './inNone';
import { setSort, sortOf } from '../../../side/sorting';

const KEPT = {} as Kept; // the painted map keeps nothing of its own: it is laid out from what the project keeps
const VIEW = { scale: 1, tx: 0, ty: 0 }; // and who takes something back goes on looking where he looks, but after Tidy up on the free map:
const seen = new WeakMap<View, Seen>(); // what he saw before it

export interface Hands {
  props: Pick<WingsProps, 'arranged' | 'onDrop' | 'onPlaced' | 'onTidies' | 'sorts' | 'empty' | 'tools' | 'children'>;
  dialog: ReactNode;
  add(near?: { x: number; y: number }): void; // a new task without a chat, and the field for its name
  sort(): void; // makes the tasks of the answer that stands at the side
  undo(): void;
  moves(chat: Id, more: (m: MenuOf) => void): MenuItem[];
  ofGroup(id: Id): MenuOf | null;
}

export function useHands(model: Model, projectId: Id, run: Run, map: { current: WingsHandle | null }, onUndoable: (text: string, undo: () => Promise<boolean>) => () => void, ask: (loose: readonly Id[]) => void, onNewChat: (task?: Id) => void): Hands {
  const project = model.project(projectId);
  const goBack = ({ view }: Pick<Before, 'view'>) => {
    const to = view && seen.get(view);
    if (to) map.current?.goBack(to);
  };
  const mine = useArranged(model, project, run, goBack);
  const key = JSON.stringify(mine.now && [mine.now.project.places, mine.now.project.groups, mine.now.project.inGroup, mine.now.project.free, mine.now.tasks.map((t) => [t.id, t.groupId])]);
  const arranged = useMemo(() => mine.now && arrangedOf(model, mine.now.project, mine.now.tasks), [key, model.chats, model.tasks]); // eslint-disable-line react-hooks/exhaustive-deps
  const [naming, setNaming] = useState<Id | null>(null); // the group whose name he writes
  const groups = mine.now?.project.groups ?? [];
  const nameOf = (id: Id | null | undefined) => groups.find((g) => g.id === id)?.name;

  // What came of it, with Undo beside it, for as long as it is true: until he takes it back, or the chat goes elsewhere.
  const said = useRef(new Map<Id, { group: Id | null; undoing: boolean; close(): void }>());
  const inGroup = (id: Id) => arranged?.free?.of.get(id) ?? null;
  const hush = (still: (id: Id, group: Id | null) => boolean) => {
    for (const [id, s] of said.current) if (!s.undoing && !still(id, s.group)) (s.close(), said.current.delete(id));
  };
  useEffect(() => hush((id, group) => model.chat(id)?.projectId !== projectId || inGroup(id) === group), [arranged]); // eslint-disable-line react-hooks/exhaustive-deps
  const put = (m: Painted, id: string, act: Arrange | null) => {
    if (!act) return;
    const text = m.isles && wordsForTask(m, id, act);
    const group = act.tasks?.[id] ?? null;
    void mine.put(toKeep(model, act), KEPT).then((done) => {
      if (!done || !text || !mine.has(done)) return; // refused, or taken back already
      hush((other) => other !== id);
      const one = { group, undoing: false, close: () => {} };
      one.close = onUndoable(text, async () => {
        one.undoing = true;
        return again.current(done).finally(() => (one.undoing = false));
      });
      said.current.set(id, one);
    });
  };
  const turn = () => nextTurn(mine.now!.project);
  const drop = (m: Painted, held: Parameters<typeof dropped>[1]) => put(m, held.id, !m.isles ? dropped(m, held) : held.over ? intoTask(m, held.id, held.over, turn()) : droppedFree(m, held, turn()));
  const latest = useRef(drop);
  latest.current = drop;
  const onDrop = useCallback<NonNullable<WingsProps['onDrop']>>((m, held) => latest.current(m, held), []);

  // The places that the app itself found (Wings.onPlaced).
  const place = (act: FreeAct) => {
    const old = !mine.now!.project.free?.said; // groups of the map before this one
    return mine.first({ ...freeToKeep(model, act), ...(old ? { said: true as const } : {}) }, KEPT, old ? 'Your groups are tasks now, and the app placed them anew.' : undefined);
  };
  const lost = useRef({ offline: model.offline, times: 0 });
  if (lost.current.offline !== model.offline) lost.current = { offline: model.offline, times: lost.current.times + 1 };
  const on = JSON.stringify([lost.current.times, project?.places, project?.groups, project?.inGroup, project?.free, model.chats.filter((c) => c.projectId === projectId).map((c) => c.id)]); // as the engine has it, without what is on its way
  const placing = useRef({ place, on, can: false });
  placing.current = { place, on, can: !model.offline && !!mine.now };
  const [teller] = useState(() => new Teller<FreeAct>((act) => placing.current.place(act), () => map.current?.draw()));
  const onPlaced = useCallback((act: FreeAct) => placing.current.can && teller.tell(act, placing.current.on), [teller]);
  useEffect(() => map.current?.draw(), [on]); // eslint-disable-line react-hooks/exhaustive-deps

  const viewNow = () => {
    const view = { ...VIEW };
    if (arranged?.free && map.current) seen.set(view, map.current.looks());
    return view;
  };
  const undo = (which?: Act): Promise<boolean> => {
    if (map.current?.model().held) return Promise.resolve(false);
    const back = mine.undo(KEPT, viewNow(), which);
    if (back) goBack(back.to);
    return back?.done ?? Promise.resolve(true);
  };
  const again = useRef(undo);
  again.current = undo;
  const tidy = () => {
    const view = viewNow();
    if (arranged?.free) (map.current?.anew(), teller.forget());
    else map.current?.stay();
    void mine.tidy(KEPT, view, !!arranged?.free).then((act) => act && onUndoable('Put in the order of the app', () => again.current(act)));
  };
  const next = () => {
    let n = 1;
    const called = (k: number) => (k === 1 ? 'New task' : `New task ${k}`);
    while (groups.some((g) => g.name === called(n))) n++;
    return called(n);
  };
  const make = (ids: readonly Id[]) => {
    const m = map.current!.model();
    const id = crypto.randomUUID();
    const act = m.isles ? newTask(m, ids, id, next(), turn()) : newGroup(m, ids, id, next());
    m.picked = new Set();
    if (!act) return;
    void mine.put(toKeep(model, act), KEPT, undefined, [id]);
    setNaming(id);
  };

  // One without a chat, by a name. He leaves the field with Escape: then there is none.
  const fresh = useRef<{ id: Id; act: Promise<Act | null> } | null>(null);
  const add: Hands['add'] = (near) => {
    if (!mine.now || model.offline) return;
    map.current?.back(); // beside one task alone it would not be seen
    const m = map.current!.model();
    const id = crypto.randomUUID();
    const [k, tx, ty] = lookNow(m);
    const at = near ?? { x: ((m.VW - m.side) / 2 - tx) / k - 100, y: (m.VH / 2 - ty) / k };
    const act: Arrange = m.isles ? newTask(m, [], id, next(), turn(), at) : { names: { [id]: next() }, free: { said: true } }; // the first one: the app places all
    fresh.current = { id, act: mine.put(toKeep(model, act), KEPT, undefined, [id]) };
    setNaming(id);
  };
  // He sees the field in which he writes, and all that will stand beside it. With the first task all stand elsewhere.
  useEffect(() => {
    if (!naming || naming !== fresh.current?.id) return;
    if (groups.length > 1) map.current?.toNew(naming);
    else map.current?.fit('all');
  }, [naming]); // eslint-disable-line react-hooks/exhaustive-deps

  // Without a task all stand elsewhere again: he sees all of it, and not the place where one of them stood.
  const isFree = !!arranged?.free;
  const wasFree = useRef(isFree);
  useEffect(() => {
    if (wasFree.current && !isFree && arranged) map.current?.fit('all');
    wasFree.current = isFree;
  }, [isFree]); // eslint-disable-line react-hooks/exhaustive-deps

  // Which tasks the chats in none could go into: the press asks, and the side shows it. What he takes of it is one act.
  const loose = useMemo(() => (mine.now ? looseIn(model, mine.now.project, mine.now.tasks) : []), [key, model.chats, model.tasks]); // eslint-disable-line react-hooks/exhaustive-deps
  const sort = () => {
    const asked = sortOf(projectId);
    if (asked?.is !== 'answer' || !mine.now || model.offline) return;
    const made = intoTasks(model, asked.answer, loose, groups);
    if (!made) return;
    setSort(projectId, null);
    map.current?.fit('all'); // and it stays fitted while the side closes and the tasks come, unless he looks elsewhere (wings/index.tsx)
    void mine.put(toKeep(model, made.act), KEPT, undefined, made.ids).then((done) => {
      if (done && mine.has(done)) onUndoable(made.text, () => again.current(done));
      else if (!done && !sortOf(projectId)) setSort(projectId, asked); // refused: his changes are not lost
    });
  };
  const sorts = loose.length > 1 && !model.offline && (
    <button className="hands-sort" onClick={() => ask(loose.map((c) => c.id))}>
      Sort into tasks…
    </button>
  );

  const [adding, setAdding] = useState<Id | null>(null); // the task to which he adds chats
  const others = () => (mine.now ? looseIn(model, mine.now.project, mine.now.tasks, 'by hand') : []);
  const dialog = adding && nameOf(adding) !== undefined && (
    <AddChats
      key={adding}
      model={model}
      task={nameOf(adding)!}
      chats={others()}
      onClose={() => setAdding(null)}
      onAdd={(ids) => {
        const still = new Set(others().map((c) => c.id));
        const some = ids.filter((id) => still.has(id));
        if (!some.length) return;
        const { act, text } = added(model, some, adding, nameOf(adding)!);
        void mine.put(toKeep(model, act), KEPT).then((done) => done && mine.has(done) && onUndoable(text, () => again.current(done)));
      }}
    />
  );
  const empty: Hands['props']['empty'] = (id) =>
    !model.offline && naming !== id && (
      <>
        <button className="hands-word" onClick={() => onNewChat(id)}>
          New chat
        </button>
        {others().length > 0 && (
          <button className="hands-word" onClick={() => setAdding(id)}>
            Add chats…
          </button>
        )}
      </>
    );

  // On the free map only who hangs on a name goes to another one: whom another chat leads goes with that one.
  const ofTasks = (m: Painted, id: Id, more: (m: MenuOf) => void): MenuItem[] => {
    const alone = (x: Id) => {
      const c = m.byId.get(x);
      return c?.is === 'chat' && !c.parent;
    };
    const some = m.picked.has(id) ? [...m.picked].filter(alone) : [];
    if (some.length > 1) return [{ label: `New task of these ${some.length}`, onPick: () => make(some) }];
    if (!alone(id)) return [];
    const own = m.isles!.of.get(id)?.id;
    const to = [...groups.map((g) => ({ id: g.id, name: g.name })), { id: OTHER, name: 'Other chats' }].filter((t) => t.id !== own);
    const items = () => [...to.map((t) => ({ label: t.name, onPick: () => put(m, id, intoTask(m, id, t.id, turn())) })), 'line' as const, { label: 'New task', onPick: () => make([id]) }];
    return [{ label: 'Move to task…', title: 'Or drag it there. ⇧ and a click choose several for a new one', onPick: () => more({ label: `A task for ${model.chat(id)?.name}`, items: items() }) }];
  };
  const moves: Hands['moves'] = (id, more) => {
    const m = map.current?.model();
    if (!m || !arranged?.joins.has(id) || model.offline) return [];
    if (m.isles) return ofTasks(m, id, more);
    const some = m.picked.has(id) && m.picked.size > 1 ? [...m.picked] : null;
    if (some) return [{ label: `New task of these ${some.length}`, onPick: () => make(some) }];
    const into = () => more({ label: `A task for ${model.chat(id)?.name}`, items: [{ label: 'New task', onPick: () => make([id]) }] });
    return [{ label: 'Move to task…', title: 'Or drag it there. ⇧ and a click choose several for a new one', onPick: into }];
  };
  const ofGroup: Hands['ofGroup'] = (id) => {
    const name = nameOf(id);
    if (name === undefined || model.offline) return null;
    return { label: `More of ${name}`, items: [{ label: 'Rename', onPick: () => setNaming(id) }, { label: 'Add chats…', title: others().length ? 'Of those in Other chats' : 'All chats are in a task', disabled: !others().length, onPick: () => setAdding(id) }, { label: 'Remove the task', title: 'Its chats go to Other chats', onPick: () => mine.remove(id, KEPT, 'its chats are in Other chats') }] };
  };

  // On the free map also where he moved nothing: a task went, or the window is another one than when all got their places.
  const [tidies, setTidies] = useState<Id | null>(null); // the project whose map says so
  const onTidies = useCallback((would: boolean) => setTidies(would ? projectId : null), [projectId]);
  const moved = arranged?.free ? tidies === projectId : !!arranged?.places.size;
  const tools: ReactNode = moved && !model.offline && (
    <button className="hands-tidy" onClick={tidy} title={arranged?.free ? 'Places all tasks and their chats anew. Who is in which task stays' : 'Puts all that you moved back in the order of the app'}>
      Tidy up
    </button>
  );
  const name = nameOf(naming);
  const children = naming && name !== undefined && (
    <NameField
      key={naming}
      name={name}
      onField={(el) => {
        const m = map.current?.model();
        if (!m) return;
        m.naming = el && { id: naming, el };
        m.hov = null; // when it is written nothing marks the name, until he points at it again
        map.current!.draw();
      }}
      onDone={(to, free) => {
        setNaming(null);
        const made = fresh.current?.id === naming ? fresh.current.act : null;
        fresh.current = null;
        if (to === null && made) return void made.then((act) => act && again.current(act));
        if (free) map.current?.focus(BUNCH + naming);
        if (to && to !== name) mine.rename(naming, to, KEPT);
      }}
    />
  );
  return { props: { arranged, onDrop: model.offline ? undefined : onDrop, onPlaced: model.offline ? undefined : onPlaced, onTidies, sorts, empty, tools, children }, dialog, add, sort, undo: () => void undo(), moves, ofGroup };
}

// free: he did not go on to something else, so the keyboard goes to the name on the map.
function NameField({ name, onField, onDone }: { name: string; onField(el: HTMLInputElement | null): void; onDone(to: string | null, free: boolean): void }) {
  const over = useRef(false);
  const done = (to: string | null, free: boolean) => {
    if (over.current) return;
    over.current = true;
    onDone(to, free);
  };
  return (
    <input
      ref={useCallback((el: HTMLInputElement | null) => {
        onField(el);
        el?.focus({ preventScroll: true });
        el?.select();
      }, [])} // eslint-disable-line react-hooks/exhaustive-deps
      className="hands-name"
      defaultValue={name}
      maxLength={60}
      aria-label="Name of the task"
      onBlur={(e) => done(e.target.value.trim(), !e.relatedTarget)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || !['Enter', 'Escape'].includes(e.key)) return;
        e.stopPropagation();
        done(e.key === 'Enter' ? e.currentTarget.value.trim() : null, true);
      }}
    />
  );
}
