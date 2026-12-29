// All projects while he is on the page: what stands there follows the state, but which projects have an area, and in what turn, is made
// at the door. After half an hour in which nobody looked at the page it is as when he comes in.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Id } from '../../shared/protocol';
import { countOf } from '../counts';
import type { Merges } from '../home';
import type { Model } from '../model';
import { isLate, useInFront, useLooks, type Looked } from '../state/looks';
import { onLookOpened, openedLooks, openedOnHome } from '../state/opened';
import { kept as same } from '../state/same';
import { columnsOf, inTurn, isBusy, type Column } from './columns';
import { isWhole, type Kept } from './kept';

// whole: those that have an area, in turn. key: another one when that was made anew.
export function useColumns(model: Model, merges: Merges, kept: Kept, ids: readonly Id[], places: number, holds: boolean): { all: Column[]; whole: readonly Id[]; key: string } {
  const was = useRef<Column[]>([]);
  const [turn, setTurn] = useState(0);
  const beat = Math.floor(model.now / 30_000);
  const { waits, ended } = countOf(model);
  const need = [...waits, ...ended].map((c) => c.id).join();
  const looks = useSyncExternalStore(onLookOpened, openedLooks);
  const shows = useInFront('all');
  const results = useMemo(() => new Set(openedOnHome()), [shows, turn]); // eslint-disable-line react-hooks/exhaustive-deps
  // A new line of a transcript makes a new model, but nothing new here.
  const all = useMemo(() => (was.current = same(columnsOf(model, merges, results, looks), was.current)), [model.app, model.offline, merges, results, looks, beat, need]); // eslint-disable-line react-hooks/exhaustive-deps

  const key = [turn, places, model.offline, !!model.app.readsOpenChats, ids, kept.folded, kept.opened].join('|');
  const whole = useMemo(() => {
    const by = new Map(all.map((c) => [c.id, c]));
    return inTurn(ids.flatMap((id) => by.get(id) ?? []).filter((c) => isWhole({ id: c.id, busy: isBusy(c, model.now) }, kept)), places).map((c) => c.id);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const [looked] = useState<Looked>(() => ({ at: Date.now() }));
  const anew = () => {
    if (!model.offline) setTurn((n) => n + 1);
  };
  useLooks(looked, shows, anew);
  useEffect(() => {
    if (!shows || document.visibilityState === 'hidden' || !isLate(looked, holds || all.some((c) => c.lanes.some((l) => l.w)))) return;
    looked.at = Date.now();
    anew();
  }, [beat]); // eslint-disable-line react-hooks/exhaustive-deps
  return { all, whole, key };
}
