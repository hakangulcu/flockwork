// Whether a text is cut off where it stands: until that is known it counts as cut. Allow works only for what can be read.
import { useLayoutEffect, useRef, useState } from 'react';

export function useCut<T extends HTMLElement>(text: string) {
  const ref = useRef<T>(null);
  const [cut, setCut] = useState(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return setCut(true);
    const look = () => setCut(el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1);
    look();
    const ro = new ResizeObserver(look);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text]);
  return [ref, cut] as const;
}
