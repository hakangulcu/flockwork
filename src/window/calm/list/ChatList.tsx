// The list at the left of the new pages: each project with its pieces of work, one row for each, under who needs him, who works, who is
// idle and who stands still. A row opens to its chats, the jobs of its agents, its other agents at work and its short questions to other
// models. What it says: pieces.ts. Folded, it is a strip with the sign of each row (Strip.tsx).
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { usedAccount, type Chat, type Id, type Provider } from '../../../shared/protocol';
import { Icon, Own, accColor } from '../../components/icons';
import { treeKeys } from '../../components/treeKeys';
import { Button, Chip, Input } from '../../components/parts';
import { chatsAtWork } from '../../listWords';
import type { Merges } from '../../home';
import type { Model } from '../../model';
import { sameThing, type Thing } from '../../side/thing';
import { always, useSession } from '../../state/session';
import { Sign } from '../parts';
import type { ListIs } from '../../components/TopBar';
import { WorkSign, type WorkIs } from '../work';
import { HEADS, finds, hold, listOf, needsFound, opensItself, type Group, type Kid, type Need, type Piece, type WorkList } from './pieces';
import { Strip, type StripItem } from './Strip';
import './list.css';

export interface ChatListProps {
  model: Model;
  view: string; // 'all' or a project
  merges?: Merges; // what git said of the branches
  shown: Thing | null; // what is open at the right
  only: Id | null; // the account whose chats alone show
  needsOnly: boolean;
  history: string | null; // the project whose History is open, or 'all'
  width: number;
  folded: boolean; // to its signs
  onUnfold(byKeys: boolean): void;
  filterRef?: React.RefObject<HTMLInputElement | null>;
  onOpen(t: Thing): void;
  onFull(t: Thing): void; // pressed twice: full size
  onGo(projectId: Id): void;
  onAsked(k: Kid): void; // the messages of short questions, and only those
  onOnly(id: Id | null): void;
  onNeedsOnly(on: boolean): void;
  onHistory(projectId: Id): void;
}

const LOOKS = 60_000; // a pointer that has not moved for so long lies there, but nobody looks
// A row that has left while he points at the list: it stands there and does nothing. The keys can leave it, so it is not `disabled`.
const leftOr = (gone: boolean | undefined, press: () => void) => ({ 'aria-disabled': gone || undefined, onClick: gone ? undefined : press });
// The sign has a word of its own for the ring of a result; that of a silent, used-up or waiting one says what it is.
const StateSign = ({ is, says, by }: { is: WorkIs; says?: string; by?: Provider | null }) =>
  says ? (
    <span className="wl-sign" role="img" aria-label={says}>
      <WorkSign is={is} />
    </span>
  ) : (
    <WorkSign is={is} vendor={by} />
  );
const opensOf = (k: Kid): Thing => k.job?.opens ?? (k.kind === 'agents' ? { kind: 'team', chatId: k.chatId, name: 'Agents at work', agentIds: k.ids } : { kind: 'chat', id: k.chatId });

const treeId = (p: Piece): string => (p.taskId ? p.key : `c:${p.key}`);

export function ChatList(props: ChatListProps) {
  const { model, view, merges, shown, only, folded } = props;
  const needsOnly = props.needsOnly && view === 'all' && !folded; // the list of one project says it with its first head
  const nav = useRef<HTMLElement>(null);
  const [typed, setTyped] = useState('');
  // What he opened (true) or shut (false) himself: projects on Home and All projects, on their map, older work, and pieces.
  const [byHand, setByHand] = useSession<Record<string, boolean>>('list:open', {}, always);

  // The account he pressed: the list has only its chats, and what holds one. Below it the accounts stay where they are, under his
  // pointer: the list keeps the height that it has with all of them. It is measured, once for each list, before he sees anything of it.
  const whole = useMemo(() => listOf(model, undefined, view, merges), [model, view, merges]);
  const above = useRef<HTMLDivElement>(null);
  const scrolled = useRef<number | null>(null); // as he pressed: the browser would scroll after a row that moved
  const list = !only ? '' : JSON.stringify([view, typed, needsOnly, byHand, whole.needs.length, whole.groups.map((g) => [g.id, g.busy, g.older.length, g.closed, g.pieces.map((p) => [p.key, p.head, p.kids.length])])]);
  const [kept, setKept] = useState<{ list: string; h: number | null } | null>(null); // h: null while it is measured
  const measures = kept?.list === list && kept.h === null;
  const picked = !measures ? model.accounts.find((a) => a.id === only) : undefined;
  useLayoutEffect(() => {
    if (folded) return;
    if (measures) setKept({ list, h: above.current!.offsetHeight });
    else if (picked && kept?.list !== list) setKept({ list, h: null });
    else if (scrolled.current !== null) [nav.current!.scrollTop, scrolled.current] = [scrolled.current, null];
  });
  const account = picked?.id;
  const live = useMemo(() => (account ? listOf(model, (c: Chat) => usedAccount(c) === account, view, merges) : whole), [model, view, merges, account, whole]);

  // While he points at it or goes along it with the keys, nothing changes its place. What he presses himself shows at once.
  const looks = useRef({ over: false, keys: false, at: 0 });
  const [, look] = useState(0);
  const leaves = (what: 'over' | 'keys') => {
    looks.current[what] = false;
    look((n) => n + 1);
  };
  const situation = `${view} ${account} ${needsOnly} ${typed}`;
  const drawn = useRef<{ situation: string; list: WorkList } | null>(null);
  const was = drawn.current;
  const { over, keys, at } = looks.current;
  const stands = !!was && was.situation === situation && (model.offline || ((over || keys) && Date.now() - at < LOOKS));
  const all = stands && was.list !== live ? hold(live, was.list) : live;
  if (!measures) drawn.current = { situation, list: all };

  const isOpen = (key: string, usual = false) => byHand[key] ?? usual;
  const turn = (keys: string[], open: boolean) =>
    setByHand((o) => {
      const known = new Set([...model.projects.map((p) => p.id), ...model.tasks.map((t) => `t:${t.id}`), ...model.chats.map((c) => c.id)]);
      const next = Object.fromEntries(Object.entries(o).filter(([k]) => known.has(k.replace(/^(all|map|older|jobs):/, '')) || k.startsWith('asked:')));
      return { ...next, ...Object.fromEntries(keys.map((k) => [k, open])) };
    });

  // Who leads jobs opens by itself once, with the first of them that goes on, unless he shut it before. Never while he is in the list, as
  // that would move the rows under his pointer.
  const opens = over || keys || model.offline ? '' : opensItself(live, byHand).join(' ');
  useEffect(() => {
    if (opens) turn(opens.split(' '), true);
  }, [opens]); // eslint-disable-line react-hooks/exhaustive-deps

  // The first head says which account it is, on its own line: one more would push the accounts down.
  let told = false;
  const headOf = (title: string, back = () => props.onOnly(null)): ReactNode => {
    if (!picked || told) return title;
    told = true;
    const says = `${picked.name} · ${title}`; // where both have no room, the account stays whole
    return (
      <>
        <span className="on" title={says}>{says}</span>
        <button title="Show the chats of all accounts again" onClick={back}>
          Show all
        </button>
      </>
    );
  };

  const arrow = (key: string, open: boolean, name: string, title: string, others: () => string[] = () => [key]) => (
    <button type="button" className="chev wl-chev" aria-expanded={open} aria-label={`${open ? 'Fold' : 'Unfold'} ${name}`} title={title} onClick={(e) => turn(e.altKey ? others() : [key], !open)}>
      <Icon name="chevron" />
    </button>
  );
  const pieceRow = (p: Piece, { open, kids = p.kids, project, parent, siblings }: { open: boolean; kids?: Kid[]; project?: string; parent?: string; siblings?: readonly Piece[] }) => {
    const lit = !!shown && (sameThing(shown, p.opens) || (!open && shown.kind === 'chat' && p.chats.includes(shown.id)));
    return (
      <div key={p.key} className="wl-piece">
        <div className="wl-row" data-head={p.head} data-is={p.is} data-strong={p.strong || undefined} data-still={p.still || undefined} data-lit={lit || undefined} data-gone={p.gone}>
          {kids.length > 0 ? arrow(p.key, open, p.name, open ? 'Shut it (Option+click: all of this project)' : 'Show its chats and agents (Option+click: all of this project)', () => (siblings ?? [p]).filter((x) => x.kids.length).map((x) => x.key)) : <i />}
          <button type="button" className="wl-name" data-tree-row="" data-tree-id={treeId(p)} data-tree-parent={parent} title={p.title()} {...leftOr(p.gone, () => props.onOpen(p.opens))} onDoubleClick={p.gone ? undefined : () => props.onFull(p.opens)}>
            <StateSign is={p.is} says={p.says} by={p.by} />
            <span className="n">
              {p.name}
              {project && <small> · {project}</small>}
            </span>
            <span className="wl-end">{p.end}</span>
          </button>
        </div>
        {open && kids.map((k) => (k.kind === 'more' ? moreRow(k, p) : (!k.behind || isOpen(`jobs:${p.key}`)) && kidRow(k, treeId(p))))}
      </div>
    );
  };
  // The finished jobs that have no row of their own yet.
  const moreRow = (k: Kid, p: Piece) => {
    const all = isOpen(`jobs:${p.key}`);
    return (
      <div key={k.key} className="wl-row wl-kid" data-job="more" data-gone={k.gone}>
        <button type="button" className="wl-name" data-tree-row="" data-tree-id={k.key} data-tree-parent={treeId(p)} aria-expanded={all} title={k.title()} {...leftOr(k.gone, () => turn([`jobs:${p.key}`], !all))}>
          <i className="wl-v">
            <Icon name="chevron" />
          </i>
          <span className="n">{k.name}</span>
        </button>
      </div>
    );
  };
  const kidRow = (k: Kid, parent: string) => {
    const thing = opensOf(k);
    const says = k.says?.();
    return (
      <div key={k.key} className="wl-row wl-kid" data-tone={says?.tone || undefined} data-job={k.job?.is} data-on={k.lit || undefined} data-hit={k.hit} data-lit={(k.kind !== 'asked' && !!shown && sameThing(shown, thing)) || undefined} data-gone={k.gone}>
        <button type="button" className="wl-name" data-tree-row="" data-tree-id={k.key} data-tree-parent={parent} title={k.title()} {...leftOr(k.gone, () => (k.kind === 'asked' ? props.onAsked(k) : props.onOpen(thing)))} onDoubleClick={k.kind === 'chat' && !k.gone ? () => props.onFull(thing) : undefined}>
          <i className="wl-v">{k.job ? <WorkSign is={k.job.is} says={k.job.says} vendor={k.job.by} /> : k.kind !== 'agents' && <Sign vendor={k.vendor} size={11} />}</i>
          <span className="n">{k.name}</span>
          <span className="wl-end">
            {k.ended && <WorkSign is="ended" />}
            {says?.end}
          </span>
        </button>
      </div>
    );
  };
  const keyOf = (g: Group) => `${view === 'all' ? 'all' : 'map'}:${g.id}`;
  const isUnfolded = (g: Group) => isOpen(keyOf(g), g.busy || view !== 'all');
  const groupOf = (g: Group) => {
    const key = keyOf(g);
    const open = isUnfolded(g);
    const older = `older:${g.id}`;
    const olderOpen = g.older.length > 0 && isOpen(older);
    const n = g.older.length + g.closed;
    const id = `p:${g.id}`;
    // Shut, it says itself who calls him there.
    const is = open ? null : g.is;
    return (
      <section key={g.id} data-quiet={!open || undefined}>
        <div className="wl-row wl-project" data-is={is ?? undefined} data-fresh={(!open && g.fresh) || undefined}>
          {arrow(key, open, g.name, open ? `Hide the work in ${g.name}` : `Show the work in ${g.name}`)}
          {picked && !told ? (
            <h3>{headOf(g.name)}</h3>
          ) : (
            <button type="button" className="wl-name" data-tree-row="" data-tree-id={id} title={g.title()} onClick={() => props.onGo(g.id)}>
              {is && <StateSign is={is} says={g.says} by={g.by} />}
              <span className="n">{g.name}</span>
              {!open && <span className="wl-end">{g.end}</span>}
            </button>
          )}
        </div>
        {open &&
          g.pieces.map((p, i) => (
            <Fragment key={p.key}>
              {p.head !== g.pieces[i - 1]?.head && (
                // While the app is not connected nobody knows who works: the words go, and their place stays.
                <h4 className="wl-head" data-head={p.head}>
                  {!model.offline && (
                    <>
                      {HEADS[p.head]} <b>{g.pieces.filter((x) => x.head === p.head).length}</b>
                    </>
                  )}
                </h4>
              )}
              {pieceRow(p, { open: isOpen(p.key), parent: id, siblings: g.pieces })}
            </Fragment>
          ))}
        {open && !g.pieces.length && !n && <p className="wl-note">No open tasks or chats.</p>}
        {open && n > 0 && (
          <div className="wl-row wl-older" data-lit={props.history === g.id || undefined}>
            {g.older.length > 0 ? arrow(older, olderOpen, `older work in ${g.name}`, olderOpen ? 'Hide them' : 'Show those that are still in the app here') : <i />}
            <button type="button" className="wl-name" data-tree-row="" data-tree-id={older} data-tree-parent={id} title={[g.older.length && `${g.older.length} from before yesterday, still in the app: the arrow shows them here`, `${g.closed} closed in History`].filter(Boolean).join('\n')} onClick={() => props.onHistory(g.id)}>
              <span className="n">{n} older</span>
            </button>
          </div>
        )}
        {open && olderOpen && g.older.map((p) => pieceRow(p, { open: isOpen(p.key), parent: older, siblings: g.older }))}
      </section>
    );
  };

  const needRow = (x: Need) => {
    const thing: Thing = { kind: 'chat', id: x.id };
    return (
      <div key={x.id} className="wl-row" data-is={x.is} data-strong="" data-lit={(!!shown && sameThing(shown, thing)) || undefined} data-gone={x.gone}>
        <i />
        <button type="button" className="wl-name" data-tree-row="" data-tree-id={`c:${x.id}`} title={x.title()} {...leftOr(x.gone, () => props.onOpen(thing))} onDoubleClick={x.gone ? undefined : () => props.onFull(thing)}>
          <WorkSign is={x.is} />
          <span className="n">
            {x.name}
            {x.project && <small> · {x.project}</small>}
          </span>
          <span className="wl-end">{x.word}</span>
        </button>
      </div>
    );
  };

  // One sign for each row that the list shows with a sign, in its order; a project that he shut has one always, so that
  // none of them moves under his pointer when somebody begins or asks there.
  const signs = (): StripItem[] =>
    all.groups.flatMap((g): StripItem[] => {
      const project = all.groups.length > 1 ? g.name : undefined;
      if (!isUnfolded(g)) return [{ key: `p:${g.id}`, part: g.id, ...(g.is ? { is: g.is, sign: g.says, by: g.by } : { is: g.rests.is, sign: g.rests.says, head: 'idle' as const }), name: g.name, says: g.title(), onPress: () => props.onGo(g.id) }];
      return g.pieces.map((p) => ({
        key: treeId(p), part: `${g.id} ${p.head}`, head: p.head, is: p.is, sign: p.says, by: p.by, name: p.name, project, says: p.title().split('\n')[0]!.replace(`${p.name}: `, ''), gone: p.gone,
        lit: !!shown && (sameThing(shown, p.opens) || (shown.kind === 'chat' && p.chats.includes(shown.id))), onPress: () => props.onOpen(p.opens), onFull: () => props.onFull(p.opens),
      }));
    });

  const looksFor = !!typed.trim();
  const found = looksFor && !needsOnly ? finds(model, all, typed) : [];
  const needs = needsOnly ? needsFound(model, all.needs, typed) : [];
  const first: Thing | undefined = needsOnly ? needs[0] && { kind: 'chat', id: needs[0].id } : found[0]?.first;
  const onIt = picked ? `on ${picked.name} ` : '';
  const here = model.chats.filter((c) => model.live(c) && (view === 'all' || c.projectId === view));
  const frame = {
    'aria-label': 'Chats',
    ref: nav,
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      Object.assign(looks.current, { keys: true, at: Date.now() });
      treeKeys(e, nav.current, props.filterRef?.current);
    },
    onBlur: (e: React.FocusEvent<HTMLElement>) => !e.currentTarget.contains(e.relatedTarget) && leaves('keys'),
    onPointerMove: () => Object.assign(looks.current, { over: true, at: Date.now() }),
    onPointerLeave: () => leaves('over'),
  };
  if (folded)
    return (
      <nav className="tree wl" data-folded="" {...frame}>
        <Strip items={signs()} only={picked} onAll={() => props.onOnly(null)} onUnfold={props.onUnfold} />
      </nav>
    );
  return (
    <nav className="tree wl" style={{ width: props.width }} {...frame}>
      <div ref={above} style={picked && kept?.h ? { minHeight: kept.h } : undefined}>
        {/* What is left is in sight also when he had scrolled down to the accounts */}
        <div style={picked && { position: 'sticky', top: 0 }}>
          {(model.projects.length > 0 || typed) && (
            <Input
              ref={props.filterRef}
              type="search"
              className="filter"
              aria-label="Find a chat"
              title="Find a chat (⌘F)"
              placeholder="Find a chat (⌘F)"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && looksFor && first) props.onOpen(first);
                if (e.key !== 'Escape' || !typed) return;
                e.stopPropagation(); // clears the filter only, and leaves the panel open
                setTyped('');
              }}
            />
          )}
          {/* It keeps its room also when nobody needs him: who asks while he points at the list must not push the rows down. Of one
              project the first head says it */}
          {view === 'all' && (
            <div className="tree-bar">
              {(all.need > 0 || needsOnly) && (
                <Button small type="button" aria-pressed={needsOnly} title="Show only chats that need you in this list" onClick={() => props.onNeedsOnly(!needsOnly)}>
                  <WorkSign is={all.calm ? 'failed' : 'asks'} />
                  Needs you
                  <Chip small tone={all.calm ? undefined : 'needs'}>
                    {all.need}
                  </Chip>
                </Button>
              )}
            </div>
          )}
          {looksFor ? (
            <>
              <h3>{headOf('Found')}</h3>
              {needs.map(needRow)}
              {found.map((h) => pieceRow(h.piece, { open: h.open || isOpen(h.piece.key), kids: h.kids, project: view === 'all' ? h.project : undefined }))}
              {!found.length && !needs.length && <p className="wl-note">No chat {onIt}matches “{typed.trim()}”.</p>}
            </>
          ) : needsOnly ? (
            <>
              <h3>
                {headOf('Needs you', () => (props.onNeedsOnly(false), props.onOnly(null)))}
                {!picked && <button onClick={() => props.onNeedsOnly(false)}>Show all</button>}
              </h3>
              {needs.map(needRow)}
              {!needs.length && <p className="wl-note">{picked ? `No chat ${onIt}needs you here.` : 'Nothing needs you here.'}</p>}
            </>
          ) : (
            <>
              {all.groups.map(groupOf)}
              {picked && !all.groups.length && whole.groups.length > 0 && <h3>{headOf('No chats here')}</h3>}
            </>
          )}
        </div>
      </div>
      <h3>
        Accounts <span>{model.accounts.length}</span>
        {only && !told && <button onClick={() => props.onOnly(null)}>Show all</button>}
      </h3>
      {model.accounts.map((a) => {
        const has = chatsAtWork(model, here.filter((c) => usedAccount(c) === a.id), view === 'all' ? 'across all projects' : 'in this project');
        return (
          <button
            key={a.id}
            className="tr"
            data-tree-row=""
            data-tree-id={'a:' + a.id}
            aria-pressed={only === a.id}
            title={only === a.id ? 'Show the chats of all accounts again' : `Show only the chats on ${a.name}: ${has}`}
            style={{ '--c': accColor(a) } as CSSProperties}
            onClick={() => {
              scrolled.current = nav.current!.scrollTop;
              props.onOnly(only === a.id ? null : a.id);
            }}
          >
            <Own account={a} full />
          </button>
        );
      })}
    </nav>
  );
}

// Above the list of messages, while that has only those of some short questions.
export function OnlyThose({ says, onAll }: { says: string; onAll(): void }) {
  return (
    <p className="wl-only">
      Only {says}
      <button type="button" className="link" onClick={onAll}>
        Show all messages
      </button>
    </p>
  );
}
// The model with only the messages to and from these chats: the panel of messages reads them from it.
export function onlyThose(model: Model, ids: readonly Id[]): Model {
  const those = new Set<string>(ids);
  return Object.create(model, { exchanges: { value: model.exchanges.filter((e) => [e.ask, e.answer].some((m) => m && (those.has(m.from) || those.has(m.to)))) } }) as Model;
}

// A new chat goes to the account whose chats alone the list shows, or it would not be in it. Folded, the strip shows the account too.
export const accountOfNew = (only: Id | null, list: ListIs | undefined): Id | null => (list === 'shown' || list === 'hidden' ? only : null);
