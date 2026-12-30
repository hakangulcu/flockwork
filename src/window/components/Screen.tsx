// A chat on its CLI's own screen: the terminal the user knows, live. The engine runs the CLI and keeps what it drew;
// this draws it and sends the keys. Nothing here reads the screen: what the chat does is in the transcript.
import '@xterm/xterm/css/xterm.css';
import { Terminal as Xterm } from '@xterm/xterm';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { keysOf } from '../../engine/adapters/screen-keys';
import { OWN_REQUESTS, type Chat, type Id } from '../../shared/protocol';
import { BEHIND } from '../../shared/says';
import { hasOwnScreen, hisTerminal, startsOnScreen } from '../../shared/screen';
import { setWidths } from '../../shared/widths';
import { asksOnScreen } from '../counts';
import { forReader, keysInto, screenKeys } from '../focus';
import { Model } from '../model';
import { CONTRAST, ROW, THEMES, USUAL, fontOf, lookNow, onLook, setLook, useLook } from '../state/look';
import { Behind } from '../small/now';
import { onScreen } from '../state/screens';
import { isOpened, openedByHim } from '../state/opened';
import { heldByDrag } from '../state/sizes';
import { PermissionCard, type Run } from './chat';
import { Button, MessageBar } from './parts';
import { AsksTrust } from './Trust';

export const hasScreen = (model: Model, c: Chat): boolean => hasOwnScreen(model.app, c);

// Why the app draws a chat that has none. What a chat that is open elsewhere shows says it already.
export function whyNoScreen(model: Model, c: Chat): string | null {
  if (c.openElsewhere || c.found || hasScreen(model, c)) return null;
  const { provider } = model.account(c.accountId);
  if (provider === 'local') return 'Drawn by the app: a local model has no screen of its own.';
  if (provider === 'grok') return 'Drawn by the app: it does not show the screen of Grok yet.';
  if (provider === 'codex') return 'Drawn by the app: it does not show the screen of Codex yet.';
  if (!model.app.ownScreen[provider]) return `Drawn by the app: Settings > Chats > ${provider === 'gemini' ? 'Gemini' : 'Claude'} chats is on "No screen".`;
  if (!startsOnScreen(model.app.ownScreen, provider, c, model.project(c.projectId)))
    return "Drawn by the app: agy asks in each new folder whether you trust it, so a Gemini chat has its real screen only in the project's own folder.";
  return 'Drawn by the app: this chat started without a screen. Stop it and start it again to get its real one.';
}

export function NoScreen({ model, c }: { model: Model; c: Chat }) {
  const why = whyNoScreen(model, c);
  return why && <p className="cp-foot">{why}</p>;
}

const HINT_MS = 400;
const BACK_MS = 300; // the whole window has its size again, and the zoom that goes with it

// May a CLI that starts take the keys? Not from a field that the user types in, nor from anything else that the user went to
// since the chat opened: what is typed there would go into the chat. from: where the keys were when it opened.
export const mayTakeKeys = (at: Element | null, from: Element | null): boolean =>
  !at?.matches('input, textarea, select, [contenteditable]') && (!at || at === from || at.matches('body, section.cp *'));

// A question that opens while the keys are in the terminal gets them out, beside it: his next Enter would answer what he has not read.
// Not once he pressed a key or clicked there since they came: then he is in it by his own will, maybe in the middle of a word.
export function useKeysOut(box: React.RefObject<HTMLElement | null>, asks: boolean): void {
  const his = useRef(false);
  const asked = useRef(asks);
  useEffect(() => {
    const el = box.current!;
    const does = (e: Event) => void (his.current ||= !(e as KeyboardEvent).repeat);
    const leaves = () => void (his.current = false); // also to another app
    const on = [['keydown', does], ['pointerdown', does], ['focusout', leaves]] as const;
    for (const [type, f] of on) el.addEventListener(type, f, true);
    return () => on.forEach(([type, f]) => el.removeEventListener(type, f, true));
  }, [box]);
  useEffect(() => {
    const at = document.activeElement;
    if (asks && !asked.current && !his.current && box.current!.contains(at)) keysInto(at as HTMLElement);
    asked.current = asks;
  }, [box, asks]);
}

// A Gemini chat that ran outside while it is on show here may be one of many background runs of a script: a CLI of the app
// between two of them would hold its session. It starts when the user wants it, or opens the chat the next time.
export function useFollowed(model: Model, c: Chat): boolean {
  const followed = useRef<Id | null>(null);
  if (c.openElsewhere && !c.found) followed.current = c.id; // a found one goes on here only when the user says so
  return followed.current === c.id && model.account(c.accountId).provider === 'gemini';
}

// What a Mac terminal sends for these, which xterm leaves to the app.
function macKey(e: KeyboardEvent): string | null {
  if (e.metaKey && !e.ctrlKey && !e.altKey) return { ArrowLeft: '\x01', ArrowRight: '\x05', Backspace: '\x15' }[e.key] ?? null;
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) return { ArrowLeft: '\x1bb', ArrowRight: '\x1bf' }[e.key] ?? null; // a word back, a word on
  return e.key === 'Enter' && e.shiftKey ? '\x1b\r' : null; // a new line
}

// Cmd with +, - and 0: the size of the signs, on every screen. Null: another key.
function sizeKey(e: KeyboardEvent): number | null {
  if (!e.metaKey || e.ctrlKey || e.altKey) return null;
  const { size } = lookNow();
  if (e.key === '+' || e.key === '=') return size + 1;
  if (e.key === '-') return size - 1;
  return e.key === '0' ? USUAL.size : null;
}

// As a Mac terminal writes the path of a file that is dropped on it.
const typedPath = (path: string): string => path.replace(/[^\p{L}\p{N}\p{M}_@%+=:,./~-]/gu, '\\$&');

const BUSY = ['stopped', 'crashed', 'account_limit']; // the user, or a limit, ended it: it starts again only with a click or a message
export const isEnded = (c: Chat): boolean => !c.runs && !hisTerminal(c) && BUSY.includes(c.state); // there is no terminal to look at before that

// children: how the chat shows while its CLI does not run.
export function Screen(props: {
  model: Model;
  c: Chat;
  run: Run;
  rests: boolean; // does not start by itself
  draft: string;
  onDrafted(): void;
  onAnswered(chatId: Id, requestId: string): void;
  onWide?(px: number): void; // what the user's own terminal needs to show all its columns at the size that he chose
  mayTakeKeys(): boolean; // no: it may show a question, and he has not turned to it himself
  children: React.ReactNode;
}) {
  const { model, c, run } = props;
  const [failed, setFailed] = useState(false);
  const [, look] = useState(0);
  const his = hisTerminal(c); // nothing of the app's starts there, asks there or goes in
  const could = !his && !props.rests && !c.runs && c.state !== 'starting' && !BUSY.includes(c.state) && !failed && !model.offline;
  const starts = could && isOpened(c.id);
  const wake = () => {
    openedByHim(c.id);
    look((n) => n + 1);
  };
  const start = () => run({ type: 'restart_chat', chatId: c.id }).catch(() => setFailed(true));
  useEffect(() => {
    if (starts) void start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [starts, c.id]);
  // The app's own requests: the CLI's are on its screen.
  const asks = model.infoOf(c).open.filter((o) => OWN_REQUESTS.includes(o.tool));
  const cli = model.account(c.accountId).provider === 'gemini' ? 'Antigravity' : 'Claude';
  const { theme } = useLook();
  // The user opened the chat here: then its screen takes the keys at once.
  const opens = useRef(true);
  const from = useRef(document.activeElement);
  useEffect(() => void (opens.current = false), []);
  const may = useRef(props.mayTakeKeys);
  may.current = props.mayTakeKeys;
  const takesKeys = useCallback(() => may.current() && (opens.current || mayTakeKeys(document.activeElement, from.current)), []);
  if (his) return <Live key="his" c={c} run={run} his={his} onWide={props.onWide} asks={false} takesKeys={never} draft="" onDrafted={props.onDrafted} />;
  return (
    <>
      <AsksTrust model={model} c={c} run={run} beside={c.runs === 'screen'} />
      {asks.map((o) => (
        <PermissionCard
          key={o.requestId}
          requestId={`${c.id}:${o.requestId}`}
          tool={o.tool}
          input={o.input}
          about={o.about}
          onAnswer={(allow) => void run({ type: 'answer_permission', chatId: c.id, requestId: o.requestId, allow }).then(() => props.onAnswered(c.id, o.requestId))}
        />
      ))}
      {c.runs === 'screen' ? (
        <Live c={c} run={run} asks={asksOnScreen(c)} takesKeys={takesKeys} draft={props.draft} onDrafted={props.onDrafted} />
      ) : starts || c.state === 'starting' ? (
        <div className="screen" style={{ background: THEMES[theme].background, color: THEMES[theme].foreground }}>
          <p>{c.asksTrust && !starts ? `${BEHIND}.` : `Starting ${cli}…`}</p>
        </div>
      ) : could ? (
        <div
          className="screen"
          role="button"
          tabIndex={0}
          style={{ background: THEMES[theme].background, color: THEMES[theme].foreground, cursor: 'pointer' }}
          onClick={wake}
          onKeyDown={(e) => {
            if (e.repeat || e.metaKey || e.ctrlKey || !/^(.|Enter|Backspace|Arrow\w+)$/u.test(e.key)) return;
            e.preventDefault();
            wake();
          }}
        >
          <p>Press to go on. {cli} does not run yet.</p>
        </div>
      ) : (
        <>
          <MessageBar
            actions={
              <Button small onClick={() => void start()}>
                Start it
              </Button>
            }
          >
            {cli} does not run here now.
          </MessageBar>
          {props.children}
        </>
      )}
    </>
  );
}

const never = () => false;

// How large the signs of the user's own terminal stand here: as he chose, smaller where its columns need more than the place, but never too
// small to read. What does not fit then is reached by scrolling. Cmd and + makes them larger there too.
const LEAST = 9; // px
export const readable = (size: number, columns: number, sign: number, place: number): number =>
  Math.min(size, Math.max(LEAST + Math.max(0, size - USUAL.size), Math.floor((size * place * 2) / (columns * sign)) / 2));

// The user's own terminal, larger than its place: one scroll through all of it. It hangs at its last line that has signs. Up from there goes
// through what the terminal kept, and at the top of that to the rows above the place. Sideways only he moves it.
function onePiece(term: Xterm, el: HTMLElement): { settle(): void; off(): void } {
  const screen = el.querySelector<HTMLElement>('.xterm-screen')!;
  const row = () => screen.getBoundingClientRect().height / term.rows;
  let low = true;
  let part = 0; // of a row, still to go
  const lowest = () => {
    const { active } = term.buffer;
    let last = term.rows - 1;
    while (last > 0 && !active.getLine(active.baseY + last)?.translateToString(true)) last--;
    return Math.max(0, Math.ceil((last + 1) * row() + 24 - el.clientHeight));
  };
  const atEnd = () => term.buffer.active.viewportY === term.buffer.active.baseY;
  const settle = () => {
    if (low && atEnd()) el.scrollTop = lowest();
  };
  const wheel = (e: WheelEvent) => {
    if (e.ctrlKey) return; // a pinch
    e.preventDefault();
    e.stopPropagation();
    const by = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? row() : 1;
    const [x, y] = e.shiftKey && !e.deltaX ? [e.deltaY * by, 0] : [e.deltaX * by, e.deltaY * by];
    if (Math.abs(x) > Math.abs(y)) return void (el.scrollLeft += x);
    let rest = y;
    if (rest > 0 && !low) {
      const [from, to] = [el.scrollTop, lowest()];
      el.scrollTop = Math.min(to, from + rest);
      low = el.scrollTop >= to - 1;
      rest = low ? rest - (to - from) : 0;
    }
    const { viewportY, baseY } = term.buffer.active;
    part += rest;
    const goes = Math.max(-viewportY, Math.min(baseY - viewportY, Math.trunc(part / row())));
    if (goes) term.scrollLines(goes);
    part -= goes * row();
    const [above, below] = [viewportY + goes, baseY - viewportY - goes];
    if (part < 0 ? above : below) return; // less than a row
    if (part < 0) {
      el.scrollTop += part;
      low = el.scrollTop >= lowest() - 1;
    }
    part = 0;
  };
  el.addEventListener('wheel', wheel, { capture: true, passive: false });
  const drawn = term.onRender(settle);
  return {
    settle,
    off: () => {
      el.removeEventListener('wheel', wheel, true);
      drawn.dispose();
    },
  };
}

// What a CLI switches so that its terminal tells it of the mouse. In a picture to look at only, the mouse marks text and scrolls.
const MOUSE = new Set([9, 1000, 1002, 1003, 1004, 1005, 1006, 1015, 1016]);
function onlyToLookAt(term: Xterm, el: HTMLElement): () => void {
  term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, (names) => names.every((n) => MOUSE.has(Number(n))));
  // Its field never has the keys, so no cursor waits for them. What is marked can be copied, and the size of the signs changed.
  const copies = (e: ClipboardEvent) => {
    if (!term.hasSelection()) return;
    e.clipboardData?.setData('text/plain', term.getSelection());
    e.preventDefault();
  };
  const sizes = (e: KeyboardEvent) => {
    const size = sizeKey(e);
    if (size === null) return;
    e.preventDefault();
    setLook({ size });
  };
  el.tabIndex = -1;
  term.textarea!.tabIndex = -1;
  term.textarea!.focus = () => el.focus({ preventScroll: true });
  el.addEventListener('copy', copies);
  el.addEventListener('keydown', sizes);
  return () => {
    el.removeEventListener('copy', copies);
    el.removeEventListener('keydown', sizes);
  };
}

// his: it is the user's own terminal, which leads: its size, its keys, its answers. Here it is only looked at.
function Live({ c, run, his, onWide, asks, takesKeys, draft, onDrafted }: { c: Chat; run: Run; his?: 'live' | 'suspended'; onWide?(px: number): void; asks: boolean; takesKeys(): boolean; draft: string; onDrafted(): void }) {
  const looks = !!his;
  const box = useRef<HTMLDivElement>(null);
  const type = useRef((_data: string) => {});
  const wide = useRef(onWide);
  wide.current = onWide;
  useKeysOut(box, asks);
  // Asked for while the small window showed, as by an engine that started anew and does not know the size: it is said after the return.
  const behind = useContext(Behind);
  const later = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (behind || !later.current) return;
    const t = setTimeout(() => {
      later.current?.();
      later.current = null;
    }, BACK_MS);
    return () => clearTimeout(t);
  }, [behind]);
  const [other, setOther] = useState(false); // drawn for the size of another view
  const { theme } = useLook();
  useEffect(() => {
    const el = box.current!;
    const own = getComputedStyle(el).getPropertyValue('--mono');
    let look = lookNow();
    const drawnAs = () => ({ fontFamily: fontOf(look, own), fontSize: look.size, lineHeight: ROW, theme: THEMES[look.theme], minimumContrastRatio: CONTRAST[look.theme] });
    const term = new Xterm({
      ...drawnAs(),
      scrollback: 5_000,
      allowProposedApi: true, // for the widths
      macOptionClickForcesSelection: true, // Option and drag marks text while the CLI has the mouse
      linkHandler: { activate: () => {} }, // nothing on the screen opens anything
      ...(looks ? { disableStdin: true, cursorInactiveStyle: 'none' as const } : {}),
    });
    setWidths(term);
    const send = (body: Parameters<Run>[0]) => void run(body, false).catch(() => {});
    let wish = { cols: 0, rows: 0 }; // what there is room for here; the engine says what the CLI draws at
    let cell = { width: 0, height: 0 }; // of one sign at the chosen size
    let replaying = 0;
    let piece: ReturnType<typeof onePiece> | undefined;
    let hint: ReturnType<typeof setTimeout> | undefined;
    const refit = () => fit();
    const fit = (focus = false) => {
      if (heldByDrag(refit)) return;
      if (el.closest('.whole[inert]')) return void (later.current = refit); // behind the small window, whose page may be zoomed otherwise, it stays as it was
      const shown = el.querySelector('.xterm-screen')?.getBoundingClientRect();
      if (!shown?.width || !shown.height || el.clientWidth < 40 || el.clientHeight < 40) return; // hidden
      if (term.options.fontSize === look.size) cell = { width: shown.width / term.cols, height: shown.height / term.rows };
      const [width, height] = [el.clientWidth - 24, el.clientHeight - 24];
      const cols = Math.max(20, Math.floor(width / cell.width));
      const rows = Math.max(5, Math.floor(height / cell.height));
      if (!looks && (focus || cols !== wish.cols || rows !== wish.rows)) {
        wish = { cols, rows };
        send({ type: 'resize_screen', chatId: c.id, cols, rows, ...(focus ? { focus } : {}) });
      }
      if (looks) {
        const around = (el.closest<HTMLElement>('.s-term') ?? el).offsetWidth - width;
        wide.current?.(Math.ceil(term.cols * cell.width) + around);
        const drawnWide = () => el.querySelector('.xterm-screen')!.getBoundingClientRect().width;
        let font = readable(look.size, term.cols, cell.width, width);
        term.options.fontSize = font;
        // A sign is drawn in whole points of the screen, so a line can come out a little longer than counted.
        while (drawnWide() > width && font - 0.5 >= readable(look.size, term.cols, cell.width, 1)) term.options.fontSize = font -= 0.5;
        term.element!.style.width = `${drawnWide()}px`;
        return piece?.settle();
      }
      // Drawn for a larger view: smaller signs, so that all of it shows. What still does not fit is cut off.
      const scale = Math.min(1, width / (term.cols * cell.width), height / (term.rows * cell.height));
      const font = Math.max(4, Math.floor(look.size * scale * 2) / 2);
      if (font !== term.options.fontSize) term.options.fontSize = font;
      clearTimeout(hint);
      hint = setTimeout(() => setOther(term.cols !== cols || term.rows !== rows), HINT_MS); // the answer to the own size is on its way
    };
    type.current = looks ? () => {} : (data) => send({ type: 'type_screen', chatId: c.id, data });
    const offLook = onLook(() => {
      look = lookNow();
      term.options = drawnAs();
      if (!replaying) fit();
    });
    // The Enter that opened the chat goes on here, as a key press or, held down, as more of them. It is not meant for the CLI.
    let pressed = false; // a key went down here
    const arrives = () => (pressed = false);
    el.addEventListener('focusin', arrives);
    term.attachCustomKeyEventHandler((e) => {
      if (e.isComposing) return true; // the input method's
      if (e.type === 'keydown' && !e.repeat) pressed = true;
      if (!pressed && e.type !== 'keyup') {
        e.preventDefault();
        return false;
      }
      const size = sizeKey(e);
      if (size !== null) {
        e.preventDefault();
        if (e.type === 'keydown') setLook({ size });
        return false;
      }
      const data = macKey(e);
      if (!data) return true;
      e.preventDefault();
      if (e.type === 'keydown') type.current(data);
      return false;
    });
    term.open(el);
    if (looks) piece = onePiece(term, el);
    const off = onScreen(c.id, (drawn) => {
      if (!drawn) {
        wish = { cols: 0, rows: 0 }; // a new engine does not know it
        send({ type: 'open_screen', chatId: c.id });
        return fit();
      }
      if (drawn.size) {
        const { cols, rows } = drawn.size;
        // After what was drawn for the size before.
        return term.write('', () => {
          term.resize(cols, rows);
          if (!replaying) fit();
        });
      }
      if (!drawn.start) return term.write(drawn.data);
      // All that was drawn before, at the size it was drawn for. Its questions to the terminal had their answers then.
      const { cols, rows } = drawn.start;
      replaying++;
      term.reset();
      term.resize(cols, rows);
      term.write(drawn.data, () => {
        replaying--;
        fit();
        // The terminal said this while the picture was drawn, when nothing it says goes out.
        if (!replaying && term.modes.sendFocusMode && document.hasFocus() && el.contains(document.activeElement)) type.current('\x1b[I');
      });
    });
    term.onData((data) => {
      // While the picture so far is drawn, what the terminal itself says is no answer to anything; what the user types is.
      const keys = replaying ? [...keysOf(data)].flatMap((k) => (k.typed ? [k.key] : [])).join('') : data;
      if (keys) type.current(keys);
    });
    term.onBinary((data) => replaying || type.current(data));
    const offKeys = looks ? onlyToLookAt(term, el) : screenKeys(el);
    const offReader = forReader(term);
    const insert = (text: string) => term.paste(text.replaceAll('\x1b', '')); // no text can end its own paste
    // An image has no text to paste: Ctrl+V makes the CLI take it from the clipboard itself.
    const paste = (e: ClipboardEvent) => {
      const text = e.clipboardData?.getData('text/plain');
      if (!text && !e.clipboardData?.files.length) return;
      e.preventDefault();
      e.stopPropagation();
      if (text) insert(text);
      else type.current('\x16');
    };
    if (!looks) el.addEventListener('paste', paste, true);
    // A file that is dropped here: its path, as in a terminal.
    const over = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    };
    const drop = (e: DragEvent) => {
      if (!e.dataTransfer?.files.length) return;
      e.preventDefault();
      const paths = [...e.dataTransfer.files].flatMap((f) => window.orchestrator?.pathOf(f) || []);
      if (paths.length) insert(paths.map((p) => `${typedPath(p)} `).join(''));
      term.focus();
      fit(true);
    };
    if (!looks) {
      el.addEventListener('dragover', over);
      el.addEventListener('drop', drop);
    }
    // The user turned to it: a click here, or back to the app while the cursor was here. Not that it opened with the cursor.
    const turned = () => fit(true);
    const back = () => el.contains(document.activeElement) && turned();
    if (!looks) el.addEventListener('pointerdown', turned);
    window.addEventListener('focus', back);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const seen = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => !replaying && fit(), 60);
    });
    seen.observe(el);
    send({ type: 'open_screen', chatId: c.id });
    if (takesKeys()) term.focus();
    return () => {
      off();
      offLook();
      clearTimeout(timer);
      clearTimeout(hint);
      seen.disconnect();
      offKeys();
      piece?.off();
      offReader();
      el.removeEventListener('focusin', arrives);
      el.removeEventListener('paste', paste, true);
      el.removeEventListener('dragover', over);
      el.removeEventListener('drop', drop);
      el.removeEventListener('pointerdown', turned);
      window.removeEventListener('focus', back);
      term.dispose();
      send({ type: 'close_screen', chatId: c.id });
    };
  }, [c.id, run, takesKeys, looks]);
  // A text the app prepared goes into the CLI's line; the user sends it.
  useEffect(() => {
    if (!draft) return;
    type.current(`\x1b[200~${draft.replaceAll('\x1b', '')}\x1b[201~`); // no text can end its own paste
    onDrafted();
  }, [draft, onDrafted]);
  return (
    <div className="screen-box" style={{ background: THEMES[theme].background }}>
      <div className="screen" style={{ background: THEMES[theme].background }} ref={box} />
      {his === 'suspended' && <MessageBar className="screen-hint">Suspended in your terminal</MessageBar>}
      {other && (
        <MessageBar className="screen-hint">Shown at the size of your terminal window. Click the screen to use it at this size.</MessageBar>
      )}
    </div>
  );
}
