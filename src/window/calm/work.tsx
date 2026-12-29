// One row for each piece of work: its name first, below it what goes on or what came of it, at its right one state. Home draws its
// lists with it. The whole row is one press; what stands in it as a link lies above that. Its sign, WorkSign, is the one of every page.
// No state.
import type { ReactNode } from 'react';
import type { Vendor } from './parts';
import './values.css';
import './work.css';

// Needs him: asks (it stands still for him), failed, ended (with a question that is still open). At work: works. Idle: done, open (a
// result with something he may not have heard; also what only stands still) and stopped (also a new one). unknown: not connected.
export type WorkIs = 'asks' | 'failed' | 'works' | 'done' | 'open' | 'ended' | 'stopped' | 'unknown';
const SAYS: Record<WorkIs, string> = { asks: 'Asks you', failed: 'Failed', works: 'At work', done: 'Finished', open: 'Something is open', ended: 'Ended with a question', stopped: 'Stopped', unknown: 'Not known' };
const LINES: Record<Exclude<WorkIs, 'ended' | 'works'>, string> = {
  asks: 'M6.5 1.4L12.2 11.6H.8Z',
  failed: 'M3.2 3.2L10 10M10 3.2L3.2 10',
  done: 'M2.5 7.2L5.4 10L11 3.6',
  open: 'M10.6 6.6a4 4 0 1 1-8 0a4 4 0 1 1 8 0Z',
  stopped: 'M2.4 6.6H10.8',
  unknown: 'M10.6 6.6a4 4 0 1 1-8 0a4 4 0 1 1 8 0Z',
};

// Never a colour alone. Only who works is lit: a dot in the colour of its model in a ring that breathes, and nothing else on any page
// does. vendor: of who works there; null or missing: a local model, or several of a project together (pieceAtWork and modelAtWork in counts.ts).
export const WorkSign = ({ is, says = SAYS[is], vendor }: { is: WorkIs; says?: string; vendor?: Vendor }) =>
  is === 'ended' || is === 'works' ? (
    <i className="cw-sign" data-is={is} data-by={(is === 'works' && vendor) || undefined} role="img" aria-label={says}>
      {is === 'ended' && '?'}
    </i>
  ) : (
    <svg className="cw-sign" data-is={is} viewBox="0 0 13 13" width="13" height="13" role="img" aria-label={says}>
      <path d={LINES[is]} />
    </svg>
  );

export interface WorkRowProps {
  item: string; // its key on the page
  is: WorkIs;
  says?: string; // what its sign stands for, where that has another word here
  vendor?: Vendor; // whose colour its sign has while it is at work
  name: string; // the task, else the chat. Never cut
  project?: string;
  onProject?(): void;
  state?: ReactNode; // only what the head of its list does not say already: a time, or "Merged 11:41 AM"
  at?: string | null; // when that was
  text?: ReactNode; // what goes on or what came of it
  most?: number; // rows of it, then "…"
  far?: ReactNode; // the third line, only when there is something to say
  job?: boolean; // it stands below the one who leads it, and is smaller (jobRows.tsx)
  lane?: boolean; // he has to act: a frame of its own
  over?: boolean; // of a lane: nothing waits there any more
  dim?: boolean; // he opened it: only its sign and its name get paler
  still?: boolean; // silent or used up: nobody knows that it works, so its ring is white and not quiet
  before?: boolean; // from before: its name is not strong
  lit?: boolean; // it is open at the side
  height?: number; // it is never lower than this
  title?: string;
  onOpen(): void;
  children?: ReactNode; // between the text and the third line
}

export function WorkRow({ item, is, says: sign, vendor, name, project, onProject, state, at, text, most = 2, far, job, lane, over, dim, still, before, lit, height, title, onOpen, children }: WorkRowProps) {
  const says = state && (at ? <time className="cw-state" dateTime={at}>{state}</time> : <span className="cw-state">{state}</span>);
  return (
    <li className="cw-row" data-item={item} data-is={is} data-job={job || undefined} data-lane={lane || undefined} data-over={over || undefined} data-dim={dim || undefined} data-still={still || undefined} data-before={before || undefined} data-lit={lit || undefined} style={height ? { minHeight: height } : undefined}>
      <WorkSign is={is} says={sign} vendor={vendor} />
      <div className="cw-in">
        <div className="cw-top">
          <button type="button" className="cw-name" title={title} onClick={onOpen}>
            {name}
          </button>
          {project && (
            <button type="button" className="cw-project" title={`The map of ${project}`} onClick={onProject}>
              {project}
            </button>
          )}
          {says}
        </div>
        {text && (
          <p className="cw-text" style={{ WebkitLineClamp: most }}>
            {text}
          </p>
        )}
        {children}
        {far && <p className="cw-far">{far}</p>}
      </div>
    </li>
  );
}
