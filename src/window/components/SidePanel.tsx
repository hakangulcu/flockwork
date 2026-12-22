// The right panel: one chat, one exchange between chats, one task, the setup, or the rules.
import { useEffect, useRef, useState } from 'react';
import type { Chat, Effort, Id, LimitHandoverMode, Project, Provider, RuleScope, RuleSet, Task } from '../../shared/protocol';
import { LOOP_MESSAGES } from '../../shared/protocol';
import { RANKS_RULE } from '../../shared/ranks';
import { Model, accountBlocked, effectiveRules, handoverForMode, shortPath } from '../model';
import { rulesEqual, scopeLabel } from '../rulesHelper';
import { sameScope } from '../state/reducer';
import type { Limits } from '../state/sizes';
import type { Run } from './chat';
import { ChatView } from './ChatView';
import { ExchangePanel } from './messages';
import { SetupAccounts } from './accounts';
import { BranchPicker } from './BranchPicker';
import { OrchRow } from './OrchRow';
import { TaskPanel } from './TaskPanel';
import { TerminalRow } from './TerminalRow';
import { ThemeSwitch } from './ThemeSwitch';
import { Own } from './icons';
import { Splitter } from './Splitter';
import { History, type GoOn } from './Found';
import type { AgentsView } from './Terminal';
import { Actions, Button, Check, Field, IconButton, Input, MessageBar, Segments, Select, Textarea } from './parts';

export type Panel = '' | 'history' | 'chat' | 'message' | 'task' | 'setup' | 'rules' | 'project';

export interface PanelProps {
  model: Model;
  panel: Panel;
  sel: string | null;
  view: string;
  width: number;
  limits: Limits;
  onWidth(width: number | null): void;
  run: Run;
  draft: string; // text to put in the chat's input when its panel opens
  onDrafted(): void; // the draft is in the input: do not put it there again
  onClose(): void;
  onMerge(chatId: Id, toId: Id): void;
  onRemove(chatId: Id): void;
  onRemoveProject(projectId: Id): void;
  onAnswered(chatId: Id, requestId: string): void;
  agents: AgentsView;
  goOn: GoOn;
  onImport(): void;
  term: boolean; // a chat shows as its terminal
  onTerm(term: boolean): void;
  onApp(what: 'new' | 'resume', c: Chat): void;
  onFull(chatId: Id): void; // open the chat full size
  onOpenChat(chatId: Id): void; // open another chat (a sender's)
  onNewChatIn(taskId: Id): void; // the New chat dialog, placed in this task
  folded: ReadonlySet<Id>;
  onToggleFold(taskId: Id, all?: boolean): void;
  rulesGuard: React.MutableRefObject<((proceed: () => void, what: string) => boolean) | null>;
  starting: ReadonlySet<Id>; // suggested tasks being started
  onStartTask(taskId: Id): void;
  onOpenGuide?: () => void;
}

export function SidePanel(props: PanelProps) {
  const { model, panel, sel } = props;
  let body: React.ReactNode = null;
  const c = panel === 'chat' ? model.chat(sel) : undefined;
  if (c) {
    const folded = !!c.taskId && props.folded.has(c.taskId) && model.task(c.taskId)?.status === 'open';
    body = <ChatView key={c.id} {...props} c={c} full={false} onFull={() => props.onFull(c.id)} onUnfoldTask={folded ? () => props.onToggleFold(c.taskId!) : undefined} />;
  }
  else if (panel === 'task' && sel?.startsWith('t:') && model.task(sel.slice(2)))
    body = <TaskPanel key={sel} {...props} folded={props.folded.has(sel.slice(2))} t={model.task(sel.slice(2))!} />;
  else if (panel === 'message' && sel?.startsWith('m#') && model.exchange(sel.slice(2)))
    body = <ExchangePanel model={model} e={model.exchange(sel.slice(2))!} onOpenChat={props.onOpenChat} close={<Close onClose={props.onClose} />} />;
  else if (panel === 'history')
    body = <History model={model} view={props.view} busy={props.goOn.busy} onContinue={props.goOn.onContinue} onRemove={props.onRemove} onImport={props.onImport} close={<Close onClose={props.onClose} />} />;
  else if (panel === 'setup') body = <SetupPanel {...props} />;
  else if (panel === 'rules') body = <RulesPanel {...props} />;
  else if (panel === 'project' && model.project(props.view)) body = <ProjectPanel key={props.view} {...props} p={model.project(props.view)!} />;
  return (
    <aside className="side" style={{ width: props.width }} aria-label="Details" hidden={!body}>
      <Splitter edge="left" label="Width of the details panel" size={props.width} limits={props.limits} onSize={props.onWidth} />
      {body}
    </aside>
  );
}

function Close({ onClose }: { onClose(): void }) {
  return <IconButton icon="close" label="Close" onClick={onClose} />;
}

// A project's settings for new tasks: the base branch, a setup command and files to copy into each new worktree.
function ProjectPanel({ run, onClose, onRemoveProject, p }: PanelProps & { p: Project }) {
  const [base, setBase] = useState(p.baseBranch);
  const [setup, setSetup] = useState(p.setupCommand ?? '');
  const [files, setFiles] = useState(p.copyFiles.join('\n'));
  if (p.found) return <FoundProject run={run} onClose={onClose} onRemoveProject={onRemoveProject} p={p} />;
  const changed = base.trim() !== p.baseBranch || (setup.trim() || null) !== p.setupCommand || files.split('\n').map((f) => f.trim()).filter(Boolean).join('\n') !== p.copyFiles.join('\n');
  return (
    <>
      <header>
        <div>
          <h2>{p.name}</h2>
          <p>{shortPath(p.repoPath)}</p>
        </div>
        <Close onClose={onClose} />
      </header>
      <form
        className="scroll form"
        onSubmit={(e) => {
          e.preventDefault();
          void run(
            { type: 'update_project', projectId: p.id, baseBranch: base.trim(), setupCommand: setup.trim() || null, copyFiles: files.split('\n').map((f) => f.trim()).filter(Boolean) },
            'Project settings saved',
          );
        }}
      >
        <BranchPicker wide run={run} from={{ projectId: p.id }} value={base} onChange={setBase} />
        <p className="note w">New tasks branch off the newest {base} (the remote's, if there is one); the New task dialog can pick another.</p>
        <Field className="w">
          Setup command
          <Input placeholder="None, e.g. npm ci" value={setup} onChange={(e) => setSetup(e.target.value)} />
        </Field>
        <p className="note w">Runs in each new worktree with your login shell. Its output goes to the task log; the task's chats start after it.</p>
        <Field className="w">
          Files to copy
          <Textarea rows={3} placeholder={'None, one path per line, e.g.\n.env'} value={files} onChange={(e) => setFiles(e.target.value)} />
        </Field>
        <p className="note w">Paths inside the repository, copied into each new worktree. Useful for files git ignores.</p>
        <Actions end className="w">
          <Button kind="filled" disabled={!changed || !base.trim()}>
            Save
          </Button>
        </Actions>
        <div className="apart w">
          <Button type="button" onClick={() => onRemoveProject(p.id)}>
            Remove project
          </Button>
          <p className="note">Takes it out of the app and stops its chats. Its folder, worktrees and branches stay; add the repository again to bring it all back.</p>
        </div>
      </form>
    </>
  );
}

function FoundProject({ run, onClose, onRemoveProject, p }: Pick<PanelProps, 'run' | 'onClose' | 'onRemoveProject'> & { p: Project }) {
  return (
    <>
      <header>
        <div>
          <h2>{p.name}</h2>
          <p>{shortPath(p.repoPath)}</p>
        </div>
        <Close onClose={onClose} />
      </header>
      <div className="scroll form">
        <p className="note w">It is here because a chat is open in this folder, and it leaves with the last one. Add it as a project to make tasks and chats in it.</p>
        <Actions end className="w">
          <Button title="Its chats leave the map, and new ones in this folder do not show" onClick={() => onRemoveProject(p.id)}>
            Do not show it
          </Button>
          <Button kind="filled" onClick={() => void run({ type: 'create_project', name: p.name, repoPath: p.repoPath, baseBranch: p.baseBranch }, `Added ${p.name}`).catch(() => {})}>
            Add project
          </Button>
        </Actions>
      </div>
    </>
  );
}

function SetupPanel({ model, run, onClose, onOpenGuide }: PanelProps) {
  const [scanning, setScanning] = useState(false);
  const file = model.app.accountsFile;
  const setup = model.app.setup;
  const showReviewHint = !!setup && !setup.openedAt && !setup.completedAt;
  const rescan = async () => {
    setScanning(true);
    try {
      await run({ type: 'rescan_accounts' }, 'Accounts checked again');
    } finally {
      setScanning(false);
    }
  };
  return (
    <>
      <header>
        <div>
          <h2>Setup</h2>
          <p>Your own signed-in CLIs, one account per config folder</p>
        </div>
        <Close onClose={onClose} />
      </header>
      <div className="scroll">
        {onOpenGuide && (
          <div className="sg-setup-bar">
            <Button type="button" onClick={onOpenGuide}>
              Guided setup
            </Button>
            {showReviewHint && <span className="note">Review what your accounts share</span>}
          </div>
        )}
        {model.accounts.length === 0 ? <NoAccounts /> : model.usableAccounts.length === 0 && <p className="note">No account can run a chat yet: see below.</p>}
        <SetupAccounts model={model} run={run} />
        {model.app.apiKeySet && (
          <p className="note">
            <code>ANTHROPIC_API_KEY</code> is set where this app was started: Claude chats may bill that key and not your plan. To use the plan, quit the app
            and start it without the key.
          </p>
        )}
        <p className="note about-app">
          The app finds Claude Code in <code>~/.claude</code> and in every <code>~/.claude-&lt;name&gt;</code> folder with a config, and the
          Antigravity CLI (<code>agy</code>) in <code>~/.gemini</code> and in every <code>~/.gemini-&lt;name&gt;</code> folder with a config. Accounts are listed in{' '}
          <code>{file ? shortPath(file) : 'accounts.json in the data folder'}</code>: add one there with a name, <code>"provider": "claude"</code> or{' '}
          <code>"gemini"</code> and its <code>"configDir"</code>. The log, for finding a fault, is{' '}
          <code>{file ? shortPath(file).replace(/accounts\.json$/, 'logs/orchestrator.log') : 'logs/orchestrator.log in the data folder'}</code>. Installed or signed in
          since? Rescan; your projects, chats and messages stay.
        </p>
        <Button disabled={scanning} onClick={() => void rescan()}>
          {scanning ? 'Checking…' : 'Rescan'}
        </Button>
        <h3 className="head">Look</h3>
        <ThemeSwitch />
        <TerminalRow />
        <OrchRow />
        {PROVIDERS.filter((p) => p.id !== 'local' && model.accounts.some((a) => a.provider === p.id)).map((p) => {
          const on = model.app.ownScreen[p.id];
          const cli = p.id === 'claude' ? 'Claude Code' : 'Antigravity (agy)';
          return (
            <div key={p.id}>
              <h3 className="head">{p.name} chats</h3>
              <Segments
                label={`${p.name} chats`}
                value={on}
                onChoose={(x) => void run({ type: 'set_own_screen', provider: p.id, on: x })}
                options={[
                  { value: true, label: 'Own screen' },
                  { value: false, label: 'No screen' },
                ]}
              />
              <p className="note">
                {on
                  ? `Each chat runs ${cli} as your terminal does: open it and type there.`
                  : `${cli} runs without a screen, and the app draws what it does. Choose this if its own screen gives trouble.`}{' '}
                It counts for chats that start from now on.
                {on && p.id === 'gemini' && ' Chats in a task run without a screen: agy would ask in each new worktree whether you trust it.'}
              </p>
            </div>
          );
        })}
        <h3 className="head">Chats talking across accounts</h3>
        <Segments
          label="Chats talking across accounts"
          value={setup?.chatsCrossAccount !== false}
          onChoose={(on) => void run({ type: 'set_chats_cross_account', on })}
          options={[
            { value: true, label: 'On' },
            { value: false, label: 'Off' },
          ]}
        />
        <p className="note">
          {setup?.chatsCrossAccount === false
            ? 'Chats can only see and message chats on the same account.'
            : 'Chats in the app can message across accounts. Work chat text can reach a personal account.'}
        </p>
        <h3 className="head">Show the chats that are open on this Mac</h3>
        <Segments
          label="Show the chats that are open on this Mac"
          value={model.app.showOpenChats}
          onChoose={(on) => void run({ type: 'set_show_open_chats', on })}
          options={[
            { value: true, label: 'On' },
            { value: false, label: 'Off' },
          ]}
        />
        <p className="note">
          {model.app.showOpenChats
            ? 'Claude and Gemini chats that you open in a terminal or in the Claude app show on the map by themselves, read only.'
            : 'Only the chats you open here or import are on the map.'}
        </p>
        <h3 className="head">Chats that write to each other</h3>
        <Segments
          label="Chats that write to each other"
          value={model.app.loopBrake}
          onChoose={(on) => void run({ type: 'set_loop_brake', on })}
          options={[
            { value: true, label: `Ask me after ${LOOP_MESSAGES} messages` },
            { value: false, label: 'Never ask' },
          ]}
        />
        <p className="note">
          {model.app.loopBrake
            ? `When two chats have written to each other ${LOOP_MESSAGES} times without a word from you, they wait and you are asked whether they go on.`
            : 'Two chats that go in circles do so until you stop them or the account hits its limit.'}
        </p>
      </div>
    </>
  );
}

// What to install when the app found no account at all.
export function NoAccounts() {
  return (
    <div className="note acst">
      <p className="err">
        <b>No Claude Code or Antigravity CLI found on this Mac.</b>
      </p>
      <p>
        Install Claude Code as its official "Set up Claude Code" page says, then run <code>claude</code> in a terminal and type{' '}
        <code>/login</code>. Gemini is optional: install the Antigravity CLI from Google's official Antigravity page and sign in with{' '}
        <code>agy</code>. Then press Rescan.
      </p>
    </div>
  );
}

const PROVIDERS: { id: Provider; name: string }[] = [
  { id: 'claude', name: 'Claude' },
  { id: 'gemini', name: 'Gemini' },
  { id: 'local', name: 'Local' },
];

const blank = (scope: RuleScope): RuleSet => ({
  scope,
  allowedAccounts: null,
  allowedProviders: null,
  defaults: { accountId: null, model: null, effort: null },
  mayPublish: null,
  localFirst: null,
  maxChatAgeMinutes: null,
  handover: null,
  text: '',
});

function RulesPanel({ model, run, onClose, view, sel, rulesGuard }: PanelProps) {
  const project = view !== 'all' ? model.project(view) : undefined;
  const tasks = project ? model.tasks.filter((t) => t.projectId === project.id && t.status === 'open') : [];
  const selTask = sel?.startsWith('t:') ? sel.slice(2) : model.chat(sel)?.taskId;
  const [level, setLevel] = useState<'app' | 'project' | 'task'>(project ? 'project' : 'app');
  const [taskId, setTaskId] = useState<Id>(tasks.find((t) => t.id === selTask)?.id ?? tasks[0]?.id ?? '');
  const scope: RuleScope | null =
    level === 'app' ? { level: 'app' } : level === 'project' ? (project ? { level: 'project', projectId: project.id } : null) : taskId ? { level: 'task', taskId } : null;
  const saved = scope ? (model.app.rules.find((r) => sameScope(r.scope, scope)) ?? blank(scope)) : null;
  const [draft, setDraft] = useState<RuleSet | null>(saved);
  const [handoverError, setHandoverError] = useState<string | null>(null);
  const [pending, setPending] = useState<{ proceed: () => void; what: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const saveBarRef = useRef<HTMLButtonElement>(null);
  // Start again from what is saved when the level changes or the engine reports new rules.
  const savedKey = JSON.stringify(saved);
  useEffect(() => {
    setDraft(saved);
    setHandoverError(null);
    setPending(null);
  }, [savedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const d = draft;
  const dirty = !rulesEqual(d, saved);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  useEffect(() => {
    if (!dirty && pending) setPending(null);
  }, [dirty, pending]);
  useEffect(() => {
    if (pending) saveBarRef.current?.focus();
  }, [pending]);
  useEffect(() => {
    rulesGuard.current = (proceed, what) => {
      if (!dirtyRef.current) return false;
      setPending({ proceed, what });
      return true;
    };
    return () => {
      rulesGuard.current = null;
    };
  }, [rulesGuard]);

  const guardLeave = (proceed: () => void, what: string) => {
    if (dirty) setPending({ proceed, what });
    else proceed();
  };

  const acc = d?.defaults.accountId ? model.account(d.defaults.accountId) : undefined;
  const modelOpts = acc?.models ?? [];
  const effortOpts = modelOpts.find((m) => m.id === d?.defaults.model)?.efforts ?? ['low', 'medium', 'high', 'xhigh', 'max'];
  // Only the providers the user has accounts for, and any a saved rule already names.
  const providers = PROVIDERS.filter((p) => model.accounts.some((a) => a.provider === p.id) || d?.allowedProviders?.includes(p.id));
  // Effective rules for this scope using the unsaved draft, so handover reflects account/provider edits live.
  const eff = d
    ? effectiveRules(
        [...model.app.rules.filter((r) => !sameScope(r.scope, d.scope)), d],
        level === 'app' ? null : (project?.id ?? null),
        level === 'task' ? taskId || null : null,
      )
    : null;
  const allowedIds = eff ? model.accounts.filter((a) => !accountBlocked(eff, a)).map((a) => a.id) : [];
  const defaultHandoverIds = eff ? model.accounts.filter((a) => a.provider !== 'local' && !accountBlocked(eff, a)).map((a) => a.id) : [];
  const pickedAllowed = d?.handover && d.handover.mode !== 'off' ? d.handover.accounts.filter((id) => allowedIds.includes(id)) : [];
  const set = (patch: Partial<RuleSet>) => {
    if (!d) return;
    if ('handover' in patch || 'allowedAccounts' in patch || 'allowedProviders' in patch) setHandoverError(null);
    setDraft({ ...d, ...patch });
  };
  const toggle = <T,>(list: T[] | null, x: T, all: T[]): T[] => {
    const cur = list ?? all;
    return cur.includes(x) ? cur.filter((y) => y !== x) : [...cur, x];
  };

  const saveDraft = async (): Promise<boolean> => {
    if (!d) return false;
    if (d.handover && d.handover.mode !== 'off' && pickedAllowed.length === 0) {
      setHandoverError(
        allowedIds.length === 0
          ? 'No account is allowed by these rules, so nothing would move. Allow an account above or choose Stop.'
          : 'Tick at least one account, or choose Stop — with none ticked nothing would move.',
      );
      return false;
    }
    const rules: RuleSet = d.handover && d.handover.mode !== 'off' ? { ...d, handover: { ...d.handover, accounts: pickedAllowed } } : d;
    setHandoverError(null);
    setSaving(true);
    try {
      await run({ type: 'set_rules', rules }, 'Rules saved. New chats follow them at once, open ones from their next turn.');
      return true;
    } catch {
      return false;
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <header>
        <div>
          <h2>Rules</h2>
          <p>For chats this app opens. CLAUDE.md, Gemini settings and terminal chats stay untouched.</p>
        </div>
        <Close onClose={onClose} />
      </header>
      {pending && (
        <MessageBar
          tone="needs"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              setPending(null);
            }
          }}
          actions={
            <>
              <Button
                small
                kind="filled"
                ref={saveBarRef}
                type="button"
                disabled={saving}
                onClick={() =>
                  void saveDraft().then((ok) => {
                    if (!ok) return;
                    const next = pending.proceed;
                    dirtyRef.current = false;
                    setPending(null);
                    next();
                  })
                }
              >
                {saving ? 'Saving…' : 'Save'}
              </Button>
              <Button
                small
                type="button"
                disabled={saving}
                onClick={() => {
                  const next = pending.proceed;
                  dirtyRef.current = false;
                  setDraft(saved);
                  setHandoverError(null);
                  setPending(null);
                  next();
                }}
              >
                Discard
              </Button>
              <Button small type="button" disabled={saving} onClick={() => setPending(null)}>
                Keep editing
              </Button>
            </>
          }
        >
          <b>Unsaved changes</b> to {scope ? scopeLabel(model, scope) : 'Rules'}. Save before you {pending.what}?
        </MessageBar>
      )}
      <div className="scroll">
        <Segments
          label="Level"
          className="scope"
          value={level}
          onChoose={(to) => to !== level && guardLeave(() => setLevel(to), `switch to ${to === 'app' ? 'Whole app' : to === 'project' ? project!.name : 'Task'}`)}
          options={[
            { value: 'app', label: 'Whole app' },
            { value: 'project', label: project ? project.name : 'Project', disabled: !project },
            { value: 'task', label: 'Task', disabled: !tasks.length },
          ]}
        />
        {level === 'task' && tasks.length > 0 && (
          <Field>
            Task
            <Select
              value={taskId}
              onChange={(e) => {
                const next = e.target.value;
                if (next !== taskId) guardLeave(() => setTaskId(next), `switch to ${model.task(next)?.name ?? 'that task'}`);
              }}
            >
              {tasks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {!d ? (
          <p className="note">Open a project to set its rules.</p>
        ) : (
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              void saveDraft();
            }}
          >
            <p className="note w">A lower level adds to a higher one and wins a clash.</p>
            <fieldset className="w">
              <legend>Accounts</legend>
              <div className="checks">
                <Check checked={d.allowedAccounts === null} onChange={(e) => set({ allowedAccounts: e.target.checked ? null : model.accounts.map((a) => a.id) })}>
                  Any
                </Check>
                {model.accounts.map((a) => (
                  <Check key={a.id}
                      disabled={d.allowedAccounts === null}
                      checked={d.allowedAccounts === null || d.allowedAccounts.includes(a.id)}
                      onChange={() => set({ allowedAccounts: toggle(d.allowedAccounts, a.id, model.accounts.map((x) => x.id)) })}>
                    <Own account={a} full />
                  </Check>
                ))}
              </div>
            </fieldset>
            <fieldset className="w">
              <legend>Providers</legend>
              <div className="checks">
                <Check checked={d.allowedProviders === null} onChange={(e) => set({ allowedProviders: e.target.checked ? null : providers.map((p) => p.id) })}>
                  Any
                </Check>
                {providers.map((p) => (
                  <Check key={p.id}
                      disabled={d.allowedProviders === null}
                      checked={d.allowedProviders === null || d.allowedProviders.includes(p.id)}
                      onChange={() => set({ allowedProviders: toggle(d.allowedProviders, p.id, providers.map((x) => x.id)) })}>
                    {p.name}
                  </Check>
                ))}
              </div>
            </fieldset>
            <Field>
              Default account
              <Select
                value={d.defaults.accountId ?? ''}
                onChange={(e) => set({ defaults: { accountId: e.target.value || null, model: null, effort: d.defaults.effort } })}
              >
                <option value="">Not set here</option>
                {model.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field>
              Default model
              <Select value={d.defaults.model ?? ''} disabled={!acc} onChange={(e) => set({ defaults: { ...d.defaults, model: e.target.value || null } })}>
                <option value="">{acc ? 'Not set here' : 'Pick an account first'}</option>
                {modelOpts.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field>
              Default effort
              <Select value={d.defaults.effort ?? ''} onChange={(e) => set({ defaults: { ...d.defaults, effort: (e.target.value || null) as Effort | null } })}>
                <option value="">Not set here</option>
                {effortOpts.map((x) => (
                  <option key={x} value={x}>
                    {x}
                  </option>
                ))}
              </Select>
            </Field>
            <Field>
              Do not reuse chats idle for
              <Select
                value={d.maxChatAgeMinutes ?? ''}
                onChange={(e) => set({ maxChatAgeMinutes: e.target.value ? Number(e.target.value) : null })}
              >
                <option value="">No limit</option>
                {[...new Set([30, 60, 240, 1440, 10080, ...(d.maxChatAgeMinutes ? [d.maxChatAgeMinutes] : [])])]
                  .sort((x, y) => x - y)
                  .map((m) => (
                    <option key={m} value={m}>
                      {m < 60 ? `${m} min` : m < 1440 ? `${m / 60} h` : m < 10080 ? `${m / 1440} d` : m === 10080 ? '1 week' : `${m / 10080} weeks`}
                    </option>
                  ))}
              </Select>
            </Field>
            <Field className="w">
              When an account limit is full
              <Select
                value={d.handover?.mode ?? ''}
                onChange={(e) => {
                  const v = e.target.value as '' | LimitHandoverMode;
                  const wasOn = !!d.handover && d.handover.mode !== 'off';
                  set({ handover: handoverForMode(d.handover, v, wasOn ? allowedIds : defaultHandoverIds) });
                }}
              >
                <option value="">Not set here</option>
                <option value="off">Stop</option>
                <option value="most_weekly">Move to account with most weekly limit left</option>
                <option value="order">Move in this order</option>
              </Select>
            </Field>
            {d.handover && d.handover.mode !== 'off' && (
              <fieldset className="w">
                <legend>Accounts that may take over</legend>
                <div className="checks">
                  {(d.handover.mode === 'order'
                    ? [
                        ...pickedAllowed.flatMap((id) => model.accounts.filter((a) => a.id === id)),
                        ...model.accounts.filter((a) => !pickedAllowed.includes(a.id)),
                      ]
                    : model.accounts
                  ).map((a) => {
                    const blocked = eff ? accountBlocked(eff, a) : null;
                    const idx = pickedAllowed.indexOf(a.id);
                    const picked = !blocked && idx >= 0;
                    const move = (delta: number) => {
                      const next = [...pickedAllowed];
                      const to = idx + delta;
                      if (to < 0 || to >= next.length) return;
                      [next[idx], next[to]] = [next[to]!, next[idx]!];
                      set({ handover: { ...d.handover!, accounts: next } });
                    };
                    return (
                      <Check key={a.id} title={blocked ?? undefined}
                          disabled={!!blocked}
                          checked={picked}
                          onChange={() =>
                            set({
                              handover: {
                                ...d.handover!,
                                accounts: picked ? pickedAllowed.filter((id) => id !== a.id) : [...pickedAllowed, a.id],
                              },
                            })
                          }>
                        <Own account={a} full />
                        {blocked && <span className="note">not allowed</span>}
                        {d.handover!.mode === 'order' && picked && (
                          <>
                            <IconButton small icon="up" type="button" disabled={idx === 0} label={`Move ${a.name} up`} onClick={(e) => (e.preventDefault(), move(-1))} />
                            <IconButton small icon="down" type="button" disabled={idx === pickedAllowed.length - 1} label={`Move ${a.name} down`} onClick={(e) => (e.preventDefault(), move(1))} />
                          </>
                        )}
                      </Check>
                    );
                  })}
                </div>
              </fieldset>
            )}
            {handoverError && (
              <p className="err" role="alert">
                {handoverError}
              </p>
            )}
            <p className="note w">Moving between accounts of the same provider copies the session: the other account then has the whole conversation, with the files that were read in it. Switching providers or to a local account starts with a summary. Local accounts are only used if ticked above.</p>
            <Field className="w">
              Small jobs: try a local model first
              <Select
                value={d.localFirst == null ? '' : d.localFirst ? 'yes' : 'no'}
                onChange={(e) => set({ localFirst: e.target.value ? e.target.value === 'yes' : null })}
              >
                <option value="">Not set here</option>
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </Select>
            </Field>
            <p className="note w">
              Off by default. When on, chats try a local model first for small jobs (one to three files with a check or line quote) and go back to a frontier model after two failed checks.
            </p>
            <p className="note w">{RANKS_RULE}</p>
            <Field className="w">
              Chats may push their task's branch and open its pull request
              <Select
                value={d.mayPublish == null ? '' : d.mayPublish ? 'yes' : 'no'}
                onChange={(e) => set({ mayPublish: e.target.value ? e.target.value === 'yes' : null })}
              >
                <option value="">Not set here</option>
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </Select>
            </Field>
            <p className="note w">
              The app tells its chats this as your word: only the task's coder pushes, and nobody but you merges. Not set anywhere means No. No is not a
              lock: the app cannot stop a push in a shell.
            </p>
            <Field className="w">
              Anything else, in your words
              <Textarea
                value={d.text}
                placeholder={providers.length > 1 ? 'No Gemini in this task. Keep answers short.' : 'Keep answers short. Run the tests before you finish.'}
                onChange={(e) => set({ text: e.target.value })}
              />
            </Field>
            <p className="note w">Accounts, providers, defaults and idle time are enforced. The default effort is also the most a chat can give a chat it opens. What chats are
              told, such as your words here, is usually followed, not guaranteed.</p>
            <Actions end className="w">
              {dirty && <span className="note at-start">Unsaved changes</span>}
              <Button
                type="button"
                disabled={!dirty || saving}
                onClick={() => {
                  setDraft(saved);
                  setHandoverError(null);
                  setPending(null);
                }}
              >
                Reset
              </Button>
              <Button kind="filled" disabled={!dirty || saving}>
                {saving ? 'Saving…' : 'Save'}
              </Button>
            </Actions>
          </form>
        )}
      </div>
    </>
  );
}
