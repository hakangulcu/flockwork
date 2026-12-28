// What nobody told him about branches that chats pushed (told.ts), as rows of Home: below who ended with a question, above what the app
// noticed. Not yellow and in no number: it asks him nothing.
import { useEffect, useRef, useState } from 'react';
import type { BranchLook, Id } from '../../shared/protocol';
import { nameOf } from '../../shared/says';
import { Said, Time } from '../calm/parts';
import { Mark } from '../calm/task/Mark';
import { isDone, KIND } from '../calm/task/unheardLines';
import { clock, type Model } from '../model';
import { loudIn, newLooks, NOT_HEARD, wordsIn } from '../told';
import { NEWS_FOR, whenOf } from './brought';

export const TOLD = 3; // rows that show; the rest is behind "2 more"

export interface ToldRow {
  id: Id; // of the look
  chatId: Id;
  kind: string; // "Left out"
  text: string; // an agent's words in quote marks, the model's sentence without
  whole: string; // the same, and whose sentence it is
  small: string;
  at: string;
}

// opened, open: as in newLooks.
export const toldRows = (model: Model, opened: ReadonlySet<Id>, open: Id | null): ToldRow[] =>
  newLooks(model, opened, open)
    .filter((l) => model.now - Date.parse(l.at) < NEWS_FOR)
    .map((l) => rowOf(model, l));

function rowOf(model: Model, l: BranchLook): ToldRow {
  const [f, ...rest] = loudIn(l);
  const c = model.named(l.chatId);
  const text = wordsIn(f!);
  const small = [c ? nameOf(c) : l.chatName, model.project(l.projectId)?.name, l.merged && `merged ${clock(l.merged, model.now)}`, rest.length > 0 && `${rest.length} more`];
  return { id: l.id, chatId: l.chatId, kind: KIND[f!.kind], text, whole: isDone(f!) ? `${l.model} read it so: ${text}` : text, small: small.filter(Boolean).join(' · '), at: l.at };
}

// While he points at the list nothing comes into it and nothing goes: it changes once he leaves it.
export function useStill<T>(now: T, held: boolean): T {
  const was = useRef(now);
  useEffect(() => {
    if (!held) was.current = now;
  });
  return held ? was.current : now;
}

export function ToldList({ rows, now, lit, onOpen }: { rows: readonly ToldRow[]; now: number; lit: Id | null; onOpen(x: ToldRow): void }) {
  const [all, setAll] = useState(false);
  if (!rows.length) return null;
  return (
    <>
      <h2>{NOT_HEARD}</h2>
      <ul>
        {(all ? rows : rows.slice(0, TOLD)).map((x) => (
          <li key={x.id} className="hn-row hn-told" data-item={`told:${x.id}`} data-lit={lit === x.id || undefined}>
            <Mark is="open" />
            <div>
              <button className="hn-open" title={x.whole} onClick={() => onOpen(x)}>
                <Said lines={3}>
                  <b>{x.kind}:</b> {x.text}
                </Said>
              </button>
              <p className="hn-small">{x.small}</p>
            </div>
            <Time at={x.at}>{whenOf(x.at, now)}</Time>
          </li>
        ))}
      </ul>
      {!all && rows.length > TOLD && (
        <button className="hn-older" onClick={() => setAll(true)}>
          {rows.length - TOLD} more
        </button>
      )}
    </>
  );
}
