// What a CLI draws before it has started: a question of its own, or why it could not start. It is read from the terminal
// model that the window uses too, because a CLI moves the pointer where a text has a space, and clears what is answered.

import { DrawnRows } from './pty-screen.js';

const LOOK_MS = 100;
const GONE_MS = 1_000; // a CLI that is closed at a question ends within this after it took the question away

// Both CLIs ask about the folder in words of their own, with a yes and a no below, each on a line of its own.
const TRUST = /\btrust\b.{0,80}\b(?:folder|directory|workspace)\b/i;
const asksTrust = (lines: string[]): boolean => {
  const texts = lines.map((l) => l.replace(/[\s\u2500-\u257f]+/g, ' '));
  const offers = (word: string) => texts.some((t) => new RegExp(`^\\W*(?:\\d\\W+)?${word}\\b`, 'i').test(t));
  return offers('yes') && offers('no') && TRUST.test(texts.join(' '));
};
// A line without the pointer of a menu, which moves with the user's arrows.
const bare = (line: string): string => line.replace(/[\s❯›>●○•\u2500-\u257f]+/g, '');

export class StartScreen {
  private readonly rows: DrawnRows;
  private readonly timer: NodeJS.Timeout;
  private trustAt = 0; // when the question about the folder last stood there
  private open = false; // that question
  private pressed = false; // the user pressed a key
  private known = new Set<string>(); // what stood there then

  constructor(
    size: () => { cols: number; rows: number },
    private readonly onTrust: (open: boolean) => void,
    private readonly asks: () => boolean, // the CLI says that it asks something
  ) {
    this.rows = new DrawnRows(size);
    this.timer = setInterval(() => this.look(), LOOK_MS);
    this.timer.unref();
  }

  get trust(): boolean {
    return this.open;
  }

  draw(data: string): void {
    this.rows.draw(data);
  }

  key(): void {
    this.pressed = true;
    this.keep();
  }

  // The CLI has started.
  close(): void {
    clearInterval(this.timer);
    this.rows.close();
  }

  // The CLI has ended. asked: at a question, and it said nothing new after it. said: its last lines, else.
  end(then: (end: { asked: boolean; said: string }) => void): void {
    clearInterval(this.timer);
    this.rows.drawn(() => {
      const lines = this.rows.lines();
      const asked = this.asks() || asksTrust(lines) || Date.now() - this.trustAt < GONE_MS;
      const news = asked ? lines.filter((l) => !this.known.has(bare(l)) && (this.pressed || !asksTrust(lines))) : lines;
      this.rows.close();
      then({ asked: asked && !news.length, said: news.slice(-5).join('\n') });
    });
  }

  private keep(): void {
    this.known = new Set(this.rows.lines().map(bare));
  }

  private look(): void {
    const trust = asksTrust(this.rows.lines());
    if (trust) this.trustAt = Date.now();
    if ((trust || this.asks()) && !this.pressed) this.keep();
    if (trust === this.open) return;
    this.open = trust;
    this.onTrust(trust);
  }
}
