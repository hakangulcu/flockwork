// Whether a text is cut off where it stands: until that is known it counts as cut. Allow works only for what can be read.
import { useLayoutEffect, useState } from 'react';

// Another element can take its place ("See what", "Less"), so it is the element that is watched. One that is gone or hidden
// has no width and counts as cut; so does an inline one: give the ref to a box.
export function useCut<T extends HTMLElement>(text: string) {
  const [el, ref] = useState<T | null>(null);
  const [cut, setCut] = useState(true);
  useLayoutEffect(() => {
    if (!el) return setCut(true);
    const look = () => setCut(!el.clientWidth || el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1);
    look();
    const ro = new ResizeObserver(look);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el, text]);
  return [ref, cut] as const;
}
