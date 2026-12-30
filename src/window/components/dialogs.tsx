// The dialogs that start something: a chat, a task, a project, an import. Each asks one question, says in a sentence what will
// happen, and keeps what is seldom chosen behind More choices.
import { Fragment, useEffect, useRef, useState } from 'react';
import type { OrchestratorBridge } from '../../main/bridge';
import type { Account, Chat, Effort, ExistingChat, Id, ImportChatFailure, ImportChatItem, ImportChatsResult, PermissionMode, Project, RepoEntry, WindowCommandBody } from '../../shared/protocol';
import { permissionLabel } from '../../shared/local';
import { onlyAnswers } from '../../shared/ranks';
import { holds } from '../../shared/text';
import { leftWords, problemOf } from '../accountWords';
import { ACCEPT_EDITS_NOTE, GEMINI_ASK_FIRST, inAuto } from '../chatSettings';
import { Model, accountBlocked, ago, effectiveRules, isRunning, modelLabelOf, shortPath } from '../model';
import { BranchPicker } from './BranchPicker';
import { Choose, type Option } from './choose';
import { FilterList } from './FilterList';
import { Own } from './icons';
import { forgetDrafts, useDraft } from '../state/drafts';
import { forget, useSession } from '../state/session';
import { importPlace } from './importPlace';
import { outsideChats, type Outside } from './outside';
import { idOf, nameFrom, noAccountHere, openNewChat, takeBack, taskOfPlace, type Made } from './newChat';
import { NewChatForm } from '../calm/dialogs/NewChat';
import '../calm/dialogs/dialogs.css';
import { NEXT } from '../state/pages';
import { AccountIcon, Actions, Button, Check, Chip, Dialog, Field, Input, MessageBar, Segments, Select, Textarea } from './parts';

type Run = (body: WindowCommandBody, done?: string | false) => Promise<unknown>;

// The project it is about, as words in a sentence.
const ProjectChoice = ({ model, value, shown, last, onChoose }: { model: Model; value: Id; shown?: string; last?: Id | null; onChoose(id: Id): void }) => (
  <Choose
    start
    menu="Projects"
    label="Project"
    value={value}
    shown={shown ?? (value ? undefined : 'choose a project')}
    options={[...model.ownProjects].sort((a, b) => Number(b.id === last) - Number(a.id === last)).map((p) => ({ value: p.id, label: p.name }))}
    onChoose={onChoose}
  />
);

// "week 8% left, 5h 62%"
const LeftOf = ({ model, a }: { model: Model; a: Account }) =>
  leftWords(model, a).map((x, i) => (
    <Fragment key={x.text}>
      {i > 0 && ', '}
      <span className={x.tone}>{x.text}</span>
    </Fragment>
  ));

// For a new chat, and for a new task with the chat that writes its code: App says which by the place it fills in.
export function NewChatDialog({ model, projectId: first, last, run, onClose, onOpened, onSay, onSetup }: {
  model: Model;
  projectId: Id; // '': no project shows, so the user is asked for one
  last?: Id | null; // the one they worked in last: first in that list
  run: Run;
  onClose(): void;
  onOpened(chatId: Id): void;
  onSay?(text: string): void; // what the user should know once the dialog is closed
  onSetup(place: string): void; // the page of Settings that decides
}) {
  const ref = useRef<HTMLDialogElement>(null);
  // The fields survive a restart; App forgets them when the dialog closes, all but what it should do.
  const [picked, setPicked] = useDraft<Id>('newchat:project', '');
  const projectId = model.ownProjects.some((p) => p.id === picked) ? picked : first;
  const project = model.project(projectId);
  const managers = model.chats.filter((c) => c.projectId === projectId && model.live(c) && !c.found && !onlyAnswers(model.account(c.accountId)));
  const [name, setName] = useDraft('newchat:name', '');
  const [chosen, setWhere] = useDraft('newchat:where', '');
  // The task can be over since he chose it: then it is on its own again.
  const where = chosen.startsWith('t:') && model.task(chosen.slice(2))?.status !== 'open' ? '' : chosen;
  const [msg, setMsg] = useDraft('newchat:msg', '');
  const [mode, setMode] = useDraft<PermissionMode>('newchat:mode', 'auto');
  const [coder, setCoder] = useDraft('newchat:coder', false);
  const [group] = useDraft<{ projectId: Id; id: Id } | null>('newchat:group', null); // the task on the map in which it starts
  const [bases, setBases] = useDraft<Record<Id, string>>('newchat:base', {}); // of a new task, per project: never another one's branch
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [more, setMore] = useState(false);
  const made = useRef<Record<Id, Made>>({}); // by project: a task that a failed try already made
  const there = made.current[projectId];
  const base = there?.base ?? (bases[projectId] || (project?.baseBranch ?? ''));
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
        const p = problemOf(a);
        return p ? [`${a.name}: ${p.what.replace(`${a.name} is `, '')}, see Settings`] : [];
      }),
      ...model.usableAccounts.map((a) => accountBlocked(rules, a)).filter((x): x is string => !!x),
    ]),
  ];
  const none = noAccountHere(model, rules, projectId, placeTask?.id ?? null);
  const [accountId, setAccountId] = useDraft<Id>('newchat:account', '');
  const acc = accounts.find((a) => a.id === accountId) ?? accounts.find((a) => a.id === rules.accountId) ?? accounts[0];
  const [modelId, setModelId] = useDraft('newchat:model', '');
  const mi =
    acc?.models.find((m) => m.id === modelId) ??
    acc?.models.find((m) => m.id === rules.model) ??
    (acc?.provider === 'local' && acc.local?.defaultModel ? acc.models.find((m) => m.id === acc.local!.defaultModel) : undefined) ??
    acc?.models[0];
  const [effort, setEffort] = useDraft<Effort | ''>('newchat:effort', '');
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
  const called = name.trim() || nameFrom(msg);
  // Under another chat, or on a branch that is there, it goes with those.
  const inTask = (where === '' || where === '+') && group?.projectId === projectId ? project?.groups?.find((g) => g.id === group.id) : undefined;
  const writes = canCode && coder;

  // Cancel, Esc and the cross close the dialog, also while it starts.
  const cancelled = () => !ref.current?.open;
  const undo = async () => {
    const left = await takeBack(run, made.current, (id) => model.chats.some((c) => c.taskId === id));
    if (left) onSay?.(left);
  };
  const submit = async () => {
    if (busy) return;
    if (!projectId) return setError('Choose the project it works in.');
    if (none || !acc) return setError(none?.text ?? 'No account is offered here.');
    if (place === '+' && !called) return setError('Say what it should do, in words: the new task and its branch are named after it.');
    setBusy(true);
    setError('');
    try {
      const id = await openNewChat(
        run,
        {
          projectId,
          where: under ? under.id : where === '+' || where.startsWith('t:') ? where : '',
          underTaskId: under?.taskId ?? null,
          coder: writes,
          name: called || 'New chat',
          accountId: acc.id,
          // Not known now: the engine takes the default, and the effort as far as it is offered.
          model: mi?.id ?? '',
          effort: mi || isLocal ? eff : effort || rules.effort || 'high',
          permissionMode: effectiveMode,
          firstMessage: msg.trim() || null,
          baseBranch: base || undefined,
          group: inTask?.id,
        },
        made.current,
        cancelled,
      );
      if (cancelled()) {
        if (!id) return await undo();
        onSay?.(`“${called || 'New chat'}” was at work before you cancelled, so it goes on.`);
        made.current = {};
        return;
      }
      made.current = {};
      forgetDrafts('newchat:'); // it is started: nothing of it is offered again
      ref.current?.close();
      if (id) onOpened(id);
    } catch (e) {
      if (cancelled()) return await undo();
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  // What will happen, in one line, before Start.
  const coderOf = model.chat(placeTask?.coderChatId);
  const happens =
    (place === '+'
      ? `${writes ? 'It writes code' : 'It only reads, and the task is made for it'}, on a new branch from ${base || 'the base branch'}.`
      : writes
        ? `It writes the code of ${placeTask!.name}, on its branch.`
        : coderOf
          ? `It only reads. ${coderOf.name} writes the code of this task.`
          : canCode
            ? `It only reads. Nobody writes the code of ${placeTask!.name} now: tick ${NEXT ? 'Writes the code' : 'Answers for the code'} under More choices if it should.`
            : 'It only reads and answers. To change code, start it as a new task.') + (name.trim() ? ` It is called ${name.trim()}.` : '') + (inTask ? ` On the map it stands in the task ${inTask.name}.` : '');
  const places: Option<string>[] = [
    { value: '', label: 'On its own', note: 'Only reads' },
    { value: '+', label: 'A new task', note: 'Writes code on its own branch' },
    ...openTasks.map((t, i) => ({ value: 't:' + t.id, label: `In ${t.name}`, note: t.coderChatId ? 'Only reads' : undefined, line: i === 0 })),
    ...managers.map((c, i) => ({ value: c.id, label: `Under ${c.name}`, note: c.taskId ? model.task(c.taskId)?.name : 'Only reads', line: i === 0 })),
  ];

  const title = place === '+' ? 'New task' : 'New chat';
  const placeName = where === '+' ? 'a new task' : (under?.name ?? placeTask?.name ?? 'on its own');
  const placeValue = where === '' || under || openTasks.some((t) => 't:' + t.id === where) || where === '+' ? where : '';
  const toProject = (id: Id) => {
    setPicked(id);
    setError('');
    if (where !== '+') setWhere('');
  };
  const toPlace = (to: string) => {
    setWhere(to);
    // A new task is where code gets written: its first chat writes it unless the user unticks that.
    if (to === '+') setCoder(true);
  };
  const shut = () => {
    if (!busy) void undo(); // else submit() does it, when it knows what was made
    onClose();
  };
  if (NEXT)
    return (
      <NewChatForm
        {...{ ref, model, title, busy, error, onSetup, msg, setMsg, happens, none, accounts, acc, mi, more, setMore, name, called, setName, eff, setEffort, setMode, canCode, coder, setCoder }}
        onShut={shut}
        close={() => ref.current?.close()}
        submit={() => void submit()}
        at={{ projectId, taskId: placeTask?.id ?? null }}
        project={<ProjectChoice model={model} value={projectId} last={last} onChoose={toProject} />}
        place={{ value: placeValue, shown: placeName, options: places, choose: toPlace }}
        setAccount={setAccountId}
        setModel={setModelId}
        mode={effectiveMode}
        notes={blocked}
        branch={
          place === '+' && projectId ? (
            there ? `The first try made the task already, on a branch from ${base}. Start uses it.` : <BranchPicker start run={run} from={{ projectId }} value={base} onChange={(b) => setBases((all) => ({ ...all, [projectId]: b }))} />
          ) : null
        }
      />
    );

  return (
    <Dialog ref={ref} title={title} className="ask" onClose={shut}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || !e.metaKey || (e.target as Element).closest('[popover]')) return; // in an open list it chooses
          e.preventDefault();
          void submit();
        }}
      >
        <Field className="w">
          What should it do?
          <Textarea
            className="big"
            autoFocus
            rows={4}
            placeholder="A question or a job, in your words. Leave it empty to write to it later."
            value={msg}
            readOnly={busy}
            onChange={(e) => setMsg(e.target.value)}
            onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
          />
        </Field>
        <div className="w">
          <div className="says">
            Works in{' '}
            <ProjectChoice
              model={model}
              value={projectId}
              last={last}
              onChoose={toProject}
            />{' '}
            {where === '+' ? 'as ' : under ? 'under ' : placeTask ? 'in ' : ''}
            <Choose
              start
              shown={placeName}
              menu="Where it works"
              label="Place"
              value={placeValue}
              options={places}
              onChoose={toPlace}
            />{' '}
            {!none && (
              <>
                <span>
                  on{' '}
                  <Choose
                    start
                    menu="Accounts"
                    label="Account"
                    value={acc?.id}
                    options={accounts.map((a) => ({ value: a.id, label: a.name, lead: <AccountIcon account={a} />, note: <LeftOf model={model} a={a} /> }))}
                    onChoose={setAccountId}
                  />{' '}
                  {acc && (
                    <small>
                      <LeftOf model={model} a={acc} />
                    </small>
                  )}
                </span>{' '}
                with{' '}
                <Choose start menu="Models" label="Model" value={mi?.id} shown={mi ? undefined : 'its default model'} options={(acc?.models ?? []).map((m) => ({ value: m.id, label: m.label }))} onChoose={setModelId} />
              </>
            )}
          </div>
          {!none && <p className="note">{happens}</p>}
          {!none && !more && effectiveMode === 'auto' && <p className="note">{inAuto('It runs', model.app.policy)}</p>}
        </div>
        {none && (
          <MessageBar
            className="w"
            tone="needs"
            role="alert"
            actions={
              <Button
                type="button"
                onClick={() => {
                  ref.current?.close();
                  onSetup(none.place);
                }}
              >
                Open Settings
              </Button>
            }
          >
            {none.text}
          </MessageBar>
        )}
        {more && (
          <div id="newchat-opts" className="form w">
            <Field className="w">
              Name
              <Input maxLength={40} placeholder={called || 'New chat'} readOnly={busy} value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field>
              Effort
              <Select value={eff ?? ''} disabled={!mi?.efforts.length} onChange={(e) => setEffort(e.target.value as Effort)}>
                {!mi?.efforts.length && <option value="">Not offered</option>}
                {mi?.efforts.map((x) => (
                  <option key={x} value={x}>
                    {x}
                  </option>
                ))}
              </Select>
            </Field>
            <Field>
              Permissions
              <Select value={effectiveMode} onChange={(e) => setMode(e.target.value as PermissionMode)}>
                {!isLocal && <option value="auto">{permissionLabel('auto')}</option>}
                {!isGemini && <option value="accept_edits">{permissionLabel('accept_edits')}</option>}
                <option value="manual">{permissionLabel('manual')}</option>
              </Select>
            </Field>
            {place === '+' && projectId && (
              <div className="says w">
                {there ? (
                  `The first try made the task already, on a branch from ${base}. Start uses it.`
                ) : (
                  <>
                    Its branch starts from <BranchPicker start run={run} from={{ projectId }} value={base} onChange={(b) => setBases((all) => ({ ...all, [projectId]: b }))} />
                  </>
                )}
              </div>
            )}
            {effectiveMode === 'auto' && <p className="note w">{inAuto('It runs', model.app.policy)}</p>}
            {effectiveMode === 'accept_edits' && <p className="note w">{ACCEPT_EDITS_NOTE}</p>}
            {isGemini && effectiveMode === 'manual' && <p className="note w">{GEMINI_ASK_FIRST}</p>}
            {canCode && (
              <Check className="w" checked={coder} onChange={(e) => setCoder(e.target.checked)}>
                Answers for the code
                <small>The one chat that writes code in this task, in its worktree. Every other chat reads only: its edit tools are off.</small>
              </Check>
            )}
            {isGemini && !writes && <p className="note w">Reads only: the app refuses its edits, but this edit block is not checked for Gemini yet.</p>}
            {!none && blocked.length > 0 && <p className="note w">{blocked.map((b) => b + '.').join(' ')}</p>}
          </div>
        )}
        {error && (
          <p className="err" role="alert">
            {error}
          </p>
        )}
        <Actions end className="w">
          <Button type="button" className="at-start" aria-expanded={more} aria-controls={more ? 'newchat-opts' : undefined} onClick={() => setMore(!more)}>
            {more ? 'Fewer choices' : 'More choices'}
          </Button>
          <Button type="button" onClick={() => ref.current?.close()}>
            Cancel
          </Button>
          <Button kind="filled" title="⌘Return" disabled={busy || !!none}>
            {busy ? 'Starting…' : 'Start'}
          </Button>
        </Actions>
      </form>
    </Dialog>
  );
}

const chatKey = (x: Pick<ExistingChat, 'accountId' | 'sessionId'>) => `${x.accountId}\0${x.sessionId}`;

// Open on "All folders" when the current project has no outside chats and others exist.
export function initialImportScope(projectId: Id | null, eligible: readonly Pick<ExistingChat, 'projectId'>[]): 'project' | 'all' {
  if (!projectId) return 'all';
  return !eligible.some((x) => x.projectId === projectId) && eligible.length > 0 ? 'all' : 'project';
}

export function ImportDialog({ model, projectId, run, onClose, onOpened, onSay, onNewProject }: {
  model: Model;
  projectId: Id | null;
  run: Run;
  onClose(): void;
  onOpened(chatId: Id): void;
  onSay?(text: string): void; // what the user should know once the dialog is closed
  onNewProject?(): void; // the dialog that adds a folder as a project; this one comes back after it
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [list, setList] = useState<ExistingChat[] | null>(null);
  const [unread, setUnread] = useState<Outside['unread']>([]);
  const [tries, setTries] = useState(0);
  const [picked, setPicked] = useState<{ projectId: Id; taskId?: Id } | null>(null); // where the user says they go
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
  const [customName, setCustomName] = useState('');
  const [customKnows, setCustomKnows] = useState('');
  const [coder, setCoder] = useState(false);
  const [more, setMore] = useState(false);
  const [forkOpen, setForkOpen] = useState(true);
  const [error, setError] = useState('');
  const [failures, setFailures] = useState<{ imported: number; failed: ImportChatFailure[] } | null>(null);
  const [busy, setBusy] = useState(false);

  const looked = importPlace(model, [], projectId, picked).projectId; // the project of the list's filter

  useEffect(() => {
    let live = true;
    setList(null);
    setError('');
    void outsideChats(run, model.accounts).then(
      ({ chats: items, unread }) => {
        if (!live) return;
        setList(items);
        setUnread(unread);
        if (!scopePickedByUser.current) {
          const shown = items.filter((x) => !x.inAppChat && !x.removedProject && !x.removedChat);
          setScope(initialImportScope(projectId, shown));
        }
      },
    );
    return () => {
      live = false;
    };
  }, [run, projectId, tries]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sessions already in the app or in a removed project are never offered. Removed app chats stay hidden unless opted in.
  const eligible = list?.filter((x) => !x.inAppChat && !x.removedProject && (showRemoved || !x.removedChat)) ?? [];
  const projectCount = looked ? eligible.filter((x) => x.projectId === looked).length : 0;
  const removedCount = (list ?? []).filter(
    (x) =>
      !x.inAppChat &&
      !x.removedProject &&
      !!x.removedChat &&
      (scope === 'all' || !looked || x.projectId === looked) &&
      (accountFilter === 'all' || x.accountId === accountFilter),
  ).length;

  const fits = holds(filter);
  const found =
    list === null
      ? null
      : eligible.filter((x) => {
          if (scope === 'project' && looked && x.projectId !== looked) return false;
          if (accountFilter !== 'all' && x.accountId !== accountFilter) return false;
          return !fits || fits(`${x.title} ${x.cwd} ${x.branch ?? ''} ${model.account(x.accountId).name}`);
        });

  const selectedItems = eligible.filter((x) => selected.has(chatKey(x)));
  const { projectId: proj, taskId: task, each, projectOf } = importPlace(model, selectedItems, projectId, picked);
  const tasks = model.openTasks(proj);
  const taskObj = tasks.find((t) => t.id === task);
  const canCode = !!taskObj && !taskObj.coderChatId;
  const foundKeys = new Set((found ?? []).map(chatKey));
  const hiddenSelected = selectedItems.filter((x) => !foundKeys.has(chatKey(x)));
  // One that comes back keeps its mode, and a local model has no Auto.
  const asksNothing = !selectedItems.length || selectedItems.some((x) => !x.removedChat && model.account(x.accountId).provider !== 'local');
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
      if (next.size !== 1) {
        setCustomName('');
        setCustomKnows('');
        setCoder(false);
      }
      return next;
    });
  };

  const submit = async () => {
    if (!selectedItems.length || !(proj || each) || busy) return;
    setBusy(true);
    setError('');
    setFailures(null);
    const itemOf = (x: ExistingChat): ImportChatItem => ({
      accountId: x.accountId,
      sessionId: x.sessionId,
      ...(single && customName.trim() ? { name: customName.trim() } : {}),
      ...(single && customKnows.trim() ? { knows: customKnows.trim() } : {}),
      ...(single && canCode && coder ? { coder: true } : {}),
      ...(model.account(x.accountId).provider === 'claude' && x.openElsewhere && forkOpen ? { forkOpen: true } : {}),
    });
    const cancelled = () => !ref.current?.open;
    const imported: Chat[] = [];
    const failed: ImportChatFailure[] = [];
    const cameIn = new Set<string>();
    try {
      // One order per project they go to.
      for (const to of new Set(selectedItems.map(projectOf))) {
        if (cancelled()) break;
        const items = selectedItems.filter((x) => projectOf(x) === to).map(itemOf);
        const res = (await run({ type: 'import_chats', projectId: to, taskId: task || null, items })) as ImportChatsResult;
        imported.push(...(Array.isArray(res?.imported) ? res.imported : []));
        const not = Array.isArray(res?.failed) ? res.failed : [];
        failed.push(...not);
        for (const i of items) if (!not.some((f) => chatKey(f) === chatKey(i))) cameIn.add(chatKey(i));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e)); // what did not come in stays ticked
    }
    setBusy(false);
    if (cancelled()) {
      if (imported.length) onSay?.(`${imported.length === 1 ? `“${imported[0]!.name}” came` : `${imported.length} chats came`} in before you cancelled.`);
      return;
    }
    if (cameIn.size === selectedItems.length) {
      ref.current?.close();
      if (imported[0]) onOpened(imported[0].id);
      return;
    }
    setSelected((prev) => new Set([...prev].filter((k) => !cameIn.has(k))));
    setList((prev) => prev?.map((x) => (cameIn.has(chatKey(x)) ? { ...x, inAppChat: x.title } : x)) ?? null);
    if (failed.length) setFailures({ imported: imported.length, failed });
  };

  return (
    <Dialog ref={ref} title="Which chats should come in?" wide className="ask import" onClose={onClose}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="w imp-bar">
          {looked && (
            <Segments
              label="Folder filter"
              value={scope}
              onChoose={pickScope}
              options={[
                { value: 'project', label: `This project${list ? ` (${projectCount})` : ''}` },
                { value: 'all', label: `All folders${list ? ` (${eligible.length})` : ''}` },
              ]}
            />
          )}
          <Input
            type="search"
            autoFocus
            className="imp-find"
            placeholder="Find by title, branch or folder"
            aria-label="Find"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()} // it finds as one types; Enter must not import
          />
        </div>
        {model.accounts.length > 1 && (
          <div className="w pills" role="group" aria-label="Account filter">
            <Button small type="button" aria-pressed={accountFilter === 'all'} onClick={() => setAccountFilter('all')}>
              All accounts
            </Button>
            {model.accounts.map((a) => (
              <Button small key={a.id} type="button" aria-pressed={accountFilter === a.id} onClick={() => setAccountFilter(a.id)}>
                <Own account={a} />
              </Button>
            ))}
          </div>
        )}
        {list !== null && unread.length > 0 && (
          <div className="note w" role="alert">
            {unread.map(({ account, why }) => (
              <p key={account.id}>
                The chats of {account.name} could not be read: {why}
              </p>
            ))}
            <Button small type="button" onClick={() => setTries((n) => n + 1)}>
              Try again
            </Button>
          </div>
        )}
        <div className="pickl" role="listbox" aria-multiselectable="true" aria-label="Outside chats on this Mac">
          {list === null && <p className="note">Reading outside chats on this Mac…</p>}
          {found?.length === 0 && !error && (
            <p className="note">
              {filter.trim()
                ? `No chat matches “${filter.trim()}”.`
                : scope === 'project' && looked
                  ? `No outside chats for ${model.project(looked)?.name ?? 'this project'}. Try All folders.`
                  : unread.length
                    ? 'No outside chats in the other accounts.'
                    : 'No outside chats found on this Mac.'}
            </p>
          )}
          {found?.map((x) => {
            const key = chatKey(x);
            const on = selected.has(key);
            const acc = model.account(x.accountId);
            const repoPath = model.project(x.projectId ?? looked)?.repoPath;
            const isLinkedWorktree = !!x.worktreePath && !!repoPath && x.worktreePath !== repoPath;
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
                    {x.branch && <Chip small>{isLinkedWorktree ? `worktree · ${x.branch}` : x.branch}</Chip>}
                    {x.model && <i>{modelLabelOf(x.model, acc.models)}</i>}
                    <i>{ago(x.lastUsedAt, model.now)}</i>
                    {taskMatch && <Chip small>In {taskMatch.name}</Chip>}
                    {x.removedChat && <Chip small>Removed: {x.removedChat}</Chip>}
                    {x.openElsewhere && <Chip small>Open elsewhere</Chip>}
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
            <Button small type="button" onClick={() => setSelected((prev) => new Set([...prev].filter((k) => foundKeys.has(k))))}>
              Unselect hidden
            </Button>
          </div>
        )}
        {(removedCount > 0 || showRemoved) && (
          <Check className="w" checked={showRemoved} onChange={(e) => setShowRemoved(e.target.checked)}>Show removed app chats{removedCount ? ` (${removedCount})` : ''}</Check>
        )}
        <div className="w">
          <div className="says">
            {selectedItems.length > 1 ? 'They go' : 'It goes'} to{' '}
            <ProjectChoice
              model={model}
              value={proj}
              shown={each ? 'the project of each folder' : undefined}
              onChoose={(id) => {
                setPicked({ projectId: id });
                setCoder(false);
              }}
            />{' '}
            <Choose
              start
              menu="Where in the project"
              label="Place"
              value={taskObj ? task : ''}
              shown={taskObj ? `in ${taskObj.name}` : 'outside its tasks'}
              options={[{ value: '', label: 'Outside its tasks' }, ...tasks.map((t, i) => ({ value: t.id, label: `In ${t.name}`, line: i === 0 }))]}
              onChoose={(to) => {
                if (proj) setPicked({ projectId: proj, taskId: to });
                setCoder(false);
              }}
            />
          </div>
          <p className="note">What the CLI keeps of a chat stays as it is.</p>
          {asksNothing && <p className="note">{inAuto('A chat that is new here runs', model.app.policy)}</p>}
          {(!model.ownProjects.length || (selectedItems.length > 0 && !(proj || each))) && (
            <p className="note" role="status">
              {model.ownProjects.length ? 'Choose the project first, or add the folder as one.' : 'Chats come into a project, and there is none yet.'}{' '}
              {onNewProject && (
                <Button small type="button" onClick={onNewProject}>
                  Add a project…
                </Button>
              )}
            </p>
          )}
        </div>
        {single && more && (
          <>
            <Field>
              Name
              <Input value={customName} placeholder={single.name ?? single.title} onChange={(e) => setCustomName(e.target.value)} />
            </Field>
            <Field>
              What it knows
              <Input value={customKnows} placeholder="From its title and recent messages" onChange={(e) => setCustomKnows(e.target.value)} />
            </Field>
          </>
        )}
        {single && canCode && (
          <Check className="w" checked={coder} onChange={(e) => setCoder(e.target.checked)}>
            Answers for the code
            <small>This chat writes code in {taskObj?.name}.</small>
          </Check>
        )}
        {openElsewhereClaudeInPlace.length > 0 && (
          <fieldset className="imp-open w">
            <legend>
              {openElsewhereClaudeInPlace.length > 1
                ? `${openElsewhereClaudeInPlace.length} selected Claude chats are open elsewhere`
                : 'This Claude chat is open elsewhere'}
            </legend>
            <label className="ui-check">
              <input type="radio" name="imp-fork-open" checked={forkOpen} onChange={() => setForkOpen(true)} />
              <span>Copy so I can write now</span>
            </label>
            <label className="ui-check">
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
        <Actions end className="w">
          {single ? (
            <Button type="button" className="at-start" aria-expanded={more} onClick={() => setMore(!more)}>
              {more ? 'Fewer choices' : 'More choices'}
            </Button>
          ) : (
            selectedItems.length > 0 && (
              <span className="note at-start">
                {selectedItems.length} selected{hiddenSelected.length ? ` (${hiddenSelected.length} hidden)` : ''}
              </span>
            )
          )}
          <Button type="button" onClick={() => ref.current?.close()}>
            Cancel
          </Button>
          <Button kind="filled" disabled={!selectedItems.length || !(proj || each) || busy}>
            {busy ? 'Importing…' : selectedItems.length > 1 ? `Import ${selectedItems.length} chats` : 'Import'}
          </Button>
        </Actions>
      </form>
    </Dialog>
  );
}

// Before a project with working chats or open tasks leaves the app: what stops, and what stays where.
export function RemoveProjectDialog({ model, project, onClose, onRemove }: { model: Model; project: Project; onClose(): void; onRemove(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const stops = model.chats.filter((c) => c.projectId === project.id && isRunning(c)).length;
  const commands = model.chats.flatMap((c) => (c.projectId === project.id && c.shell ? [`“${c.shell.command}”`] : []));
  const trees = model.openTasks(project.id).flatMap((t) => t.worktreePath ?? []);
  const folders = trees.length === 1 ? trees : [...new Set(trees.map((t) => t.replace(/\/[^/]+$/, '')))];
  return (
    <Dialog ref={ref} title={`Remove ${project.name}?`} className="sure" onClose={onClose}>
      <p>
        It leaves the app{stops > 0 ? `, and ${stops === 1 ? 'its working chat stops' : `its ${stops} working chats stop`}` : ''}. Its folder and branches stay as they are; add it again to bring it all back.
      </p>
      {commands.length > 0 && <p>Your {commands.length === 1 ? 'command' : 'commands'} {commands.join(', ')} still {commands.length === 1 ? 'runs' : 'run'} in it and {commands.length === 1 ? 'ends' : 'end'} too.</p>}
      {trees.length > 0 && (
        <p>
          {trees.length === 1 ? 'The worktree of its open task stays' : `The worktrees of its ${trees.length} open tasks stay`} on disk:{' '}
          <code>{folders.map(shortPath).join(', ')}</code>
        </p>
      )}
      <Actions end className="w">
        <Button type="button" autoFocus onClick={() => ref.current?.close()}>
          Cancel
        </Button>
        <Button kind="danger" type="button" onClick={onRemove}>
          Remove project
        </Button>
      </Actions>
    </Dialog>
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
  const ref = useRef<HTMLDialogElement>(null);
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
  const none = !!repos && !listed.length; // nothing to find or to choose: only the folder picker helps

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
      forget('newproject:');
      ref.current?.close();
      if (id) onCreated(id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog ref={ref} title="Which folder should chats work in?" className="ask" onClose={onClose}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {none ? (
          <p className="note w">No git repositories were found in the usual places on this Mac. Choose the folder yourself.</p>
        ) : (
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
                    {r.projectId && <Chip small>Already added</Chip>}
                  </span>
                </>
              )}
            >
              {!repos && <p className="note">Looking for your repositories…</p>}
            </FilterList>
          </div>
        )}
        {!bridge && (
          <Field className="w">
            Another folder
            <Input placeholder="/Users/you/code/web-app" onBlur={(e) => e.target.value.trim() && choose(e.target.value.trim())} />
          </Field>
        )}
        {repoPath && (
          <>
            <Field className="w">
              Name
              <Input required maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <div className="w">
              <div className="says">
                New tasks start from <BranchPicker start run={run} from={{ repoPath }} value={baseBranch} onChange={setBaseBranch} />
              </div>
              <p className="note">Each task works on a branch and a copy of its own. Adding the project changes nothing in the folder.</p>
            </div>
          </>
        )}
        {error && <p className="err">{error}</p>}
        <Actions end className="w">
          {bridge && !none && (
            <Button type="button" className="at-start" onClick={() => void pickFolder()}>
              Another folder…
            </Button>
          )}
          <Button type="button" onClick={() => ref.current?.close()}>
            Cancel
          </Button>
          {bridge && none ? (
            <Button key="choose" type="button" kind="filled" autoFocus onClick={() => void pickFolder()}>
              Choose the folder…
            </Button>
          ) : (
            <Button kind="filled" disabled={busy || !repoPath || !baseBranch}>
              Add project
            </Button>
          )}
        </Actions>
      </form>
    </Dialog>
  );
}
