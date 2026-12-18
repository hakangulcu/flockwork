// The New chat dialog and the Existing chats dialog.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { OrchestratorBridge } from '../../main/bridge';
import type { Effort, ExistingChat, Id, PermissionMode, Project, RepoEntry, WindowCommandBody } from '../../shared/protocol';
import { accountProblem } from '../../shared/protocol';
import { Model, accountBlocked, ago, effectiveRules, isRunning, modelLabelOf, shortPath } from '../model';
import { BranchPicker } from './BranchPicker';
import { FilterList } from './FilterList';
import { Own } from './icons';
import { GEMINI_ASK_FIRST } from './chat';
import { useSession } from '../state/session';
import { idOf, openNewChat, taskOfPlace } from './newChat';

type Run = (body: WindowCommandBody, done?: string) => Promise<unknown>;

function useModal(onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    const close = () => onClose();
    d.addEventListener('close', close);
    return () => d.removeEventListener('close', close);
  }, [onClose]);
  return ref;
}

const STOP = new Set(['the', 'for', 'and', 'with', 'questions', 'about']);

export function NewChatDialog({ model, projectId, run, onClose, onUse, onOpened, onSetup }: {
  model: Model;
  projectId: Id;
  run: Run;
  onClose(): void;
  onUse(chatId: Id): void;
  onOpened(chatId: Id): void;
  onSetup(): void;
}) {
  const ref = useModal(onClose);
  const live = model.chats.filter((c) => c.projectId === projectId && model.live(c));
  // The fields survive a page reload; App forgets them when the dialog closes.
  const [name, setName] = useSession('newchat:name', '');
  const [where, setWhere] = useSession('newchat:where', '');
  const [msg, setMsg] = useSession('newchat:msg', '');
  const [mode, setMode] = useSession<PermissionMode>('newchat:mode', 'auto');
  const [coder, setCoder] = useSession('newchat:coder', false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const made = useRef<{ taskId: Id | null }>({ taskId: null }); // a task a failed try already made
  const under = model.chat(where);
  const openTasks = model.openTasks(projectId);
  const place = taskOfPlace(where, under?.taskId ?? null);
  const placeTask = place && place !== '+' ? model.task(place) : undefined;
  // "Answers for the code" is offered only where a task has no coder yet.
  const canCode = place === '+' || (!!placeTask && !placeTask.coderChatId);
  const rules = effectiveRules(model.app.rules, projectId, placeTask?.id ?? null);
  // Offered: accounts the rules allow whose CLI is installed and signed in.
  const accounts = model.usableAccounts.filter((a) => !accountBlocked(rules, a));
  // Why an account is not offered, once per reason.
  const blocked = [
    ...new Set([
      ...model.accounts.flatMap((a) => {
        const p = accountProblem(a);
        return p ? [`${a.name}: ${p.what.replace(`${a.name} is `, '')}, see Setup`] : [];
      }),
      ...model.usableAccounts.map((a) => accountBlocked(rules, a)).filter((x): x is string => !!x),
    ]),
  ];
  // Nothing to offer: why, in words a newcomer can act on.
  const none = !model.accounts.length
    ? 'No Claude Code or Antigravity CLI was found on this Mac.'
    : !model.usableAccounts.length
      ? 'No account can run a chat yet: ' + model.accounts.map((a) => accountProblem(a)?.what ?? `${a.name} is being checked`).join('; ') + '.'
      : !accounts.length
        ? 'The rules here allow none of your accounts. ' + blocked.join('. ') + '.'
        : null;
  const [accountId, setAccountId] = useSession<Id>('newchat:account', '');
  const acc = accounts.find((a) => a.id === accountId) ?? accounts.find((a) => a.id === rules.accountId) ?? accounts[0];
  const [modelId, setModelId] = useSession('newchat:model', '');
  const mi = acc?.models.find((m) => m.id === modelId) ?? acc?.models.find((m) => m.id === rules.model) ?? acc?.models[0];
  const [effort, setEffort] = useSession<Effort | ''>('newchat:effort', '');
  const eff: Effort | null =
    mi && effort && mi.efforts.includes(effort)
      ? effort
      : mi?.efforts.includes(rules.effort as Effort)
        ? rules.effort
        : mi?.efforts.includes('high')
          ? 'high'
          : (mi?.efforts[mi.efforts.length - 1] ?? null);

  // A chat that already knows what the new one is for.
  const best = useMemo(() => {
    const words = name.toLowerCase().split(/\W+/).filter((x) => x.length > 2 && !STOP.has(x));
    if (!words.length) return null;
    const score = (text: string) => words.filter((w) => text.toLowerCase().includes(w)).length;
    const ranked = live.map((c) => ({ c, s: score(c.name + ' ' + c.card.knows) })).sort((x, y) => y.s - x.s);
    return ranked[0] && ranked[0].s > 0 ? ranked[0].c : null;
  }, [name, live]);

  const submit = async () => {
    if (none || !acc) return setError(none ?? 'No account is offered here.');
    if (!mi) return setError(`The models of ${acc.name} are still being read. Try again in a moment.`);
    setBusy(true);
    setError('');
    try {
      const id = await openNewChat(
        run,
        {
          projectId,
          where: under ? under.id : where === '+' || where.startsWith('t:') ? where : '',
          underTaskId: under?.taskId ?? null,
          coder: canCode && coder,
          name: name.trim() || 'New chat',
          accountId: acc.id,
          model: mi.id,
          effort: eff,
          permissionMode: mode,
          firstMessage: msg.trim() || null,
        },
        made.current,
      );
      ref.current?.close();
      if (id) onOpened(id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog ref={ref}>
      <h2>New chat</h2>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label className="w">
          What is it for?
          <input autoFocus required maxLength={40} placeholder="Payments questions" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {best && (
          <div className="hint">
            <span>
              <Own account={model.account(best.accountId)} /> <b>{best.name}</b> already knows {best.card.knows.replace(/, ([^,]*)$/, ' and $1')}.
            </span>
            <button
              type="button"
              className="btn"
              onClick={() => {
                ref.current?.close();
                onUse(best.id);
              }}
            >
              Use it
            </button>
          </div>
        )}
        {none && (
          <div className="hint" role="alert">
            <span>{none} Setup says what to install or sign in to.</span>
            <button
              type="button"
              className="btn main"
              onClick={() => {
                ref.current?.close();
                onSetup();
              }}
            >
              Open Setup
            </button>
          </div>
        )}
        <label className="w">
          Where
          <select
            value={where}
            onChange={(e) => {
              setWhere(e.target.value);
              // A new task is where code gets written: its first chat writes it unless the user unticks that.
              if (e.target.value === '+') setCoder(true);
            }}
          >
            <option value="">Shared, on its own (reads only)</option>
            {openTasks.map((t) => (
              <option key={t.id} value={'t:' + t.id}>
                In {t.name}, on its own
              </option>
            ))}
            {live.map((c) => (
              <option key={c.id} value={c.id}>
                Under {c.name}
                {c.taskId ? ` (${model.task(c.taskId)?.name ?? ''})` : ''}
              </option>
            ))}
            <option value="+">In a new task (writes code)</option>
          </select>
        </label>
        <p className="note w">
          {place === '+'
            ? 'A new task gets its own branch and worktree; this chat writes the code there.'
            : place
              ? canCode
                ? "It works in the task's worktree. Tick the box below if it writes the code; otherwise it reads and reports."
                : "It works in the task's worktree and reads and reports; the task's coder chat writes the code."
              : 'Shared chats read and answer, they cannot edit files. To change code, pick "In a new task".'}
        </p>
        <label>
          Account
          <select value={acc?.id ?? ''} onChange={(e) => setAccountId(e.target.value)}>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        {blocked.length > 0 && <p className="note w">{blocked.map((b) => b + '.').join(' ')}</p>}
        <label>
          Model
          <select value={mi?.id ?? ''} onChange={(e) => setModelId(e.target.value)}>
            {acc?.models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Effort
          <select value={eff ?? ''} disabled={!mi?.efforts.length} onChange={(e) => setEffort(e.target.value as Effort)}>
            {!mi?.efforts.length && <option value="">Not offered</option>}
            {mi?.efforts.map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </select>
        </label>
        <label>
          Permissions
          <select value={mode} onChange={(e) => setMode(e.target.value as PermissionMode)}>
            <option value="auto">Auto</option>
            <option value="manual">Ask first</option>
          </select>
        </label>
        {acc?.provider === 'gemini' && mode === 'manual' && <p className="note w">{GEMINI_ASK_FIRST}</p>}
        {canCode && (
          <label className="check w">
            <input type="checkbox" checked={coder} onChange={(e) => setCoder(e.target.checked)} />
            <span>
              Answers for the code
              <small>The one chat that writes code in this task, in its worktree. Every other chat reads only: its edit tools are off.</small>
            </span>
          </label>
        )}
        {acc?.provider === 'gemini' && !(canCode && coder) && (
          <p className="note w">Reads only: the app refuses its edits, but this edit block is not checked for Gemini yet.</p>
        )}
        <label className="w">
          First message
          <textarea placeholder="Optional" value={msg} onChange={(e) => setMsg(e.target.value)} />
        </label>
        {error && <p className="err">{error}</p>}
        <div className="end">
          <button type="button" className="btn" onClick={() => ref.current?.close()}>
            Cancel
          </button>
          <button className="btn main" disabled={busy}>
            Open chat
          </button>
        </div>
      </form>
    </dialog>
  );
}

export function ExistingDialog({ model, projectId, run, onClose, onOpened }: {
  model: Model;
  projectId: Id | null;
  run: Run;
  onClose(): void;
  onOpened(chatId: Id): void;
}) {
  const ref = useModal(onClose);
  const [accountId, setAccountId] = useState<Id>(model.accounts[0]?.id ?? '');
  const [list, setList] = useState<ExistingChat[] | null>(null);
  const [pick, setPick] = useState('');
  const [proj, setProj] = useState<Id>(projectId ?? model.projects[0]?.id ?? '');
  const [task, setTask] = useState<Id>('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false); // one Continue at a time: a second click must not make a second chat
  const tasks = model.tasks.filter((t) => t.projectId === proj && t.status === 'open');

  useEffect(() => {
    if (!accountId) return;
    let live = true;
    setList(null);
    setPick('');
    setError('');
    run({ type: 'list_existing_chats', accountId }).then(
      (data) => live && setList(Array.isArray(data) ? (data as ExistingChat[]) : []),
      (e: unknown) => live && (setList([]), setError(e instanceof Error ? e.message : String(e))),
    );
    return () => {
      live = false;
    };
  }, [accountId, run]);

  const chosen = list?.find((x) => x.sessionId === pick);
  const submit = async () => {
    if (!chosen || !proj || busy) return;
    setBusy(true);
    setError('');
    try {
      const chat = await run({ type: 'continue_chat', accountId, sessionId: chosen.sessionId, projectId: proj, taskId: task || null });
      ref.current?.close();
      const id = idOf(chat);
      if (id) onOpened(id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog ref={ref}>
      <h2>Existing chats</h2>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label className="w">
          Account
          <select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            {model.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        <div className="pickl" role="listbox" aria-label="Chats on this Mac">
          {list === null && <p className="note" style={{ padding: '8px 9px' }}>Reading the chats on this Mac…</p>}
          {list?.length === 0 && !error && <p className="note" style={{ padding: '8px 9px' }}>No chats for this account on this Mac.</p>}
          {list?.map((x) => (
            <button
              key={x.sessionId}
              type="button"
              role="option"
              disabled={!!x.inAppChat || !!x.removedProject}
              aria-pressed={pick === x.sessionId}
              aria-selected={pick === x.sessionId}
              onClick={() => setPick(x.sessionId)}
            >
              <strong>{x.title}</strong>
              <span className="meta">
                <code title={x.cwd}>{shortPath(x.cwd)}</code>
                {x.model && <i>{modelLabelOf(x.model, model.account(accountId).models)}</i>}
                <i>{ago(x.lastUsedAt, model.now)}</i>
                {x.inAppChat ? (
                  <i className="tag">In the app: {x.inAppChat}</i>
                ) : x.removedProject ? (
                  <i className="tag">In removed project {x.removedProject}</i>
                ) : (
                  x.openElsewhere && <i className="tag ro2">Open elsewhere: read only</i>
                )}
              </span>
            </button>
          ))}
        </div>
        <label>
          Project
          <select
            value={proj}
            onChange={(e) => {
              setProj(e.target.value);
              setTask('');
            }}
          >
            {model.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Where
          <select value={task} onChange={(e) => setTask(e.target.value)}>
            <option value="">Shared, on its own</option>
            {tasks.map((t) => (
              <option key={t.id} value={t.id}>
                In {t.name}
              </option>
            ))}
          </select>
        </label>
        {list?.some((x) => x.removedProject) && <p className="note w">Chats in a removed project come back when you add the project again.</p>}
        {chosen?.openElsewhere && <p className="note w">It stays read only here until you close it where it is open now.</p>}
        {error && <p className="err">{error}</p>}
        <div className="end">
          <button type="button" className="btn" onClick={() => ref.current?.close()}>
            Cancel
          </button>
          <button className="btn main" disabled={!chosen || !proj || busy}>
            {busy ? 'Continuing…' : 'Continue here'}
          </button>
        </div>
      </form>
    </dialog>
  );
}

// A task is one coding job with its own worktree: a branch task/<name> from the newest origin/<base>.
export function NewTaskDialog({ model, projectId, run, onClose, onCreated }: {
  model: Model;
  projectId: Id;
  run: Run;
  onClose(): void;
  onCreated(taskId: Id): void;
}) {
  const ref = useModal(onClose);
  const project = model.project(projectId);
  const [name, setName] = useSession('newtask:name', '');
  const [picked, setPicked] = useSession(`newtask:base:${projectId}`, ''); // per project: never another one's branch
  const base = picked || (project?.baseBranch ?? 'main');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const slug = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'name';

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const id = idOf(await run({ type: 'create_task', projectId, name: name.trim(), baseBranch: base.trim() }));
      ref.current?.close();
      if (id) onCreated(id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog ref={ref} aria-label="New task">
      <h2>New task{project ? ` in ${project.name}` : ''}</h2>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label className="w">
          What is the job?
          <input autoFocus required maxLength={60} placeholder="Fix the checkout totals" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <BranchPicker wide run={run} from={{ projectId }} value={base} onChange={setPicked} />
        <p className="note w">
          Fetches first, then makes branch <code>task/{slug}</code> from the newest origin/{base} in its own worktree
          {project?.setupCommand ? `, and runs "${project.setupCommand}" there` : ''}
          {project?.copyFiles.length ? `, with ${project.copyFiles.join(', ')} copied in` : ''}.
        </p>
        {error && <p className="err">{error}</p>}
        <div className="end">
          <button type="button" className="btn" onClick={() => ref.current?.close()}>
            Cancel
          </button>
          <button className="btn main" disabled={busy}>
            {busy ? 'Making the worktree…' : 'Create task'}
          </button>
        </div>
      </form>
    </dialog>
  );
}

// Before a project with working chats or open tasks leaves the app: what stops, and what stays where.
export function RemoveProjectDialog({ model, project, onClose, onRemove }: { model: Model; project: Project; onClose(): void; onRemove(): void }) {
  const ref = useModal(onClose);
  const stops = model.chats.filter((c) => c.projectId === project.id && isRunning(c)).length;
  const trees = model.openTasks(project.id).flatMap((t) => t.worktreePath ?? []);
  const folders = trees.length === 1 ? trees : [...new Set(trees.map((t) => t.replace(/\/[^/]+$/, '')))];
  return (
    <dialog ref={ref} className="sure">
      <h2>Remove {project.name}?</h2>
      {stops > 0 && <p>{stops === 1 ? '1 working chat stops.' : `${stops} working chats stop.`}</p>}
      {trees.length > 0 && (
        <p>
          {trees.length === 1 ? 'The worktree of its open task stays' : `The worktrees of its ${trees.length} open tasks stay`} on disk:{' '}
          <code>{folders.map(shortPath).join(', ')}</code>
        </p>
      )}
      <div className="end">
        <button type="button" className="btn" autoFocus onClick={() => ref.current?.close()}>
          Cancel
        </button>
        <button type="button" className="btn main" onClick={onRemove}>
          Remove project
        </button>
      </div>
    </dialog>
  );
}

const folderName = (p: string) => p.split('/').filter(Boolean).pop() ?? '';

// A project is a repository folder the chats work in: one found on this Mac, or any other from the folder picker.
export function NewProjectDialog({ bridge, run, onClose, onCreated, onOpen }: {
  bridge?: OrchestratorBridge;
  run: Run;
  onClose(): void;
  onCreated(projectId: Id): void;
  onOpen(projectId: Id): void; // a repository that already is a project
}) {
  const ref = useModal(onClose);
  const [name, setName] = useSession('newproject:name', '');
  const [repoPath, setRepoPath] = useSession('newproject:repo', '');
  const [baseBranch, setBaseBranch] = useSession('newproject:base', '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const [repos, setRepos] = useState<RepoEntry[] | null>(null);
  const reading = useRef<Promise<RepoEntry[]>>(undefined);
  useEffect(() => {
    let live = true;
    reading.current = run({ type: 'list_repos' }).then(
      (data) => data as RepoEntry[],
      () => [], // run() says why; the folder picker is still there
    );
    void reading.current.then((list) => live && setRepos(list));
    return () => {
      live = false;
    };
  }, [run]);
  // A folder chosen outside the list joins it on top, so the list always shows what is selected.
  const other = repoPath && repos && !repos.some((r) => r.path === repoPath);
  const listed = other ? [{ path: repoPath, name: folderName(repoPath), lastUsedAt: null, projectId: null, before: null }, ...repos] : (repos ?? []);

  const choose = (path: string, known = repos) => {
    const entry = (p: string) => known?.find((r) => r.path === p);
    // A repository that was a project before gets its name and base branch back.
    const nameOf = (p: string) => entry(p)?.before?.name ?? folderName(p);
    const taken = entry(path)?.projectId;
    if (taken) {
      ref.current?.close();
      return onOpen(taken);
    }
    setError('');
    if (path === repoPath) return;
    setRepoPath(path);
    setBaseBranch(entry(path)?.before?.baseBranch ?? ''); // '': the repository's default is filled in
    if (!name.trim() || name === nameOf(repoPath)) setName(nameOf(path)); // a name the user typed stays
  };
  const pickFolder = async () => {
    const picked = await bridge?.pickFolder();
    if (picked) choose(picked, await reading.current);
  };

  const submit = async () => {
    if (!repoPath || !baseBranch || !name.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const id = idOf(await run({ type: 'create_project', name: name.trim(), repoPath, baseBranch: baseBranch.trim() }));
      ref.current?.close();
      if (id) onCreated(id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog ref={ref}>
      <h2>New project</h2>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="repos w">
          <FilterList
            items={listed}
            idOf={(r) => r.path}
            textOf={(r) => `${r.name} ${shortPath(r.path)}`}
            label="Repositories on this Mac"
            placeholder="Find a repository"
            selected={repoPath}
            onChoose={(r, byKey) => (byKey && r.path === repoPath ? void submit() : choose(r.path))}
            row={(r) => (
              <>
                <strong>{r.name}</strong>
                <span>
                  <code title={r.path}>{shortPath(r.path)}</code>
                  {r.lastUsedAt && <i>{ago(r.lastUsedAt, Date.now())}</i>}
                  {r.projectId && <i className="tag">Already added</i>}
                </span>
              </>
            )}
          >
            {!repos && <p className="note">Looking for your repositories…</p>}
            {repos && !listed.length && <p className="note">No git repositories were found in the usual places on this Mac. Choose the folder yourself.</p>}
          </FilterList>
        </div>
        {bridge ? (
          <button type="button" className="btn other" onClick={() => void pickFolder()}>
            Choose another folder…
          </button>
        ) : (
          <label className="w">
            Another folder
            <input placeholder="/Users/you/code/shop" onBlur={(e) => e.target.value.trim() && choose(e.target.value.trim())} />
          </label>
        )}
        <label>
          Name
          <input required maxLength={40} disabled={!repoPath} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {repoPath ? (
          <BranchPicker run={run} from={{ repoPath }} value={baseBranch} onChange={setBaseBranch} />
        ) : (
          <label>
            Base branch
            <input disabled />
          </label>
        )}
        <p className="note w">Tasks branch off the base branch, each in its own worktree.</p>
        {error && <p className="err">{error}</p>}
        <div className="end">
          <button type="button" className="btn" onClick={() => ref.current?.close()}>
            Cancel
          </button>
          <button className="btn main" disabled={busy || !repoPath || !baseBranch}>
            Add project
          </button>
        </div>
      </form>
    </dialog>
  );
}
