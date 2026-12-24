// The right panel: one chat, one exchange between chats, one task, or the history.
import { useLayoutEffect, useRef } from 'react';
import type { Chat, Id } from '../../shared/protocol';
import { focusBack } from '../focus';
import { Model } from '../model';
import type { Connection } from '../state/client';
import type { Limits } from '../state/sizes';
import type { Tab } from '../state/tab';
import type { Run } from './chat';
import { ChatView } from './ChatView';
import { ExchangePanel } from './messages';
import { TaskPanel } from './TaskPanel';
import { Splitter } from './Splitter';
import { History, type GoOn } from './Found';
import { IconButton } from './parts';

export type Panel = '' | 'history' | 'chat' | 'message' | 'task';

export interface PanelProps {
  model: Model;
  panel: Panel;
  off?: boolean; // hidden until he shows it again
  sel: string | null;
  view: string;
  width: number;
  limits: Limits;
  onWidth(width: number | null): void;
  conn: Connection;
  run: Run;
  draft: string; // text to put in the chat's input when its panel opens
  onDrafted(): void; // the draft is in the input: do not put it there again
  onClose(): void;
  onMerge(chatId: Id, toId: Id): void;
  onRemove(chatId: Id): void;
  onRemoveAll(chatIds: Id[]): void;
  onUndo?(): void; // what was removed last comes back
  onAnswered(chatId: Id, requestId: string): void;
  goOn: GoOn;
  onImport(): void;
  tab: Tab; // what of a chat shows
  onTab(tab: Tab): void;
  agentId: Id | null;
  onAgent(id: Id | null): void;
  onApp(what: 'new' | 'resume', c: Chat): void;
  onFull(chatId: Id): void; // open the chat full size
  onOpenChat(chatId: Id): void; // open another chat (a sender's)
  onNewChatIn(taskId: Id): void; // the New chat dialog, placed in this task
  folded: ReadonlySet<Id>;
  onToggleFold(taskId: Id, all?: boolean): void;
  starting: ReadonlySet<Id>; // suggested tasks being started
  onStartTask(taskId: Id): void;
  onDismissTask(taskId: Id): void;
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
    body = <History model={model} view={props.view} busy={props.goOn.busy} onContinue={props.goOn.onContinue} onRemove={props.onRemove} onRemoveAll={props.onRemoveAll} onUndo={props.onUndo} onImport={props.onImport} close={<Close onClose={props.onClose} />} />;
  // What opens has the keys, at its name, and what opened it has them again afterwards. A chat gives them to its text field itself.
  const box = useRef<HTMLElement>(null);
  const from = useRef<Element | null>(null);
  const opened = body && panel !== 'chat' ? `${panel} ${sel}` : '';
  useLayoutEffect(() => {
    if (!opened) return;
    const now = document.activeElement;
    if (!box.current!.contains(now)) from.current = now;
    const head = box.current!.querySelector<HTMLElement>('h2');
    if (head && !now?.matches('input,textarea,select')) {
      head.tabIndex = -1;
      head.focus({ preventScroll: true });
    }
    return () => focusBack(from.current);
  }, [opened]);
  return (
    <aside ref={box} className="side" style={{ width: props.width }} aria-label="Details" hidden={!body || props.off}>
      <Splitter edge="left" label="Width of the details panel" size={props.width} limits={props.limits} onSize={props.onWidth} />
      {body}
    </aside>
  );
}

function Close({ onClose }: { onClose(): void }) {
  return <IconButton icon="close" label="Close" onClick={onClose} />;
}
