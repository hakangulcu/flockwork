// The bar at the top: a tab for Home, for all projects and for each of them, the two things to start, and one menu for the rest.
import { countOf, leftOut, modelAtWork, needsHim, type Counts } from '../counts';
import { taskWords } from '../listWords';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Chat, Id, Project } from '../../shared/protocol';
import type { Verdict } from '../../shared/verdict';
import { SIGNS, type Model, type Shape } from '../model';
import { moved } from '../state/tabs';
import { keepInSight } from './openTab';
import { Button, IconButton, Menu, MenuButton, Sign, type MenuItem } from './parts';
import './topbar.css';
import type { Vendor } from '../calm/parts';
import { WorkSign } from '../calm/work';
import { projectItems } from '../calm/find/ThingMenus';
import { nightLine } from '../night';
import { NEXT } from '../state/pages';

export type Page = 'home' | 'map' | 'switches';

export interface ProjectTab {
  id: Id;
  name: string;
  found?: boolean; // only there while a chat is open in its folder
  is: Shape; // the sign that the project has in the list of chats too (taskWords)
  says?: string; // that sign in words
  vendor?: Vendor; // whose colour that has while somebody is at work there
  still?: boolean; // silent or used up: white
  needs: number; // needsHim
  calm?: boolean; // of these nobody asks, they only failed: the number is white
}

export const tabsOf = (model: Model, projects: readonly Project[], verdicts?: ReadonlyMap<Id, Verdict>): ProjectTab[] =>
  projects.map((p) => {
    const chats = model.chats.filter((c) => c.projectId === p.id && model.live(c));
    const at = countOf(model, p.id);
    if (!NEXT) return { id: p.id, name: p.name, found: p.found, ...earlier(model, chats, at), needs: needsHim(at) };
    const shown = chats.filter((c) => !leftOut(model).has(c.id));
    const { sign, short, still, calm } = taskWords(model, shown, at.tasks.length, verdicts);
    return { id: p.id, name: p.name, found: p.found, is: sign, says: short, vendor: modelAtWork(model, shown), still, needs: needsHim(at), calm: calm && !at.tasks.length };
  });

// The earlier look: green as long as one works there, else who needs him.
function earlier(model: Model, chats: readonly Chat[], at: Counts): Pick<ProjectTab, 'is' | 'says'> {
  const problem = model.problem(chats);
  const is = model.offline ? 'offline' : at.chats ? 'working' : at.waits.length ? 'waiting' : problem ? 'problem' : chats.length ? 'done' : 'new';
  return { is, says: problem ? `Done, ${problem}` : SIGNS[is === 'waiting' ? 'you' : is].word };
}

const needText = (n: number) => `${n} ${n === 1 ? 'needs' : 'need'} you`;
// A tab in words: what its sign and its number say to the eye.
const saidOf = (p: ProjectTab) => [p.name, p.needs > 0 && needText(p.needs), p.is !== 'waiting' && signed(p) && p.says?.replace(/^./, (x) => x.toLowerCase())].filter(Boolean).join(', ');
// One without a chat, or only with new ones, has none.
const signed = (p: ProjectTab) => p.is !== 'new' || !!p.still;
const Count = ({ n, calm }: { n: number; calm?: boolean }) => (
  <span className="tb-count" data-calm={calm || undefined} title={`${n} ${n === 1 ? 'chat needs' : 'chats need'} you (⌘J goes to the next)`}>
    {n}
  </span>
);

// lost: it was hidden, and is gone.
export type SideIs = 'shown' | 'hidden' | 'none' | 'lost';
const SIDE_SAYS: Record<SideIs, string> = {
  shown: 'Hide the side (⇧⌘B)',
  hidden: 'Show the side again (⇧⌘B)',
  none: 'Nothing is open at the right',
  lost: 'What was open at the right is not there any more',
};

// The list at the left. The last four: it cannot be seen now, and why.
export type ListIs = 'shown' | 'hidden' | 'narrow' | 'settings' | 'trail' | 'covered';
const LIST_SAYS: Record<ListIs, string> = {
  shown: 'Hide the list of chats',
  hidden: 'Show the list of chats (⌘F)',
  narrow: 'The window is too narrow for the list of chats',
  settings: 'Go back from Settings to see the list of chats',
  trail: 'Go back from What happened to see the list of chats',
  covered: 'What is open fills the window, so the list of chats has no room',
};

export function TopBar(props: {
  at: string | null; // 'home', 'all' or a project's id; null: a page that belongs to none of them, such as Settings
  projects: readonly ProjectTab[];
  onGo(to: string): void;
  onOrder(ids: Id[]): void;
  onNew(): void;
  onNewTask(): void;
  onNewProject(): void;
  onProjectSettings(id: Id): void;
  onRecord(id: Id): void;
  onSwitches(id: Id): void;
  switches(id: Id): boolean; // on in that project
  onNewChatIn?(id: Id): void;
  onRemoveProject?(id: Id): void;
  list?: boolean; // the list of all chats is open
  listIs?: ListIs; // what the button for it says; without it the page has no such list
  strip?: boolean; // folded, it leaves its signs there (calm/list/Strip.tsx)
  onList?(): void;
  onImport(): void;
  onHistory(): void;
  onPalette(): void;
  night: boolean; // it is on
  onNight(): void;
  onSettings(): void;
  onSmall?(e: React.MouseEvent): void; // only in the app: a browser keeps its own size
  side?: SideIs; // what the page has at its right
  onSide?(): void;
}) {
  const { at, projects } = props;
  const list = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState(''); // the tabs that there is no room for, whole or in part: only whole ones show
  const over = cut !== '';
  const [held, setHeld] = useState<Id | null>(null);
  const [menu, setMenu] = useState<{ id: Id; x: number; y: number } | null>(null);
  const skip = useRef(false); // the click that ends a drag is none
  const now = useRef(props);
  now.current = props;

  const follows = useRef(true); // the row keeps the open tab in sight
  const bring = useRef(() => {});
  bring.current = () => list.current!.querySelector(held ? `[data-tab="${CSS.escape(held)}"]` : '[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });

  const names = projects.map((p) => p.name + p.needs).join('\n');
  useLayoutEffect(() => {
    const el = list.current!;
    const look = () => {
      const box = el.getBoundingClientRect();
      const out = [...el.querySelectorAll<HTMLElement>('[role=tab]')].filter((t) => {
        const { left, right } = t.getBoundingClientRect();
        return left < box.left - 1 || right > box.right + 1;
      });
      setCut(out.map((t) => t.dataset.tab ?? t.textContent).join('\n'));
    };
    look();
    return keepInSight(el, follows, () => bring.current(), look);
  }, [names]);
  const order = projects.map((p) => p.id).join();
  useLayoutEffect(() => {
    follows.current = true;
    bring.current();
  }, [at, over, order, held]);

  // To the place of the one beside it, as long as that is one of the same kind.
  const shift = (id: Id, by: 1 | -1) => {
    const all = now.current.projects;
    const i = all.findIndex((p) => p.id === id);
    if (!all[i] || !all[i + by] || !!all[i].found !== !!all[i + by]!.found) return;
    now.current.onOrder(moved(all.map((p) => p.id), id, i + by));
  };
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  const onPointerDown = (e: React.PointerEvent, id: Id) => {
    if (e.button) return;
    const from = e.clientX;
    const was = projects.map((p) => p.id);
    let on = false;
    const move = (ev: PointerEvent) => {
      if (!on && Math.abs(ev.clientX - from) < 5) return;
      if (!on) setHeld(id);
      on = true;
      // Behind each one whose middle the pointer passed, however far one step of it goes.
      const all = now.current.projects;
      const i = all.findIndex((p) => p.id === id);
      const kin = all.flatMap((p, n) => (!p.found === !all[i]?.found ? [n] : []));
      const middles = all.map((p) => {
        const b = list.current!.querySelector(`[data-tab="${CSS.escape(p.id)}"]`)?.getBoundingClientRect();
        return b ? b.left + b.width / 2 : 0;
      });
      let to = i;
      while (to < kin.at(-1)! && ev.clientX > middles[to + 1]!) to++;
      while (to > kin[0]! && ev.clientX < middles[to - 1]!) to--;
      if (to !== i) now.current.onOrder(moved(all.map((p) => p.id), id, to));
    };
    const end = () => {
      stop.current?.();
      if (!on) return;
      setHeld(null);
      skip.current = true;
      setTimeout(() => (skip.current = false));
    };
    const back = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || !on) return;
      ev.preventDefault();
      ev.stopPropagation(); // it shuts nothing else
      now.current.onOrder(was);
      end();
    };
    stop.current = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', end);
      removeEventListener('pointercancel', end);
      removeEventListener('keydown', back, true);
      stop.current = null;
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', end);
    addEventListener('pointercancel', end);
    addEventListener('keydown', back, true);
  };

  // One tab takes Tab; the arrows go on from it, and with Option they take the project along.
  const onKeyDown = (e: React.KeyboardEvent) => {
    const all = [...list.current!.querySelectorAll<HTMLElement>('[role=tab]')];
    const i = all.indexOf(e.target as HTMLElement);
    const to = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: all.length - 1 }[e.key];
    if (to === undefined || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    const id = all[i]?.dataset.tab;
    if (!e.altKey) all[(to + all.length) % all.length]!.focus();
    else if (id && Math.abs(to - i) === 1) shift(id, to > i ? 1 : -1);
  };

  const out = new Set(cut.split('\n'));
  const hint = (p: ProjectTab) => [projects.indexOf(p) < 7 && `⌘${projects.indexOf(p) + 3}`, p.found && 'Here while a chat is open in its folder'].filter(Boolean).join(' · ');
  const known = at !== null && (at === 'home' || at === 'all' || projects.some((p) => p.id === at));
  const tab = (id: string, name: string, title: string, p?: ProjectTab) => (
    <button
      key={id}
      type="button"
      role="tab"
      className={[p?.found && 'found', held === id && 'held', out.has(p ? id : name) && 'cut'].filter(Boolean).join(' ') || undefined}
      data-tab={p && id}
      data-still={p?.still || undefined}
      aria-selected={at === id}
      tabIndex={at === id || (!known && id === 'home') ? 0 : -1}
      title={title}
      aria-label={p && saidOf(p)}
      onClick={() => skip.current || props.onGo(id)}
      onPointerDown={p && ((e) => onPointerDown(e, id))}
      onContextMenu={
        p &&
        ((e) => {
          e.preventDefault();
          setMenu({ id, x: e.clientX, y: e.clientY });
        })
      }
    >
      {p && signed(p) && (NEXT && (p.is === 'working' || p.is === 'ended') ? <WorkSign is={p.is === 'ended' ? 'ended' : 'works'} vendor={p.vendor} /> : <Sign is={p.is} title={p.says} />)}
      <span>{name}</span>
      {p && p.needs > 0 && <Count n={p.needs} calm={p.calm} />}
    </button>
  );

  const item = (p: ProjectTab): MenuItem => ({ label: p.name, keys: p.needs ? needText(p.needs) : undefined, title: hint(p) || undefined, onPick: () => props.onGo(p.id) });
  const found = projects.filter((p) => p.found);
  const all: MenuItem[] = [
    { label: 'Home', keys: '⌘1', onPick: () => props.onGo('home') },
    { label: 'All projects', keys: '⌘2', onPick: () => props.onGo('all') },
    'line',
    ...projects.filter((p) => !p.found).map(item),
    ...(found.length ? (['line', ...found.map(item)] as const) : []),
  ];
  const more: MenuItem[] = [
    { label: 'Find or do anything', keys: '⌘K', onPick: props.onPalette },
    ...(NEXT && props.onList ? [{ label: props.list ? `${props.strip ? 'Fold' : 'Hide'} the list of chats` : 'List of chats', keys: '⌘F', onPick: props.onList }] : []),
    { label: 'Import chats', onPick: props.onImport },
    { label: 'History', title: 'Chats that were open on this Mac and are closed now', onPick: props.onHistory },
    { label: nightLine(props.night), onPick: props.onNight },
    { label: 'Settings', keys: '⌘,', title: 'Accounts, limits, permissions, chats, projects and look', onPick: props.onSettings },
  ];
  const needs = projects.reduce((n, p) => n + (out.has(p.id) ? p.needs : 0), 0);
  return (
    <header className="tb">
      <Lights />
      {props.listIs && (
        // As at the other end: the press leaves the keys where they are.
        <IconButton icon="list" className="tb-list" label={props.listIs === 'shown' ? `${props.strip ? 'Fold' : 'Hide'} the list of chats` : 'Show the list of chats'} title={props.strip && props.listIs === 'shown' ? 'Fold the list of chats to its signs' : LIST_SAYS[props.listIs]} aria-keyshortcuts={props.listIs === 'hidden' ? 'Meta+F' : undefined} disabled={props.listIs !== 'shown' && props.listIs !== 'hidden'} onMouseDown={(e) => e.preventDefault()} onClick={props.onList} />
      )}
      <div className="tb-tabs" role="tablist" aria-label="Home and projects" ref={list} onKeyDown={onKeyDown}>
        {tab('home', 'Home', 'Home (⌘1)')}
        {tab('all', 'All projects', 'All projects (⌘2)')}
        {projects.map((p) => tab(p.id, p.name, [p.name, hint(p)].filter(Boolean).join('\n'), p))}
      </div>
      {over && (
        <span className="tb-all">
          <MenuButton icon="down" label="All tabs" items={all} />
          {needs > 0 && <Count n={needs} calm={projects.every((p) => !out.has(p.id) || !p.needs || p.calm)} />}
        </span>
      )}
      <IconButton icon="plus" label="New project" title="Add a project" onClick={props.onNewProject} />
      <div className="tb-end">
        <Button title="New chat (⌘N)" onClick={props.onNew}>
          New chat
        </Button>
        <Button className="tb-task" title="A task gets a branch and a copy of the code of its own" onClick={props.onNewTask}>
          New task
        </Button>
        {props.onSmall && <IconButton icon="small" label="Small window" title="Small window (⌘B)" onClick={props.onSmall} />}
        <MenuButton icon="more" label="More" title="Find, Import chats, History, Night mode, Settings" items={more} />
        {props.side && (
          // The press leaves the keys where they are: a field at the side has them again when it is back.
          <IconButton icon="side" label={props.side === 'shown' ? 'Hide the side' : 'Show the side'} title={SIDE_SAYS[props.side]} aria-keyshortcuts="Meta+Shift+B" disabled={props.side === 'none' || props.side === 'lost'} onMouseDown={(e) => e.preventDefault()} onClick={props.onSide} />
        )}
      </div>
      {menu && <Menu label="Project" at={menu} onClose={() => setMenu(null)} items={projectItems(props, menu.id)} />}
    </header>
  );
}

// Before there is anything to go to.
export const Bare = () => (
  <header className="tb">
    <Lights />
  </header>
);

const Lights = () => (
  <div className="tb-lights" aria-hidden="true">
    <i />
    <i />
    <i />
  </div>
);
