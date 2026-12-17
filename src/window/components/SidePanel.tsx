// The right panel: one chat, one task, the setup, or the rules.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Chat, Effort, Id, PermissionMode, Provider, RuleScope, RuleSet, Task, WindowCommandBody } from '../../shared/protocol';
import { Meter } from '../map/MapView';
import { Model, describeTool, inputText, shortPath, tok } from '../model';
import { sameScope } from '../state/reducer';
import { useSession } from '../state/session';
import { Icon, Own, accColor } from './icons';

export type Panel = '' | 'chat' | 'task' | 'setup' | 'rules';
type Run = (body: WindowCommandBody, done?: string) => Promise<unknown>;

export interface PanelProps {
  model: Model;
  panel: Panel;
  sel: string | null;
  view: string;
  run: Run;
  draft: string; // text to put in the chat's input when its panel opens
  onDrafted(): void; // the draft is in the input: do not put it there again
  onClose(): void;
  onMerge(chatId: Id, toId: Id): void;
  onAnswered(chatId: Id, requestId: string): void;
}

export function SidePanel(props: PanelProps) {
  const { model, panel, sel } = props;
  let body: React.ReactNode = null;
  if (panel === 'chat' && model.chat(sel)) body = <ChatPanel key={sel!} {...props} c={model.chat(sel)!} />;
  else if (panel === 'task' && sel?.startsWith('t:') && model.task(sel.slice(2)))
    body = <TaskPanel {...props} t={model.task(sel.slice(2))!} />;
  else if (panel === 'setup') body = <SetupPanel {...props} />;
  else if (panel === 'rules') body = <RulesPanel {...props} />;
  return (
    <aside className="side" aria-label="Details" hidden={!body}>
      {body}
    </aside>
  );
}

function Close({ onClose }: { onClose(): void }) {
  return (
    <button className="x" aria-label="Close" onClick={onClose}>
      ×
    </button>
  );
}

// The chat that should take over work a master gave to a new chat: another chat under the same master,
// preferably on another account (the prototype's rule).
export function mergeTarget(model: Model, c: Chat): Chat | undefined {
  if (!c.parentId) return undefined;
  const sibs = model.kids(c.parentId).filter((k) => k.id !== c.id && k.state !== 'stopped' && model.live(k));
  return sibs.find((k) => k.accountId !== c.accountId) ?? sibs[0];
}

function ChatPanel({ model, run, onClose, onMerge, onAnswered, onDrafted, draft: drafted, c }: PanelProps & { c: Chat }) {
  const a = model.account(c.accountId);
  const up = model.chat(c.parentId);
  const k = model.kids(c.id).filter((x) => model.live(x));
  const info = model.infoOf(c);
  const items = model.transcripts[c.id] ?? [];
  const scroll = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useSession(`composer:${c.id}`, '');
  useEffect(() => {
    if (!drafted) return;
    setDraft(drafted);
    onDrafted();
  }, [drafted, onDrafted, setDraft]);
  const [heir, setHeir] = useState('');
  const models = a.models.some((m) => m.id === c.model) ? a.models : [{ id: c.model, label: c.model, efforts: [], contextWindow: null }, ...a.models];
  const efforts = model.modelInfo(c)?.efforts ?? [];
  const target = c.openReason ? mergeTarget(model, c) : undefined;
  const heirs = model.chats.filter((x) => x.projectId === c.projectId && x.id !== c.id && model.live(x) && x.state !== 'stopped');
  const stoppable = c.state !== 'stopped' && c.state !== 'crashed';

  useLayoutEffect(() => {
    const b = scroll.current;
    if (b) b.scrollTop = b.scrollHeight;
  }, [items.length]);

  const answer = (requestId: string, allow: boolean) =>
    void run({ type: 'answer_permission', chatId: c.id, requestId, allow }).then(() => onAnswered(c.id, requestId));
  const send = () => {
    const text = draft.trim();
    if (!text || c.openElsewhere) return;
    setDraft('');
    void run({ type: 'send', chatId: c.id, text });
  };
  const who = (from: Id) => {
    const f = model.chat(from);
    if (!f) return <div className="who">from a closed chat</div>;
    return (
      <div className="who">
        from <Own account={model.account(f.accountId)} /> <b>{f.name}</b>
        {f.projectId !== c.projectId ? ` in ${model.project(f.projectId)?.name ?? ''}` : ''}
      </div>
    );
  };
  const knows = c.card.knows.split(/,\s+/).filter(Boolean);

  return (
    <>
      <div className="acc" style={{ '--c': accColor(a) } as React.CSSProperties}>
        <Icon name={a.look.icon} />
        {a.name}
        <span className="m">{a.plan ?? ''}</span>
      </div>
      <header>
        <div>
          <h2>{c.name}</h2>
          <p>
            {model.label(c)}
            {k.length ? `, manages ${k.length}` : up ? `, managed by ${up.name}` : ', on its own'}
          </p>
        </div>
        {stoppable && (
          <button className="mini" title="End its turn and stop it. It can be continued later." onClick={() => void run({ type: 'stop_chat', chatId: c.id }, `Stopped ${c.name}`)}>
            Stop
          </button>
        )}
        <Close onClose={onClose} />
      </header>
      {c.openElsewhere && <div className="ro">Open in another window. Read only here until you close it there.</div>}
      <div className="set">
        <label>
          Account
          <span className="fixed" title="The account is chosen when a chat opens and never changes">
            <Own account={a} full />
          </span>
        </label>
        <label>
          Model
          <select value={c.model} disabled={c.openElsewhere} onChange={(e) => void run({ type: 'set_model', chatId: c.id, model: e.target.value })}>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <p className="hintw">A new model re-reads the whole chat.</p>
        <label>
          Effort
          <select
            value={c.effort ?? ''}
            disabled={c.openElsewhere || !efforts.length}
            onChange={(e) => void run({ type: 'set_effort', chatId: c.id, effort: e.target.value as Effort })}
          >
            {!efforts.length && <option value="">Not offered</option>}
            {c.effort && !efforts.includes(c.effort) && <option value={c.effort}>{c.effort}</option>}
            {efforts.map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </select>
        </label>
        <label>
          Permissions
          <select
            value={c.permissionMode}
            disabled={c.openElsewhere}
            onChange={(e) => void run({ type: 'set_permission_mode', chatId: c.id, mode: e.target.value as PermissionMode })}
          >
            <option value="auto">Auto</option>
            <option value="manual">Ask first</option>
          </select>
        </label>
        {k.length > 0 && (
          <div className="row2 w">
            <label>
              Hand over master to
              <select value={heir} onChange={(e) => setHeir(e.target.value)}>
                <option value="">Choose a chat</option>
                {heirs.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name} ({model.account(x.accountId).name})
                  </option>
                ))}
              </select>
            </label>
            <button
              className="btn"
              disabled={!heir}
              title="Its chats and open questions move too"
              onClick={() => {
                const to = model.chat(heir);
                if (!to) return;
                setHeir('');
                void run({ type: 'hand_over_master', fromChatId: c.id, toChatId: to.id }, `${to.name} now manages the chats of ${c.name}`);
              }}
            >
              Hand over
            </button>
          </div>
        )}
      </div>
      <div className="mem">
        {c.openReason && up && (
          <p style={{ marginBottom: 9 }}>
            <b style={{ color: 'var(--ink)' }}>New chat, opened by {up.name}.</b> {c.openReason}{' '}
            {target && (
              <button style={{ color: 'var(--accent)' }} onClick={() => onMerge(c.id, target.id)}>
                Use an open chat instead
              </button>
            )}
          </p>
        )}
        {knows.length > 0 && (
          <>
            <p style={{ marginBottom: 5 }}>Already knows</p>
            <div className="tags">
              {knows.map((x) => (
                <span key={x} className="tag">
                  {x}
                </span>
              ))}
            </div>
          </>
        )}
        {c.card.asksUserFirst && <p style={{ marginBottom: 6 }}>Asks you first: {c.card.asksUserFirst}</p>}
        <Meter model={model} c={c} jobs={info.jobs} />
      </div>
      <div className="scroll" tabIndex={0} ref={scroll}>
        {items.map(({ seq, item }) => {
          switch (item.type) {
            case 'user_text':
              return item.from === 'user' ? (
                <div key={seq} className="row you">
                  {item.text}
                </div>
              ) : (
                <div key={seq} className="row in">
                  {who(item.from)}
                  {item.text}
                </div>
              );
            case 'assistant_text':
              return (
                <div key={seq} className="row">
                  {item.text}
                </div>
              );
            case 'tool_call':
              return (
                <div key={seq} className="row tool" title={inputText(item.input)}>
                  {describeTool(item.name, item.input)}
                </div>
              );
            case 'tool_result':
              return item.ok ? null : (
                <div key={seq} className="row tool err">
                  Failed: {item.text}
                </div>
              );
            case 'subagent': {
              if (item.status !== 'started') return null;
              const s = info.subs.find((x) => x.callId === item.callId);
              return (
                <div key={seq} className="row">
                  <span className="sub" style={{ display: 'inline-flex' }}>
                    <i className={'st ' + (s?.on ? 'working' : '')} />
                    {item.description}, {s?.on ? 'working' : 'finished'}
                  </span>
                </div>
              );
            }
            case 'permission_request':
              return info.open.some((o) => o.requestId === item.requestId) ? (
                <div key={seq} className="permit">
                  <p>Wants to {item.tool === 'Bash' ? 'run a command' : `use ${item.tool}`}</p>
                  <code>{inputText(item.input)}</code>
                  <div>
                    <button className="btn main" onClick={() => answer(item.requestId, true)}>
                      Allow
                    </button>
                    <button className="btn" onClick={() => answer(item.requestId, false)}>
                      Deny
                    </button>
                  </div>
                </div>
              ) : (
                <div key={seq} className="row tool">
                  Asked to {item.tool === 'Bash' ? 'run' : 'use'} {inputText(item.input)}
                </div>
              );
            case 'error':
              return (
                <div key={seq} className="row err">
                  {item.text}
                </div>
              );
            default:
              return null;
          }
        })}
        {!items.length && <p className="note">No messages yet.</p>}
      </div>
      <form
        className="say"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <div>
          <textarea
            rows={1}
            value={draft}
            disabled={c.openElsewhere}
            aria-label={`Message ${c.name}`}
            placeholder={c.openElsewhere ? 'Read only while it is open elsewhere' : `Message ${c.name}`}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
          />
          <button className="btn main" disabled={c.openElsewhere}>
            Send
          </button>
        </div>
        {up && <p>{up.name} is told when you change the direction here.</p>}
      </form>
    </>
  );
}

function TaskPanel({ model, run, onClose, t }: PanelProps & { t: Task }) {
  const cs = model.chats.filter((c) => c.taskId === t.id).sort((a, b) => (b.contextTokens ?? 0) - (a.contextTokens ?? 0));
  const mx = cs[0]?.contextTokens || 1;
  const running = cs.some((c) => c.state !== 'stopped' && c.state !== 'idle' && c.state !== 'finished_unread' && c.state !== 'crashed');
  const by = model.chat(t.suggestedBy);
  return (
    <>
      <header>
        <div>
          <h2>{t.name}</h2>
          <p>
            {t.status === 'suggested'
              ? 'Suggested task, not started'
              : t.branch
                ? `${t.branch}, its own copy of the code`
                : 'Its own copy of the code'}
          </p>
        </div>
        <Close onClose={onClose} />
      </header>
      <div className="scroll">
        {t.status === 'suggested' ? (
          <>
            <p style={{ marginBottom: 12 }}>
              {by ? (
                <>
                  Suggested by <Own account={model.account(by.accountId)} /> <b>{by.name}</b>.{' '}
                </>
              ) : null}
              {t.reason}
            </p>
            <button className="btn main" onClick={() => void run({ type: 'start_suggested_task', taskId: t.id }, `${t.name} started`)}>
              Start
            </button>
          </>
        ) : (
          <>
            {t.codeBranch && t.codeBranch !== t.branch && (
              <p className="note" style={{ marginBottom: 8 }}>
                The code is on {t.codeBranch}, in a subagent's own worktree.
              </p>
            )}
            {t.worktreePath && (
              <p className="note" style={{ marginBottom: 12 }}>
                {shortPath(t.worktreePath)}
              </p>
            )}
            <p style={{ marginBottom: 12 }}>
              <b>{tok(cs.reduce((s, c) => s + (c.contextTokens ?? 0), 0))}</b> tokens in context now
            </p>
            {cs.map((c) => (
              <div key={c.id} className="use">
                <div>
                  <Own account={model.account(c.accountId)} />
                  <span>
                    {c.name}
                    {c.isCoder ? ', writes the code' : ''}
                  </span>
                  <span>{tok(c.contextTokens ?? 0)}</span>
                </div>
                <u style={{ width: `${((c.contextTokens ?? 0) / mx) * 100}%` }} />
              </div>
            ))}
            {t.status === 'open' ? (
              <div style={{ display: 'flex', gap: 6, marginTop: 16 }}>
                <button className="btn" disabled={!running} onClick={() => void run({ type: 'stop_task', taskId: t.id }, `Stopped everyone in ${t.name}`)}>
                  Stop everyone
                </button>
                <button className="btn main" onClick={() => void run({ type: 'finish_task', taskId: t.id }, `${t.name} moved to Done`)}>
                  Mark as done
                </button>
              </div>
            ) : (
              <p className="note" style={{ marginTop: 16 }}>
                Done. Work that is not committed or pushed is never deleted.
              </p>
            )}
          </>
        )}
      </div>
    </>
  );
}

function SetupPanel({ model, run, onClose }: PanelProps) {
  return (
    <>
      <header>
        <div>
          <h2>Setup</h2>
          <p>Read from your own tools, not stored here</p>
        </div>
        <Close onClose={onClose} />
      </header>
      <div className="scroll">
        {model.accounts.map((a) => (
          <div key={a.id} style={{ padding: '8px 0 12px', borderBottom: '1px solid var(--line)', marginBottom: 6 }}>
            <Own account={a} full />
            <p className="note">
              {a.signedIn === false ? 'Not signed in' : (a.plan ?? 'Plan unknown')}
              <br />
              {a.models.length} {a.models.length === 1 ? 'model' : 'models'}
              {a.models.length ? `: ${a.models.map((m) => m.label).join(', ')}` : ''}
              {a.configDir && (
                <>
                  <br />
                  {shortPath(a.configDir)}
                </>
              )}
            </p>
          </div>
        ))}
        <p className="note" style={{ margin: '10px 0' }}>
          The engine reads your setup when it starts. Your projects, chats and messages stay.
        </p>
        <button className="btn" onClick={() => void run({ type: 'hello' }, 'Shown as the engine has it now')}>
          Refresh this view
        </button>
      </div>
    </>
  );
}

const PROVIDERS: { id: Provider; name: string }[] = [
  { id: 'claude', name: 'Claude' },
  { id: 'gemini', name: 'Gemini' },
];

const blank = (scope: RuleScope): RuleSet => ({
  scope,
  allowedAccounts: null,
  allowedProviders: null,
  defaults: { accountId: null, model: null, effort: null },
  maxChatAgeMinutes: null,
  text: '',
});

function RulesPanel({ model, run, onClose, view, sel }: PanelProps) {
  const project = view !== 'all' ? model.project(view) : undefined;
  const tasks = project ? model.tasks.filter((t) => t.projectId === project.id && t.status === 'open') : [];
  const selTask = sel?.startsWith('t:') ? sel.slice(2) : model.chat(sel)?.taskId;
  const [level, setLevel] = useState<'app' | 'project' | 'task'>('app');
  const [taskId, setTaskId] = useState<Id>(tasks.find((t) => t.id === selTask)?.id ?? tasks[0]?.id ?? '');
  const scope: RuleScope | null =
    level === 'app' ? { level: 'app' } : level === 'project' ? (project ? { level: 'project', projectId: project.id } : null) : taskId ? { level: 'task', taskId } : null;
  const saved = scope ? (model.app.rules.find((r) => sameScope(r.scope, scope)) ?? blank(scope)) : null;
  const [draft, setDraft] = useState<RuleSet | null>(saved);
  // Start again from what is saved when the level changes or the engine reports new rules.
  const savedKey = JSON.stringify(saved);
  useEffect(() => setDraft(saved), [savedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const d = draft;
  const acc = d?.defaults.accountId ? model.account(d.defaults.accountId) : undefined;
  const modelOpts = acc?.models ?? [];
  const effortOpts = modelOpts.find((m) => m.id === d?.defaults.model)?.efforts ?? ['low', 'medium', 'high', 'xhigh', 'max'];
  const set = (patch: Partial<RuleSet>) => d && setDraft({ ...d, ...patch });
  const toggle = <T,>(list: T[] | null, x: T, all: T[]): T[] => {
    const cur = list ?? all;
    return cur.includes(x) ? cur.filter((y) => y !== x) : [...cur, x];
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
      <div className="scroll">
        <div className="seg scope" role="group" aria-label="Level">
          <button aria-pressed={level === 'app'} onClick={() => setLevel('app')}>
            Whole app
          </button>
          <button aria-pressed={level === 'project'} disabled={!project} onClick={() => setLevel('project')}>
            {project ? project.name : 'Project'}
          </button>
          <button aria-pressed={level === 'task'} disabled={!tasks.length} onClick={() => setLevel('task')}>
            Task
          </button>
        </div>
        {level === 'task' && tasks.length > 0 && (
          <label style={{ marginBottom: 12 }}>
            Task
            <select value={taskId} onChange={(e) => setTaskId(e.target.value)}>
              {tasks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {!d ? (
          <p className="note">Open a project to set its rules.</p>
        ) : (
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              void run({ type: 'set_rules', rules: d }, 'Rules saved. New chats follow them.');
            }}
          >
            <p className="note w">A lower level adds to a higher one and wins a clash.</p>
            <fieldset className="w">
              <legend>Accounts</legend>
              <div className="checks">
                <label>
                  <input type="checkbox" checked={d.allowedAccounts === null} onChange={(e) => set({ allowedAccounts: e.target.checked ? null : model.accounts.map((a) => a.id) })} />
                  Any
                </label>
                {model.accounts.map((a) => (
                  <label key={a.id}>
                    <input
                      type="checkbox"
                      disabled={d.allowedAccounts === null}
                      checked={d.allowedAccounts === null || d.allowedAccounts.includes(a.id)}
                      onChange={() => set({ allowedAccounts: toggle(d.allowedAccounts, a.id, model.accounts.map((x) => x.id)) })}
                    />
                    <Own account={a} full />
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset className="w">
              <legend>Providers</legend>
              <div className="checks">
                <label>
                  <input type="checkbox" checked={d.allowedProviders === null} onChange={(e) => set({ allowedProviders: e.target.checked ? null : PROVIDERS.map((p) => p.id) })} />
                  Any
                </label>
                {PROVIDERS.map((p) => (
                  <label key={p.id}>
                    <input
                      type="checkbox"
                      disabled={d.allowedProviders === null}
                      checked={d.allowedProviders === null || d.allowedProviders.includes(p.id)}
                      onChange={() => set({ allowedProviders: toggle(d.allowedProviders, p.id, PROVIDERS.map((x) => x.id)) })}
                    />
                    {p.name}
                  </label>
                ))}
              </div>
            </fieldset>
            <label>
              Default account
              <select
                value={d.defaults.accountId ?? ''}
                onChange={(e) => set({ defaults: { accountId: e.target.value || null, model: null, effort: d.defaults.effort } })}
              >
                <option value="">Not set here</option>
                {model.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Default model
              <select value={d.defaults.model ?? ''} disabled={!acc} onChange={(e) => set({ defaults: { ...d.defaults, model: e.target.value || null } })}>
                <option value="">{acc ? 'Not set here' : 'Pick an account first'}</option>
                {modelOpts.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Default effort
              <select value={d.defaults.effort ?? ''} onChange={(e) => set({ defaults: { ...d.defaults, effort: (e.target.value || null) as Effort | null } })}>
                <option value="">Not set here</option>
                {effortOpts.map((x) => (
                  <option key={x} value={x}>
                    {x}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Do not reuse chats idle for
              <select
                value={d.maxChatAgeMinutes ?? ''}
                onChange={(e) => set({ maxChatAgeMinutes: e.target.value ? Number(e.target.value) : null })}
              >
                <option value="">No limit</option>
                {[...new Set([30, 60, 240, 1440, 10080, ...(d.maxChatAgeMinutes ? [d.maxChatAgeMinutes] : [])])]
                  .sort((x, y) => x - y)
                  .map((m) => (
                    <option key={m} value={m}>
                      {m < 60 ? `${m} min` : m < 1440 ? `${m / 60} h` : m < 10080 ? `${m / 1440} d` : `${m / 10080} weeks`}
                    </option>
                  ))}
              </select>
            </label>
            <label className="w">
              Anything else, in your words
              <textarea
                value={d.text}
                placeholder="No Gemini in this task. Ask before pushing."
                onChange={(e) => set({ text: e.target.value })}
              />
            </label>
            <p className="note w">Settings above are enforced. Free text is added to each chat's instructions: usually followed, not guaranteed.</p>
            <div className="end">
              <button type="button" className="btn" onClick={() => setDraft(saved)}>
                Reset
              </button>
              <button className="btn main">Save</button>
            </div>
          </form>
        )}
      </div>
    </>
  );
}
