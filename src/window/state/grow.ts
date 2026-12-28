// The text and the space around it grow with the window: 14 px, 16 from 2,000 px on, 19 from 3,400. The whole page is zoomed, as
// ⌘+ does it, so that the map, the menus and a CLI's real screen measure in the same pixels as before. The user's own ⌘+ and
// ⌘− come on top of it, and ⌘0 takes away only those.
import { read, write } from './sizes';

export const growth = (width: number): number => (width >= 3400 ? 19 / 14 : width >= 2000 ? 16 / 14 : 1);

export interface Zoomed {
  own: number; // the user's part of it
  is: number; // all of it
}

// now: what the page is zoomed to. Something else than `was` comes from the user, but not right after a load (fresh): then
// the page can say 1 for a moment.
export function zoomFor(was: Zoomed | null, now: number, width: number, fresh = false): Zoomed {
  const own = !was ? now : fresh || Math.abs(now - was.is) < 0.005 ? was.own : now === 1 ? 1 : (now * was.own) / was.is;
  return { own, is: own * growth(width) };
}

// How wide the window is. The browser tells its outer size a moment after the inner one: until they agree, the inner one is right.
// Else a window that gets wide at once is drawn twice, and a CLI's screen in it gets two new sizes.
export const wideNow = (inner: number, zoom: number, outer: number): number => (Math.abs(inner * zoom - outer) < 4 ? outer : Math.round(inner * zoom));

const KEY = 'zoom:own';

// A zoom changes the inner size of the window, never the outer one, and tells the page as a new size does.
// data-grown: the window's width has a part in the zoom, whatever the user's own is (look.css: --frame).
export function growWithWindow(page: { zoom(): number; setZoom(to: number): void }): void {
  const kept = read(KEY);
  let at: Zoomed | null = typeof kept === 'number' && kept > 0 ? { own: kept, is: page.zoom() } : null;
  const look = () => {
    const now = page.zoom();
    const width = wideNow(innerWidth, now, outerWidth);
    const next = zoomFor(at, now, width, performance.now() < 1000);
    document.documentElement.toggleAttribute('data-grown', growth(width) > 1);
    if (next.own !== at?.own) write(KEY, next.own);
    if (Math.abs(next.is - now) >= 0.005) page.setZoom(next.is);
    at = next;
  };
  // The outer size is told a moment after the inner one.
  let late: ReturnType<typeof setTimeout> | undefined;
  addEventListener('resize', () => {
    look();
    clearTimeout(late);
    late = setTimeout(look, 100);
  });
  look();
}
