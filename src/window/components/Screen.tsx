// A chat on its CLI's own screen: the terminal the user knows, live. The engine runs the CLI and keeps what it drew;
// this draws it and sends the keys. Nothing here reads the screen: what the chat does is in the transcript.
import '@xterm/xterm/css/xterm.css';
import { Terminal as Xterm } from '@xterm/xterm';
import { useEffect, useRef, useState } from 'react';
import { OWN_REQUESTS, type Chat, type Id } from '../../shared/protocol';
import { startsOnScreen } from '../../shared/screen';
import { Model } from '../model';
import { onScreen } from '../state/screens';
import { PermissionCard, type Run } from './chat';

// Does this chat show on a screen of its own? A chat that does not run would get one when it starts.
export const hasScreen = (model: Model, c: Chat): boolean =>
  !c.openElsewhere && (c.runs ? c.runs === 'screen' : startsOnScreen(model.app.ownScreen, model.account(c.accountId).provider, c, model.project(c.projectId)));

// A Gemini chat that ran outside while it is on show here may be one of many background runs of a script: a CLI of the app
// between two of them would hold its session. It starts when the user wants it, or opens the chat the next time.
export function useFollowed(model: Model, c: Chat): boolean {
  const followed = useRef<Id | null>(null);
  if (c.openElsewhere) followed.current = c.id;
  return followed.current === c.id && model.account(c.accountId).provider === 'gemini';
}

// Dark in both themes, as the CLI's colours are made for it.
const THEME = { background: '#121212', foreground: '#e0e0e0', cursor: '#e0e0e0', cursorAccent: '#121212', selectionBackground: '#3a5f8a' };

// What a Mac terminal sends for these, which xterm leaves to the app.
function macKey(e: KeyboardEvent): string | null {
  if (e.metaKey && !e.ctrlKey && !e.altKey) return { ArrowLeft: '\x01', ArrowRight: '\x05', Backspace: '\x15' }[e.key] ?? null;
  return e.key === 'Enter' && e.shiftKey ? '\x1b\r' : null; // a new line
}

const BUSY = ['stopped', 'crashed', 'account_limit']; // the user, or a limit, ended it: it starts again only with a click or a message

// children: how the chat shows while its CLI does not run.
export function Screen(props: {
  model: Model;
  c: Chat;
  run: Run;
  rests: boolean; // does not start by itself
  draft: string;
  onDrafted(): void;
  onAnswered(chatId: Id, requestId: string): void;
  children: React.ReactNode;
}) {
  const { model, c, run } = props;
  const [failed, setFailed] = useState(false);
  const starts = !props.rests && !c.runs && c.state !== 'starting' && !BUSY.includes(c.state) && !failed && !model.offline;
  const start = () => run({ type: 'restart_chat', chatId: c.id }).catch(() => setFailed(true));
  useEffect(() => {
    if (starts) void start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [starts, c.id]);
  // The app's own requests: the CLI's are on its screen.
  const asks = model.infoOf(c).open.filter((o) => OWN_REQUESTS.includes(o.tool));
  const cli = model.account(c.accountId).provider === 'gemini' ? 'Antigravity' : 'Claude';
  return (
    <>
      {asks.map((o) => (
        <PermissionCard
          key={o.requestId}
          requestId={`${c.id}:${o.requestId}`}
          tool={o.tool}
          input={o.input}
          onAnswer={(allow) => void run({ type: 'answer_permission', chatId: c.id, requestId: o.requestId, allow }).then(() => props.onAnswered(c.id, o.requestId))}
        />
      ))}
      {c.screenWaits && (
        <div className="ro" role="status">
          {c.screenWaits}
        </div>
      )}
      {c.runs === 'screen' ? (
        <Live c={c} run={run} draft={props.draft} onDrafted={props.onDrafted} />
      ) : starts || c.state === 'starting' ? (
        <div className="screen">
          <p>Starting {cli}…</p>
        </div>
      ) : (
        <>
          <div className="ro">
            {cli} does not run here now.{' '}
            <button className="mini" onClick={() => void start()}>
              Start it
            </button>
          </div>
          {props.children}
        </>
      )}
    </>
  );
}

function Live({ c, run, draft, onDrafted }: { c: Chat; run: Run; draft: string; onDrafted(): void }) {
  const box = useRef<HTMLDivElement>(null);
  const type = useRef((_data: string) => {});
  useEffect(() => {
    const el = box.current!;
    const term = new Xterm({
      fontFamily: getComputedStyle(el).getPropertyValue('--mono'),
      fontSize: 13,
      scrollback: 5_000,
      theme: THEME,
      macOptionClickForcesSelection: true, // Option and drag marks text while the CLI has the mouse
      linkHandler: { activate: () => {} }, // nothing on the screen opens anything
    });
    const send = (body: Parameters<Run>[0]) => void run(body, false).catch(() => {});
    let size = { cols: 0, rows: 0 }; // of the CLI
    let replaying = 0;
    const fit = () => {
      const cell = el.querySelector('.xterm-screen')?.getBoundingClientRect();
      if (!cell?.width || !cell.height || el.clientWidth < 40 || el.clientHeight < 40) return; // hidden
      const cols = Math.max(20, Math.floor((el.clientWidth - 24) / (cell.width / term.cols)));
      const rows = Math.max(5, Math.floor((el.clientHeight - 12) / (cell.height / term.rows)));
      if (cols !== term.cols || rows !== term.rows) term.resize(cols, rows);
      if (cols === size.cols && rows === size.rows) return;
      size = { cols, rows };
      send({ type: 'resize_screen', chatId: c.id, cols, rows });
    };
    type.current = (data) => send({ type: 'type_screen', chatId: c.id, data });
    term.attachCustomKeyEventHandler((e) => {
      const data = macKey(e);
      if (!data) return true;
      e.preventDefault();
      if (e.type === 'keydown') type.current(data);
      return false;
    });
    term.open(el);
    const off = onScreen(c.id, (drawn) => {
      if (!drawn) return send({ type: 'open_screen', chatId: c.id });
      if (!drawn.start) return term.write(drawn.data);
      // All that was drawn before, at the size it was drawn for. Its questions to the terminal had their answers then.
      size = drawn.start;
      replaying++;
      term.reset();
      term.resize(size.cols, size.rows);
      term.write(drawn.data, () => {
        replaying--;
        fit();
      });
    });
    term.onData((data) => replaying || type.current(data));
    term.onBinary((data) => replaying || type.current(data));
    // The app's own shortcuts do not see the keys that go to the CLI.
    const keys = (e: KeyboardEvent) => e.stopPropagation();
    el.addEventListener('keydown', keys);
    // An image has no text to paste: Ctrl+V makes the CLI take it from the clipboard itself.
    const paste = (e: ClipboardEvent) => {
      if (e.clipboardData?.getData('text/plain') || !e.clipboardData?.files.length) return;
      e.preventDefault();
      e.stopPropagation();
      type.current('\x16');
    };
    el.addEventListener('paste', paste, true);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const seen = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => !replaying && fit(), 60);
    });
    seen.observe(el);
    send({ type: 'open_screen', chatId: c.id });
    term.focus();
    return () => {
      off();
      clearTimeout(timer);
      seen.disconnect();
      el.removeEventListener('keydown', keys);
      el.removeEventListener('paste', paste, true);
      term.dispose();
      send({ type: 'close_screen', chatId: c.id });
    };
  }, [c.id, run]);
  // A text the app prepared goes into the CLI's line; the user sends it.
  useEffect(() => {
    if (!draft) return;
    type.current(`\x1b[200~${draft.replaceAll('\x1b', '')}\x1b[201~`); // no text can end its own paste
    onDrafted();
  }, [draft, onDrafted]);
  return <div className="screen" ref={box} />;
}
