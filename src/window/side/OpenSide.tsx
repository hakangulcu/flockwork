// What stands at the right of a page: one thing, near. The same frame for all: who, what, where, then its body, then what he can
// do now. It lies over the page's right edge, so that nothing of the page moves when it opens.
import type { ReactNode } from 'react';
import { clampSize, type Limits } from '../state/sizes';
import { Splitter } from '../components/Splitter';
import './side.css';

export const SIDE = 700; // 80 columns of a terminal, or a good line of text
export const sideRoom = (width: number): Limits => ({ min: Math.min(SIDE, width), max: Math.max(Math.min(SIDE, width), width - 320) });
export const sideWide = (wanted: unknown, width: number): number => clampSize(wanted, SIDE, sideRoom(width));

export function Frame({ name, width, room, onWidth, head, children }: { name: string; width: number; room: Limits; onWidth(width: number | null): void; head: ReactNode; children?: ReactNode }) {
  return (
    <aside className="c-side" style={{ width }} aria-label={name}>
      <Splitter edge="left" label="Width of what is open" size={width} limits={room} onSize={onWidth} />
      <header>{head}</header>
      {children}
    </aside>
  );
}
