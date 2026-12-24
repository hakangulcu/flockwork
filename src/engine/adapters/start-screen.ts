// What a CLI draws before it has started: a question of its own, or why it could not start. It is read from the terminal
// model that the window uses too, because a CLI moves the pointer where a text has a space, and clears what is answered.
//
// One of these questions the app answers itself: whether the folder is trusted, when the user trusts the project
// (trust_project). It does so once for each start, and only when it is sure of the question, of the folder and of the line
// that the pointer stands on (folder-question.ts), and the user has pressed no key there. All else is the user's: of that the
// app only says that something waits there, once it is sure of it (waitsForKey).

import { folderAsked, type FolderTrust } from './folder-question.js';
import { DrawnRows } from './pty-screen.js';

const LOOK_MS = 100;
const GONE_MS = 1_000; // a CLI that is closed at a question ends within this after it took the question away
const DRAWN_MS = 1_000; // a question is whole within this, and takes a key
const ROW_MS = 5_000; // the row below a question is whole within this, also when many chats start at once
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

// Does what stands there wait for a key? Only its last words say so: "enter to confirm" or "Press Enter to continue", or another
// hint with Enter or Esc under a line that a pointer stands on. The CLI's own empty line has a pointer and a hint too, but
// between them is the edge of its box, and "esc to interrupt" stops what runs. What only takes long draws none of these.
const EDGE = /^[\s\u2500-\u259f]+$/;
const GOES_ON = /^(?:press )?enter to (?:confirm|continue)\b/i;
const HINT = /^(?:press )?(?:enter|esc(?:ape)?)\b(?!.*\binterrupt\b)/i;
const POINTED = /^[❯›>]\s+\S/;
export function waitsForKey(rows: string[]): boolean {
  const all = rows.map((r) => r.replace(/^[\s│┃|]+|[\s│┃|]+$/g, ''));
  const below = all.slice(all.findLastIndex((r) => EDGE.test(r)) + 1, all.findLastIndex(Boolean) + 1);
  const last = below.slice(below.lastIndexOf('') + 1).slice(-4); // a narrow screen breaks the hint
  const hints = [...last, last.join(' ')].flatMap((l) => l.split(/\s+[·•|]\s+/));
  return hints.some((h) => GOES_ON.test(h)) || (hints.some((h) => HINT.test(h)) && below.some((r) => POINTED.test(r)));
}

// Why the app left it to the user, who trusts the project: it names another folder, its words are not known, he pressed a key
// there, or it stood there still after the answer.
export type TrustLeft = 'folder' | 'words' | 'typed' | 'stays';

// A question about the folder that waits for the user. project: his trust in the project answers it. screen: he answers it on
// the screen. left: the same, although he trusts the project.
export type AsksTrust = { of: 'project' } | { of: 'screen' } | { of: 'left'; why: TrustLeft; folder?: string };

// cli: another question of the CLI's own, which the app does not know.
export type StartAsks = AsksTrust | { of: 'cli' };

export interface StartCli {
  size(): { cols: number; rows: number };
  asks(): boolean; // it says that it asks something
  onAsks(asks: StartAsks | null): void; // null: none stands there, or the app is about to answer it
  folder?(): FolderTrust | null; // null: the app may not answer for this folder
  press(key: string): void;
  onAnswer(): void; // the app answered it
}

export class StartScreen {
  private readonly rows: DrawnRows;
  private readonly timer: NodeJS.Timeout;
  private trustAt = 0; // when the question about the folder last stood there
  private open = false; // that question
  private told: StartAsks | null = null;
  private keyFrom = 0; // since when another question stands there
  private keyAt = 0; // and when it last did
  private pressed = false; // the user pressed a key
  private known = new Set<string>(); // what stood there then
  private closed = false;

  // The app may have stood still while the CLI drew: what came in that time is not in the rows yet. So the question about the
  // folder is timed by the looks at it, and one look after a long pause counts like any other.
  private clock = 1;
  private lookedAt = Date.now();
  private later: { at: number; then: () => void }[] = [];

  private touched = false; // the user pressed a key, also one that has not reached the CLI
  private over = false; // answered, or left to the user
  private answeredAt = 0;
  private went = false; // the question, after that
  private openedAt = 0; // when the question stood there first
  private seenAt = 0; // when it could be read last
  private nearAt = 0; // and when it last could be, but for the row below it
  private arrow: { from: number; to: number; at: number } | null = null; // pressed: the screen may not show it yet

  constructor(private readonly cli: StartCli) {
    this.rows = new DrawnRows(() => cli.size());
    this.timer = setInterval(() => this.rows.drawn(() => this.closed || this.look()), LOOK_MS);
    this.timer.unref();
  }

  get trust(): boolean {
    return this.open;
  }

  // Did a question stand there so shortly ago? What the CLI does after the answer takes its own time.
  askedWithin(ms: number): boolean {
    return Date.now() - Math.max(this.trustAt, this.keyAt) < ms;
  }

  // Did the question about the folder stand there? It has told whose the answer is.
  get trustSeen(): boolean {
    return this.trustAt > 0;
  }

  // May the app still answer such a question, now or once the user trusts the project? Then onAsks says who does.
  get mayAnswer(): boolean {
    return !this.over && !!this.cli.folder?.();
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

  // Once it has looked for so long, unless the CLI started or ended before.
  after(ms: number, then: () => void): void {
    this.later.push({ at: this.clock + ms, then });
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
    this.clock += Math.min(now - this.lookedAt, 2 * LOOK_MS);
    this.lookedAt = now;
    const trust = asksTrust(this.rows.lines());
    if (trust) this.trustAt = now;
    if ((trust || this.cli.asks()) && !this.pressed) this.keep();
    if (trust && !this.open) this.openedAt = this.seenAt = this.nearAt = this.clock;
    if (!trust && this.answeredAt) this.went = true; // one that stands there from now on is another
    this.open = trust;
    const asks = trust ? this.answer(this.clock) : this.another(now);
    if (asks?.of !== this.told?.of) {
      this.told = asks;
      this.cli.onAsks(asks);
    }
    const due = this.later.filter((l) => l.at <= this.clock);
    this.later = this.later.filter((l) => l.at > this.clock);
    for (const { then } of due) then();
  }

  // One after the other is one wait for the user.
  private another(now: number): StartAsks | null {
    const there = waitsForKey(this.rows.rows);
    if (!there) this.keyFrom = 0;
    else {
      this.keyFrom ||= now;
      this.keyAt = now;
    }
    const waits = this.told?.of === 'cli' ? now - this.keyAt < GONE_MS : there && now - this.keyFrom >= DRAWN_MS;
    return waits ? { of: 'cli' } : null;
  }

  private answer(now: number): StartAsks | null {
    this.keyFrom = 0;
    if (this.answeredAt && !this.went) {
      if (now - this.answeredAt < TAKES_MS) return null;
      this.went = true;
      return this.left('stays');
    }
    if (this.over) return this.told?.of === 'left' ? this.told : { of: 'screen' };
    const folder = this.cli.folder?.() ?? null;
    if (!folder) return { of: 'screen' };
    const drawn = folderAsked(this.rows.rows, folder);
    const asked = drawn === 'soon' ? null : drawn;
    if (drawn) this.nearAt = now;
    if (asked) this.seenAt = now;
    else if (now - this.nearAt < DRAWN_MS && now - this.seenAt < ROW_MS) return this.told;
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
