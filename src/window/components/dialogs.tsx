// The New chat dialog and the Existing chats dialog.
import { useEffect, useRef, useState } from 'react';
import type { OrchestratorBridge } from '../../main/bridge';
import type { Effort, ExistingChat, Id, ImportChatFailure, ImportChatItem, ImportChatsResult, PermissionMode, Project, RepoEntry, WindowCommandBody } from '../../shared/protocol';
import { permissionLabel } from '../../shared/local';
import { accountProblem } from '../../shared/protocol';
import { onlyAnswers } from '../../shared/ranks';
import { slug } from '../../shared/slug';
import { Model, accountBlocked, ago, effectiveRules, isRunning, modelLabelOf, shortPath } from '../model';
import { BranchPicker } from './BranchPicker';
import { FilterList } from './FilterList';
import { Icon, Own } from './icons';
import { ACCEPT_EDITS_NOTE, GEMINI_ASK_FIRST } from './chat';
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

export function NewChatDialog({ model, projectId, run, onClose, onOpened, onSetup }: {
  model: Model;
  projectId: Id;
  run: Run;
  onClose(): void;
  onOpened(chatId: Id): void;
  onSetup(): void;
}) {
  const ref = useModal(onClose);
  const managers = model.chats.filter((c) => c.projectId === projectId && model.live(c) && !onlyAnswers(model.account(c.accountId)));
  // The fields survive a page reload; App forgets them when the dialog closes.
  const [name, setName] = useSession('newchat:name', '');
  const [where, setWhere] = useSession('newchat:where', '');
  const [msg, setMsg] = useSession('newchat:msg', '');
  const [mode, setMode] = useSession<PermissionMode>('newchat:mode', 'auto');
  const [coder, setCoder] = useSession('newchat:coder', false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [moreOpen, setMoreOpen] = useState(false);
  const made = useRef<{ taskId: Id | null }>({ taskId: null }); // a task a failed try already made
  const under = managers.find((c) => c.id === where);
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
  const mi =
    acc?.models.find((m) => m.id === modelId) ??
    acc?.models.find((m) => m.id === rules.model) ??
    (acc?.provider === 'local' && acc.local?.defaultModel ? acc.models.find((m) => m.id === acc.local!.defaultModel) : undefined) ??
    acc?.models[0];
  const [effort, setEffort] = useSession<Effort | ''>('newchat:effort', '');
  const eff: Effort | null =
    mi && effort && mi.efforts.includes(effort)
      ? effort
      : mi?.efforts.includes(rules.effort as Effort)
        ? rules.effort
        : mi?.efforts.includes('high')
          ? 'high'
          : (mi?.efforts[mi.efforts.length - 1] ?? null);
  const isLocal = acc?.provider === 'local';
  const isGemini = acc?.provider === 'gemini';
  const effectiveMode: PermissionMode =
    isLocal && mode === 'auto'
      ? canCode && coder
        ? 'accept_edits'
        : 'manual'
      : isGemini && mode === 'accept_edits'
        ? 'manual'
        : mode;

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
          permissionMode: effectiveMode,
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

  const stuck = !!none || !acc || !mi;
  const showMore = moreOpen || stuck;
  const roleLabel = canCode && coder ? 'writes the code' : 'reads only';
  const modeLabel = permissionLabel(effectiveMode);
  const summaryParts = [mi?.label ?? (acc ? 'loading models…' : null), eff, modeLabel, roleLabel].filter(Boolean).join(' · ');

  return (
    <dialog ref={ref}>
      <h2>New chat in {model.project(projectId)?.name}</h2>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label className="w">
          What is it for?
          <input autoFocus required maxLength={40} placeholder="Codebase questions" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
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
            {managers.map((c) => (
              <option key={c.id} value={c.id}>
                Under {c.name}
                {c.taskId ? ` (${model.task(c.taskId)?.name ?? ''})` : ''}
              </option>
            ))}
            <option value="+">In a new task (writes code)</option>
          </select>
        </label>
        <label className="w">
          First message
          <textarea placeholder="Optional" value={msg} onChange={(e) => setMsg(e.target.value)} />
        </label>
        <button
          type="button"
          className="fold-line w"
          aria-expanded={showMore}
          aria-controls="newchat-opts"
          onClick={() => setMoreOpen((o) => !o)}
        >
          <Icon name="chevron" />
          <span className="fold-sum">
            {acc ? <Own account={acc} /> : <span className="err-inline">No account</span>}
            <span>{summaryParts}</span>
          </span>
          <span className="fold-act">{showMore ? 'Hide' : 'Change'}</span>
        </button>
        {showMore && (
          <div id="newchat-opts" className="form w fold-box">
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
            {blocked.length > 0 && <p className="note w">{blocked.map((b) => b + '.').join(' ')}</p>}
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
              <select value={effectiveMode} onChange={(e) => setMode(e.target.value as PermissionMode)}>
                {!isLocal && <option value="auto">Auto</option>}
                {!isGemini && <option value="accept_edits">Accept edits</option>}
                <option value="manual">Ask first</option>
              </select>
            </label>
            {effectiveMode === 'accept_edits' && <p className="note w">{ACCEPT_EDITS_NOTE}</p>}
            {acc?.provider === 'gemini' && effectiveMode === 'manual' && <p className="note w">{GEMINI_ASK_FIRST}</p>}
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
          </div>
        )}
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

const chatKey = (x: Pick<ExistingChat, 'accountId' | 'sessionId'>) => `${x.accountId}\0${x.sessionId}`;

// Open on "All folders" when the current project has no outside chats and others exist.
export function initialImportScope(projectId: Id | null, eligible: readonly Pick<ExistingChat, 'projectId'>[]): 'project' | 'all' {
  if (!projectId) return 'all';
  return !eligible.some((x) => x.projectId === projectId) && eligible.length > 0 ? 'all' : 'project';
}

export function ImportDialog({ model, projectId, run, onClose, onOpened }: {
  model: Model;
  projectId: Id | null;
  run: Run;
  onClose(): void;
  onOpened(chatId: Id): void;
}) {
  const ref = useModal(onClose);
  const [list, setList] = useState<ExistingChat[] | null>(null);
  const [proj, setProj] = useState<Id>(projectId ?? model.ownProjects[0]?.id ?? '');
  const [scope, setScope] = useState<'project' | 'all'>(projectId ? 'project' : 'all');
  const scopePickedByUser = useRef(false);
  const pickScope = (next: 'project' | 'all') => {
    scopePickedByUser.current = true;
    setScope(next);
  };
  const [accountFilter, setAccountFilter] = useState<Id | 'all'>('all');
  const [filter, setFilter] = useState('');
  const [showRemoved, setShowRemoved] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [task, setTask] = useState<Id>('');
  const [taskPickedByUser, setTaskPickedByUser] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customKnows, setCustomKnows] = useState('');
  const [coder, setCoder] = useState(false);
  const [forkOpen, setForkOpen] = useState(true);
  const [error, setError] = useState('');
  const [failures, setFailures] = useState<{ imported: number; failed: ImportChatFailure[] } | null>(null);
  const [busy, setBusy] = useState(false);

  const projObj = model.project(proj);
  const tasks = model.tasks.filter((t) => t.projectId === proj && t.status === 'open');
  const taskObj = task ? tasks.find((t) => t.id === task) : undefined;
  const canCode = !!taskObj && !taskObj.coderChatId;

  useEffect(() => {
    let live = true;
    setList(null);
    setError('');
    run({ type: 'list_existing_chats' }).then(
      (data) => {
        if (!live) return;
        const items = Array.isArray(data) ? (data as ExistingChat[]) : [];
        setList(items);
        if (!scopePickedByUser.current) {
          const shown = items.filter((x) => !x.inAppChat && !x.removedProject && !x.removedChat);
          setScope(initialImportScope(projectId, shown));
        }
      },
      (e: unknown) => live && (setList([]), setError(e instanceof Error ? e.message : String(e))),
    );
    return () => {
      live = false;
    };
  }, [run, projectId]);

  // Sessions already in the app or in a removed project are never offered. Removed app chats stay hidden unless opted in.
  const eligible = list?.filter((x) => !x.inAppChat && !x.removedProject && (showRemoved || !x.removedChat)) ?? [];
  const projectCount = proj ? eligible.filter((x) => x.projectId === proj).length : 0;
  const removedCount = (list ?? []).filter(
    (x) =>
      !x.inAppChat &&
      !x.removedProject &&
      !!x.removedChat &&
      (scope === 'all' || !proj || x.projectId === proj) &&
      (accountFilter === 'all' || x.accountId === accountFilter),
  ).length;

  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  const found =
    list === null
      ? null
      : eligible.filter((x) => {
          if (scope === 'project' && proj && x.projectId !== proj) return false;
          if (accountFilter !== 'all' && x.accountId !== accountFilter) return false;
          if (!words.length) return true;
          const accName = model.account(x.accountId).name;
          const hay = `${x.title} ${x.cwd} ${x.branch ?? ''} ${accName}`.toLowerCase();
          return words.every((w) => hay.includes(w));
        });

  const selectedItems = eligible.filter((x) => selected.has(chatKey(x)));
  const foundKeys = new Set((found ?? []).map(chatKey));
  const hiddenSelected = selectedItems.filter((x) => !foundKeys.has(chatKey(x)));
  const single = selectedItems.length === 1 ? selectedItems[0]! : null;
  const willRelocate = (x: ExistingChat) =>
    !!taskObj?.worktreePath && x.matchingTaskId !== taskObj.id && x.cwd !== taskObj.worktreePath && x.worktreePath !== taskObj.worktreePath;
  const relocatedGemini = selectedItems.filter((x) => model.account(x.accountId).provider === 'gemini' && willRelocate(x));
  const inPlaceGemini = selectedItems.filter(
    (x) => model.account(x.accountId).provider === 'gemini' && !willRelocate(x) && !x.openElsewhere,
  );
  const openElsewhereClaudeInPlace = selectedItems.filter(
    (x) => model.account(x.accountId).provider === 'claude' && x.openElsewhere && !willRelocate(x),
  );
  const openElsewhereOther = selectedItems.filter(
    (x) => model.account(x.accountId).provider !== 'claude' && x.openElsewhere && !willRelocate(x),
  );

  const toggle = (x: ExistingChat) => {
    const key = chatKey(x);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      if (next.size === 1 && !prev.has(key) && !taskPickedByUser && x.matchingTaskId && tasks.some((t) => t.id === x.matchingTaskId)) {
        setTask(x.matchingTaskId);
      }
      if (next.size !== 1) {
        setCustomName('');
        setCustomKnows('');
        setCoder(false);
      }
      return next;
    });
  };

  const submit = async () => {
    if (!selectedItems.length || !proj || busy) return;
    setBusy(true);
    setError('');
    setFailures(null);
    const items: ImportChatItem[] = selectedItems.map((x) => ({
      accountId: x.accountId,
      sessionId: x.sessionId,
      ...(single && customName.trim() ? { name: customName.trim() } : {}),
      ...(single && customKnows.trim() ? { knows: customKnows.trim() } : {}),
      ...(single && canCode && coder ? { coder: true } : {}),
      ...(model.account(x.accountId).provider === 'claude' && x.openElsewhere && forkOpen ? { forkOpen: true } : {}),
    }));
    try {
      const res = (await run({ type: 'import_chats', projectId: proj, taskId: task || null, items })) as ImportChatsResult;
      const imported = Array.isArray(res?.imported) ? res.imported : [];
      const failed = Array.isArray(res?.failed) ? res.failed : [];
      if (!failed.length) {
        ref.current?.close();
        if (imported[0]) onOpened(imported[0].id);
        return;
      }
      const failedKeys = new Set(failed.map((f) => chatKey(f)));
      const importedKeys = new Set(items.filter((i) => !failedKeys.has(chatKey(i))).map(chatKey));
      setSelected(failedKeys);
      setList((prev) => prev?.map((x) => (importedKeys.has(chatKey(x)) ? { ...x, inAppChat: x.title } : x)) ?? null);
      setFailures({ imported: imported.length, failed });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog ref={ref} className="import">
      <h2>Import</h2>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="w imp-bar">
          {proj && (
            <div className="seg" role="group" aria-label="Folder filter">
              <button type="button" aria-pressed={scope === 'project'} onClick={() => pickScope('project')}>
                This project{list ? ` (${projectCount})` : ''}
              </button>
              <button type="button" aria-pressed={scope === 'all'} onClick={() => pickScope('all')}>
                All folders{list ? ` (${eligible.length})` : ''}
              </button>
            </div>
          )}
          <input
            type="search"
            autoFocus
            className="imp-find"
            placeholder="Find by title, branch or folder"
            aria-label="Find"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
        {model.accounts.length > 1 && (
          <div className="w pills" role="group" aria-label="Account filter">
            <button type="button" className="mini" aria-pressed={accountFilter === 'all'} onClick={() => setAccountFilter('all')}>
              All accounts
            </button>
            {model.accounts.map((a) => (
              <button key={a.id} type="button" className="mini" aria-pressed={accountFilter === a.id} onClick={() => setAccountFilter(a.id)}>
                <Own account={a} />
              </button>
            ))}
          </div>
        )}
        <div className="pickl" role="listbox" aria-multiselectable="true" aria-label="Outside chats on this Mac">
          {list === null && <p className="note">Reading outside chats on this Mac…</p>}
          {found?.length === 0 && !error && (
            <p className="note">
              {filter.trim()
                ? `No chat matches “${filter.trim()}”.`
                : scope === 'project' && proj
                  ? `No outside chats for ${projObj?.name ?? 'this project'}. Try All folders.`
                  : 'No outside chats found on this Mac.'}
            </p>
          )}
          {found?.map((x) => {
            const key = chatKey(x);
            const on = selected.has(key);
            const acc = model.account(x.accountId);
            const isLinkedWorktree = !!x.worktreePath && !!projObj && x.worktreePath !== projObj.repoPath;
            const taskMatch = x.matchingTaskId ? model.task(x.matchingTaskId) : undefined;
            return (
              <button
                key={key}
                type="button"
                role="option"
                className="pickrow"
                aria-pressed={on}
                aria-selected={on}
                onClick={() => toggle(x)}
              >
                <input type="checkbox" tabIndex={-1} checked={on} readOnly aria-hidden="true" />
                <div className="pickbody">
                  <strong>{x.title}</strong>
                  <span className="meta">
                    <Own account={acc} />
                    <code title={x.cwd}>{shortPath(x.cwd)}</code>
                    {x.branch && <i className="tag">{isLinkedWorktree ? `worktree · ${x.branch}` : x.branch}</i>}
                    {x.model && <i>{modelLabelOf(x.model, acc.models)}</i>}
                    <i>{ago(x.lastUsedAt, model.now)}</i>
                    {taskMatch && <i className="tag">In {taskMatch.name}</i>}
                    {x.removedChat && <i className="tag">Removed: {x.removedChat}</i>}
                    {x.openElsewhere && <i className="tag ro2">Open elsewhere</i>}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
        {hiddenSelected.length > 0 && (
          <div className="imp-hidden w" role="status">
            <span>
              Also selected (hidden by filter): {hiddenSelected.map((x) => x.title).join(', ')}
            </span>
            <button
              type="button"
              className="mini"
              onClick={() => setSelected((prev) => new Set([...prev].filter((k) => foundKeys.has(k))))}
            >
              Unselect hidden
            </button>
          </div>
        )}
        {(removedCount > 0 || showRemoved) && (
          <label className="check w">
            <input type="checkbox" checked={showRemoved} onChange={(e) => setShowRemoved(e.target.checked)} />
            <span>Show removed app chats{removedCount ? ` (${removedCount})` : ''}</span>
          </label>
        )}
        <label>
          Project
          <select
            value={proj}
            onChange={(e) => {
              setProj(e.target.value);
              setTask('');
              setTaskPickedByUser(false);
              setCoder(false);
            }}
          >
            {model.ownProjects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Where
          <select
            value={task}
            onChange={(e) => {
              setTask(e.target.value);
              setTaskPickedByUser(true);
              setCoder(false);
            }}
          >
            <option value="">Shared</option>
            {tasks.map((t) => (
              <option key={t.id} value={t.id}>
                In {t.name}
              </option>
            ))}
          </select>
        </label>
        {single && (
          <>
            <label>
              Name
              <input value={customName} placeholder={single.name ?? single.title} onChange={(e) => setCustomName(e.target.value)} />
            </label>
            <label>
              What it knows
              <input value={customKnows} placeholder="From its title and recent messages" onChange={(e) => setCustomKnows(e.target.value)} />
            </label>
            {canCode && (
              <label className="check w">
                <input type="checkbox" checked={coder} onChange={(e) => setCoder(e.target.checked)} />
                <span>
                  Answers for the code
                  <small>This chat writes code in {taskObj?.name}.</small>
                </span>
              </label>
            )}
          </>
        )}
        {openElsewhereClaudeInPlace.length > 0 && (
          <fieldset className="imp-open w">
            <legend>
              {openElsewhereClaudeInPlace.length > 1
                ? `${openElsewhereClaudeInPlace.length} selected Claude chats are open elsewhere`
                : 'This Claude chat is open elsewhere'}
            </legend>
            <label className="check">
              <input type="radio" name="imp-fork-open" checked={forkOpen} onChange={() => setForkOpen(true)} />
              <span>Copy so I can write now</span>
            </label>
            <label className="check">
              <input type="radio" name="imp-fork-open" checked={!forkOpen} onChange={() => setForkOpen(false)} />
              <span>Follow live (read only until closed there)</span>
            </label>
          </fieldset>
        )}
        {openElsewhereOther.length > 0 && (
          <p className="note w">
            {openElsewhereOther.length > 1
              ? 'Chats open elsewhere are followed live, read only until closed there.'
              : 'This chat is open elsewhere: followed live, read only until closed there.'}
          </p>
        )}
        {relocatedGemini.length > 0 && taskObj && (
          <p className="note w">
            {relocatedGemini.length > 1
              ? `Gemini chats from another folder start fresh in ${taskObj.name}’s worktree with a summary of what was said.`
              : `This Gemini chat is from another folder, so it starts fresh in ${taskObj.name}’s worktree with a summary of what was said.`}
          </p>
        )}
        {inPlaceGemini.length > 0 && (
          <p className="note w">
            {inPlaceGemini.length > 1
              ? 'If any of these chats is still open in a terminal, close it there before writing here.'
              : 'If this chat is still open in a terminal, close it there before writing here.'}
          </p>
        )}
        {failures && (
          <div className="fail-list w" role="alert">
            <p className="err">
              {failures.imported > 0
                ? `Imported ${failures.imported} ${failures.imported === 1 ? 'chat' : 'chats'}, but ${failures.failed.length} could not be imported:`
                : 'Could not import:'}
            </p>
            <ul>
              {failures.failed.map((f) => (
                <li key={chatKey(f)}>
                  <b>{f.title}</b>: {f.error}
                </li>
              ))}
            </ul>
          </div>
        )}
        {error && <p className="err">{error}</p>}
        <div className="end">
          {selectedItems.length > 0 && (
            <span className="note imp-sel">
              {selectedItems.length} selected{hiddenSelected.length ? ` (${hiddenSelected.length} hidden)` : ''}
            </span>
          )}
          <button type="button" className="btn" onClick={() => ref.current?.close()}>
            Cancel
          </button>
          <button className="btn main" disabled={!selectedItems.length || !proj || busy}>
            {busy ? 'Importing…' : selectedItems.length > 1 ? `Import ${selectedItems.length} chats` : 'Import'}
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
          <input autoFocus required maxLength={60} placeholder="Add dark mode" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <BranchPicker wide run={run} from={{ projectId }} value={base} onChange={setPicked} />
        <p className="note w">
          Makes branch <code>task/{name.trim() ? slug(name) : 'name'}</code> from the newest {base} (the remote's, if the project has one) in its own worktree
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
            <input placeholder="/Users/you/code/web-app" onBlur={(e) => e.target.value.trim() && choose(e.target.value.trim())} />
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
