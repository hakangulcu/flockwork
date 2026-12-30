// The chats' own screens and who looks at them: the app's windows, and the terminals where the user typed `flockwork`. Only a
// view that opened a screen gets what is on it, and only a view can type into it: no tool of a chat comes here.
//
// A CLI has one terminal, but a screen can have several views. So one of them leads: the one the user typed in or turned
// to last, else the one that was there first. The CLI draws at its size, and only it answers what the CLI asks its terminal.
//
// A chat that runs in the user's own terminal can be on show too (terminal-copies.ts). There that terminal leads always: no view
// sizes it, types into it, answers for it or has it drawn again.

import type { EngineEvent, Id } from '../shared/protocol.js';
import { CLICK, keysOf } from './adapters/screen-keys.js';
import type { ChatScreen } from './adapters/types.js';
import { Asked, questionsIn, withoutQuestions } from './questions.js';

// A connected window or terminal. waiting(): how much of what it was sent is still on its way, in bytes.
export interface Viewer {
  send(event: EngineEvent): void;
  waiting(): number;
}

export interface Size {
  cols: number;
  rows: number;
}

interface View {
  viewer: Viewer;
  state: 'live' | 'behind';
  size: Size | null; // what it has room for
  used: number; // when the user last typed in it or turned to it, as a running number; 0: only opened
  asked: Asked;
}

const BATCH_MS = 8; // a CLI draws one picture in many small pieces
const TOO_MUCH = 4_000_000; // a view this far behind gets no more, and the whole picture once it has caught up
const CAUGHT_UP = 200_000;
const RETRY_MS = 200;
const HALF = /\x1b(?:\[[<?>=]?[\d;$]*|[\]P_][^\x07\x1b]*\x1b?)?$/; // a sequence that goes on in the next piece
const HALF_MAX = 100;
const FOCUS_OUT = '\x1b[O';
const NO_WORK = /^(?:\x1b|\x03|\x7f|\x08|\x15|\x1b\[[ABCD]|)$/; // Esc, Ctrl+C, arrows, what clears the line, and a key let go
const clamp = (n: unknown, min: number, max: number): number => Math.min(max, Math.max(min, Math.floor(Number(n)) || min));
// What a view may ask for, whoever sends it.
const fitted = (cols: unknown, rows: unknown): Size => ({ cols: clamp(cols, 20, 500), rows: clamp(rows, 5, 200) });

export class Screens {
  size: Size = { cols: 120, rows: 36 }; // as a view that leads last set it: for the next chat that starts
  refuses: (chatId: Id) => string | null = () => null; // why what the user types there would start work that may not start
  private readonly running = new Map<Id, { screen: ChatScreen; drawn: string[]; tail: string }>();
  private readonly views = new Map<Id, Map<Viewer, View>>();
  private uses = 0;
  private timer: NodeJS.Timeout | null = null;

  started(chatId: Id, screen: ChatScreen): void {
    const now = { screen, drawn: [] as string[], tail: '' };
    this.running.set(chatId, now);
    screen.onData((data) => {
      if (!this.views.get(chatId)?.size || this.running.get(chatId) !== now) return;
      now.drawn.push(data);
      this.timer ??= setTimeout(() => this.flush(), BATCH_MS);
    });
    screen.onSize?.(() => {
      if (this.running.get(chatId) !== now) return;
      this.flush(); // drawn for the size it had
      this.sized(chatId, screen.size);
    });
    for (const view of this.viewsOf(chatId)) view.asked = new Asked();
    this.fit(chatId);
    for (const view of this.viewsOf(chatId)) this.show(chatId, view);
  }

  // screen: only while it is still this one. The user's own terminal ends only so.
  ended(chatId: Id, screen?: ChatScreen): void {
    const now = this.running.get(chatId)?.screen;
    if (screen ? now !== screen : now?.parts) return;
    this.flush(); // its last words
    this.running.delete(chatId);
  }

  // Also before the chat runs: the view then gets the screen once it does.
  open(chatId: Id, viewer: Viewer, size: Size | null = null): void {
    const views = this.views.get(chatId) ?? new Map<Viewer, View>();
    this.views.set(chatId, views);
    const before = views.get(viewer);
    const view: View = { viewer, state: 'live', size: size ? fitted(size.cols, size.rows) : (before?.size ?? null), used: before?.used ?? 0, asked: before?.asked ?? new Asked() };
    views.set(viewer, view);
    this.fit(chatId);
    this.show(chatId, view);
  }

  close(chatId: Id, viewer: Viewer): void {
    if (this.views.get(chatId)?.delete(viewer)) this.fit(chatId);
  }

  // Does somebody look at it, in a window or a terminal?
  isOpen(chatId: Id): boolean {
    return this.viewsOf(chatId).length > 0;
  }

  left(viewer: Viewer): void {
    for (const chatId of this.views.keys()) this.close(chatId, viewer);
  }

  // Without a viewer it is nobody's terminal, and goes in as it is.
  type(chatId: Id, data: string, viewer?: Viewer): void {
    const now = this.running.get(chatId);
    if (!now) throw new Error('That chat is not running.');
    if (now.screen.parts) return now.screen.type(data); // it says why not
    const view = viewer && this.views.get(chatId)?.get(viewer);
    const sent = [...keysOf(data)];
    const refused = sent.some((k) => k.typed && !NO_WORK.test(k.usual)) ? this.refuses(chatId) : null;
    if (refused) throw new Error(refused);
    if (!view) return now.screen.type(data);
    if (sent.some((k) => k.typed || CLICK.test(k.key))) this.use(chatId, view);
    const leads = this.leader(chatId) === view;
    const passes = (key: string): boolean => (key === FOCUS_OUT ? leads : view.asked.passes(key, leads));
    const keys = sent.flatMap((k) => (k.typed || passes(k.key) ? [k.key] : [])).join('');
    if (keys) now.screen.type(keys);
  }

  // What a view has room for. focus: the user turned to it.
  resize(chatId: Id, cols: unknown, rows: unknown, viewer?: Viewer, focus = false): void {
    const size = fitted(cols, rows);
    const view = viewer && this.views.get(chatId)?.get(viewer);
    if (!view) return this.setSize(chatId, size);
    view.size = size;
    if (focus) this.focus(chatId, viewer);
    this.fit(chatId);
  }

  focus(chatId: Id, viewer: Viewer): void {
    const view = this.views.get(chatId)?.get(viewer);
    if (view) this.use(chatId, view);
  }

  private viewsOf(chatId: Id): View[] {
    return [...(this.views.get(chatId)?.values() ?? [])];
  }

  private leader(chatId: Id): View | undefined {
    return this.viewsOf(chatId).reduce<View | undefined>((best, v) => (best && best.used >= v.used ? best : v), undefined);
  }

  private use(chatId: Id, view: View): void {
    const led = this.leader(chatId) === view;
    view.used = ++this.uses;
    if (!led) this.fit(chatId);
  }

  // The CLI draws at the size of the view that leads.
  private fit(chatId: Id): void {
    const size = this.leader(chatId)?.size;
    if (size) this.setSize(chatId, size);
  }

  private setSize(chatId: Id, size: Size): void {
    const screen = this.running.get(chatId)?.screen;
    if (screen?.parts) return;
    this.size = size;
    if (!screen || (screen.size.cols === size.cols && screen.size.rows === size.rows)) return;
    this.flush(); // drawn for the size it had
    screen.resize(size.cols, size.rows);
    this.sized(chatId, size);
  }

  private sized(chatId: Id, size: Size): void {
    for (const { viewer, state } of this.viewsOf(chatId)) if (state === 'live') viewer.send({ type: 'screen', chatId, data: '', size });
  }

  private show(chatId: Id, view: View): void {
    const now = this.running.get(chatId);
    if (!now) return;
    this.flush(); // so that nothing comes twice: the text has it already
    this.whole(chatId, view.viewer, now.screen);
  }

  // All that was drawn so far, each part at the size it was drawn for.
  private whole(chatId: Id, viewer: Viewer, screen: ChatScreen): void {
    for (const [i, { size, data }] of (screen.parts ?? [{ size: screen.size, data: screen.text }]).entries()) {
      if (i) viewer.send({ type: 'screen', chatId, data: '', size });
      viewer.send({ type: 'screen', chatId, data: withoutQuestions(data), ...(i ? {} : { start: size }) });
    }
    screen.repaint();
  }

  private flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    let behind = false;
    for (const [chatId, now] of this.running) {
      const data = now.drawn.splice(0).join('');
      const views = this.viewsOf(chatId);
      if (data && views.length) {
        const seen = now.tail + data;
        now.tail = HALF.exec(seen.slice(-HALF_MAX))?.[0] ?? '';
        const leader = this.leader(chatId)!;
        const answers = leader.state === 'live' ? leader : views.find((v) => v.state === 'live');
        const asked = questionsIn(seen.slice(0, seen.length - now.tail.length));
        if (asked.length && !now.screen.parts) for (const view of views) if (view === answers) view.asked.add(asked);
          else if (view.state === 'live') view.asked.heard(asked); // one that is behind gets the picture without them
      }
      for (const view of views) {
        const { viewer, state } = view;
        if (state === 'live' && viewer.waiting() <= TOO_MUCH) {
          if (data) viewer.send({ type: 'screen', chatId, data });
        } else if (viewer.waiting() < CAUGHT_UP) {
          view.state = 'live';
          this.whole(chatId, viewer, now.screen);
        } else {
          view.state = 'behind';
          behind = true;
        }
      }
    }
    if (behind) this.timer ??= setTimeout(() => this.flush(), RETRY_MS);
  }
}
