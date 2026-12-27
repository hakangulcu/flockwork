// Whether a list that grows at its end stays there. Only the user's own scrolling leaves the end: a row that grows later (an
// image that loads) or the browser's scroll anchoring also scroll the box, and must not. The browser tells of a scroll one frame
// late, and a new row may be drawn before that: so the wheel or key itself lets go, and each drawing looks where the view is.
export interface Box {
  scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}

const WAIT = 300; // ms for the first step up to show after a wheel or key

export class Follow {
  current = true; // at the end: new rows keep the view there
  dragging = false;
  private off: (() => number) | null = null; // the line that he came for, until he does something
  private at = -Infinity; // when the user last scrolled
  private last = 0; // where the view was when last looked at
  private timer: ReturnType<typeof setTimeout> | undefined; // let go, and no step up seen yet

  // again: draws once more, to go to the end after a wheel or key that did not scroll this box (a list in a row, a short chat).
  constructor(private readonly again: () => void) {}

  // The user turned the wheel or pressed a key; up: towards older rows. True when that let go of the end.
  touched(up: boolean): boolean {
    this.at = performance.now();
    const first = up && this.current;
    if (!first && !(up && this.timer)) return false;
    this.leave();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.current = true;
      this.again();
    }, WAIT);
    return first;
  }
  get coming(): boolean {
    return !!this.off;
  }
  leave(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.current = false;
  }
  to(b: Box, y: number): void {
    b.scrollTop = y;
    this.last = b.scrollTop;
  }
  // He came for a line. off: how far it stands below the place where it should be. Rows get their height late, some after a second or
  // more: so each drawing puts it back, and a view that is at the end meanwhile does not stay there for that.
  come(b: Box, off: () => number): void {
    this.leave();
    this.off = off;
    this.drawn(b);
  }
  // He scrolls or presses something: from now on the view is his, and at the end it follows.
  his(b: Box): void {
    if (!this.off) return;
    this.off = null;
    if (gap(b) <= 1) this.current = true;
  }
  // After each drawing.
  drawn(b: Box): void {
    if (this.off) {
      const by = this.off();
      if (Math.abs(by) >= 1) this.to(b, b.scrollTop + by);
      return;
    }
    if (this.current && this.up(b)) this.leave();
    if (this.current) this.to(b, b.scrollHeight);
  }
  // The browser told of a scroll, whoever made it.
  scrolled(b: Box): void {
    const [left, up, down] = [gap(b), this.up(b), b.scrollTop > this.last];
    this.last = b.scrollTop;
    if (this.off) return;
    if (up) this.leave();
    else if (!this.timer && (left <= 1 || (left < 40 && down && this.user()))) this.current = true;
  }
  private user(): boolean {
    return this.dragging || performance.now() - this.at < 600;
  }
  private up(b: Box): boolean {
    return this.user() && b.scrollTop < this.last && gap(b) > 1;
  }
}

const gap = (b: Box): number => b.scrollHeight - b.scrollTop - b.clientHeight;
