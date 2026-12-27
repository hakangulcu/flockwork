// One chat, beside the map or full size: the band of its account, its name and where it is, and its tabs. Then what the user must
// know now, whatever tab is open, the tab, and the foot.
import { useEffect, useRef } from 'react';
import type { Chat, Id, WindowCommandBody } from '../../shared/protocol';
import { LOCAL_CONTEXT_BLOCK_PCT, LOCAL_CONTEXT_WARN_PCT } from '../../shared/local';
import { OPEN_TERMINAL, alertsOf, nowOf } from '../chatNow';
import { asksOnScreen, mayAsk } from '../counts';
import { Model, isWorking } from '../model';
import { sameWorkOf } from '../sameWork';
import type { Connection } from '../state/client';
import type { Tab } from '../state/tab';
import { Agents } from './Agents';
import { RequestButton } from './AllowButton';
import { Called, Needs, type Run } from './chat';
import { ChatFoot } from './ChatFoot';
import { ChatMenu } from './ChatMenu';
import { Waiting, type GoOn } from './Found';
import { PanelHead } from './PanelHead';
import { NoScreen, Screen, hasScreen, useFollowed } from './Screen';
import { Talk } from './Talk';
import { TABS, Terminal, ViewTabs } from './Terminal';
import { Course } from './Trail';
import { AsksTrust } from './Trust';
import { Button, IconButton, MessageBar } from './parts';

export interface ChatViewProps {
  model: Model;
  c: Chat;
  conn: Connection;
  run: Run;
  full: boolean;
  onFull(full: boolean): void;
  onClose(): void; // beside the map: shuts it
  place?: number; // the line to show it at, in its messages; Close goes back to the trail then
  tab: Tab;
  onTab(tab: Tab): void;
  agentId: Id | null; // which of its agents shows; null: all of them
  onAgent(id: Id | null): void;
  goOn: GoOn;
  draft: string; // text to put in the text field once
  onDrafted(): void;
  onOpenChat(id: Id): void;
  onAnswered(chatId: Id, requestId: string): void;
  onMerge(chatId: Id, toId: Id): void;
  onRemove(chatId: Id): void;
  onApp(what: 'new' | 'resume', c: Chat): void;
  onUnfoldTask?(): void; // its task is folded on the map
  toast?: React.ReactNode;
}

export function ChatView(props: ChatViewProps) {
  const { model, c, run, tab, full, place, onAnswered, onDrafted, draft } = props;
  const rests = useFollowed(model, c);
  // A terminal that may show a question gets no keys as the chat opens: they stand beside it, until he turns to it or clicks it.
  const may = mayAsk(model, c);
  const box = useRef<HTMLElement>(null);
  const state = useRef({ may, keys: false }); // keys: he turned to it, at what it may ask now
  if (may && !state.current.may) state.current.keys = false;
  state.current.may = may;
  const onTab = (to: Tab) => {
    state.current.keys = to === 'terminal';
    props.onTab(to);
  };
  useEffect(() => {
    if (!may || tab !== 'terminal' || !hasScreen(model, c)) return;
    box.current!.tabIndex = -1;
    box.current!.focus({ preventScroll: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const drawn = () => <Terminal model={model} c={c} run={run} draft={draft} onDrafted={onDrafted} onAnswered={onAnswered} onOpenChat={props.onOpenChat} onApp={props.onApp} />;
  const show = () => {
    switch (tab) {
      case 'chat':
        return <Talk model={model} c={c} run={run} place={place} onOpenChat={props.onOpenChat} />;
      case 'agents':
        return <Agents model={model} c={c} run={run} agentId={props.agentId} onAgent={props.onAgent} />;
      case 'happened':
        return <Course model={model} c={c} conn={props.conn} />;
      case 'terminal':
        return hasScreen(model, c) ? (
          <Screen key={c.id} model={model} c={c} run={run} rests={rests} draft={asksOnScreen(c) ? '' : draft} mayTakeKeys={() => state.current.keys || !may} onDrafted={onDrafted} onAnswered={onAnswered}>
            {drawn()}
          </Screen>
        ) : (
          <>
            {drawn()}
            <NoScreen model={model} c={c} />
          </>
        );
    }
  };
  return (
    <section className={full ? 'cp cv' : 'cp'} ref={box} data-waits={may || undefined} aria-label={full ? `Chat ${c.name}, full size` : `Chat ${c.name}`}>
      <ChatMenu model={model} c={c} run={run} onMerge={props.onMerge} onRemove={props.onRemove} onUnfoldTask={props.onUnfoldTask} />
      <PanelHead
        name={c.name}
        where={[model.project(c.projectId)?.name, model.task(c.taskId)?.name].filter(Boolean).join(', ')}
        below={<ViewTabs c={c} tab={tab} onTab={onTab} />}
      >
        {full ? (
          <Button title={place === undefined ? 'The chat stays open beside it (Esc)' : 'Back to where you were (Esc)'} onClick={() => props.onFull(false)}>
            {place === undefined ? 'Back to the map' : 'Back'}
          </Button>
        ) : (
          <>
            <IconButton icon="full" label="Full size" title="Full size (or a double click on its card)" onClick={() => props.onFull(true)} />
            <IconButton icon="close" label="Close" title="Close (Esc)" onClick={props.onClose} />
          </>
        )}
      </PanelHead>
      <Know model={model} c={c} run={run} goOn={props.goOn} inTerminal={tab === 'terminal'} onTerminal={() => onTab('terminal')} />
      {!(tab === 'terminal' && hasScreen(model, c)) && <AsksTrust model={model} c={c} run={run} />}
      <div className="cp-body" role="tabpanel" id={`view-${c.id}`} aria-label={TABS[tab]}>
        {show()}
        <ChatFoot {...props} own={tab === 'terminal'} />
      </div>
      {props.toast}
    </section>
  );
}

// The one thing to do now, beside what is wrong. Each is a button of its own: a press that began on one never does the next.
function ToDo({ model, c, run }: { model: Model; c: Chat; run: Run }) {
  const now = nowOf(model, c);
  const button = (label: string, body: WindowCommandBody, done: string, title?: string) => {
    const key = `${c.id}:${body.type}:${label}`;
    return (
      <RequestButton key={key} requestKey={key} small kind="filled" title={title} onPress={() => void run(body, done)}>
        {label}
      </RequestButton>
    );
  };
  switch (now?.do) {
    case 'restart':
      return button('Restart', { type: 'restart_chat', chatId: c.id }, `Restarting ${c.name}`, 'Start its CLI again. The chat keeps what it knew.');
    case 'move':
      return button(`Move to ${now.to.name}`, { type: 'move_chat_account', chatId: c.id, accountId: now.to.id }, `Moved ${c.name} to ${now.to.name}`);
    case 'model':
      return button(`Use ${now.to.label}`, { type: 'set_model', chatId: c.id, model: now.to.id, resume: true }, `Switched ${c.name} to ${now.to.label}`);
    default:
      return null;
  }
}

// What the user must know now: nothing of it hides in the menu, and nothing stands here on a usual day. inTerminal: that shows,
// and what waits there stands under it (doingNow).
export function Know({ model, c, run, goOn, inTerminal, onTerminal }: { model: Model; c: Chat; run: Run; goOn: GoOn; inTerminal: boolean; onTerminal(): void }) {
  const alerts = alertsOf(model, c).filter((x) => !(inTerminal && x.key === 'screen'));
  return (
    <div className="cp-know">
      {alerts.map((x) => (
        <MessageBar
          key={x.key}
          tone={x.tone}
          actions={
            x.key === 'screen' ? (
              <RequestButton requestKey={`${c.id}:terminal`} small kind="filled" onPress={onTerminal}>
                {OPEN_TERMINAL}
              </RequestButton>
            ) : (x.key === 'crashed' || x.key === 'limit') &&
            nowOf(model, c) && (
              <>
                <ToDo model={model} c={c} run={run} />
                {x.model && (
                  <RequestButton requestKey={`${c.id}:use:${x.model.id}`} small onPress={() => void run({ type: 'set_model', chatId: c.id, model: x.model!.id, resume: true }, `Switched ${c.name} to ${x.model!.label}`)}>
                    Use {x.model.label}
                  </RequestButton>
                )}
              </>
            )
          }
        >
          {x.text}
        </MessageBar>
      ))}
      {!c.taskId &&
        sameWorkOf(model, c).map((s) => (
          <MessageBar key={s.key} title={s.files || undefined}>
            {s.text}
          </MessageBar>
        ))}
      <Needs c={c} run={run} />
      <MemoryFull model={model} c={c} run={run} />
      <Called model={model} c={c} run={run} />
      {c.found && <Waiting model={model} c={c} goOn={goOn} />}
    </div>
  );
}

// A local model gets no new work once its context is nearly full.
function MemoryFull({ model, c, run }: { model: Model; c: Chat; run: Run }) {
  const pct = model.ctxPct(c);
  if (model.account(c.accountId).provider !== 'local' || pct === null || pct < LOCAL_CONTEXT_WARN_PCT) return null;
  return (
    <MessageBar
      tone="needs"
      actions={
        <RequestButton requestKey={`${c.id}:fresh`} small disabled={isWorking(c) || c.state === 'asked_you' || c.openElsewhere} onPress={() => void run({ type: 'start_fresh_chat', chatId: c.id }, `Started ${c.name} fresh with a summary`)}>
          Start fresh with a summary
        </RequestButton>
      }
    >
      {pct >= LOCAL_CONTEXT_BLOCK_PCT
        ? `Its memory is ${pct}% full: other chats will not send new work here. You can keep writing, or start fresh with a summary.`
        : `Its memory is ${pct}% full: consider starting fresh with a summary soon.`}
    </MessageBar>
  );
}
