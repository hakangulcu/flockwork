// The right panel: one chat, one task, the setup, or the rules.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Chat, Effort, FinishResult, Id, PermissionMode, Project, Provider, RuleScope, RuleSet, Task, UserQuestion, WindowCommandBody } from '../../shared/protocol';
import { Meter } from '../map/MapView';
import { Model, clock, describeTool, inputText, shortPath, tok } from '../model';
import { sameScope } from '../state/reducer';
import { useSession } from '../state/session';
import { Icon, Own, accColor } from './icons';

export type Panel = '' | 'chat' | 'task' | 'setup' | 'rules' | 'project';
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
  onNewChatIn(taskId: Id): void; // the New chat dialog, placed in this task
  starting: ReadonlySet<Id>; // suggested tasks being started
  onStartTask(taskId: Id): void;
}

export function SidePanel(props: PanelProps) {
  const { model, panel, sel } = props;
  let body: React.ReactNode = null;
  if (panel === 'chat' && model.chat(sel)) body = <ChatPanel key={sel!} {...props} c={model.chat(sel)!} />;
  else if (panel === 'task' && sel?.startsWith('t:') && model.task(sel.slice(2)))
    body = <TaskPanel {...props} t={model.task(sel.slice(2))!} />;
  else if (panel === 'setup') body = <SetupPanel {...props} />;
  else if (panel === 'rules') body = <RulesPanel {...props} />;
  else if (panel === 'project' && model.project(props.view)) body = <ProjectPanel key={props.view} {...props} p={model.project(props.view)!} />;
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
  const answerQuestion = (requestId: string, answers: Record<string, string> | null) =>
    void run({ type: 'answer_question', chatId: c.id, requestId, answers }).then(() => onAnswered(c.id, requestId));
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
            {c.isCoder ? ', answers for the code' : a.provider === 'gemini' ? ', reads only (edit block not checked for Gemini yet)' : ', reads only'}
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
            case 'question':
              return info.asks.some((q) => q.requestId === item.requestId) ? (
                <QuestionCard key={seq} questions={item.questions} raw={item.raw ?? null} onAnswer={(answers) => answerQuestion(item.requestId, answers)} />
              ) : (
                <div key={seq} className="row tool">
                  Asked you: {item.questions.length ? item.questions.map((q) => q.question).join(' ') : 'a question it could not show'}
                </div>
              );
            case 'question_answered':
              return (
                <div key={seq} className="row tool">
                  You answered: {item.text}
                </div>
              );
            case 'note':
              return (
                <div key={seq} className="row tool">
                  {item.text}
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
            placeholder={c.openElsewhere ? 'Read only while it is open elsewhere' : info.asks.length ? 'Your answer to its question, in your own words' : `Message ${c.name}`}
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

// A question the chat asked the user: pick an option (or several), or write an own answer (here or in the
// message box), or skip it. One that could not be read shows raw, with Skip only: the chat waits for an answer.
function QuestionCard({ questions, raw, onAnswer }: { questions: UserQuestion[]; raw: string | null; onAnswer(answers: Record<string, string> | null): void }) {
  const [picked, setPicked] = useState<Record<number, string[]>>({});
  const [own, setOwn] = useState<Record<number, string>>({});
  const answerOf = (i: number) => own[i]?.trim() || (picked[i] ?? []).join(', ');
  const ready = questions.length > 0 && questions.every((_, i) => answerOf(i));
  const pick = (i: number, q: UserQuestion, label: string) =>
    setPicked((p) => {
      const now = p[i] ?? [];
      const next = q.multiSelect ? (now.includes(label) ? now.filter((l) => l !== label) : [...now, label]) : [label];
      return { ...p, [i]: next };
    });
  return (
    <div className="permit ask" role="group" aria-label="Question for you">
      {questions.map((q, i) => (
        <div key={i} className="q">
          <p>
            {q.header ? `${q.header}: ` : ''}
            {q.question}
          </p>
          <div className="opts">
            {q.options.map((o) => (
              <button key={o.label} type="button" className="opt" aria-pressed={(picked[i] ?? []).includes(o.label)} onClick={() => pick(i, q, o.label)}>
                {o.label}
                {o.description && <small>{o.description}</small>}
              </button>
            ))}
            <input aria-label="Your own answer" placeholder="Or write your own answer" value={own[i] ?? ''} onChange={(e) => setOwn((x) => ({ ...x, [i]: e.target.value }))} />
          </div>
        </div>
      ))}
      {!questions.length && (
        <div className="q">
          <p>It asked a question the app could not read:</p>
          <pre>{raw ?? 'no details'}</pre>
        </div>
      )}
      <div style={{ display: 'flex', gap: 6 }}>
        {questions.length > 0 && (
          <button className="btn main" disabled={!ready} onClick={() => onAnswer(Object.fromEntries(questions.map((q, i) => [q.question, answerOf(i)])))}>
            Answer
          </button>
        )}
        <button className="btn" title="Tell the chat you will not answer, so it goes on" onClick={() => onAnswer(null)}>
          Skip
        </button>
      </div>
    </div>
  );
}

function TaskPanel({ model, run, onClose, onNewChatIn, starting, onStartTask, t }: PanelProps & { t: Task }) {
  const cs = model.chats.filter((c) => c.taskId === t.id).sort((a, b) => (b.contextTokens ?? 0) - (a.contextTokens ?? 0));
  const mx = cs[0]?.contextTokens || 1;
  const running = cs.some((c) => c.state !== 'stopped' && c.state !== 'idle' && c.state !== 'finished_unread' && c.state !== 'crashed');
  const by = model.chat(t.suggestedBy);
  const coder = model.chat(t.coderChatId);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  // The last entry of a done task is what Finish did with its worktree.
  const finished = t.status === 'done' ? t.log.at(-1) : undefined;
  // The code is in another worktree than the task's own (paths compared without macOS's /private prefix).
  const norm = (p: string) => p.replace(/^\/private(?=\/)/, '');
  const elsewhere = !!t.codeWorktreePath && !!t.worktreePath && norm(t.codeWorktreePath) !== norm(t.worktreePath);
  // The last Finish's answer: when only files git ignores kept the worktree, it lists them for the user to delete.
  const [outcome, setOutcome] = useState<FinishResult | null>(null);
  const offer = outcome && outcome.task.id === t.id && t.worktreePath ? outcome.ignored : [];
  const finish = (deleteIgnored?: string[]) => {
    setBusy(true);
    run({ type: 'finish_task', taskId: t.id, ...(deleteIgnored ? { deleteIgnored } : {}) })
      .then((r) => {
        const res = r as FinishResult | null;
        if (res?.task) {
          setAsking(false);
          setOutcome(res);
        }
      })
      .catch(() => {})
      .finally(() => setBusy(false));
  };
  return (
    <>
      <header>
        <div>
          <h2>{t.name}</h2>
          <p>
            {t.status === 'suggested'
              ? 'Suggested task, not started'
              : t.status === 'dismissed'
                ? 'Dismissed suggestion'
                : t.status === 'done'
                  ? `Done${t.branch ? `, ${t.branch}` : ''}`
                  : `${t.branch ?? 'No branch'}, its own copy of the code from ${t.baseBranch}`}
          </p>
        </div>
        <Close onClose={onClose} />
      </header>
      <div className="scroll">
        {t.status === 'suggested' || t.status === 'dismissed' ? (
          <>
            <p style={{ marginBottom: 12 }}>
              {by ? (
                <>
                  Suggested by <Own account={model.account(by.accountId)} /> <b>{by.name}</b>.{' '}
                </>
              ) : null}
              {t.reason}
            </p>
            {t.status === 'suggested' && (
              <>
                <p className="note" style={{ marginBottom: 12 }}>
                  Start makes its worktree: a branch task/… from the newest origin/{t.baseBranch}.
                </p>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button className="btn main" disabled={starting.has(t.id)} onClick={() => onStartTask(t.id)}>
                    {starting.has(t.id) ? 'Starting…' : 'Start'}
                  </button>
                  <button className="btn" disabled={starting.has(t.id)} onClick={() => void run({ type: 'dismiss_task', taskId: t.id }, `${t.name} dismissed`)}>
                    Dismiss
                  </button>
                </div>
              </>
            )}
          </>
        ) : (
          <>
            <dl className="facts">
              <dt>Branch</dt>
              <dd>{t.branch ?? 'none'}</dd>
              <dt>Code is on</dt>
              <dd>
                {t.codeBranch ?? t.branch ?? 'not known'}
                {elsewhere && t.codeWorktreePath ? <small>{shortPath(t.codeWorktreePath)}</small> : null}
              </dd>
              <dt>Worktree</dt>
              <dd>{t.worktreePath ? shortPath(t.worktreePath) : t.status === 'done' ? 'removed' : 'none'}</dd>
              <dt>Coder</dt>
              <dd>{coder ? coder.name : 'nobody yet'}</dd>
            </dl>
            {finished && (
              <div className={'result' + (t.worktreePath ? ' kept' : '')} role="status">
                <b>{t.worktreePath ? 'Worktree kept' : 'Worktree removed'}</b>
                <p>{finished.text}</p>
                {offer.length > 0 && (
                  <div className="offer">
                    <p>Only these files git ignores keep it. They are not caches git or your tools make again, so deleting them loses them:</p>
                    <ul>
                      {offer.map((f) => (
                        <li key={f}>
                          <code>{f}</code>
                        </li>
                      ))}
                    </ul>
                    <button className="btn danger" disabled={busy} onClick={() => finish(offer)}>
                      {busy ? 'Deleting…' : 'Delete these and finish'}
                    </button>
                  </div>
                )}
              </div>
            )}
            <p style={{ margin: '12px 0' }}>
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
            {t.status === 'done' && t.worktreePath && (
              <div style={{ display: 'flex', gap: 6, marginTop: 16, alignItems: 'center' }}>
                <button className="btn" disabled={busy} title="Checks the worktree again and removes it if nothing in it would be lost" onClick={() => finish()}>
                  {busy ? 'Checking…' : 'Finish again'}
                </button>
                <span className="note">Once its branch is pushed or merged, this removes the kept worktree.</span>
              </div>
            )}
            {t.status === 'open' &&
              (asking ? (
                <div className="confirm">
                  <p>Finish stops the chats of this task. Its worktree is removed only when nothing in it is uncommitted and its branches are pushed or merged. Branches are never deleted.</p>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button className="btn main" disabled={busy} onClick={() => finish()}>
                      {busy ? 'Finishing…' : 'Finish task'}
                    </button>
                    <button className="btn" disabled={busy} onClick={() => setAsking(false)}>
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div style={{ display: 'flex', gap: 6, marginTop: 16, flexWrap: 'wrap' }}>
                  <button className="btn" onClick={() => onNewChatIn(t.id)}>
                    New chat here
                  </button>
                  <button className="btn" disabled={!running} onClick={() => void run({ type: 'stop_task', taskId: t.id }, `Stopped everyone in ${t.name}`)}>
                    Stop everyone
                  </button>
                  <button className="btn main" onClick={() => setAsking(true)}>
                    Finish task
                  </button>
                </div>
              ))}
            {t.log.length > 0 && (
              <>
                <h3 className="sub-h">Task log</h3>
                <ul className="tlog">
                  {t.log.slice(-12).map((l, i) => (
                    <li key={i} className={l.level}>
                      <time>{clock(l.at)}</time>
                      <span>{l.text}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
      </div>
    </>
  );
}

// A project's settings for new tasks: the base branch, a setup command and files to copy into each new worktree.
function ProjectPanel({ run, onClose, p }: PanelProps & { p: Project }) {
  const [base, setBase] = useState(p.baseBranch);
  const [setup, setSetup] = useState(p.setupCommand ?? '');
  const [files, setFiles] = useState(p.copyFiles.join('\n'));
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
        <label className="w">
          Base branch
          <input required maxLength={100} value={base} onChange={(e) => setBase(e.target.value)} />
        </label>
        <p className="note w">New tasks branch off the newest origin/{base.trim() || 'base'}; the New task dialog can pick another.</p>
        <label className="w">
          Setup command
          <input placeholder="None, e.g. npm ci" value={setup} onChange={(e) => setSetup(e.target.value)} />
        </label>
        <p className="note w">Runs in each new worktree with your login shell. Its output goes to the task log; the task's chats start after it.</p>
        <label className="w">
          Files to copy
          <textarea rows={3} placeholder={'None, one path per line, e.g.\n.env'} value={files} onChange={(e) => setFiles(e.target.value)} />
        </label>
        <p className="note w">Paths inside the repository, copied into each new worktree. Useful for files git ignores.</p>
        <div className="end">
          <button className="btn main" disabled={!changed || !base.trim()}>
            Save
          </button>
        </div>
      </form>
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
