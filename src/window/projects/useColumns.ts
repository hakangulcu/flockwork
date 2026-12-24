// The columns of All projects while he is on the page: who stands there stays, also when his work ends, so nothing jumps. After half
// an hour in which nobody looked at it the page is as when he comes in: who finished lies with the results.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Id } from '../../shared/protocol';
import { countOf } from '../counts';
import type { Model } from '../model';
import { isLate, useInFront, useLooks, type Looked } from '../state/looks';
import { kept as same } from '../state/same';
import { columnsOf, type Column } from './columns';

export function useColumns(model: Model, ready: ReadonlyMap<Id, string>, holds: boolean): Column[] {
  const was = useRef<Column[]>([]);
  const [turn, setTurn] = useState(0);
  const beat = Math.floor(model.now / 30_000);
  const need = countOf(model).waits.map((c) => c.id).join();
  // A new line of a transcript makes a new model, but nothing new here.
  const all = useMemo(() => (was.current = same(columnsOf(model, ready, was.current), was.current)), [model.app, model.offline, ready, beat, need, turn]); // eslint-disable-line react-hooks/exhaustive-deps

  const shows = useInFront('all');
  const [looked] = useState<Looked>(() => ({ at: Date.now() }));
  const anew = () => {
    if (model.offline) return;
    was.current = [];
    setTurn((n) => n + 1);
  };
  useLooks(looked, shows, anew);
  useEffect(() => {
    if (!shows || document.visibilityState === 'hidden' || !isLate(looked, holds || all.some((c) => c.asks.length > 0))) return;
    looked.at = Date.now();
    anew();
  }, [beat]); // eslint-disable-line react-hooks/exhaustive-deps
  return all;
}
