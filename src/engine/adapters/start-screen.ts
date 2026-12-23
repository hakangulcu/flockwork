// What a CLI draws before it has started: a question of its own, or why it could not start. It is read from the terminal
// model that the window uses too, because a CLI moves the pointer where a text has a space, and clears what is answered.
//
// One of these questions the app answers itself: whether the folder is trusted, when the user trusts the project
// (trust_project). It does so once for each start, and only when it is sure of the question, of the folder and of the line
// that the pointer stands on (folder-question.ts), and the user has pressed no key there. All else is the user's.

import { folderAsked, type FolderTrust } from './folder-question.js';
import { DrawnRows } from './pty-screen.js';

const LOOK_MS = 100;
const GONE_MS = 1_000; // a CLI that is closed at a question ends within this after it took the question away
const DRAWN_MS = 1_000; // a question is whole within this, and takes a key
const TAKES_MS = 5_000; // the CLI shows an arrow, or goes on after an Enter, within this

// Both CLIs ask about the folder in words of their own, with a yes and a no below, each on a line of its own.
const TRUST = /\btrust\b.{0,80}\b(?:folder|directory|workspace|repository|project)\b/i;
const asksTrust = (lines: string[]): boolean => {
  const texts = lines.map((l) => l.replace(/[\s\u2500-\u257f]+/g, ' '));
  const offers = (word: string) => texts.some((t) => new RegExp(`^\\W*(?:\\d\\W+)?${word}\\b`, 'i').test(t));
  return offers('yes') && offers('no') && TRUST.test(texts.join(' '));
};
// A line without the pointer of a menu, which moves with the user's arrows.
const bare = (line: string): string => line.replace(/[\s❯›>●○•\u2500-\u257f]+/g, '');

// Why the app left it to the user, who trusts the project: it names another folder, its words are not known, he pressed a key
// there, or it stood there still after the answer.
export type TrustLeft = 'folder' | 'words' | 'typed' | 'stays';

// A question about the folder that waits for the user. project: his trust in the project answers it. screen: he answers it on
// the screen. left: the same, although he trusts the project.
export type AsksTrust = { of: 'project' } | { of: 'screen' } | { of: 'left'; why: TrustLeft; folder?: string };

export interface StartCli {
  size(): { cols: number; rows: number };
  asks(): boolean; // it says that it asks something
  onTrust(asks: AsksTrust | null): void; // null: none stands there, or the app is about to answer it
  folder?(): FolderTrust | null; // null: the app may not answer for this folder
  press(key: string): void;
  onAnswer(): void; // the app answered it
}

export class StartScreen {
  private readonly rows: DrawnRows;
  private readonly timer: NodeJS.Timeout;
  private trustAt = 0; // when the question about the folder last stood there
  private open = false; // that question
  private told: AsksTrust | null = null;
  private pressed = false; // the user pressed a key
  private known = new Set<string>(); // what stood there then
  private closed = false;

  private touched = false; // the user pressed a key, also one that has not reached the CLI
  private over = false; // answered, or left to the user
  private answeredAt = 0;
  private went = false; // the question, after that
  private openedAt = 0; // when the question stood there first
  private seenAt = 0; // and when it could be read last
  private arrow: { from: number; to: number; at: number } | null = null; // pressed: the screen may not show it yet

  constructor(private readonly cli: StartCli) {
    this.rows = new DrawnRows(() => cli.size());
    this.timer = setInterval(() => this.rows.drawn(() => this.closed || this.look()), LOOK_MS);
    this.timer.unref();
  }

  get trust(): boolean {
    return this.open;
  }

  // May the app still answer such a question, now or once the user trusts the project? Then onTrust says who does.
  get mayAnswer(): boolean {
    return !this.over && !!this.cli.folder?.();
  }

  get answered(): boolean {
    return this.answeredAt > 0;
  }

  draw(data: string): void {
    this.rows.draw(data);
  }

  touch(): void {
    this.touched = true;
  }

  key(): void {
    this.pressed = true;
    this.keep();
  }

  // The CLI has started.
  close(): void {
    this.closed = true;
    clearInterval(this.timer);
    this.rows.close();
  }

  // The CLI has ended. asked: at a question, and it said nothing new after it. said: its last lines, else.
  end(then: (end: { asked: boolean; said: string }) => void): void {
    this.closed = true;
    clearInterval(this.timer);
    this.rows.drawn(() => {
      const lines = this.rows.lines();
      const asked = this.cli.asks() || asksTrust(lines) || Date.now() - this.trustAt < GONE_MS;
      const news = asked ? lines.filter((l) => !this.known.has(bare(l)) && (this.pressed || !asksTrust(lines))) : lines;
      this.rows.close();
      then({ asked: asked && !news.length, said: news.slice(-5).join('\n') });
    });
  }

  private keep(): void {
    this.known = new Set(this.rows.lines().map(bare));
  }

  private look(): void {
    const now = Date.now();
    const trust = asksTrust(this.rows.lines());
    if (trust) this.trustAt = now;
    if ((trust || this.cli.asks()) && !this.pressed) this.keep();
    if (trust && !this.open) this.openedAt = this.seenAt = now;
    if (!trust && this.answeredAt) this.went = true; // one that stands there from now on is another
    this.open = trust;
    const asks = trust ? this.answer(now) : null;
    if (asks?.of === this.told?.of) return;
    this.told = asks;
    this.cli.onTrust(asks);
  }

  private answer(now: number): AsksTrust | null {
    if (this.answeredAt && !this.went) {
      if (now - this.answeredAt < TAKES_MS) return null;
      this.went = true;
      return this.left('stays');
    }
    if (this.over) return this.told?.of === 'left' ? this.told : { of: 'screen' };
    const folder = this.cli.folder?.() ?? null;
    if (!folder) return { of: 'screen' };
    const asked = folderAsked(this.rows.rows, folder);
    if (asked) this.seenAt = now;
    else if (now - this.seenAt < DRAWN_MS) return this.told;
    if (!folder.given) {
      this.arrow = null;
      return { of: asked && !asked.other && !this.touched ? 'project' : 'screen' };
    }
    if (this.touched) return this.left('typed');
    if (!asked) return this.left('words');
    if (now - this.openedAt < DRAWN_MS) return null;
    if (asked.other) return this.left('folder', asked.other);
    const { pointer, yes } = asked;
    if (this.arrow && pointer !== this.arrow.to) {
      // One arrow, and never a second for one that got lost: both could still come, and the Enter would take the other line.
      return pointer === this.arrow.from && now - this.arrow.at < TAKES_MS ? null : this.left('stays');
    }
    if (pointer !== yes) {
      this.arrow = { from: pointer, to: yes, at: now };
      this.cli.press(yes > pointer ? '\x1b[B' : '\x1b[A');
      return null;
    }
    this.over = true;
    this.answeredAt = now;
    this.cli.press('\r');
    this.cli.onAnswer();
    return null;
  }

  private left(why: TrustLeft, folder?: string): AsksTrust {
    this.over = true;
    return { of: 'left', why, ...(folder ? { folder } : {}) };
  }
}
