import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Follow } from './follow';

// A box as the browser has it: the place is kept inside the content, and its scroll event comes with the next frame.
function chat() {
  let [top, height] = [0, 2000];
  const b = {
    clientHeight: 500,
    get scrollHeight() {
      return height;
    },
    get scrollTop() {
      return top;
    },
    set scrollTop(y: number) {
      top = Math.max(0, Math.min(y, height - 500));
    },
  };
  const follow = new Follow(() => follow.drawn(b));
  let told = -1;
  const frame = () => {
    vi.advanceTimersByTime(16);
    if (told !== top) follow.scrolled(b);
    told = top;
  };
  const line = (px = 60) => {
    height += px;
    follow.drawn(b);
  };
  const turn = (by: number) => {
    follow.touched(by < 0);
    b.scrollTop += by;
  };
  follow.drawn(b);
  frame();
  return { b, follow, frame, line, turn, end: () => height - 500 };
}

describe('a chat that writes while the user scrolls', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it.each(['the line first', 'the wheel first'])('one turn up and a new line in the same frame: the text goes where the wheel puts it, %s', (order) => {
    const { b, frame, line, turn } = chat();
    if (order === 'the line first') line();
    const from = b.scrollTop;
    turn(-300);
    if (order === 'the wheel first') line();
    frame();
    line();
    frame();
    expect(b.scrollTop).toBe(from - 300);
  });

  it('small steps of a trackpad leave the end too', () => {
    const { b, frame, line, turn } = chat();
    const from = b.scrollTop;
    for (let i = 0; i < 5; i++) {
      turn(-3);
      frame();
      line();
      frame();
    }
    expect(b.scrollTop).toBe(from - 15);
    vi.advanceTimersByTime(2000);
    line();
    expect(b.scrollTop).toBe(from - 15);
  });

  it('PageUp, which the browser spreads over frames: a new line before its first step does not hold it back', () => {
    const { b, follow, frame, line } = chat();
    const from = b.scrollTop;
    follow.touched(true);
    line();
    frame();
    for (let i = 0; i < 8; i++) {
      b.scrollTop -= 50;
      line();
      frame();
    }
    expect(b.scrollTop).toBe(from - 400);
  });

  it('a wheel that moved something else, as a list in the chat, keeps the view at the end', () => {
    const { b, follow, frame, line, end } = chat();
    follow.touched(true);
    line();
    frame();
    vi.advanceTimersByTime(1000);
    expect(b.scrollTop).toBe(end());
    line();
    expect(b.scrollTop).toBe(end());
  });

  it('back at the end, by the wheel or in one go, it follows again', () => {
    const { b, frame, line, turn, end } = chat();
    for (const back of [() => turn(280), () => (b.scrollTop = b.scrollHeight)]) {
      turn(-300);
      frame();
      vi.advanceTimersByTime(1000);
      back();
      frame();
      line();
      frame();
      expect(b.scrollTop).toBe(end());
    }
  });
});
