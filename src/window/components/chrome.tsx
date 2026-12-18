// The parts around the map: project tabs, the chat tree, the Messages log and the status bar.
import { useEffect, useState } from 'react';
import type { NewBuild, OrchestratorBridge } from '../../main/bridge';
import type { Chat, Id, Message } from '../../shared/protocol';
import type { ConnectionStatus } from '../state/client';
import { useSession } from '../state/session';
import { Model, ago, clock, isRunning, limitsText, needsYou, preview, restAfterFirst, until } from '../model';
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
  const n = live.filter(needsYou).length;
  return (
    <div className="bar">
      <div className="lights" aria-hidden="true">
        <i />
        <i />
        <i />
      </div>
      <div className="tabs" role="tablist" aria-label="Projects">
        {[{ id: 'all', name: 'All projects' }, ...model.projects].map((p) => {
          const cs = live.filter((c) => c.projectId === p.id);
          const q = cs.filter(needsYou).length;
          return (
            <button key={p.id} className="tab" role="tab" aria-selected={view === p.id} onClick={() => props.onGo(p.id)}>
              {p.id !== 'all' && <i className={'st ' + (cs.some((c) => c.state === 'working') ? 'working' : '')} />}
              {p.name}
              {q > 0 && (
                <span className="badge" title="Needs you">
                  {q}
                </span>
              )}
            </button>
          );
        })}
        <button className="tab add" title="New project" aria-label="New project" onClick={props.onNewProject}>
          +
        </button>
      </div>
      <div className="acts">
        {n > 0 && (
          <button className="btn need" onClick={props.onNeeds}>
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
          Existing chats
        </button>
        <button className="btn" disabled={view === 'all'} title={view === 'all' ? 'Open a project first' : 'Base branch, setup command and files to copy'} onClick={props.onProject}>
          Project
        </button>
        <button className="btn" disabled={!model.projects.length} title={model.projects.length ? 'A coding job with its own worktree' : 'Add a project first'} onClick={props.onNewTask}>
          New task
        </button>
        <button className="btn main" disabled={!model.projects.length} title={model.projects.length ? undefined : 'Add a project first'} onClick={props.onNew}>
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
  onOpen(id: Id): void;
  onFull(id: Id): void; // double-click: the chat full size
  onGo(v: string): void;
  onTask(id: Id): void;
  onOnly(id: Id | null): void;
}) {
  const { model, view, sel, only } = props;
  const live = model.chats.filter((c) => model.live(c));
  const cs = view === 'all' ? live : live.filter((c) => c.projectId === view);
  const leaf = (c: Chat, d: number): React.ReactNode => (
    <div key={c.id} style={{ display: 'contents' }}>
      <button className={'tr' + (sel === c.id ? ' on' : '')} style={{ '--d': d } as React.CSSProperties} onClick={() => props.onOpen(c.id)} onDoubleClick={() => props.onFull(c.id)}>
        <i className={'st ' + model.dot(c)} />
        <span className={'n' + (c.unread ? ' unread' : '')}>{c.name}</span>
        <Own account={model.account(c.accountId)} />
      </button>
      {model
        .kids(c.id)
        .filter((k) => model.live(k) && k.taskId === c.taskId)
        .map((k) => leaf(k, d + 1))}
    </div>
  );
  const tasks = model.tasks.filter((t) => t.projectId === view && (t.status === 'open' || t.status === 'suggested'));
  const done = model.tasks.filter((t) => t.projectId === view && t.status === 'done');
  const lone = cs.filter((c) => !c.taskId);
  // A chat sits under its task, never under the shared chats, even when a shared chat manages it: a group's roots are
  // its chats whose master is not in the same group.
  const rootOf = (taskId: Id | null) => (c: Chat) => {
    const master = model.chat(c.parentId);
    return c.taskId === taskId && (!master || master.taskId !== taskId);
  };
  return (
    <nav className="tree" aria-label="Chats">
      {view === 'all' ? (
        <>
          <h3>Projects</h3>
          {model.projects.map((p) => {
            const l = live.filter((c) => c.projectId === p.id);
            return (
              <button key={p.id} className="tr" onClick={() => props.onGo(p.id)}>
                <i className={'st ' + (l.some(needsYou) ? 'waiting' : l.some((c) => c.state === 'working') ? 'working' : '')} />
                <span className="n">{p.name}</span>
                <span className="q">{l.length}</span>
              </button>
            );
          })}
        </>
      ) : (
        <>
          {tasks.length > 0 && <h3>Tasks</h3>}
          {tasks.map((t) => {
            const roots = cs.filter(rootOf(t.id));
            return (
              <div key={t.id} style={{ display: 'contents' }}>
                <button className={'tr task' + (sel === 't:' + t.id ? ' on' : '')} onClick={() => props.onTask(t.id)}>
                  <Icon name="branch" />
                  <span className="n">{t.name}</span>
                  {t.status === 'suggested' && <span className="q">Suggested</span>}
                </button>
                {roots.map((c) => leaf(c, 1))}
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
      {model.accounts.map((a) => (
        <button
          key={a.id}
          className="tr"
          aria-pressed={only === a.id}
          style={{ '--c': accColor(a) } as React.CSSProperties}
          onClick={() => props.onOnly(only === a.id ? null : a.id)}
        >
          <Own account={a} full />
          <span className="n" />
          <span className="q">{cs.filter((c) => c.accountId === a.id).length}</span>
        </button>
      ))}
    </nav>
  );
}

function Who({ model, id, view }: { model: Model; id: Id | 'user' | 'app'; view: string }) {
  if (id === 'user' || id === 'app')
    return (
      <span className="who">
        <span>{id === 'user' ? 'You' : 'The app'}</span>
      </span>
    );
  const c = model.named(id);
  if (!c)
    return (
      <span className="who">
        <span>A closed chat</span>
      </span>
    );
  return (
    <span className="who">
      <Own account={model.account(c.accountId)} />
      <span>
        {c.projectId !== view ? `${model.project(c.projectId)?.name ?? ''} / ` : ''}
        {c.name}
      </span>
    </span>
  );
}

const KIND_NOTE: Partial<Record<Message['kind'], string>> = { new_task: 'Suggested task', user: 'From you', note: 'Note' };

export function Log(props: {
  model: Model;
  view: string;
  sel: string | null;
  shut: boolean;
  loadingOlder: boolean;
  onPick(id: Id): void;
  onToggle(): void;
  onOlder(): void;
}) {
  const { model, view, sel, shut } = props;
  const proj = (id: Id | 'user') => (id === 'user' ? null : (model.named(id)?.projectId ?? null));
  const l = model.messages
    .map((m, i) => ({ m, i }))
    .filter(({ m }) => {
      const a = proj(m.from);
      const b = proj(m.to);
      if (view === 'all') return a !== null && b !== null && a !== b;
      return a === view || b === view;
    })
    .sort((x, y) => y.m.at.localeCompare(x.m.at) || y.i - x.i)
    .slice(0, 40)
    .map((x) => x.m);
  const hidden = model.app.messagesHidden;
  return (
    <section className={'log' + (shut ? ' shut' : '')} aria-label="Messages">
      <header onClick={props.onToggle}>
        <strong>Messages</strong>
        <span>
          {view === 'all' ? 'Between projects' : 'In ' + (model.project(view)?.name ?? '')}
          {hidden > 0 && ` · ${hidden} older ${hidden === 1 ? 'message is' : 'messages are'} hidden`}
        </span>
        {hidden > 0 && !shut && (
          <button
            className="mini"
            disabled={props.loadingOlder}
            onClick={(e) => {
              e.stopPropagation();
              props.onOlder();
            }}
          >
            Show older
          </button>
        )}
        <button className="x" aria-label={`${shut ? 'Show' : 'Hide'} messages`}>
          {shut ? '▴' : '▾'}
        </button>
      </header>
      {!shut && (
        <div className="rows">
          {l.map((m) => {
            const how = Model.how(m);
            const o = sel === 'm#' + m.id;
            const status = how
              ? how.k === 'same'
                ? 'Same chat'
                : 'New chat'
              : m.kind === 'ask'
                ? m.status === 'answered'
                  ? 'Answered'
                  : m.status === 'failed'
                    ? 'Failed'
                    : 'Needs reply'
                : (KIND_NOTE[m.kind] ?? '');
            const rest = restAfterFirst(m.text);
            return (
              <button key={m.id} className={'lr' + (o ? ' on' : '')} onClick={() => props.onPick(m.id)}>
                <time dateTime={m.at}>{ago(m.at, model.now)}</time>
                <Who model={model} id={m.from} view={view} />
                <span className="s">→</span>
                <Who model={model} id={m.to} view={view} />
                <span>{preview(m.text)}</span>
                <span className="s">{status}</span>
                {o && (
                  <span className="full">
                    {rest || m.text}
                    {how && how.why && (
                      <>
                        <br />
                        {how.k === 'same' ? 'Why the same chat' : 'Why a new chat'}: {how.why}
                      </>
                    )}
                    {!how && m.reason && (
                      <>
                        <br />
                        Why: {m.reason}
                      </>
                    )}
                  </span>
                )}
              </button>
            );
          })}
          {!l.length && (
            <p className="note" style={{ padding: '6px 12px' }}>
              No messages yet. When chats write to each other, you see it here and on the map.
            </p>
          )}
        </div>
      )}
    </section>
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
          {live.filter((c) => c.state === 'working').length} working
        </span>
      )}
      {jobs.same + jobs.fresh > 0 && (
        <span className="opt" title="Jobs a master chat gave other chats: to a chat it already had, or to a chat it opened for the job">
          Jobs: {jobs.same} to a chat that knew it, {jobs.fresh} to a new chat
        </span>
      )}
      <span className="r" />
      {model.accounts.map((a) => {
        const problem =
          a.installed === false ? 'not installed' : a.signedIn === false ? 'not signed in' : a.installed && a.signedIn === null && !model.limits(a.id) ? 'sign-in not checked' : null;
        const l = problem ? { parts: [], asOf: null, none: problem } : limitsText(a, model.limits(a.id), model.now);
        return (
          <span key={a.id} className="lim" title={`${a.name}: limit left${l.asOf ? `, as of ${clock(l.asOf)}` : ''}`}>
            <Own account={a} />
            {l.parts.map((x, i) => (
              <span key={x.label} className={i ? 'wk' : ''}>
                {i > 0 && '· '}
                <span className={x.left === 0 ? 'out' : x.left <= 20 ? 'low' : ''} title={x.resetsAt ? `Resets in ${until(x.resetsAt, model.now)}` : undefined}>
                  {x.label} {x.left}% left
                </span>
              </span>
            ))}
            {l.asOf && <span className="wk">as of {clock(l.asOf)}</span>}
            {l.none && <span>{l.none}</span>}
          </span>
        );
      })}
    </div>
  );
}

export const runningCount = (chats: Chat[]) => chats.filter(isRunning).length;
