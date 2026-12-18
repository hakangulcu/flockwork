// The chats' own screens in the windows: who looks at which, and what is drawn meanwhile. Only a window that opened a
// screen gets what is on it, and only a window can type into it: no tool of a chat comes here.

import type { EngineEvent, Id } from '../shared/protocol.js';
import type { ChatScreen } from './adapters/types.js';

// A connected window. waiting(): how much of what it was sent is still on its way, in bytes.
export interface Viewer {
  send(event: EngineEvent): void;
  waiting(): number;
}

const BATCH_MS = 8; // a CLI draws one picture in many small pieces
const TOO_MUCH = 4_000_000; // a window this far behind gets no more, and the whole picture once it has caught up
const CAUGHT_UP = 200_000;
const RETRY_MS = 200;
const SIZE = { cols: 120, rows: 36 };
const clamp = (n: unknown, min: number, max: number): number => Math.min(max, Math.max(min, Math.floor(Number(n)) || min));

export class Screens {
  size = SIZE; // as a window last set it: for the next chat that starts
  private readonly running = new Map<Id, { screen: ChatScreen; drawn: string[] }>();
  private readonly viewers = new Map<Id, Map<Viewer, 'live' | 'behind'>>();
  private timer: NodeJS.Timeout | null = null;

  started(chatId: Id, screen: ChatScreen): void {
    const now = { screen, drawn: [] as string[] };
    this.running.set(chatId, now);
    screen.onData((data) => {
      if (!this.viewers.get(chatId)?.size || this.running.get(chatId) !== now) return;
      now.drawn.push(data);
      this.timer ??= setTimeout(() => this.flush(), BATCH_MS);
    });
    for (const viewer of this.viewers.get(chatId)?.keys() ?? []) this.show(chatId, viewer);
  }

  ended(chatId: Id): void {
    this.flush(); // its last words
    this.running.delete(chatId);
  }

  // Also before the chat runs: the window then gets the screen once it does.
  open(chatId: Id, viewer: Viewer): void {
    const open = this.viewers.get(chatId) ?? new Map<Viewer, 'live' | 'behind'>();
    this.viewers.set(chatId, open.set(viewer, 'live'));
    this.show(chatId, viewer);
  }

  close(chatId: Id, viewer: Viewer): void {
    this.viewers.get(chatId)?.delete(viewer);
  }

  left(viewer: Viewer): void {
    for (const open of this.viewers.values()) open.delete(viewer);
  }

  type(chatId: Id, data: string): void {
    const now = this.running.get(chatId);
    if (!now) throw new Error('That chat is not running.');
    now.screen.type(data);
  }

  resize(chatId: Id, cols: unknown, rows: unknown): void {
    this.size = { cols: clamp(cols, 20, 500), rows: clamp(rows, 5, 200) };
    this.running.get(chatId)?.screen.resize(this.size.cols, this.size.rows);
  }

  private show(chatId: Id, viewer: Viewer): void {
    const now = this.running.get(chatId);
    if (!now) return;
    this.flush(); // so that nothing comes twice: the text has it already
    viewer.send({ type: 'screen', chatId, data: now.screen.text, start: now.screen.size });
    now.screen.repaint();
  }

  private flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    let behind = false;
    for (const [chatId, now] of this.running) {
      const data = now.drawn.splice(0).join('');
      for (const [viewer, state] of this.viewers.get(chatId) ?? []) {
        if (state === 'live' && viewer.waiting() <= TOO_MUCH) {
          if (data) viewer.send({ type: 'screen', chatId, data });
        } else if (viewer.waiting() < CAUGHT_UP) {
          this.viewers.get(chatId)!.set(viewer, 'live');
          viewer.send({ type: 'screen', chatId, data: now.screen.text, start: now.screen.size });
          now.screen.repaint();
        } else {
          this.viewers.get(chatId)!.set(viewer, 'behind');
          behind = true;
        }
      }
    }
    if (behind) this.timer ??= setTimeout(() => this.flush(), RETRY_MS);
  }
}
