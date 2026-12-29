// The jobs of agents as rows below the chat that leads them, on Home and in All projects, and nowhere else there. Only to look at: a job
// has no button, and it is no chat. The rows are those of work.tsx, smaller. Which there are and in what turn: jobs.ts.
import { Fragment, useEffect, useLayoutEffect, useReducer, useRef, type ReactNode, type RefObject } from 'react';
import { moreFinished, type JobNow } from '../../shared/jobs';
import { Icon } from '../components/icons';
import { clock } from '../model';
import { dayOf } from '../projects/columns';
import { useSession } from '../state/session';
import { JOB_SIGN, jobSays, jobsWords, shownOf, type JobsShown } from './jobs';
import { lasted, type Vendor } from './parts';
import { WorkRow } from './work';

const age = (j: JobNow, now: number): string => (j.at && now - Date.parse(j.at) >= 60_000 ? lasted(now - Date.parse(j.at)) : '');
// At the right of its name.
function stateOf(j: JobNow, now: number): ReactNode {
  if (j.is === 'asks') return ['Asks you', age(j, now)].filter(Boolean).join(', ');
  const at = j.at ? dayOf(j.at, now, clock) : '';
  if (j.is === 'works') return at && `Since ${at.replace(/^Yesterday/, 'yesterday')}`;
  if (j.is !== 'finished') return j.word;
  return j.pull?.url ? (
    <>
      <b>{j.pull.text}</b>
      {at}
    </>
  ) : (
    at
  );
}

const LOOKS = 60_000; // a pointer that has not moved for so long lies there, but nobody looks
const PLACES = '.hn-first,.hn-results,.hn-before,.pj-col'; // what stands below each other there moves together

// Whether he points at the place that this stands in. When he leaves it, it is drawn anew.
function useHeld(box: RefObject<HTMLElement | null>): () => boolean {
  const at = useRef(0);
  const [, look] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const place = box.current?.closest(PLACES);
    if (!place) return;
    const over = () => void (at.current = Date.now());
    const leaves = () => ((at.current = 0), look());
    place.addEventListener('pointermove', over, { passive: true });
    place.addEventListener('pointerleave', leaves);
    return () => {
      place.removeEventListener('pointermove', over);
      place.removeEventListener('pointerleave', leaves);
    };
  }, [box]);
  return () => Date.now() - at.current < LOOKS;
}

const Fold = ({ open, onTurn, children }: { open: boolean; onTurn(open: boolean): void; children: ReactNode }) => (
  <button type="button" className="cw-fold" aria-expanded={open} onClick={() => onTurn(!open)}>
    <Icon name="chevron" />
    {children}
  </button>
);
// How all of them stand, in one line that opens them. In a lane it is the last one, and they open below that.
export const JobsFold = ({ jobs, open, onTurn }: { jobs: readonly JobNow[]; open: boolean; onTurn(open: boolean): void }) => (
  <Fold open={open} onTurn={onTurn}>
    {jobsWords(jobs).map((x, i) => (
      <Fragment key={i}>
        <span>
          {i > 0 && ' · '}
          {x.says}
        </span>
        {x.bad && <em>{x.bad}</em>}
      </Fragment>
    ))}
  </Fold>
);

export interface JobRowsProps {
  of: string; // the piece of the one who leads them
  jobs: readonly JobNow[] | undefined;
  vendor?: Vendor; // of the one who leads them: the colour of those at work
  shut?: boolean; // who leads them is at rest: one line says how they stand, and opens them in place
  keeps?: boolean; // it never gets lower: a lane stands below it
  now: number;
  lit: string | null; // the job that is open at the side
  over?: string | null; // that he points at elsewhere
  onOpen(j: JobNow): void;
}
export const JobRows = (props: JobRowsProps) => (props.jobs?.length ? <Rows {...props} jobs={props.jobs} /> : null);

function Rows({ of, jobs, vendor, shut, keeps, now, lit, over, onOpen }: JobRowsProps & { jobs: readonly JobNow[] }) {
  const box = useRef<HTMLLIElement>(null);
  const [open, setOpen] = useSession(`jobs:${of}`, false);
  const [all, setAll] = useSession(`jobs:${of}:done`, false);
  const held = useHeld(box);
  const was = useRef<JobsShown | null>(null);
  const shown = shownOf(jobs, was.current, held());
  const { rows, behind } = shown;
  const tallest = useRef(0);
  useLayoutEffect(() => {
    was.current = shown;
    if (keeps) tallest.current = Math.max(tallest.current, box.current!.offsetHeight);
  });
  const row = (j: JobNow, tall: boolean) => (
    <WorkRow key={j.key} job item={j.key} is={JOB_SIGN[j.is]} vendor={vendor} says={jobSays(j)} name={j.name} state={stateOf(j, now)} at={j.at} text={tall && (j.does || ' ')} most={1} title={[j.name, j.does, j.branch && `On the branch ${j.branch}`].filter(Boolean).join('\n')} lit={lit === j.key || over === j.key} onOpen={() => onOpen(j)} />
  );
  return (
    <li className="cw-jobs" ref={box} style={keeps && tallest.current ? { minHeight: tallest.current } : undefined}>
      <ul>
        {shut && <li data-item={`jobs:${of}`}><JobsFold jobs={jobs} open={open} onTurn={setOpen} /></li>}
        {(!shut || open) && (
          <>
            {rows.map((r) => row(r.job, r.tall))}
            {behind.length > 0 && <li data-item={`jobs:${of}:done`}><Fold open={all} onTurn={(on) => ((tallest.current = 0), setAll(on))}><span>{moreFinished(behind)}</span></Fold></li>}
            {all && behind.map((j) => row(j, false))}
          </>
        )}
      </ul>
    </li>
  );
}
