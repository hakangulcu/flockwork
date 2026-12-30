// What all kinds of the side share: the frame, its head, and a body that comes back to where he was.
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { nameOf } from '../../shared/says';
import type { Account, Chat, Id } from '../../shared/protocol';
import { Sign, Who, type Vendor } from '../calm/parts';
import type { Run } from '../components/chat';
import type { GoOn } from '../components/Found';
import { Icon } from '../components/icons';
import { IconButton } from '../components/parts';
import { Splitter } from '../components/Splitter';
import type { Model } from '../model';
import type { Connection } from '../state/client';
import type { Limits } from '../state/sizes';
import type { Word } from './around';
import type { HeardProps } from './HeardSide';
import { keepTop, topIn } from './places';
import type { Thing } from './thing';

// All that a kind of side may need; the App gives it once.
export interface SideProps {
  model: Model;
  conn: Connection;
  run: Run;
  goOn: GoOn;
  project: string; // the one whose page shows, or 'all'
  width: number;
  room: Limits;
  onWidth(width: number | null): void;
  whole: boolean; // it takes the page's place too
  onWhole(on: boolean): void;
  far: Thing | null; // where Esc goes back to; null: it shuts
  onGo(t: Thing): void; // one further
  onTurn(t: Thing): void; // in the place of this one
  onBack(): void;
  onShut(): void;
  onMap?(t: Thing): void; // missing: the map shows it already
  draft: { chatId: Id; text: string } | null; // text to put into a chat's field once
  onDrafted(): void;
  onAnswered(chatId: Id, requestId: string): void;
  onMerge(chatId: Id, toId: Id): void;
  onRemove(chatId: Id): void;
  onApp(what: 'new' | 'resume', c: Chat): void;
  onOlder(): Promise<void>; // older letters of all chats
  heard: HeardProps;
  onSort(projectId: Id): void; // makes the tasks of the answer as he has it now (sorting.ts)
  tasks: { starting: ReadonlySet<Id>; onStart(taskId: Id): void; onDismiss(taskId: Id): void; onNewChat(taskId: Id): void }; // starting: suggested ones being started
}

export const vendorOf = (model: Model, c: Chat): Vendor => {
  const a: Pick<Account, 'id'> & { provider?: Vendor } = model.accountOf(c);
  return a.provider ?? null;
};

export function Named({ model, c, onGo }: { model: Model; c: Chat; onGo?(t: Thing): void }) {
  const inside = (
    <>
      <Sign vendor={vendorOf(model, c)} />
      {nameOf(c)}
    </>
  );
  return onGo && model.chat(c.id) ? (
    <button className="c-who s-to" data-vendor={vendorOf(model, c) ?? undefined} onClick={() => onGo({ kind: 'chat', id: c.id })}>
      {inside}
    </button>
  ) : (
    <span className="c-who" data-vendor={vendorOf(model, c) ?? undefined}>
      {inside}
    </span>
  );
}

export const OnAccount = ({ model, c }: { model: Model; c: Chat }) => <Who vendor={vendorOf(model, c)}>{model.accountOf(c).name}</Who>;

export function Words({ words, onGo }: { words: readonly Word[]; onGo(t: Thing): void }) {
  if (!words.length) return null;
  return (
    <p className="s-words">
      {words.map((w) => (
        <span key={w.key}>
          {w.to ? (
            <button className="s-link" data-is={w.is} title={w.text.length > 36 ? w.text : undefined} onClick={() => onGo(w.to!)}>
              {w.text}
            </button>
          ) : (
            w.text
          )}
        </span>
      ))}
    </p>
  );
}

// thing: what it is about. who: over the name. ways: what one can do with it, in front of the buttons of the side itself. Of a chat the
// name comes first, small, and `who` stands below it with `below` at its right: the room belongs to the chat.
export function Frame({ s, thing, name, who, about, ways, below, children }: { s: SideProps; thing: Thing; name: string; who?: ReactNode; about?: ReactNode; ways?: ReactNode; below?: ReactNode; children: ReactNode }) {
  // Nothing in it took the keys as it opened, as a chat that waits for an answer has no field: what it asks has them, else its name.
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (box.current!.contains(document.activeElement) || document.activeElement?.matches('input, textarea, select, [contenteditable]')) return;
    const to = box.current!.querySelector<HTMLElement>('.k-ask, .permit') ?? box.current!.querySelector<HTMLElement>('h2')!;
    to.tabIndex = -1;
    to.focus({ preventScroll: true });
  }, []);
  const small = thing.kind === 'chat';
  const title = <h2 title={name}>{name}</h2>;
  const whose = <div className="s-who">{who}</div>;
  return (
    <aside ref={box} className="c-side" data-kind={thing.kind} data-whole={s.whole || undefined} style={s.whole ? undefined : { width: s.width }} aria-label={name}>
      {!s.whole && <Splitter edge="left" label="Width of what is open" size={s.width} limits={s.room} onSize={s.onWidth} />}
      <header>
        <div className="s-top">
          {s.far && <IconButton className="s-back" icon="back" label="Back" title="Back (Esc)" onClick={s.onBack} />}
          {small ? title : whose}
          {s.onMap && (
            <button className="s-map" title="Show it on the map of its project" onClick={() => s.onMap!(thing)}>
              On the map
            </button>
          )}
          {ways}
          <IconButton icon="close" label="Close" title={s.far ? 'Close' : 'Close (Esc)'} onClick={s.onShut} />
        </div>
        {small ? (
          <div className="s-under">
            {whose}
            {below}
          </div>
        ) : (
          title
        )}
        {about}
        {!small && below}
      </header>
      {children}
    </aside>
  );
}

// A body that is a list or a page of text. It has the keys when it opens, so that the arrows scroll it.
export function Body({ thing, children }: { thing: Thing; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    box.current!.scrollTop = topIn(thing);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!document.activeElement?.matches('input, textarea, select, [contenteditable], [role=tab]')) box.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div className="c-side-body scroll" tabIndex={0} ref={box} onScroll={(e) => keepTop(thing, e.currentTarget.scrollTop)}>
      {children}
    </div>
  );
}

export function Foot({ children, to }: { children?: ReactNode; to?: ReactNode }) {
  return (
    <footer className="s-foot">
      <p>{children}</p>
      {to}
    </footer>
  );
}
export const Go = ({ children, onClick }: { children: ReactNode; onClick(): void }) => (
  <button className="s-go" onClick={onClick}>
    {children}
    <Icon name="chevron" />
  </button>
);
