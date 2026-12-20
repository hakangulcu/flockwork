// The parts around the map: project tabs, the chat tree and the status bar.
import { useEffect, useRef, useState } from 'react';
import type { NewBuild, NotesOff, OrchestratorBridge } from '../../main/bridge';
import type { Chat, Id } from '../../shared/protocol';
import type { ConnectionStatus } from '../state/client';
import { useSession } from '../state/session';
import { Model, clock, isRunning, limitsText, until, isWorking } from '../model';
import { chatsText, chatsTitle, taskSummary } from '../taskFold';
import { Icon, Own, accColor } from './icons';

export function TopBar(props: {
  model: Model;
  view: string;
  onGo(v: string): void;
  onNeeds(): void;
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
  const n = live.filter((c) => model.needsYou(c)).length;
  const tabs = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tabs.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [view]);
  return (
    <div className="bar">
      <div className="lights" aria-hidden="true">
        <i />
        <i />
        <i />
      </div>
      <div className="tabs" role="tablist" aria-label="Projects" ref={tabs}>
        {[{ id: 'all', name: 'All projects' }, ...model.projects].map((p, i) => {
          const cs = live.filter((c) => c.projectId === p.id);
          const q = cs.filter((c) => model.needsYou(c)).length;
          return (
            <button key={p.id} className="tab" role="tab" aria-selected={view === p.id} title={i < 9 ? `${p.name} (⌘${i + 1})` : p.name} onClick={() => props.onGo(p.id)}>
              {p.id !== 'all' && <i className={'st ' + (cs.some(isWorking) ? 'working' : '')} />}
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
      {/* Beside the tabs, not in them: many projects scroll, and this stays. */}
      <button className="tab add" title="New project" aria-label="New project" onClick={props.onNewProject}>
        +
      </button>
      <div className="acts">
        {n > 0 && (
          <button className="btn need" title="Next chat that needs you (⌘J)" onClick={props.onNeeds}>
            {n}
            {n === 1 ? ' needs you' : ' need you'}
          </button>
        )}
        <button className="btn" onClick={props.onRules}>
          Rules
        </button>
        <button className="btn" onClick={props.onSetup}>
          Setup
        </button>
        <button className="btn" onClick={props.onExisting}>
          Import
        </button>
        <button className="btn" disabled={view === 'all'} title={view === 'all' ? 'Open a project first' : 'Base branch, setup command and files to copy'} onClick={props.onProject}>
          Project
        </button>
        <button className="btn" disabled={!model.projects.length} title={model.projects.length ? 'A coding job with its own worktree' : 'Add a project first'} onClick={props.onNewTask}>
          New task
        </button>
        <button className="btn main" disabled={!model.projects.length} title={model.projects.length ? 'New chat (⌘N)' : 'Add a project first'} onClick={props.onNew}>
          New chat
        </button>
      </div>
    </div>
  );
}

export function Tree(props: {
  model: Model;
  view: string;
  sel: string | null;
  only: Id | null;
  folded: ReadonlySet<Id>;
  filterRef?: React.RefObject<HTMLInputElement | null>;
  onOpen(id: Id): void;
  onFull(id: Id): void; // double-click: the chat full size
  onGo(v: string): void;
  onTask(id: Id): void;
  onToggleFold(taskId: Id, all?: boolean): void;
  onOnly(id: Id | null): void;
}) {
  const { model, view, sel, only, folded } = props;
  const live = model.chats.filter((c) => model.live(c));
  const cs = view === 'all' ? live : live.filter((c) => c.projectId === view);
  const row = (c: Chat, d: number) => (
    <button key={c.id} className={'tr' + (sel === c.id ? ' on' : '')} style={{ '--d': d } as React.CSSProperties} onClick={() => props.onOpen(c.id)} onDoubleClick={() => props.onFull(c.id)}>
      <i className={'st ' + model.dot(c)} />
      <span className={'n' + (c.unread ? ' unread' : '')}>{c.name}</span>
      <Own account={model.account(c.accountId)} />
    </button>
  );
  const leaf = (c: Chat, d: number): React.ReactNode => (
    <div key={c.id} style={{ display: 'contents' }}>
      {row(c, d)}
      {model
        .kids(c.id)
        .filter((k) => model.live(k) && k.taskId === c.taskId)
        .map((k) => leaf(k, d + 1))}
    </div>
  );
  const tasks = model.tasks.filter((t) => t.projectId === view && (t.status === 'open' || t.status === 'suggested'));
  const done = model.tasks.filter((t) => t.projectId === view && t.status === 'done');
  const lone = cs.filter((c) => !c.taskId);
  const [filter, setFilter] = useState('');
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  const found = words.length ? cs.filter((c) => words.every((w) => c.name.toLowerCase().includes(w))) : null;
  // A chat sits under its task, never under the shared chats, even when a shared chat manages it: a group's roots are
  // its chats whose master is not in the same group.
  const rootOf = (taskId: Id | null) => (c: Chat) => {
    const master = model.chat(c.parentId);
    return c.taskId === taskId && (!master || master.taskId !== taskId);
  };
  return (
    <nav className="tree" aria-label="Chats">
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
      {found ? (
        <>
          <h3>Found</h3>
          {found.map((c) => row(c, 0))}
          {!found.length && <p className="note">No chat matches “{filter.trim()}”.</p>}
        </>
      ) : view === 'all' ? (
        <>
          <h3>Projects</h3>
          {model.projects.map((p) => {
            const l = live.filter((c) => c.projectId === p.id);
            return (
              <button key={p.id} className="tr" title={chatsTitle(l, `in ${p.name}`)} onClick={() => props.onGo(p.id)}>
                <i className={'st ' + (l.some((c) => model.needsYou(c)) ? 'waiting' : l.some(isWorking) ? 'working' : '')} />
                <span className="n">{p.name}</span>
                <span className="q">{chatsText(l.length)}</span>
              </button>
            );
          })}
        </>
      ) : (
        <>
          {tasks.length > 0 && <h3>Tasks</h3>}
          {tasks.map((t) => {
            if (t.status === 'suggested') {
              return (
                <button key={t.id} className={'tr task' + (sel === 't:' + t.id ? ' on' : '')} onClick={() => props.onTask(t.id)}>
                  <Icon name="branch" />
                  <span className="n">{t.name}</span>
                  <span className="q">Suggested</span>
                </button>
              );
            }
            const tChats = cs.filter((c) => c.taskId === t.id);
            const roots = cs.filter(rootOf(t.id));
            const isFolded = folded.has(t.id);
            const sum = taskSummary(model, tChats);
            const listId = `tree-task-${t.id}`;
            return (
              <div key={t.id} style={{ display: 'contents' }}>
                <div className={'tr task fold-row' + (sel === 't:' + t.id ? ' on' : '')}>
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
                    title={`${t.name}: ${chatsTitle(tChats, 'in this task')}${t.merged ? `, merged into ${t.baseBranch}` : ''}`}
                    onClick={() => props.onTask(t.id)}
                  >
                    {isFolded ? <i className={'st ' + sum.dot} /> : <Icon name="branch" />}
                    <span className="n">{t.name}</span>
                    {isFolded && sum.needCount > 0 && (
                      <span
                        className={'badge' + (sum.border === 'bad' ? ' bad' : '')}
                        title={sum.border === 'bad' ? 'Crashed or at account limit' : `${sum.needCount} ${sum.needCount === 1 ? 'chat needs' : 'chats need'} you`}
                      >
                        {sum.needCount}
                      </span>
                    )}
                    {isFolded && !sum.needCount && sum.badCount > 0 && (
                      <span className="badge bad" title="Crashed or at account limit">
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
                    {roots.map((c) => leaf(c, 1))}
                  </div>
                )}
              </div>
            );
          })}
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
                <button key={t.id} className="tr task" title="Done: its chats can still be read" onClick={() => props.onTask(t.id)}>
                  <Icon name="branch" />
                  <span className="n">{t.name}</span>
                  <span className="q">Done</span>
                </button>
              ))}
            </>
          )}
        </>
      )}
      <h3>
        Accounts{only && <button onClick={() => props.onOnly(null)}>Show all</button>}
      </h3>
      {model.accounts.map((a) => {
        const ac = cs.filter((c) => c.accountId === a.id);
        return (
          <button
            key={a.id}
            className="tr"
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

export function StatusBar({ model, status, engineNote }: { model: Model; status: ConnectionStatus; engineNote: string }) {
  const live = model.chats.filter((c) => model.live(c));
  const jobs = model.handedOut();
  return (
    <div className="status">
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
        const fullParts = l.parts
          .map((x) => `${x.label} ${x.left}% left${x.resetsAt ? ` (resets in ${until(x.resetsAt, model.now)})` : ''}`)
          .join(' · ');
        const limTitle = `${a.name}: ${l.none ?? (fullParts || 'limit left')}${l.asOf ? `, as of ${clock(l.asOf)}` : ''}`;
        return (
          <span key={a.id} className="lim" title={limTitle}>
            <Own account={a} />
            {l.parts.map((x, i) => (
              <span key={x.label}>
                {i > 0 && '· '}
                <span
                  className={'lim-v' + (x.left === 0 ? ' out' : x.left <= 20 ? ' low' : '')}
                  title={`${a.name} ${x.label}: ${x.left}% left${x.resetsAt ? `, resets in ${until(x.resetsAt, model.now)}` : ''}`}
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
            ))}
            {l.asOf && <span className="asof">as of {clock(l.asOf)}</span>}
            {l.none && <span>{l.none}</span>}
          </span>
        );
      })}
    </div>
  );
}

export const runningCount = (chats: Chat[]) => chats.filter(isRunning).length;
