// What he does to the new map by hand: moving, groups, taking it back, and the order of the app again. What is kept and how it is
// taken back is that of the earlier map (useArranged, desk).
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Arrange } from '../../../../shared/arranged';
import type { Id } from '../../../../shared/protocol';
import type { Run } from '../../../components/chat';
import type { MenuItem } from '../../../components/parts';
import type { Model } from '../../../model';
import type { Act } from '../../desk';
import type { Kept } from '../../layout';
import { useArranged } from '../../useArranged';
import type { WingsHandle, WingsProps } from '../wings';
import type { Deal, Model as Painted } from '../wings/model';
import { arrangedOf, toKeep } from './arranged';
import type { MenuOf } from './menu';
import { BUNCH, dropped, intoGroup, isPair, newGroup, outOfGroup, wordsFor } from './places';

const KEPT = {} as Kept; // the painted map keeps nothing of its own: it is laid out from what the project keeps
const VIEW = { scale: 1, tx: 0, ty: 0 }; // and who takes something back goes on looking where he looks

export interface Hands {
  props: Pick<WingsProps, 'arranged' | 'onDrop' | 'tools' | 'children'>;
  undo(): void;
  moves(chat: Id, more: (m: MenuOf) => void): MenuItem[];
  ofGroup(id: Id): MenuOf | null;
}

export function useHands(model: Model, projectId: Id, run: Run, map: { current: WingsHandle | null }, onUndoable: (text: string, undo: () => Promise<boolean>) => () => void): Hands {
  const project = model.project(projectId);
  const mine = useArranged(model, project, run, () => {});
  const key = JSON.stringify(mine.now && [mine.now.project.places, mine.now.project.groups, mine.now.project.inGroup, mine.now.tasks.map((t) => [t.id, t.groupId])]);
  const arranged = useMemo(() => mine.now && arrangedOf(model, mine.now.project, mine.now.tasks), [key, model.chats, model.tasks]); // eslint-disable-line react-hooks/exhaustive-deps
  const [naming, setNaming] = useState<Id | null>(null); // the group whose name he writes
  const groups = mine.now?.project.groups ?? [];
  const nameOf = (id: Id | null | undefined) => groups.find((g) => g.id === id)?.name;

  // What came of it, with Undo beside it, for as long as it is true: until he takes it back, or the chat goes elsewhere.
  const said = useRef(new Map<Id, { group: Id | null; undoing: boolean; close(): void }>());
  const inGroup = (id: Id) => arranged?.groups.find((g) => !isPair(g.id) && g.chats.includes(id))?.id ?? null;
  const hush = (still: (id: Id, group: Id | null) => boolean) => {
    for (const [id, s] of said.current) if (!s.undoing && !still(id, s.group)) (s.close(), said.current.delete(id));
  };
  useEffect(() => hush((id, group) => model.chat(id)?.projectId !== projectId || inGroup(id) === group), [arranged]); // eslint-disable-line react-hooks/exhaustive-deps
  const put = (m: Painted, id: string, act: Arrange | null) => {
    if (!act) return;
    const text = wordsFor(m, id, act, nameOf);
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
  const drop = (m: Painted, held: Parameters<typeof dropped>[1]) => put(m, held.id, dropped(m, held));
  const latest = useRef(drop);
  latest.current = drop;
  const onDrop = useCallback<NonNullable<WingsProps['onDrop']>>((m, held) => latest.current(m, held), []);

  const dealt = useRef(new WeakMap<Kept, Deal>());
  // "Tidy up" deals the columns too. Those are of this window alone: how they stood goes along with the act that he takes back.
  const undo = (which?: Act): Promise<boolean> => {
    if (map.current?.model().held) return Promise.resolve(false);
    const back = mine.undo(KEPT, VIEW, which);
    const columns = back && dealt.current.get(back.to.kept);
    if (columns) map.current?.columns(columns);
    return back?.done ?? Promise.resolve(true);
  };
  const again = useRef(undo);
  again.current = undo;
  const moved = !!arranged?.places.size;
  const tidy = () => {
    const was = map.current?.tidy();
    const kept = {} as Kept;
    if (was) dealt.current.set(kept, was);
    const text = 'Put in the order of the app';
    if (moved) return void mine.tidy(kept, VIEW).then((act) => act && onUndoable(text, () => again.current(act)));
    if (was) onUndoable(text, async () => (map.current?.columns(was), true));
  };
  const make = (ids: readonly Id[]) => {
    const m = map.current!.model();
    let n = 1;
    while (groups.some((g) => g.name === `Group ${n}`)) n++;
    const id = crypto.randomUUID();
    const act = newGroup(m, ids, id, `Group ${n}`);
    m.picked = new Set();
    if (!act) return;
    void mine.put(toKeep(model, act), KEPT, undefined, id);
    setNaming(id);
  };

  const moves: Hands['moves'] = (id, more) => {
    const m = map.current?.model();
    if (!m || !arranged?.joins.has(id) || model.offline) return [];
    const own = arranged.groups.find((g) => !isPair(g.id) && g.chats.includes(id));
    const some = m.picked.has(id) && m.picked.size > 1 ? [...m.picked] : null;
    if (some) return [{ label: `New group of these ${some.length}`, onPick: () => make(some) }];
    const other = groups.filter((g) => g.id !== own?.id);
    const go = (act: Arrange | null) => put(m, id, act);
    const into = () =>
      more({
        label: `A group for ${model.chat(id)?.name}`,
        items: [...other.map((g) => ({ label: g.name, onPick: () => go(intoGroup(m, id, g.id)) })), ...(other.length ? (['line'] as const) : []), { label: 'New group', onPick: () => make([id]) }],
      });
    return [
      { label: 'Move into group…', title: 'Or drag it there. ⇧ and a click choose several for a new one', onPick: into },
      ...(own ? [{ label: 'Take out of the group', title: `It is in ${own.name}`, onPick: () => go(outOfGroup(m, id)) }] : []),
    ];
  };
  const ofGroup: Hands['ofGroup'] = (id) => {
    const name = nameOf(id);
    if (name === undefined || model.offline) return null;
    return { label: `More of ${name}`, items: [{ label: 'Rename', onPick: () => setNaming(id) }, { label: 'Remove the group', title: 'Its chats stay on the map', onPick: () => mine.remove(id, KEPT) }] };
  };

  const tools = (old: boolean): ReactNode => (moved || old) && !model.offline && (
    <button className="hands-tidy" onClick={tidy} title="Puts all that you moved back in the order of the app, and what goes on into even columns. Groups stay">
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
        if (free) map.current?.focus(BUNCH + naming);
        if (to && to !== name) mine.rename(naming, to, KEPT);
      }}
    />
  );
  return { props: { arranged, onDrop: model.offline ? undefined : onDrop, tools, children }, undo: () => void undo(), moves, ofGroup };
}

// free: he did not go on to something else, so the keyboard goes to the name of the group.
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
      aria-label="Name of the group"
      onBlur={(e) => done(e.target.value.trim(), !e.relatedTarget)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || !['Enter', 'Escape'].includes(e.key)) return;
        e.stopPropagation();
        done(e.key === 'Enter' ? e.currentTarget.value.trim() : null, true);
      }}
    />
  );
}
