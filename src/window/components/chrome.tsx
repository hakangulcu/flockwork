// The parts around the map: the chat tree and the status bar.
import { countOf, isCalm, waitsForHim } from '../counts';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { NewBuild, NotesOff, OrchestratorBridge } from '../../main/bridge';
import { FAILED } from '../../shared/says';
import { usedAccount, type Account, type Chat, type Id, type Task } from '../../shared/protocol';
import { holds } from '../../shared/text';
import type { ConnectionStatus } from '../state/client';
import { NEXT } from '../state/pages';
import { useSession } from '../state/session';
import { nightHint, nightOn } from '../night';
import { clock, isRunning, isWorking, limitsText, Model, resetTime, SIGNS, STILL_READING, type Shape } from '../model';
import { fullUntil } from '../home';
import { howMuch, paceWords, usedUpUntil } from '../accountWords';
import { chatsAtWork, listWords, taskWords } from '../listWords';
import { chatsText, chatsTitle, taskSummary } from '../taskFold';
import { Icon, Own, accColor } from './icons';
import { AccountIcon, Button, Chip, IconButton, Input, MessageBar, Sign, Word } from './parts';

export function Tree(props: {
  model: Model;
  view: string;
  sel: string | null;
  only: Id | null;
  needsOnly: boolean;
  folded: ReadonlySet<Id>;
  filterRef?: React.RefObject<HTMLInputElement | null>;
  onOpen(id: Id): void;
  onFull(id: Id): void; // double-click: the chat full size
  onGo(v: string): void;
  onGoTask(projectId: Id, taskId: Id): void;
  onTask(id: Id): void;
  onToggleFold(taskId: Id, all?: boolean): void;
  onOnly(id: Id | null): void;
  onNeedsOnly(on: boolean): void;
  history: boolean; // shows in the side panel
  onHistory(): void;
}) {
  const { model, view, sel, only, needsOnly, folded } = props;
  const navRef = useRef<HTMLElement>(null);
  const [openProjs, setOpenProjs] = useSession<Id[]>('tree:openProjs', []);
  const toggleProj = (projectId: Id) =>
    setOpenProjs((cur) => (cur.includes(projectId) ? cur.filter((id) => id !== projectId) : [...cur, projectId]));
  const live = model.chats.filter((c) => model.live(c));
  const all = view === 'all' ? live : live.filter((c) => c.projectId === view);
  // The account he pressed: the list has only its chats, and what holds one. The earlier look dims the others on its map instead.
  // Below it the accounts stay where they are, under his pointer: the list keeps the height that it has with all of them. It is
  // measured, once for each list, before he sees anything of it (h: null).
  const [filter, setFilter] = useState('');
  const above = useRef<HTMLDivElement>(null);
  const scrolled = useRef<number | null>(null); // as he pressed: the browser would scroll after a row that moved
  const list = !NEXT || !only ? '' : JSON.stringify([view, filter, needsOnly, openProjs, [...folded], live.map((c) => [c.id, c.projectId, model.standsIn(c)]), model.tasks.map((t) => t.status), all.filter((c) => waitsForHim(model, c)).length]);
  const [kept, setKept] = useState<{ list: string; h: number | null } | null>(null);
  const measures = kept?.list === list && kept.h === null;
  const picked = NEXT && !measures ? model.accounts.find((a) => a.id === only) : undefined;
  useLayoutEffect(() => {
    if (measures) setKept({ list, h: above.current!.offsetHeight });
    else if (picked && kept?.list !== list) setKept({ list, h: null });
    else if (scrolled.current !== null) [navRef.current!.scrollTop, scrolled.current] = [scrolled.current, null];
  });
  const shows = (c: Chat) => !picked || usedAccount(c) === picked.id;
  const onIt = picked ? `on ${picked.name} ` : '';
  // The first head of the list says which account it is, on its own line: one more would push the accounts down.
  let told = false;
  const headOf = (title: string, all = () => props.onOnly(null)) => {
    if (!picked || told) return title;
    told = true;
    const says = `${picked.name} · ${title}`; // where both have no room, the account stays whole
    return (
      <>
        <span className="on" title={says}>{says}</span>
        <button title="Show the chats of all accounts again" onClick={all}>
          Show all
        </button>
      </>
    );
  };
  const cs = all.filter(shows);
  const hides = all.length > 0 || model.tasks.some((t) => t.projectId === view); // of what stands there without it
  const needChats = cs.filter((c) => waitsForHim(model, c));
  const calm = isCalm(model, needChats);

  const row = (c: Chat, d: number, parentRowId?: string, showProj = false) => {
    const pName = showProj ? model.project(c.projectId)?.name : undefined;
    const name = pName ? `${c.name} (${pName})` : c.name;
    const says = NEXT ? listWords(model, c) : null;
    return (
      <button
        key={c.id}
        className={'tr' + (sel === c.id ? ' on' : '')}
        data-tree-row=""
        data-tree-id={'c:' + c.id}
        data-tree-parent={parentRowId}
        style={{ '--d': d } as React.CSSProperties}
        data-still={says?.still ? '' : undefined}
        title={says ? `${name}: ${says.full}` : pName && name}
        onClick={() => props.onOpen(c.id)}
        onDoubleClick={() => props.onFull(c.id)}
      >
        {says ? <Sign says is={says.sign} title={says.word ? undefined : says.full} /> : <Sign is={model.dot(c)} title={model.label(c)} />}
        <span className={'n' + (c.unread ? ' unread' : '')}>
          {c.name}
          {pName && <small className="pmeta"> · {pName}</small>}
        </span>
        {says ? says.word && <Word is={says.sign}>{says.word}</Word> : <Word is={model.dot(c)}>{model.word(c)}</Word>}
        <AccountIcon account={model.accountOf(c)} />
      </button>
    );
  };
  const leaf = (c: Chat, d: number, parentRowId?: string): React.ReactNode => (
    <div key={c.id} style={{ display: 'contents' }}>
      {row(c, d, parentRowId)}
      {model
        .kids(c.id)
        .filter((k) => together(k, c))
        .map((k) => leaf(k, d + 1, 'c:' + c.id))}
    </div>
  );
  const holdsOne = (t: Task) => !picked || (t.status === 'done' ? model.chats.some((c) => c.taskId === t.id && shows(c)) : live.some((c) => shows(c) && model.standsIn(c) === t.id));
  const tasksOf = (projectId: Id) => model.tasks.filter((t) => t.projectId === projectId && (t.status === 'open' || t.status === 'suggested') && holdsOne(t));
  const tasks = tasksOf(view);
  const done = model.tasks.filter((t) => t.projectId === view && t.status === 'done' && holdsOne(t));
  const fits = holds(filter);
  const pool = needsOnly ? needChats : cs;
  const found = fits && pool.filter((c) => fits(c.name));
  // The groups are those of the map (standsIn). A group's roots are its chats whose master is not in the same group, or not shown.
  const together = (a: Chat, b: Chat) => shows(a) && shows(b) && a.projectId === b.projectId && model.live(a) && model.live(b) && model.standsIn(a) === model.standsIn(b);
  const isRoot = (c: Chat) => {
    const master = model.chat(c.parentId);
    return !master || !together(c, master);
  };
  const outsideTasks = (projChats: Chat[]) =>
    ([['shared', 'Shared chats'], ['terminals', 'In your terminals']] as const)
      .map(([at, name]) => ({ name, chats: projChats.filter((c) => model.standsIn(c) === at) }))
      .filter((g) => g.chats.length);

  const renderTask = (t: (typeof tasks)[number], projChats: Chat[], depth: number, parentRowId?: string, pickTask = () => props.onTask(t.id)) => {
    if (t.status === 'suggested') {
      return (
        <button
          key={t.id}
          className={'tr task' + (sel === 't:' + t.id ? ' on' : '')}
          data-tree-row=""
          data-tree-id={'t:' + t.id}
          data-tree-parent={parentRowId}
          style={{ '--d': depth } as React.CSSProperties}
          onClick={pickTask}
        >
          <Icon name="branch" />
          <span className="n">{t.name}</span>
          <span className="q">Suggested</span>
        </button>
      );
    }
    const tChats = projChats.filter((c) => model.standsIn(c) === t.id);
    const roots = tChats.filter(isRoot);
    const isFolded = folded.has(t.id);
    const sum = foldedSays(model, tChats);
    const listId = `tree-task-${t.id}`;
    return (
      <div key={t.id} style={{ display: 'contents' }}>
        <div className={'tr task fold-row' + (sel === 't:' + t.id ? ' on' : '')} style={{ '--d': depth } as React.CSSProperties}>
          <IconButton
            small
            icon="chevron"
            className="chev"
            aria-expanded={!isFolded}
            aria-controls={listId}
            label={`${isFolded ? 'Unfold' : 'Fold'} ${t.name}`}
            title={isFolded ? 'Unfold task (Option+click or ⌥⌘] for all)' : 'Fold task (Option+click or ⌥⌘[ for all)'}
            onClick={(e) => props.onToggleFold(t.id, e.altKey)}
            />
          <button
            className="task-btn"
            data-tree-row=""
            data-tree-id={'t:' + t.id}
            data-tree-parent={parentRowId}
            data-still={isFolded && sum.still ? '' : undefined}
            title={`${t.name}: ${titleOf(model, tChats, `${onIt}in this task`)}${t.merged ? `, merged into ${t.baseBranch}` : ''}`}
            onClick={pickTask}
          >
            {isFolded ? <Sign says is={sum.sign} title={sum.needCount || sum.bad ? undefined : sum.short} /> : <Icon name="branch" />}
            <span className="n">{t.name}</span>
            {isFolded && sum.needCount > 0 && (
              <Chip
                small
                says
                tone={sum.red ? 'stuck' : sum.calm ? undefined : 'needs'}
                title={sum.red ? sum.bad : `${sum.needCount} ${sum.needCount === 1 ? 'chat needs' : 'chats need'} you`}
              >
                {sum.needCount}
              </Chip>
            )}
            {isFolded && !sum.needCount && sum.bad && (
              <Chip small says tone="stuck" title={sum.bad}>
                !
              </Chip>
            )}
            {t.merged && (
              <span className="q" title={`Its work is in ${t.baseBranch}`}>
                Merged
              </span>
            )}
            {isFolded && <span className="q">{chatsText(tChats.length)}</span>}
          </button>
        </div>
        {!isFolded && (
          <div id={listId} style={{ display: 'contents' }}>
            {roots.map((c) => leaf(c, depth + 1, 't:' + t.id))}
          </div>
        )}
      </div>
    );
  };

  // Arrow-key outline navigation across visible tree rows (↑/↓ move, ← fold or parent, → unfold or first child).
  const onTreeKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    const nav = navRef.current;
    if (!nav) return;
    const target = e.target as HTMLElement;
    const rows = [...nav.querySelectorAll<HTMLElement>('[data-tree-row]')];
    if (!rows.length) return;
    if (target.matches('input.filter')) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        rows[0]?.focus();
      }
      return;
    }
    const rowEl = target.closest<HTMLElement>('[data-tree-row]');
    if (!rowEl) return;
    const idx = rows.indexOf(rowEl);
    if (idx < 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      rows[Math.min(rows.length - 1, idx + 1)]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (idx === 0) props.filterRef?.current?.focus();
      else rows[idx - 1]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      rows[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      rows[rows.length - 1]?.focus();
    } else if (e.key === 'ArrowRight') {
      const chev = rowEl.previousElementSibling as HTMLButtonElement | null;
      if (chev?.classList.contains('chev')) {
        e.preventDefault();
        if (chev.getAttribute('aria-expanded') === 'false') chev.click();
        else rows.find((r) => r.dataset.treeParent === rowEl.dataset.treeId)?.focus();
      } else {
        const child = rows.find((r) => r.dataset.treeParent === rowEl.dataset.treeId);
        if (child) {
          e.preventDefault();
          child.focus();
        }
      }
    } else if (e.key === 'ArrowLeft') {
      const chev = rowEl.previousElementSibling as HTMLButtonElement | null;
      if (chev?.classList.contains('chev') && chev.getAttribute('aria-expanded') === 'true') {
        e.preventDefault();
        chev.click();
      } else if (rowEl.dataset.treeParent) {
        const parent = rows.find((r) => r.dataset.treeId === rowEl.dataset.treeParent);
        if (parent) {
          e.preventDefault();
          parent.focus();
        }
      }
    }
  };

  return (
    <nav className="tree" aria-label="Chats" ref={navRef} onKeyDown={onTreeKeyDown}>
      <div ref={above} style={picked && kept?.h ? { minHeight: kept.h } : undefined}>
      {/* What is left is in sight also when he had scrolled down to the accounts */}
      <div style={picked && { position: 'sticky', top: 0 }}>
      {(model.projects.length > 0 || filter) && (
        <Input
          ref={props.filterRef}
          type="search"
          className="filter"
          aria-label="Find a chat"
          title="Find a chat (⌘F)"
          placeholder="Find a chat (⌘F)"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && found?.[0]) props.onOpen(found[0].id);
            if (e.key !== 'Escape' || !filter) return;
            e.stopPropagation(); // clears the filter only, and leaves the panel open
            setFilter('');
          }}
        />
      )}
      {(needChats.length > 0 || needsOnly) && (
        <div className="tree-bar">
          <Button
            small
            type="button"
            aria-pressed={needsOnly}
            title="Show only chats that need you in this list"
            onClick={() => props.onNeedsOnly(!needsOnly)}
          >
            <Sign is={calm ? 'crashed' : 'waiting'} />
            Needs you
            <Chip small tone={calm ? undefined : 'needs'}>
              {needChats.length}
            </Chip>
          </Button>
        </div>
      )}
      {found ? (
        <>
          <h3>{headOf('Found')}</h3>
          {found.map((c) => row(c, 0, undefined, view === 'all'))}
          {!found.length && <p className="note">No chat {onIt}matches “{filter.trim()}”.</p>}
        </>
      ) : needsOnly ? (
        <>
          <h3>
            {headOf('Needs you', () => (props.onNeedsOnly(false), props.onOnly(null)))}
            {!picked && <button onClick={() => props.onNeedsOnly(false)}>Show all</button>}
          </h3>
          {needChats.map((c) => row(c, 0, undefined, view === 'all'))}
          {!needChats.length && <p className="note">{picked ? `No chat ${onIt}needs you here.` : 'Nothing needs you here.'}</p>}
        </>
      ) : view === 'all' ? (
        <>
          <h3>{headOf('Projects')}</h3>
          {picked && !cs.length && <p className="note">No chat is {onIt}now.</p>}
          {model.projects.map((p) => {
            const l = cs.filter((c) => c.projectId === p.id);
            if (picked && !l.length) return null;
            const projOpen = openProjs.includes(p.id);
            const pTasks = tasksOf(p.id);
            const outside = outsideTasks(l);
            const listId = `tree-proj-${p.id}`;
            const { still, ...sign } = projectSign(model, l, picked ? 0 : countOf(model, p.id).tasks.length);
            return (
              <div key={p.id} style={{ display: 'contents' }}>
                <div className="tr fold-row">
                  <IconButton
                    small
                    icon="chevron"
                    className="chev"
                    aria-expanded={projOpen}
                    aria-controls={listId}
                    label={`${projOpen ? 'Fold' : 'Unfold'} ${p.name}`}
                    title={projOpen ? `Hide ${p.name} tasks and chats` : `Show ${p.name} tasks and chats`}
                    onClick={() => toggleProj(p.id)}
                    />
                  <button
                    className="task-btn"
                    data-tree-row=""
                    data-tree-id={'p:' + p.id}
                    data-still={still ? '' : undefined}
                    title={titleOf(model, l, `${onIt}in ${p.name}`)}
                    onClick={() => props.onGo(p.id)}
                  >
                    <Sign says {...sign} />
                    <span className="n">{p.name}</span>
                    <span className="q">{chatsText(l.length)}</span>
                  </button>
                </div>
                {projOpen && (
                  <div id={listId} style={{ display: 'contents' }}>
                    {pTasks.map((t) => renderTask(t, l, 1, 'p:' + p.id, () => props.onGoTask(p.id, t.id)))}
                    {outside.map((g) => (
                      <div key={g.name} style={{ display: 'contents' }}>
                        <p className="note in">{g.name}</p>
                        {g.chats.filter(isRoot).map((c) => leaf(c, 1, 'p:' + p.id))}
                      </div>
                    ))}
                    {!pTasks.length && !outside.length && (
                      <p className="note in">
                        No open tasks or chats.
                      </p>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </>
      ) : (
        <>
          {tasks.length > 0 && <h3>{headOf('Tasks')}</h3>}
          {tasks.map((t) => renderTask(t, cs, 0))}
          {outsideTasks(cs).map((g) => (
            <div key={g.name} style={{ display: 'contents' }}>
              <h3>{headOf(g.name)}</h3>
              {g.chats.filter(isRoot).map((c) => leaf(c, 0))}
            </div>
          ))}
          {done.length > 0 && (
            <>
              <h3>{headOf('Done')}</h3>
              {done.map((t) => (
                <button
                  key={t.id}
                  className="tr task"
                  data-tree-row=""
                  data-tree-id={'t:' + t.id}
                  title="Done: its chats can still be read"
                  onClick={() => props.onTask(t.id)}
                >
                  <Icon name="branch" />
                  <span className="n">{t.name}</span>
                  <span className="q">Done</span>
                </button>
              ))}
            </>
          )}
          {picked && !told && hides && <h3>{headOf('No chats here')}</h3>}
        </>
      )}
      </div>
      </div>
      <button className={'tr hist-row' + (props.history ? ' on' : '')} data-tree-row="" data-tree-id="history" title="Chats that were open on this Mac and are closed now" onClick={props.onHistory}>
        <span className="n">History</span>
        <span className="q">{chatsText(model.history(view).reduce((n, g) => n + g.chats.length, 0))}</span>
      </button>
      <h3>
        Accounts <span>{model.accounts.length}</span>
        {only && !told && <button onClick={() => props.onOnly(null)}>Show all</button>}
      </h3>
      {model.accounts.map((a) => {
        const has = titleOf(model, all.filter((c) => usedAccount(c) === a.id), view === 'all' ? 'across all projects' : 'in this project');
        return (
          <button
            key={a.id}
            className="tr"
            data-tree-row=""
            data-tree-id={'a:' + a.id}
            aria-pressed={only === a.id}
            title={!NEXT ? has : only === a.id ? 'Show the chats of all accounts again' : `Show only the chats on ${a.name}: ${has}`}
            style={{ '--c': accColor(a) } as React.CSSProperties}
            onClick={() => {
              if (NEXT) scrolled.current = navRef.current!.scrollTop;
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

// The app found a newer build of itself. Dismissed, it stays away until a still newer one is ready or the app is started again.
export function NewBuildBar({ bridge }: { bridge: OrchestratorBridge }) {
  const [build, setBuild] = useState<NewBuild | null>(null);
  const [dismissed, setDismissed] = useSession<string | null>('dismissedBuild', null);
  useEffect(
    () =>
      bridge.onNewBuild((b) => {
        setBuild(b);
        if (b?.startedAgain) setDismissed(null);
      }),
    [bridge, setDismissed],
  );
  if (!build || build.id === dismissed) return null;
  return (
    <MessageBar
      className="at-end"
      actions={
        <Button small kind="filled" onClick={() => bridge.restart()}>
          Restart
        </Button>
      }
      onDismiss={() => setDismissed(build.id)}
    >
      <b>A new version is ready.</b>
    </MessageBar>
  );
}

// macOS refused a notification: without this line the user would wait for one that never comes.
export function NotesOffBar({ bridge }: { bridge: OrchestratorBridge }) {
  const [why, setWhy] = useState<NotesOff | null>(null);
  const [dismissed, setDismissed] = useSession('dismissedNotesOff', false); // until the app starts again
  useEffect(() => bridge.onNotesOff(setWhy), [bridge]);
  if (!why || dismissed) return null;
  return (
    <MessageBar className="at-end" onDismiss={() => setDismissed(true)}>
      <b>macOS is not showing notifications from Flockwork.</b>{' '}
      {why === 'settings' ? 'Turn them on in System Settings > Notifications.' : 'Quit it with Cmd+Q and start it again with npm run app.'}
    </MessageBar>
  );
}

// The line at the bottom, the same on every page: how many chats of all projects work and how many need the user, which
// messages wait, and how much each account has left. What one project has is on its tab.
export function StatusBar({ model, needs, status, engineNote, hidden, onNeeds, onNight, onSetup, children }: {
  model: Model;
  needs: number;
  status: ConnectionStatus;
  engineNote: string;
  hidden?: boolean;
  onNeeds(): void;
  onNight(): void; // to the words about Night mode, while it is on
  onSetup(): void;
  children: React.ReactNode; // the messages
}) {
  const { chats: works, asks, tasks } = countOf(model);
  return (
    <footer className="status" hidden={hidden}>
      {model.offline ? (
        <span className="conn">
          <Sign is="offline" />
          {engineNote || (status === 'connecting' ? 'Not connected to the engine. Reconnecting…' : 'Not connected to the engine.')}
        </span>
      ) : (
        <span>
          <Sign is={works || model.app.readsOpenChats ? 'working' : 'done'} />
          {model.app.readsOpenChats ? STILL_READING : `${works ? `${works} ${works === 1 ? 'chat' : 'chats'}` : 'Nobody'} at work`}
        </span>
      )}
      {needs > 0 && (
        <button type="button" className="need" data-calm={(!asks.length && !tasks.length) || undefined} title="Goes to the next one (⌘J)" onClick={onNeeds}>
          {needs} {needs === 1 ? 'needs' : 'need'} you
        </button>
      )}
      {nightOn(model) && (
        <button type="button" className="night" title={nightHint(model)} onClick={onNight}>
          Night mode is on
        </button>
      )}
      {children}
      <div className="lims">
        {model.accounts.map((a) => (
          <Left key={a.id} a={a} model={model} onSetup={onSetup} />
        ))}
      </div>
    </footer>
  );
}

function localLeft(a: Account): { says: string; bad: boolean; works: boolean; title: string } {
  const st = a.localStatus;
  const max = a.local?.maxConcurrent ?? 1;
  const active = st?.activeTurns ?? 0;
  const queued = st?.queuedTurns ?? 0;
  const says =
    a.installed === false
      ? 'not installed'
      : !st
        ? 'checking…'
        : !st.reachable
          ? 'offline'
          : active > 0 || queued > 0
            ? `${active}/${max}${queued > 0 ? ` +${queued} q` : ''}`
            : a.models.length === 0 && !a.local?.defaultModel
              ? 'no models'
              : 'ready';
  const loaded = st?.loadedModels?.map((m) => `${m.name}${m.contextLength ? ` (${Math.round(m.contextLength / 1000)}k)` : ''}`).join(', ');
  const title = [
    `${a.name}: ${says}`,
    a.local?.baseUrl ? `Address: ${a.local.baseUrl}` : '',
    loaded ? `Loaded: ${loaded}` : '',
    a.local?.contextWindow ? `Context: ${Math.round(a.local.contextWindow / 1000)}k · max ${max} at a time` : '',
    st?.error ? `Error: ${st.error}` : '',
  ].filter(Boolean);
  return { says, bad: a.installed === false || (st != null && !st.reachable), works: active > 0, title: title.join('\n') };
}

// One account: the limit of which the least is left, and the one that will be used up first at this pace. The others are in its title.
function Left({ a, model, onSetup }: { a: Account; model: Model; onSetup(): void }) {
  if (a.provider === 'local') {
    const l = localLeft(a);
    return (
      <button type="button" className="lim" title={l.title} onClick={onSetup}>
        <Own account={a} all={model.accounts} />
        <span className={l.bad ? 'out' : l.works ? undefined : 'none'}>{l.says}</span>
      </button>
    );
  }
  const problem =
    a.auth?.kind === 'signing_in'
      ? 'signing in…'
      : a.auth?.kind === 'signing_out'
        ? 'signing out…'
        : a.installed === false
          ? 'not installed'
          : a.signedIn === false
            ? 'not signed in'
            : a.installed && a.signedIn === null && !model.limits(a.id)
              ? 'sign-in not checked'
              : null;
  const l = problem ? { parts: [], asOf: null, none: problem } : limitsText(a, model.limits(a.id), model.now);
  const least = l.parts.length ? l.parts.reduce((x, y) => (y.left < x.left ? y : x)) : null;
  const all = l.parts.map((x) => `${x.label} ${x.left}% left${x.resetsAt ? ` (resets ${resetTime(x.resetsAt, model.now)})` : ''}`).join(' · ');
  const full = problem ? null : fullUntil(model, a);
  const pace = problem ? [] : paceWords(model, a);
  const title = `${a.name}: ${full === null ? '' : `${usedUpUntil(full, model.now)} · `}${l.none ?? (all || 'limit left')}${l.asOf ? `, as of ${clock(l.asOf)}` : ''}${pace.map((p) => `\n${p.says}`).join('')}${a.securityWarning ? `\n${a.securityWarning}` : ''}`;
  return (
    <button type="button" className="lim" title={title} onClick={onSetup}>
      <Own account={a} all={model.accounts} />
      {/* Its CLI refuses turns, whatever the last numbers say. */}
      {least?.left !== 0 && full !== null ? (
        <span className="out">used up</span>
      ) : least && (
        <span className={howMuch(least.left).tone}>
          <i>{least.label} </i>
          {howMuch(least.left).says.replace(/%$/, '% left')}
        </span>
      )}
      {pace[0] && (
        <span className="low">
          {pace[0].label === least?.label ? '' : `${pace[0].label} `}
          {pace[0].short}
        </span>
      )}
      {l.asOf && <span className="asof">as of {clock(l.asOf)}</span>}
      {l.none && full === null && <span className="none">{l.none}</span>}
    </button>
  );
}

// The chats in which a quit stops something: their own work, or a command that the user runs there.
export const runningCount = (chats: Chat[]) => chats.filter((c) => isRunning(c) || !!c.shell).length;

// The state of a task or a project, where no word stands beside its sign.
const shapeWord = (is: Shape): string | undefined => Object.values(SIGNS).find((s) => s.dot === is)?.word;
function projectSign(model: Model, l: Chat[], offers: number): { is: Shape; title?: string; still: boolean } {
  const need = l.filter((c) => waitsForHim(model, c)).length + offers; // as in its tab
  const needs = need ? `${need} ${need === 1 ? 'needs' : 'need'} you` : undefined;
  if (NEXT) {
    const { sign, short, still } = taskWords(model, l, offers);
    return { is: sign, title: needs ?? (l.length ? short : undefined), still };
  }
  const is = need ? 'waiting' : taskSummary(model, l).dot;
  return { is, title: needs ?? (is === 'new' ? undefined : shapeWord(is)), still: false };
}
// A folded task. bad: what a red "!" stands for; red: the number is red too.
function foldedSays(model: Model, l: Chat[]): { sign: Shape; short?: string; still: boolean; needCount: number; calm: boolean; bad: string; red: boolean } {
  if (NEXT) {
    const { failed, ...says } = taskWords(model, l);
    return { ...says, bad: failed ? FAILED : '', red: false };
  }
  const { dot, needCount, badCount, border } = taskSummary(model, l);
  return { sign: dot, short: shapeWord(dot), still: false, needCount, calm: false, bad: badCount ? 'Failed or at its limit' : '', red: border === 'bad' };
}
const titleOf = (model: Model, l: Chat[], where: string): string => (NEXT ? chatsAtWork(model, l, where) : chatsTitle(l, where));
