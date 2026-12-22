// One task beside the map: what it is, where it stands with one main button, and who works on it. The rest is in its menu.
import { useState } from 'react';
import type { FinishResult, Id, Task } from '../../shared/protocol';
import { accountText } from '../accountWords';
import { Model, clock, shortPath, tok } from '../model';
import { editorOf, openLines, useLink } from '../openIn';
import { saysOf, signOf } from '../map/scene';
import { sameWorkOf } from '../sameWork';
import { chatUrgency, chatsText } from '../taskFold';
import { progressText, useText } from '../taskUse';
import type { Run } from './chat';
import { RequestButton } from './AllowButton';
import { Own } from './icons';
import { PanelHead } from './PanelHead';
import { RecordDialog } from './Record';
import { MergeBox } from './MergeBox';
import { Actions, Button, Card, IconButton, MenuButton, Sign, type MenuItem } from './parts';
import { TrailButton } from './TrailButton';

export function TaskPanel({ model, run, onClose, onOpenChat, onNewChatIn, folded, onToggleFold, starting, onStartTask, t }: {
  model: Model;
  t: Task;
  run: Run;
  onClose(): void;
  onOpenChat(chatId: Id): void;
  onNewChatIn(taskId: Id): void;
  folded: boolean;
  onToggleFold(taskId: Id): void;
  starting: ReadonlySet<Id>; // suggested tasks being started
  onStartTask(taskId: Id): void;
}) {
  const cs = model.chats
    .filter((c) => c.taskId === t.id)
    .sort((a, b) => chatUrgency(model, a) - chatUrgency(model, b) || (b.contextTokens ?? 0) - (a.contextTokens ?? 0));
  const running = cs.some((c) => c.state !== 'stopped' && c.state !== 'idle' && c.state !== 'finished_unread' && c.state !== 'crashed');
  const by = model.named(t.suggestedBy);
  const coder = model.chat(t.coderChatId);
  const link = useLink(run, t, coder?.state);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  // The last entry of a done task is what Finish did with its worktree.
  const finished = t.status === 'done' ? t.log.at(-1) : undefined;
  // The code is in another worktree than the task's own (paths compared without macOS's /private prefix).
  const norm = (p: string) => p.replace(/^\/private(?=\/)/, '');
  const elsewhere = !!t.codeWorktreePath && !!t.worktreePath && norm(t.codeWorktreePath) !== norm(t.worktreePath);
  const otherCode = elsewhere || (!!t.codeBranch && t.codeBranch !== t.branch);
  // The last Finish's answer: what keeps the worktree. Files git ignores, when nothing else does, can be deleted here.
  const [outcome, setOutcome] = useState<FinishResult | null>(null);
  const kept = outcome && outcome.blockers.length > 0 && outcome.task.status === t.status && t.worktreePath ? outcome : null;
  const finish = (how: { deleteIgnored?: { entries: string[]; listedAt: string }; anyway?: boolean } = {}) => {
    setBusy(true);
    run({ type: 'finish_task', taskId: t.id, ...how })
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
  const reopen = () => {
    setBusy(true);
    run({ type: 'reopen_task', taskId: t.id }, `${t.name} is open again`)
      .then(() => setOutcome(null))
      .catch(() => {})
      .finally(() => setBusy(false));
  };
  const blockers = kept && (
    <>
      {kept.blockers.map((b, i) => (
        <div key={i} className="offer">
          <p>
            {b.text.replace(/^the /, 'The ')}
            {b.items.length ? ':' : '.'}
          </p>
          {b.items.length > 0 && (
            <ul>
              {b.items.map((x) => (
                <li key={x}>
                  <code>{x}</code>
                </li>
              ))}
            </ul>
          )}
          <p className="note">{b.fix}</p>
        </div>
      ))}
      {kept.ignored.length > 0 && (
        <RequestButton requestKey={`${t.id}:delete:${kept.checkedAt}`} kind="danger" disabled={busy} onPress={() => finish({ deleteIgnored: { entries: kept.ignored, listedAt: kept.checkedAt } })}>
          {busy ? 'Deleting…' : 'Delete these and finish'}
        </RequestButton>
      )}
    </>
  );
  const isOpen = t.status === 'open';
  const use = useText(model, t.id);
  const progress = isOpen ? progressText(model, t.id) : null;
  const started = isOpen || t.status === 'done';
  const record: MenuItem = { label: 'Write a record…', title: 'Who gave which work to whom, and what came of it, as two files', onPick: () => setRecording(true) };
  const opens: MenuItem[] = openLines(model.app.openWith, run, { taskId: t.id }, t.worktreePath, link);
  const items: MenuItem[] = isOpen
    ? [
        ...opens,
        ...(opens.length ? (['line'] as const) : []),
        { label: folded ? 'Unfold on the map' : 'Fold on the map', title: 'Also in the list of chats', onPick: () => onToggleFold(t.id) },
        record,
        'line',
        { label: 'Stop everyone', title: 'Stops every chat in this task', disabled: !running, onPick: () => void run({ type: 'stop_task', taskId: t.id }, `Stopped everyone in ${t.name}`) },
        { label: 'Finish task', title: 'Removes its copy of the code. Asks first, and checks that nothing would be lost', disabled: asking || !!kept, onPick: () => setAsking(true) },
      ]
    : [...opens, ...(started ? [...(opens.length ? (['line'] as const) : []), record] : [])];
  return (
    <section className="cp" aria-label={`Task ${t.name}`}>
      <PanelHead name={t.name} where={`${{ open: 'Task', done: 'Done task', suggested: 'Suggested task', dismissed: 'Dismissed task' }[t.status]} in ${model.project(t.projectId)?.name ?? 'a removed project'}`}>
        {items.length > 0 && <MenuButton icon="more" label={`More of ${t.name}`} items={items} />}
        <IconButton icon="close" label="Close" title="Close (Esc)" onClick={onClose} />
      </PanelHead>
      {recording && <RecordDialog of={{ taskId: t.id }} name={t.name} run={run} onClose={() => setRecording(false)} />}
      <div className="scroll tk">
        <p className="tk-what">
          {started ? (
            t.branch ? (
              <>
                Its own copy of the code, on <b>{t.branch}</b> from {t.baseBranch}.
              </>
            ) : (
              'It has no branch.'
            )
          ) : (
            <>
              {by && (
                <>
                  Suggested by <Own account={model.accountOf(by)} /> <b>{by.name}</b>.{' '}
                </>
              )}
              {t.reason}
            </>
          )}
        </p>
        {t.status === 'suggested' && (
          <>
            <Actions>
              <RequestButton requestKey={`${t.id}:start`} kind="filled" disabled={starting.has(t.id)} onPress={() => onStartTask(t.id)}>
                {starting.has(t.id) ? 'Starting…' : 'Start'}
              </RequestButton>
              <RequestButton requestKey={`${t.id}:dismiss`} disabled={starting.has(t.id)} onPress={() => void run({ type: 'dismiss_task', taskId: t.id }, `${t.name} dismissed`)}>
                Dismiss
              </RequestButton>
            </Actions>
            <p className="note">Start makes its worktree: a branch task/… from the newest {t.baseBranch}.</p>
          </>
        )}
        {started && (use || progress) && (
          <p className="tk-other" title={[progress?.more, use?.more].filter(Boolean).join('\n')}>
            {progress?.stalled && <Sign is="waiting" />}{' '}
            {[progress?.text, use?.text].filter(Boolean).join('. ')}.
          </p>
        )}
        {started && otherCode && (
          <p className="tk-other">
            Its code is on <b>{t.codeBranch ?? t.branch ?? 'a branch that is not known'}</b>
            {elsewhere && t.codeWorktreePath ? ` in ${shortPath(t.codeWorktreePath)}` : ''}, not in its own worktree.
          </p>
        )}
        {finished && (
          <Card className="result" role="status">
            <b>
              <Sign is={t.worktreePath ? 'waiting' : 'done'} />
              {t.worktreePath ? 'Worktree kept' : 'Worktree removed'}
            </b>
            {blockers || <p>{finished.text}</p>}
            {t.worktreePath && (
              <>
                <Actions>
                  <RequestButton requestKey={`${t.id}:finish-again`} disabled={busy} title="Checks the worktree again and removes it if nothing in it would be lost" onPress={() => finish()}>
                    {busy ? 'Checking…' : 'Finish again'}
                  </RequestButton>
                  <RequestButton requestKey={`${t.id}:reopen`} disabled={busy} onPress={reopen}>
                    Reopen task
                  </RequestButton>
                </Actions>
                <p className="note">Finish again removes the kept worktree once nothing in it would be lost.</p>
              </>
            )}
          </Card>
        )}
        {isOpen && kept ? (
          <Card className="result" role="status">
            <b>
              <Sign is="waiting" />
              Not finished: the task stays open
            </b>
            {blockers}
            <Actions>
              <RequestButton requestKey={`${t.id}:check`} disabled={busy} onPress={() => finish()}>
                {busy ? 'Checking…' : 'Check again'}
              </RequestButton>
              <RequestButton requestKey={`${t.id}:anyway`} disabled={busy} onPress={() => finish({ anyway: true })}>
                Finish anyway
              </RequestButton>
            </Actions>
            <p className="note">Finish anyway stops its chats and closes the task. The worktree and its branch stay on this Mac, and you can reopen it.</p>
          </Card>
        ) : isOpen && asking ? (
          <Card className="confirm">
            <p>Finish first checks that nothing would be lost. Then it stops the chats of this task and removes its worktree. If something is uncommitted, or not pushed or merged, the task stays open and you see what. Branches are never deleted.</p>
            <Actions>
              <RequestButton requestKey={`${t.id}:finish`} kind="filled" disabled={busy} onPress={() => finish()}>
                {busy ? 'Checking…' : 'Finish task'}
              </RequestButton>
              <Button disabled={busy} onClick={() => setAsking(false)}>
                Cancel
              </Button>
            </Actions>
          </Card>
        ) : null}
        {isOpen && t.worktreePath && t.branch && (
          <div hidden={asking && !kept}>
            <MergeBox t={t} coder={coder} run={run} same={sameWorkOf(model, t)} editor={editorOf(model.app.openWith)} onFinish={kept ? undefined : () => setAsking(true)} />
          </div>
        )}
        {started && (
          <>
            <div className="tk-h" title={cs.length ? `${tok(cs.reduce((s, c) => s + (c.contextTokens ?? 0), 0))} tokens in the memory of its chats` : undefined}>
              <h3>{cs.length ? chatsText(cs.length) : 'No chats yet'}</h3>
              <Actions>
                {cs.length > 0 && <TrailButton of={{ taskId: t.id }} large />}
                {isOpen && <Button onClick={() => onNewChatIn(t.id)}>New chat</Button>}
              </Actions>
            </div>
            {cs.map((c) => (
              <button key={c.id} className="two-lines" title={[accountText(model, c), model.modelLabel(c), model.ctxText(c)].filter(Boolean).join(', ')} onClick={() => onOpenChat(c.id)}>
                <Sign is={signOf(model, c)} title={model.label(c)} />
                <b>{c.name}</b>
                <small>
                  <Own account={model.accountOf(c)} all={model.accounts} />
                  <span>
                    · {c.isCoder && 'writes code · '}
                    {saysOf(model, c)}
                  </span>
                </small>
              </button>
            ))}
            <details className="tk-more">
              <summary>Where its code is</summary>
              <dl className="facts">
                <dt>Branch</dt>
                <dd>{t.branch ?? 'none'}</dd>
                {otherCode && (
                  <>
                    <dt>Code is on</dt>
                    <dd>
                      {t.codeBranch ?? t.branch ?? 'not known'}
                      {elsewhere && t.codeWorktreePath ? <small>{shortPath(t.codeWorktreePath)}</small> : null}
                    </dd>
                  </>
                )}
                <dt>Worktree</dt>
                <dd>{t.worktreePath ? shortPath(t.worktreePath) : t.status === 'done' ? 'removed' : 'none'}</dd>
                <dt>Coder</dt>
                <dd>{coder ? coder.name : 'nobody yet'}</dd>
              </dl>
            </details>
            {t.log.length > 0 && (
              <details className="tk-more">
                <summary>What the app did for it</summary>
                <ul className="tlog">
                  {t.log.slice(-12).map((l, i) => (
                    <li key={i} className={l.level}>
                      <time>{clock(l.at)}</time>
                      <span>{l.text}</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </div>
    </section>
  );
}
