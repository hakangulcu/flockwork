// The parts around the map: project tabs, the chat tree and the status bar.
import { useEffect, useRef, useState } from 'react';
import type { NewBuild, NotesOff, OrchestratorBridge } from '../../main/bridge';
import type { Chat, Id } from '../../shared/protocol';
import type { ConnectionStatus } from '../state/client';
import { useSession } from '../state/session';
import { Model, clock, isRunning, limitsText, resetTime, isWorking } from '../model';
import { chatsText, chatsTitle, taskSummary } from '../taskFold';
import { needsDetail, needsRank, stableOrder } from '../triage';
import { AllowButton } from './AllowButton';
import { Icon, Own, accColor } from './icons';
import { ToolInput } from './writePreview';

export function TopBar(props: {
  model: Model;
  view: string;
  needsOnly: boolean;
  onGo(v: string): void;
  onOpenChat(id: Id): void;
  onAnswer(chatId: Id, requestId: string, allow: boolean): void;
  onToggleNeedsOnly(): void;
  onPalette(): void;
  onRules(): void;
  onSetup(): void;
  onExisting(): void;
  onNew(): void;
  onNewProject(): void;
  onNewTask(): void;
  onProject(): void;
}) {
  const { model, view } = props;
  const live = model.chats.filter((c) => model.live(c));
  const needing = live
    .filter((c) => model.needsYou(c))
    .sort((a, b) => needsRank(model, a) - needsRank(model, b) || a.id.localeCompare(b.id));
  const n = needing.length;
  const tabs = useRef<HTMLDivElement>(null);
  const actsRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<'' | 'needs' | 'new' | 'more'>('');

  useEffect(() => {
    tabs.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [view]);

  useEffect(() => {
    if (menu === 'needs' && n === 0) setMenu('');
  }, [menu, n]);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      if (!actsRef.current?.contains(e.target as Node)) setMenu('');
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setMenu('');
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [menu]);

  const act = (f: () => void) => () => {
    setMenu('');
    f();
  };

  return (
    <div className="bar">
      <div className="lights" aria-hidden="true">
        <i />
        <i />
        <i />
      </div>
      <div className="tabs" role="tablist" aria-label="Projects" ref={tabs}>
        {[{ id: 'all', name: 'All projects', found: false }, ...model.projects].map((p, i) => {
          const cs = live.filter((c) => c.projectId === p.id);
          const q = cs.filter((c) => model.needsYou(c)).length;
          return (
            <button key={p.id} className={p.found ? 'tab found' : 'tab'} role="tab" aria-selected={view === p.id} title={`${p.name}${i < 9 ? ` (⌘${i + 1})` : ''}${p.found ? ': here while a chat is open in its folder' : ''}`} onClick={() => props.onGo(p.id)}>
              {p.id !== 'all' && <i className={'st ' + (cs.some(isWorking) ? 'working' : cs.length ? 'done' : '')} />}
              {p.name}
              {q > 0 && (
                <span className="badge" title={`${q} ${q === 1 ? 'chat needs' : 'chats need'} you`}>
                  {q}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div className="acts" ref={actsRef}>
        {n > 0 && (
          <div className="drop">
            <button
              className="btn need"
              aria-expanded={menu === 'needs'}
              aria-haspopup="dialog"
              title="Review chats that need you (⌘J jumps to next)"
              onClick={() => setMenu((m) => (m === 'needs' ? '' : 'needs'))}
            >
              {n}
              {n === 1 ? ' needs you' : ' need you'}
              <span className="caret" aria-hidden="true">
                ▾
              </span>
            </button>
            {menu === 'needs' && (
              <NeedsPopover
                model={model}
                needingIds={needing.map((c) => c.id)}
                needsOnly={props.needsOnly}
                onToggleNeedsOnly={props.onToggleNeedsOnly}
                onOpen={(id) => {
                  setMenu('');
                  props.onOpenChat(id);
                }}
                onAnswer={props.onAnswer}
                onClose={() => setMenu('')}
              />
            )}
          </div>
        )}
        <div className="drop">
          <button
            className="btn main"
            aria-expanded={menu === 'new'}
            aria-haspopup="menu"
            title="New chat (⌘N), new task, or new project"
            onClick={() => setMenu((m) => (m === 'new' ? '' : 'new'))}
          >
            + New
            <span className="caret" aria-hidden="true">
              ▾
            </span>
          </button>
          {menu === 'new' && (
            <div className="menu" role="menu" aria-label="New">
              <button type="button" role="menuitem" disabled={!model.ownProjects.length} onClick={act(props.onNew)}>
                <span>New chat</span>
                <kbd>⌘N</kbd>
              </button>
              <button type="button" role="menuitem" disabled={!model.ownProjects.length} onClick={act(props.onNewTask)}>
                <span>New task</span>
              </button>
              <button type="button" role="menuitem" onClick={act(props.onNewProject)}>
                <span>New project</span>
              </button>
            </div>
          )}
        </div>
        <div className="drop">
          <button
            className="btn more-btn"
            aria-label="More actions"
            aria-expanded={menu === 'more'}
            aria-haspopup="menu"
            title="Import, project settings, rules, setup, command palette (⌘K)"
            onClick={() => setMenu((m) => (m === 'more' ? '' : 'more'))}
          >
            ⋯
          </button>
          {menu === 'more' && (
            <div className="menu" role="menu" aria-label="More actions">
              <button type="button" role="menuitem" onClick={act(props.onPalette)}>
                <span>Command palette</span>
                <kbd>⌘K</kbd>
              </button>
              <button type="button" role="menuitem" onClick={act(props.onExisting)}>
                <span>Import chats</span>
              </button>
              <hr />
              <button
                type="button"
                role="menuitem"
                disabled={view === 'all'}
                title={view === 'all' ? 'Open a project first' : 'Base branch, setup command and files to copy'}
                onClick={act(props.onProject)}
              >
                <span>Project settings</span>
              </button>
              <button type="button" role="menuitem" onClick={act(props.onRules)}>
                <span>Rules</span>
              </button>
              <button type="button" role="menuitem" onClick={act(props.onSetup)}>
                <span>Setup</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// Triage queue for chats waiting on the user: stable row order under the mouse, full command/question preview,
// and explicit Allow/Deny buttons (Enter on a row only opens the chat).
function NeedsPopover(props: {
  model: Model;
  needingIds: Id[];
  needsOnly: boolean;
  onToggleNeedsOnly(): void;
  onOpen(id: Id): void;
  onAnswer(chatId: Id, requestId: string, allow: boolean): void;
  onClose(): void;
}) {
  const { model, needingIds, needsOnly } = props;
  const [order, setOrder] = useState<Id[]>(() => needingIds);
  const idsKey = needingIds.join('\0');
  useEffect(() => {
    setOrder((prev) => stableOrder(prev, needingIds));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey]);
  const chats = order.map((id) => model.chat(id)).filter((c): c is Chat => !!c && model.needsYou(c));
  return (
    <div className="pop triage" role="dialog" aria-label="Chats that need you">
      <div className="tri-h">
        <strong>Needs you ({chats.length})</strong>
        <button
          type="button"
          className="mini"
          aria-pressed={needsOnly}
          title="Show only chats that need you in the list at the left"
          onClick={() => props.onToggleNeedsOnly()}
        >
          {needsOnly ? 'Showing in list' : 'Filter list'}
        </button>
      </div>
      <div className="tri-list">
        {chats.map((c, rowIndex) => {
          const p = model.project(c.projectId);
          const t = model.task(c.taskId);
          const a = model.account(c.accountId);
          const d = needsDetail(model, c);
          const where = [p?.name, t ? t.name : 'Shared chats'].filter(Boolean).join(' / ');
          return (
            <div key={c.id} className="tri-row">
              <button type="button" className="tri-open" onClick={() => props.onOpen(c.id)}>
                <div className="tri-top">
                  <i className={'st ' + model.dot(c)} />
                  <strong>{c.name}</strong>
                  <span className="tri-where">{where}</span>
                  <Own account={a} />
                </div>
                <div className="tri-head">
                  {d.headline}
                  {d.pending && d.pending.total > 1 ? ` (1 of ${d.pending.total})` : ''}
                </div>
                {d.questions.length > 0 && (
                  <div className="tri-qs">
                    {d.questions.map((q, i) => (
                      <div key={i} className="tri-q">
                        <p>
                          {q.header ? <b>{q.header}: </b> : null}
                          {q.question}
                        </p>
                        {q.options.length > 0 && <small>{q.options.join(' · ')}</small>}
                      </div>
                    ))}
                  </div>
                )}
                {d.body && <p className="tri-txt">{d.body}</p>}
              </button>
              {d.pending && (
                <>
                  <div className="tri-cmd">
                    <ToolInput tool={d.pending.tool} input={d.pending.input} />
                  </div>
                  <div className="tri-acts">
                    <AllowButton
                      requestKey={`${c.id}:${d.pending.requestId}`}
                      place={rowIndex}
                      className="mini go"
                      onAllow={() => props.onAnswer(c.id, d.pending!.requestId, true)}
                    />
                    <button
                      type="button"
                      className="mini"
                      onClick={() => props.onAnswer(c.id, d.pending!.requestId, false)}
                    >
                      Deny
                    </button>
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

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
  const cs = view === 'all' ? live : live.filter((c) => c.projectId === view);
  const needChats = cs.filter((c) => model.needsYou(c));

  const row = (c: Chat, d: number, parentRowId?: string, showProj = false) => {
    const pName = showProj ? model.project(c.projectId)?.name : undefined;
    return (
      <button
        key={c.id}
        className={'tr' + (sel === c.id ? ' on' : '')}
        data-tree-row=""
        data-tree-id={'c:' + c.id}
        data-tree-parent={parentRowId}
        style={{ '--d': d } as React.CSSProperties}
        title={pName ? `${c.name} (${pName})` : undefined}
        onClick={() => props.onOpen(c.id)}
        onDoubleClick={() => props.onFull(c.id)}
      >
        <i className={'st ' + model.dot(c)} title={model.label(c)} />
        <span className={'n' + (c.unread ? ' unread' : '')}>
          {c.name}
          {pName && <small className="pmeta"> · {pName}</small>}
        </span>
        <span className={'sw ' + model.dot(c)}>{model.word(c)}</span>
        <Own account={model.account(c.accountId)} all={model.accounts} />
      </button>
    );
  };
  const leaf = (c: Chat, d: number, parentRowId?: string): React.ReactNode => (
    <div key={c.id} style={{ display: 'contents' }}>
      {row(c, d, parentRowId)}
      {model
        .kids(c.id)
        .filter((k) => model.live(k) && k.taskId === c.taskId)
        .map((k) => leaf(k, d + 1, 'c:' + c.id))}
    </div>
  );
  const tasks = model.tasks.filter((t) => t.projectId === view && (t.status === 'open' || t.status === 'suggested'));
  const done = model.tasks.filter((t) => t.projectId === view && t.status === 'done');
  const lone = cs.filter((c) => !c.taskId);
  const [filter, setFilter] = useState('');
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  const pool = needsOnly ? needChats : cs;
  const found = words.length ? pool.filter((c) => words.every((w) => c.name.toLowerCase().includes(w))) : null;
  // A chat sits under its task, never under the shared chats, even when a shared chat manages it: a group's roots are
  // its chats whose master is not in the same group.
  const rootOf = (taskId: Id | null) => (c: Chat) => {
    const master = model.chat(c.parentId);
    return c.taskId === taskId && (!master || master.taskId !== taskId);
  };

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
    const tChats = projChats.filter((c) => c.taskId === t.id);
    const roots = projChats.filter(rootOf(t.id));
    const isFolded = folded.has(t.id);
    const sum = taskSummary(model, tChats);
    const listId = `tree-task-${t.id}`;
    return (
      <div key={t.id} style={{ display: 'contents' }}>
        <div className={'tr task fold-row' + (sel === 't:' + t.id ? ' on' : '')} style={{ '--d': depth } as React.CSSProperties}>
          <button
            className="chev-btn"
            aria-expanded={!isFolded}
            aria-controls={listId}
            aria-label={`${isFolded ? 'Unfold' : 'Fold'} ${t.name}`}
            title={isFolded ? 'Unfold task (Option+click or ⌥⌘] for all)' : 'Fold task (Option+click or ⌥⌘[ for all)'}
            onClick={(e) => props.onToggleFold(t.id, e.altKey)}
          >
            <Icon name="chevron" />
          </button>
          <button
            className="task-btn"
            data-tree-row=""
            data-tree-id={'t:' + t.id}
            data-tree-parent={parentRowId}
            title={`${t.name}: ${chatsTitle(tChats, 'in this task')}${t.merged ? `, merged into ${t.baseBranch}` : ''}`}
            onClick={pickTask}
          >
            {isFolded ? <i className={'st ' + sum.dot} /> : <Icon name="branch" />}
            <span className="n">{t.name}</span>
            {isFolded && sum.needCount > 0 && (
              <span
                className={'badge' + (sum.border === 'bad' ? ' bad' : '')}
                title={sum.border === 'bad' ? 'Crashed or at limit' : `${sum.needCount} ${sum.needCount === 1 ? 'chat needs' : 'chats need'} you`}
              >
                {sum.needCount}
              </span>
            )}
            {isFolded && !sum.needCount && sum.badCount > 0 && (
              <span className="badge bad" title="Crashed or at limit">
                !
              </span>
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
      if (chev?.classList.contains('chev-btn')) {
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
      if (chev?.classList.contains('chev-btn') && chev.getAttribute('aria-expanded') === 'true') {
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
      {(model.projects.length > 0 || filter) && (
        <input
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
          <button
            type="button"
            className={'tree-pill' + (needsOnly ? ' on' : '')}
            aria-pressed={needsOnly}
            title="Show only chats that need you in this list"
            onClick={() => props.onNeedsOnly(!needsOnly)}
          >
            <i className="st waiting" />
            <span>Needs you</span>
            <span className="badge">{needChats.length}</span>
          </button>
        </div>
      )}
      {found ? (
        <>
          <h3>Found</h3>
          {found.map((c) => row(c, 0, undefined, view === 'all'))}
          {!found.length && <p className="note">No chat matches “{filter.trim()}”.</p>}
        </>
      ) : needsOnly ? (
        <>
          <h3>
            Needs you
            <button onClick={() => props.onNeedsOnly(false)}>Show all</button>
          </h3>
          {needChats.map((c) => row(c, 0, undefined, view === 'all'))}
          {!needChats.length && <p className="note">Nothing needs you here.</p>}
        </>
      ) : view === 'all' ? (
        <>
          <h3>Projects</h3>
          {model.projects.map((p) => {
            const l = live.filter((c) => c.projectId === p.id);
            const projOpen = openProjs.includes(p.id);
            const pTasks = model.tasks.filter((t) => t.projectId === p.id && (t.status === 'open' || t.status === 'suggested'));
            const pLone = l.filter((c) => !c.taskId);
            const listId = `tree-proj-${p.id}`;
            return (
              <div key={p.id} style={{ display: 'contents' }}>
                <div className="tr fold-row">
                  <button
                    className="chev-btn"
                    aria-expanded={projOpen}
                    aria-controls={listId}
                    aria-label={`${projOpen ? 'Fold' : 'Unfold'} ${p.name}`}
                    title={projOpen ? `Hide ${p.name} tasks and chats` : `Show ${p.name} tasks and chats`}
                    onClick={() => toggleProj(p.id)}
                  >
                    <Icon name="chevron" />
                  </button>
                  <button
                    className="task-btn"
                    data-tree-row=""
                    data-tree-id={'p:' + p.id}
                    title={chatsTitle(l, `in ${p.name}`)}
                    onClick={() => props.onGo(p.id)}
                  >
                    <i className={'st ' + (l.some((c) => model.needsYou(c)) ? 'waiting' : l.some(isWorking) ? 'working' : l.length ? 'done' : '')} />
                    <span className="n">{p.name}</span>
                    <span className="q">{chatsText(l.length)}</span>
                  </button>
                </div>
                {projOpen && (
                  <div id={listId} style={{ display: 'contents' }}>
                    {pTasks.map((t) => renderTask(t, l, 1, 'p:' + p.id, () => props.onGoTask(p.id, t.id)))}
                    {pLone.filter(rootOf(null)).map((c) => leaf(c, 1, 'p:' + p.id))}
                    {!pTasks.length && !pLone.length && (
                      <p className="note" style={{ paddingLeft: 32 }}>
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
          {tasks.length > 0 && <h3>Tasks</h3>}
          {tasks.map((t) => renderTask(t, cs, 0))}
          {lone.length > 0 && (
            <>
              <h3>Shared chats</h3>
              {lone.filter(rootOf(null)).map((c) => leaf(c, 0))}
            </>
          )}
          {done.length > 0 && (
            <>
              <h3>Done</h3>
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
        </>
      )}
      <h3>Closed</h3>
      <button className={'tr' + (props.history ? ' on' : '')} data-tree-row="" data-tree-id="history" title="Chats that were open on this Mac and are closed now" onClick={props.onHistory}>
        <span className="n">History</span>
        <span className="q">{chatsText(model.history(view).reduce((n, g) => n + g.chats.length, 0))}</span>
      </button>
      <h3>
        Accounts{only && <button onClick={() => props.onOnly(null)}>Show all</button>}
      </h3>
      {model.accounts.map((a) => {
        const ac = cs.filter((c) => c.accountId === a.id);
        return (
          <button
            key={a.id}
            className="tr"
            data-tree-row=""
            data-tree-id={'a:' + a.id}
            aria-pressed={only === a.id}
            title={chatsTitle(ac, view === 'all' ? 'across all projects' : 'in this project')}
            style={{ '--c': accColor(a) } as React.CSSProperties}
            onClick={() => props.onOnly(only === a.id ? null : a.id)}
          >
            <Own account={a} full />
            <span className="n" />
            <span className="q">{chatsText(ac.length)}</span>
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
    <div className="proto" role="status">
      <b>A new version is ready.</b>
      <button className="mini go" onClick={() => bridge.restart()}>
        Restart
      </button>
      <button className="x" aria-label="Dismiss" onClick={() => setDismissed(build.id)}>
        ×
      </button>
    </div>
  );
}

// macOS refused a notification: without this line the user would wait for one that never comes.
export function NotesOffBar({ bridge }: { bridge: OrchestratorBridge }) {
  const [why, setWhy] = useState<NotesOff | null>(null);
  const [dismissed, setDismissed] = useSession('dismissedNotesOff', false); // until the app starts again
  useEffect(() => bridge.onNotesOff(setWhy), [bridge]);
  if (!why || dismissed) return null;
  return (
    <div className="proto" role="status">
      <span>
        <b>macOS is not showing notifications from Orchestrator.</b>{' '}
        {why === 'settings' ? 'Turn them on in System Settings > Notifications.' : 'Quit it with Cmd+Q and start it again with npm run app.'}
      </span>
      <button className="x" aria-label="Dismiss" onClick={() => setDismissed(true)}>
        ×
      </button>
    </div>
  );
}

export function StatusBar({
  model,
  status,
  engineNote,
  onSetup,
}: {
  model: Model;
  status: ConnectionStatus;
  engineNote: string;
  onSetup?: () => void;
}) {
  const live = model.chats.filter((c) => model.live(c));
  const jobs = model.handedOut();
  const many = model.accounts.length >= 4;
  return (
    <div className={'status' + (many ? ' many' : '')}>
      {model.offline ? (
        <span className="conn">
          <i className="st offline" />
          {engineNote || (status === 'connecting' ? 'Not connected to the engine. Reconnecting…' : 'Not connected to the engine.')}
        </span>
      ) : (
        <span>
          <i className="st working" />
          {live.filter(isWorking).length} working
        </span>
      )}
      {jobs.same + jobs.fresh > 0 && (
        <span className="jobs" title="Jobs a master chat gave other chats: to a chat it already had, or to a chat it opened for the job">
          Jobs: {jobs.same} to a chat that knew it, {jobs.fresh} to a new chat
        </span>
      )}
      <span className="r" />
      {model.accounts.map((a) => {
        if (a.provider === 'local') {
          const st = a.localStatus;
          const max = a.local?.maxConcurrent ?? 1;
          const active = st?.activeTurns ?? 0;
          const queued = st?.queuedTurns ?? 0;
          const offline = a.installed === false || (st != null && !st.reachable);
          const statusText =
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
          const tipLines = [
            `${a.name}: ${statusText}`,
            a.local?.baseUrl ? `Address: ${a.local.baseUrl}` : '',
            loaded ? `Loaded: ${loaded}` : '',
            a.local?.contextWindow ? `Context: ${Math.round(a.local.contextWindow / 1000)}k · max ${max} at a time` : '',
            st?.error ? `Error: ${st.error}` : '',
          ].filter(Boolean);
          return (
            <button key={a.id} type="button" className="lim" title={tipLines.join('\n')} onClick={onSetup}>
              <Own account={a} all={model.accounts} />
              <span className={offline ? 'lim-v out' : active > 0 ? 'lim-v' : 'lim-none'}>{statusText}</span>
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
        // When tight with 4+ accounts, keep the tighter (lowest %) window visible and move the other to the tooltip.
        const primaryIdx =
          l.parts.length <= 1
            ? 0
            : l.parts.reduce((best, x, idx) => (x.left < l.parts[best]!.left ? idx : best), 0);
        const fullParts = l.parts
          .map((x) => `${x.label} ${x.left}% left${x.resetsAt ? ` (resets ${resetTime(x.resetsAt, model.now)})` : ''}`)
          .join(' · ');
        const limTitle = `${a.name}: ${l.none ?? (fullParts || 'limit left')}${l.asOf ? `, as of ${clock(l.asOf)}` : ''}${a.securityWarning ? `\n${a.securityWarning}` : ''}`;
        return (
          <button key={a.id} type="button" className="lim" title={limTitle} onClick={onSetup}>
            <Own account={a} all={model.accounts} />
            {l.parts.map((x, i) => {
              const extra = l.parts.length > 1 && i !== primaryIdx;
              return (
                <span key={x.label} className={extra ? 'lim-extra' : undefined}>
                  {i > 0 && <i className="lim-sep">· </i>}
                  <span
                    className={'lim-v' + (x.left === 0 ? ' out' : x.left <= 20 ? ' low' : '')}
                    title={`${a.name} ${x.label}: ${x.left}% left${x.resetsAt ? `, resets ${resetTime(x.resetsAt, model.now)}` : ''}`}
                  >
                    {x.label === 'week' ? (
                      <>
                        <i className="lim-long">week</i>
                        <i className="lim-short">wk</i>
                      </>
                    ) : (
                      x.label
                    )}{' '}
                    {x.left}%<i className="lim-long"> left</i>
                  </span>
                </span>
              );
            })}
            {l.asOf && <span className="asof">as of {clock(l.asOf)}</span>}
            {l.none && <span className="lim-none">{l.none}</span>}
          </button>
        );
      })}
    </div>
  );
}

export const runningCount = (chats: Chat[]) => chats.filter(isRunning).length;
