// Allow works only for what can be read whole: where a request stands, or after "See what" opened all of it.
import { useLayoutEffect, useRef, useState } from 'react';
import { OWN_REQUESTS } from '../../shared/protocol';

// Whether the text of a request (inputText) is all that it asks for. Of any other tool more is to be seen: what it writes,
// or its name.
export const textIsAll = (tool: string): boolean => OWN_REQUESTS.includes(tool) || tool === 'Bash' || tool === 'run_command';

// Whether a text is cut off where it stands: until that is known it counts as cut.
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
