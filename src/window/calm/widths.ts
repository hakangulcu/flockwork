// How wide the places of a page are that shows work in rows: three columns, two, or one. The side lies over the right of the page,
// so the page is laid out for it from the start, and what he looks at stands still when he opens something. Pure.

export interface Widths {
  columns: 1 | 2 | 3;
  first: number; // of the left column, and of the middle one
  last: number; // of the right one, where there are three
  gap: number;
  under: boolean; // the side is open and takes the room of the second column: that stands below the first
}
export const EDGE = 32;
const MOST = 660;
const ONE = 1000; // a page less wide than this has one column

// size: of the page. side: the width that the side has, open or not. covered: what it takes now.
export function widthsOf(size: number, side: number, covered: number): Widths {
  if (size < ONE) return { columns: 1, first: Math.max(0, size - covered - 2 * EDGE), last: 0, gap: 0, under: false };
  const half = Math.floor((size - side - 112) / 2);
  const first = Math.min(MOST, half);
  const last = Math.min(MOST, size - 2 * EDGE - 2 * 56 - 2 * first);
  if (half >= 440 && last >= 360) return { columns: 3, first, last, gap: 56, under: false };
  const two = Math.floor((size - 2 * EDGE - 48) / 2);
  return { columns: 2, first: covered ? Math.min(two, size - covered - 2 * EDGE) : two, last: 0, gap: 48, under: covered > 0 };
}
