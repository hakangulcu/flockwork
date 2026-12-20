// What a CLI asks its terminal (where is the cursor, which colours, what can you do), and the terminal's answers. Every
// view of a screen is a terminal and answers by itself: these tell which answer belongs to a question.

type Kind = 'R' | 'n' | 'c' | 'y' | 'u' | 't' | 'osc' | 'dcs' | 'apc';

const ASKS: [RegExp, Kind][] = [
  [/^\x1b\[\??6n$/, 'R'],
  [/^\x1b\[(?:5|\?996)n$/, 'n'],
  [/^\x1b\[>?0?c$/, 'c'],
  [/^\x1b\[(?:>0?q|=0?c)$/, 'dcs'],
  [/^\x1b\[\??\d+\$p$/, 'y'],
  [/^\x1b\[\?u$/, 'u'],
  [/^\x1b\[(?:1[1-9]|2[01])(?:;\d)?t$/, 't'],
  [/^\x1b\]/, 'osc'],
  [/^\x1bP/, 'dcs'],
  [/^\x1b_/, 'apc'],
];
// Any of them, also in the middle of a picture.
const QUESTION =
  /\x1b\[(?:\??6n|5n|\?996n|[>=]?0?c|>0?q|\??\d+\$p|\?u|(?:1[1-9]|2[01])(?:;\d)?t)|\x1b\](?:\d+;)+\?(?:;(?:\d+;)*\?)*(?:\x07|\x1b\\)|\x1bP[$+]q[^\x1b]*\x1b\\|\x1b_G(?=[^\x1b;]*a=q)[^\x1b]*\x1b\\/g;

const ANSWERS: [RegExp, Kind][] = [
  [/^\x1b\[\??\d+;\d+(?:;\d+)?R$/, 'R'],
  [/^\x1b\[(?:\d|\?997;\d)n$/, 'n'],
  [/^\x1b\[[?>][\d;]*c$/, 'c'],
  [/^\x1b\[\??[\d;]+\$y$/, 'y'],
  [/^\x1b\[\?\d*u$/, 'u'],
  [/^\x1b\[[\d;]+t$/, 't'],
  [/^\x1b\]/, 'osc'],
  [/^\x1bP/, 'dcs'],
  [/^\x1b_/, 'apc'],
];
const REPORT = /^\x1b\[(?:\?997;\d+n|48;[\d;:]+t)$/; // sent unasked too: the theme or the size changed
const F3 = /^\x1b\[1;(?:[2-9]|1[0-6])R$/; // with Shift, Option or Ctrl it looks like a cursor's place

const kindOf = (of: [RegExp, Kind][], text: string): Kind | null => of.find(([form]) => form.test(text))?.[1] ?? null;

// What a drawn text asks, in order. One that asks for several colours gets an answer for each.
export function questionsIn(drawn: string): Kind[] {
  return [...drawn.matchAll(QUESTION)].flatMap(([q]) => {
    const kind = kindOf(ASKS, q);
    return kind ? Array<Kind>(kind === 'osc' ? q.split('?').length - 1 : 1).fill(kind) : [];
  });
}

// The same picture, for a terminal that must not answer what was asked before it showed it.
export const withoutQuestions = (drawn: string): string => drawn.replace(QUESTION, '');

const WAIT_MS = 10_000; // a CLI has given up on an answer by then

// What a CLI asked one view, and still waits for; and what the view's terminal answers by itself though it was not asked.
export class Asked {
  private open: { kind: Kind; at: number }[] = [];
  private others: { kind: Kind; at: number }[] = [];

  add(kinds: Kind[]): void {
    for (const kind of kinds) this.open.push({ kind, at: Date.now() });
  }

  // Asked of another view: this one's terminal answers it all the same.
  heard(kinds: Kind[]): void {
    for (const kind of kinds) this.others.push({ kind, at: Date.now() });
  }

  // May this go to the CLI? Only an answer it waits for, once; what is no answer may always.
  passes(sent: string, leads: boolean): boolean {
    const kind = kindOf(ANSWERS, sent);
    if (!kind) return true;
    const take = (from: { kind: Kind; at: number }[]): boolean => {
      const i = from.findIndex((q) => q.kind === kind && Date.now() - q.at < WAIT_MS);
      if (i >= 0) from.splice(0, i + 1); // older ones had their answers, or none come
      return i >= 0;
    };
    if (take(this.open)) return true;
    if (take(this.others)) return false;
    return F3.test(sent) || (leads && REPORT.test(sent));
  }
}
