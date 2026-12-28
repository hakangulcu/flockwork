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
    follow.his(b);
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

  it('a line that he came for near the end stays where he sees it, however late the rows around it get their height, until he scrolls', () => {
    const { b, follow, frame, line, turn, end } = chat();
    let at = 1600; // where the line begins, as far as the heights are known: no room for it at the top yet, the view stands at the end
    follow.come(b, () => at - b.scrollTop);
    frame();
    expect(b.scrollTop).toBe(1500);
    at = 1700;
    line(400); // rows above it, after a second
    frame();
    expect(b.scrollTop).toBe(1700);
    line(300); // the last one
    frame();
    expect(b.scrollTop).toBe(1700);
    turn(-50);
    frame();
    at = 1900;
    line(200);
    expect(b.scrollTop).toBe(1650);
    // He came to the last words and does something else there, as writing an answer: from then on it follows as any chat at its end.
    at = end();
    follow.come(b, () => at - b.scrollTop);
    frame();
    follow.his(b);
    line();
    expect(b.scrollTop).toBe(end());
  });
});
