// A request with all that he must have read before he allows it, and its Allow. Every place that shows a whole request (a card
// of the map, the foot of a chat, Home) uses these three together, so that one rule says when Allow takes a press: useRead
// watches the box that WholeRequest draws, and AllowRead asks it, once more at the press itself.
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isRead, readOn, type ReadTo, type Sight } from '../allowGuard';
import { literal } from '../literal';
import { inputText } from '../model';
import type { ReadWith } from '../requestAbout';
import { AllowButton, lookedAt } from './AllowButton';
import { ToolInput } from './writePreview';
import './request.css';

export interface Asked {
  tool: string;
  input: unknown;
  about?: ReadWith; // read with it: a change of it makes the request unread
}
// All that he reads of it, as one text.
export const askedText = ({ tool, input, about }: Asked): string => [tool, inputText(tool, input), about?.place, ...(about?.facts ?? [])].join('\n');

export interface Reading {
  box(el: HTMLDivElement | null): void;
  look(): boolean; // whether it is read, as it stands now
  read: ReadTo | null;
}

// What cuts it off: the map, the page of Home, a list. The bars of the app lie beside these.
function cuttersOf(el: HTMLElement): HTMLElement[] {
  const all: HTMLElement[] = [];
  for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) if (getComputedStyle(up).overflowY !== 'visible') all.push(up);
  return all;
}
function sightOf(el: HTMLElement, cutters: readonly HTMLElement[], what: string): Sight {
  const cuts = cutters.map((x) => x.getBoundingClientRect());
  const { left, top, right, bottom, height } = el.getBoundingClientRect();
  const by = height / el.offsetHeight || 1; // a card of the map is drawn larger or smaller
  const [from, to] = [Math.max(0, ...cuts.map((r) => r.top)), Math.min(innerHeight, ...cuts.map((r) => r.bottom))];
  const beside = left < Math.max(0, ...cuts.map((r) => r.left)) - 1 || right > Math.min(innerWidth, ...cuts.map((r) => r.right)) + 1; // its lines are cut
  return { what, width: el.clientWidth, height: el.clientHeight, full: el.scrollHeight, top: el.scrollTop, over: beside ? Infinity : Math.max(0, (from - top) / by), under: beside ? Infinity : Math.max(0, (bottom - to) / by) };
}

// asked: null while no whole request is shown.
export function useRead(asked: Asked | null): Reading {
  const what = asked && askedText(asked);
  const [el, box] = useState<HTMLDivElement | null>(null);
  const [read, setRead] = useState<ReadTo | null>(null);
  const last = useRef<ReadTo | null>(null);
  const cutters = useMemo(() => (el ? cuttersOf(el) : []), [el]);
  const look = useCallback(() => {
    // Another text is read from its start: he sees that it is another one.
    if (el && last.current && last.current.at.what !== what) el.scrollTop = 0;
    last.current = el && what !== null ? readOn(last.current, sightOf(el, cutters, what)) : null;
    setRead(last.current);
    return isRead(last.current);
  }, [el, cutters, what]);
  // The map, its page or a new width can move it or wrap it anew without a word, so it is looked at like the buttons.
  useLayoutEffect(() => {
    look();
    return el ? lookedAt(look) : undefined;
  }, [el, look]);
  return { box, look, read };
}

// Whether all of it stands in its box without scrolling. Allow takes a press only once it was in sight too.
export const fits = ({ read }: Reading): boolean => !!read && read.at.full - read.at.height < 8;

export const About = ({ about }: { about: ReadWith }) => (
  <div className="about literal">
    {[about.place, ...about.facts].filter(Boolean).map((x) => (
      <p key={x}>{literal(x)}</p>
    ))}
  </div>
);

// The box scrolls when all of it does not fit; nothing in it folds. first: on a card it shows only its first lines and does not
// scroll, so it is read there only when all of it fits.
export function WholeRequest({ reading, className, first, tool, input, about }: Asked & { reading: Reading; className: string; first?: boolean }) {
  const cut = first && !fits(reading);
  return (
    <div className={first ? `${className} req-first` : className} data-cut={cut || undefined} ref={reading.box} tabIndex={first ? undefined : 0} role="region" aria-label={cut ? 'The first lines of what it asks for' : 'All that it asks for'} onScroll={reading.look}>
      <div>
        {about && <About about={about} />}
        <ToolInput tool={tool} input={input} all />
      </div>
    </div>
  );
}

export function AllowRead({ reading: { read, look }, requestKey, onAllow }: { reading: Reading; requestKey: string; onAllow(): void }) {
  return <AllowButton requestKey={`${requestKey} ${read?.turn ?? 0}`} disabled={!isRead(read)} onAllow={() => look() && onAllow()} />;
}
