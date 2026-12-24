// A request with all that he must have read before he allows it, and its Allow. Every place that shows a whole request (a card
// of the map, a chat, Home, also in the earlier look) uses these three, so that one rule says when Allow takes a press: useRead
// watches the box that WholeRequest draws, and AllowRead asks it, once more at the press itself.
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { allOf } from '../../shared/request';
import { isRead, readOn, type ReadTo, type Sight } from '../allowGuard';
import { literal } from '../literal';
import { answersTo, underIt } from '../model';
import type { ReadWith } from '../requestAbout';
import { AllowButton, lookedAt } from './AllowButton';
import { ToolInput } from './writePreview';
import './request.css';

export interface Asked {
  tool: string;
  input: unknown;
  about?: ReadWith; // read with it: a change of it makes the request unread
}
// All that he reads of it, as one text: with every field, so that a change of what a file gets is another request too.
export const askedText = ({ tool, input, about }: Asked): string => [tool, allOf(input), about?.place, ...(about?.facts ?? [])].join('\n');

export interface Reading {
  box(el: HTMLDivElement | null): void;
  look(): boolean; // whether it is read, as it stands now
  read: ReadTo | null;
}

// Where the box shows is asked of the screen, so it does not matter what hides it: the edge of the window or of a page that
// scrolls, the open side, a dialog. What lets the mouse through hides it too, and says so with data-covers.
function sightOf(el: HTMLElement, what: string): Sight {
  const { left, top, right, bottom, height } = el.getBoundingClientRect();
  const inset = 4 * (height / el.offsetHeight || 1); // a card of the map is drawn larger or smaller
  const covered = [...document.querySelectorAll('[data-covers]')].some((x) => {
    const r = x.getBoundingClientRect();
    return r.left < right && r.right > left && r.top < bottom && r.bottom > top;
  });
  const shows = (y: number) => !covered && [left + inset, (left + right) / 2, right - inset].every((x) => el.contains(document.elementFromPoint(x, y)));
  return { what, width: el.clientWidth, height: el.clientHeight, full: el.scrollHeight, top: el.scrollTop, above: shows(top + inset), below: shows(bottom - inset) };
}

// asked: null while no whole request is shown.
export function useRead(asked: Asked | null): Reading {
  const what = asked && askedText(asked);
  const [el, box] = useState<HTMLDivElement | null>(null);
  const [read, setRead] = useState<ReadTo | null>(null);
  const last = useRef<ReadTo | null>(null);
  const look = useCallback(() => {
    // Another text is read from its start: he sees that it is another one.
    if (el && last.current && last.current.at.what !== what) el.scrollTop = 0;
    last.current = el && what !== null ? readOn(last.current, sightOf(el, what)) : null;
    setRead(last.current);
    return isRead(last.current);
  }, [el, what]);
  // The map, its page or a new width can move it or wrap it anew without a word, so it is looked at like the buttons.
  useLayoutEffect(() => {
    look();
    return el ? lookedAt(look) : undefined;
  }, [el, look]);
  return { box, look, read };
}

// Whether all of it stands in its box without scrolling, also the foot of its last line. Allow takes a press only once it was in sight too.
export const fits = ({ read }: Reading): boolean => !!read && read.at.full - read.at.height <= 1;

export const About = ({ about, under }: { about: ReadWith; under?: boolean }) => (
  <div className={under ? 'about literal under' : 'about literal'}>
    {[about.place, ...about.facts].filter(Boolean).map((x) => (
      <p key={x}>{literal(x)}</p>
    ))}
  </div>
);

export function UnderIt({ tool, input }: Pick<Asked, 'tool' | 'input'>) {
  const lines = underIt(tool, input);
  return lines.length > 0 && <About under about={{ place: '', facts: lines }} />;
}

// The box scrolls when all of it does not fit; nothing in it folds. first: on a card it shows only its first lines and does not
// scroll, so it is read there only when all of it fits.
export function WholeRequest({ reading, className, first, tool, input, about }: Asked & { reading: Reading; className: string; first?: boolean }) {
  const cut = first && !fits(reading);
  return (
    <div className={first ? `${className} req-first` : className} data-cut={cut || undefined} ref={reading.box} tabIndex={first ? undefined : 0} role="region" aria-label={cut ? 'The first lines of what it asks for' : 'All that it asks for'} onScroll={reading.look}>
      <div>
        {about && <About about={about} />}
        <ToolInput tool={tool} input={input} all />
        <UnderIt tool={tool} input={input} />
      </div>
    </div>
  );
}

export function AllowRead({ reading: { read, look }, tool, input, requestKey, small, onAllow }: { reading: Reading; tool: string; input: unknown; requestKey: string; small?: boolean; onAllow(): void }) {
  return <AllowButton input={input} small={small} says={answersTo(tool).yes} requestKey={`${requestKey} ${read?.turn ?? 0}`} disabled={!isRead(read)} onAllow={() => look() && onAllow()} />;
}
