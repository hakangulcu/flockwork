// The edge between two panels: drag it, or use the arrow keys, to resize; a double click brings the usual size back.
// It sits on the edge of the panel it resizes, so dragging away from the panel makes it bigger.
import { useEffect, useRef } from 'react';
import { dragBegins, dragEnds, type Limits } from '../state/sizes';

const STARTS = 3; // px: less is a press with a hand that is not still
export function Splitter(props: {
  edge: 'top' | 'left' | 'right';
  at?: number; // px from the left, where it stands beside its panel and not in it
  label: string;
  size: number; // as shown now
  limits: Limits;
  onSize(size: number | null): void; // null: the usual size
}) {
  const { edge, size, limits, onSize } = props;
  const top = edge === 'top';
  const right = edge === 'right';
  const drag = useRef<{ from: number; size: number; next: number; frame: number } | null>(null);
  // Where the window has no room for the size that he chose, a smaller one shows: it takes the place of his only when he moves the edge.
  const to = (n: number) => {
    const next = Math.round(Math.min(limits.max, Math.max(limits.min, n)));
    if (next !== size) onSize(next);
  };
  const end = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    cancelAnimationFrame(d.frame);
    if (d.next !== d.size) to(d.next);
    requestAnimationFrame(dragEnds); // once it has its last size
  };
  useEffect(() => () => void (drag.current && dragEnds()), []); // it went away in the middle of a drag
  return (
    <div
      className={`split ${edge}`}
      style={props.at === undefined ? undefined : { left: props.at }}
      role="separator"
      tabIndex={0}
      aria-label={props.label}
      aria-orientation={top ? 'horizontal' : 'vertical'}
      aria-valuenow={size}
      aria-valuemin={limits.min}
      aria-valuemax={limits.max}
      title="Drag to resize. Double-click for the usual size."
      onPointerDown={(e) => {
        if (e.button) return;
        e.currentTarget.setPointerCapture(e.pointerId); // the drag, and the click that ends it, stay with this edge
        dragBegins();
        drag.current = { from: top ? e.clientY : e.clientX, size, next: size, frame: 0 };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const by = right ? e.clientX - d.from : d.from - (top ? e.clientY : e.clientX);
        if (d.next === d.size && Math.abs(by) < STARTS) return;
        d.next = d.size + by;
        // Once per frame: the map lays itself out again for every new size.
        cancelAnimationFrame(d.frame);
        d.frame = requestAnimationFrame(() => to(d.next));
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={() => onSize(null)}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 80 : 20;
        const next = {
          [top ? 'ArrowUp' : right ? 'ArrowRight' : 'ArrowLeft']: size + step,
          [top ? 'ArrowDown' : right ? 'ArrowLeft' : 'ArrowRight']: size - step,
          Home: limits.min,
          End: limits.max,
        }[e.key];
        if (next === undefined) return;
        e.preventDefault();
        to(next);
      }}
    />
  );
}
