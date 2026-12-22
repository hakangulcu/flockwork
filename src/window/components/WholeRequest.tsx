// A request with all that he must have read before he allows it, and its Allow. Every place that shows a whole request (a card
// of the map, the foot of a chat, Home) uses these three together, so that one rule says when Allow takes a press: useRead
// watches the box that WholeRequest draws, and AllowRead asks it, once more at the press itself.
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { readOn, type ReadTo } from '../allowGuard';
import { literal } from '../literal';
import { inputText } from '../model';
import type { ReadWith } from '../requestAbout';
import { AllowButton } from './AllowButton';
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

// asked: null while no whole request is shown.
export function useRead(asked: Asked | null): Reading {
  const what = asked && askedText(asked);
  const [el, box] = useState<HTMLDivElement | null>(null);
  const [read, setRead] = useState<ReadTo | null>(null);
  const last = useRef<ReadTo | null>(null);
  const look = useCallback(() => {
    last.current = el && what !== null ? readOn(last.current, { what, width: el.clientWidth, height: el.clientHeight, full: el.scrollHeight, top: el.scrollTop }) : null;
    setRead(last.current);
    return !!last.current?.end;
  }, [el, what]);
  // The box can keep its size while its text wraps anew, so both are watched.
  useLayoutEffect(() => {
    look();
    if (!el) return;
    const ro = new ResizeObserver(look);
    ro.observe(el);
    ro.observe(el.firstElementChild!);
    return () => ro.disconnect();
  }, [el, look]);
  return { box, look, read };
}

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
  const cut = first && !reading.read?.end;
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
  return <AllowButton requestKey={`${requestKey} ${read?.turn ?? 0}`} disabled={!read?.end} onAllow={() => look() && onAllow()} />;
}
