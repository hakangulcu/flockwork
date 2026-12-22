// All projects: an area for each, with a small card for each task and each chat outside tasks. A click goes to its place on the
// project's map. allProjects.ts works out what there is; here it is drawn.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Id, Project } from '../../shared/protocol';
import { CARD_W, GAP, boxOf, foldOf, type MiniCard, type ProjectBox } from '../allProjects';
import { STILL_READING, type Model } from '../model';
import { useSession } from '../state/session';
import { Icon, accColor, shortName } from './icons';
import { Button, Sign } from './parts';
import './all.css';

const MOVES_FOR = 5000; // the pointer went over it so lately: nothing changes its place under it

let lastCard = ''; // where the user went from here: back on it when they return

export function AllProjects({ model, projects, ready, onOpenChat, onTask, onMap, children }: {
  model: Model;
  projects: readonly Project[]; // in the order of the tabs
  ready: ReadonlyMap<Id, string>; // tasks that are ready to merge or to push, in words
  onOpenChat(id: Id): void;
  onTask(projectId: Id, taskId: Id): void;
  onMap(projectId: Id): void;
  children?: ReactNode; // what lies over it: messages of the app
}) {
  const [size, setSize] = useState({ cols: 1, height: 0 });
  const box = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    const look = () => {
      // Without the padding of the page and of an area.
      const next = { cols: Math.max(1, Math.floor((el.clientWidth - 80 + GAP) / (CARD_W + GAP))), height: el.clientHeight };
      setSize((was) => (was.cols === next.cols && was.height === next.height ? was : next));
    };
    look();
    const ro = new ResizeObserver(look);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const [open, setOpen] = useSession<Id[]>('all:open', []); // projects of which the user wants to see all cards
  const [over, setOver] = useState(false);
  const rest = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(rest.current), []);
  const leave = () => {
    clearTimeout(rest.current);
    setOver(false);
  };
  const point = () => {
    clearTimeout(rest.current);
    rest.current = setTimeout(leave, MOVES_FOR);
    setOver(true);
  };

  const boxes = useMemo(() => projects.map((p) => boxOf(model, p, ready)), [model, projects, ready]);
  const place = `${size.cols} ${size.height} ${projects.map((p) => p.id).join()} ${open.join()}`;
  const last = useRef<{ place: string; tight: boolean; shown: Map<Id, Id[]> } | null>(null);
  const drawn = useMemo(() => {
    const was = last.current;
    if (over && was?.place === place) return was;
    const fold = foldOf(boxes, size.cols, size.height);
    const shown = new Map(boxes.map((b, i) => [b.id, b.cards.slice(0, open.includes(b.id) ? undefined : fold.rows[i]! * size.cols).map((c) => c.key)]));
    return { place, tight: fold.tight, shown };
  }, [boxes, over, place]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    last.current = drawn;
    if (!lastCard || !size.height) return;
    document.querySelector<HTMLElement>(`[data-card="${CSS.escape(lastCard)}"]`)?.focus();
    lastCard = '';
  });

  const go = (b: ProjectBox, c: MiniCard) => {
    lastCard = c.key;
    if (c.taskId) onTask(b.id, c.taskId);
    else onOpenChat(c.key);
  };
  return (
    <div className="ap-box">
      <main className={drawn.tight ? 'ap tight' : 'ap'} aria-label="All projects" ref={box} onPointerMove={point} onPointerLeave={leave} onKeyDown={arrows}>
        {boxes.map((b) => {
          const byKey = new Map(b.cards.map((c) => [c.key, c]));
          const cards = drawn.shown.get(b.id)!.flatMap((k) => byKey.get(k) ?? []);
          const more = b.cards.length - cards.length;
          return (
            <section key={b.id} className={cards.length ? 'ap-one' : 'ap-one none'} aria-label={b.name}>
              <header>
                <h2 title={b.found ? 'Here while a chat is open in its folder' : undefined}>{b.name}</h2>
                <p>{b.needs > 0 && <b>{b.needs} {b.needs === 1 ? 'needs' : 'need'} you</b>}{b.needs > 0 && ', '}{model.app.readsOpenChats && !model.offline ? STILL_READING : countsOf(b, model.offline)}</p>
                {(more > 0 || open.includes(b.id)) && (
                  <Button aria-expanded={more <= 0} onClick={() => setOpen((l) => (l.includes(b.id) ? l.filter((x) => x !== b.id) : [...l, b.id]))}>
                    {more > 0 ? (cards.length ? `${more} more` : `Show ${more}`) : 'Show fewer'}
                  </Button>
                )}
                <Button onClick={() => onMap(b.id)}>Open the map</Button>
              </header>
              {cards.length > 0 && (
                <div className="ap-cards">
                  {cards.map((c) => (
                    <Mini key={c.key} c={c} all={model.accounts} onOpen={() => go(b, c)} />
                  ))}
                </div>
              )}
            </section>
          );
        })}
      </main>
      {children}
    </div>
  );
}

const countsOf = (b: ProjectBox, offline: boolean) => (offline ? 'not known' : [`${b.works || 'nothing'} at work`, b.quiet && `${b.quiet} quiet${b.problems ? ` (${b.problems} with a problem)` : ''}`].filter(Boolean).join(', '));

function Mini({ c, all, onOpen }: { c: MiniCard; all: Model['accounts']; onOpen(): void }) {
  return (
    <button type="button" className={c.needs ? 'ap-card needs' : 'ap-card'} data-card={c.key} title={`${c.name}\n${c.says}`} onClick={onOpen}>
      <strong>{c.name}</strong>
      <span className="ap-says">
        <Sign is={c.is} />
        <span>{c.says}</span>
      </span>
      {c.who.length > 0 && (
        <span className="ap-who">
          {c.who.map(({ account, chats }) => (
            <span key={account.id} title={`${chats} ${chats === 1 ? 'chat' : 'chats'} on ${account.name}`} style={{ '--c': accColor(account) } as React.CSSProperties}>
              <Icon name={account.look.icon} />
              <i>{shortName(account, all)}</i>
              {c.taskId && ` ${chats}`}
            </span>
          ))}
        </span>
      )}
    </button>
  );
}

// The arrow keys go through the cards, to the next and the one before, whatever project they are in.
function arrows(e: React.KeyboardEvent<HTMLElement>) {
  const by = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
  if (!by || e.metaKey || e.altKey) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('.ap-card')];
  const at = all.indexOf(e.target as HTMLElement);
  const next = all[at < 0 ? (by > 0 ? 0 : all.length - 1) : at + by];
  if (!next) return;
  e.preventDefault();
  next.focus();
}
