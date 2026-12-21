// How many columns a sign takes. xterm.js knows this as of Unicode 6 (2010): one column for an emoji, where a Mac terminal
// and the CLIs count two, so what stands right of it is drawn in the wrong place.
import type { IUnicodeVersionProvider, Terminal } from '@xterm/xterm';

const NONE = /[\p{Mn}\p{Me}\p{Cf}\u1160-\u11ff]/u;
const WIDE = /[\p{Emoji_Presentation}\u1100-\u115f\u2329\u232a\u2e80-\u303e\u3041-\ua4cf\ua960-\ua97c\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{17000}-\u{18cff}\u{1b000}-\u{1b2ff}\u{1f200}-\u{1f2ff}\u{20000}-\u{3fffd}]/u;
const FLAG = /\p{Regional_Indicator}/u;
const TONE = /\p{Emoji_Modifier}/u;
const PICTURE = /\p{Extended_Pictographic}/u;
const KEY = /[0-9#*]/; // one column, and two with what makes it a keycap
const JOINER = 0x200d;
const AS_PICTURE = 0xfe0f;

const known = new Map<number, 0 | 1 | 2>();

export function widthOf(code: number): 0 | 1 | 2 {
  if (code < 0x300) return code < 32 || (code >= 0x7f && code < 0xa0) ? 0 : 1;
  let width = known.get(code);
  if (width === undefined) {
    const sign = String.fromCodePoint(code);
    // Half a flag is one column, so that a flag is two.
    width = NONE.test(sign) ? 0 : WIDE.test(sign) && !FLAG.test(sign) ? 2 : 1;
    known.set(code, width);
  }
  return width;
}

// What xterm keeps of the sign before: its width, whether it joined, and one of these.
const [PLAIN, JOINS_NEXT, HALF_FLAG, IS_PICTURE, IS_KEY] = [0, 1, 2, 3, 4];

const provider: IUnicodeVersionProvider = {
  version: 'as-drawn',
  wcwidth: widthOf,
  charProperties(code, before) {
    const [kind, room] = [before >> 3, (before >> 1) & 3];
    const sign = String.fromCodePoint(code);
    let width: number = widthOf(code);
    const picture = code >= 0xa9 && PICTURE.test(sign);
    const joins =
      room > 0 && (width === 0 || (kind === JOINS_NEXT && picture) || (kind === IS_PICTURE && TONE.test(sign)) || (kind === HALF_FLAG && FLAG.test(sign)));
    let next = picture ? IS_PICTURE : KEY.test(sign) ? IS_KEY : PLAIN;
    if (joins) {
      const grows = (code === AS_PICTURE && (kind === IS_PICTURE || kind === IS_KEY)) || kind === HALF_FLAG;
      width = grows ? 2 : Math.max(room, width);
      next = code === JOINER ? JOINS_NEXT : kind === HALF_FLAG ? PLAIN : IS_PICTURE === kind || picture ? IS_PICTURE : PLAIN;
    } else if (FLAG.test(sign)) next = HALF_FLAG;
    return (next << 3) | (width << 1) | (joins ? 1 : 0);
  },
};

// The terminal needs allowProposedApi.
export function setWidths(term: Terminal): void {
  term.unicode.register(provider);
  term.unicode.activeVersion = provider.version;
}
