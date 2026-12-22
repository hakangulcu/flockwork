// Where the user looks from. It is set at once (the hand) or glides (a key, a click), and whatever comes next takes over from
// where the map stands at that moment. It asks for frames only while it is on its way.
import { step, type View } from '../view';

export interface Clock {
  frame(f: (now: number) => void): number;
  cancel(id: number): void;
}
const SCREEN: Clock = { frame: (f) => requestAnimationFrame(f), cancel: (id) => cancelAnimationFrame(id) };

export const GLIDE = 320; // ms
export const ease = (q: number) => (q >= 1 ? 1 : 1 - (1 - q) ** 3);

export class Camera {
  private going: { to: View; frame: number; end: (arrived: boolean) => void } | null = null;

  constructor(
    public view: View,
    private readonly shown: (v: View) => void,
    private readonly clock: Clock = SCREEN,
  ) {}

  // Where it will stand: two presses of a key are two steps, however fast they come.
  get goal(): View {
    return this.going?.to ?? this.view;
  }

  stop(): void {
    const was = this.going;
    this.going = null;
    if (!was) return;
    this.clock.cancel(was.frame);
    was.end(false);
  }

  put(v: View): void {
    this.stop();
    this.show(v);
  }

  // true: it arrived. false: something else took over.
  glide(to: View, ms = GLIDE): Promise<boolean> {
    this.stop();
    const from = this.view;
    if (ms <= 0 || (from.scale === to.scale && from.tx === to.tx && from.ty === to.ty)) {
      this.show(to);
      return Promise.resolve(true);
    }
    return new Promise((end) => {
      let start: number | null = null;
      const on = (now: number) => {
        start ??= now;
        const q = (now - start) / ms;
        if (q >= 1) this.going = null;
        else going.frame = this.clock.frame(on);
        this.show(step(from, to, ease(q)));
        if (q >= 1) end(true);
      };
      const going = { to, frame: this.clock.frame(on), end };
      this.going = going;
    });
  }

  private show(v: View): void {
    this.view = v;
    this.shown(v);
  }
}
