// The sign in front of a claim: a tick only where it is certain, a cross, a ring where nothing proves it, a question mark where
// it ran and its result is not known. Never a colour alone.
import type { Is } from './words';

const RING = 'M10.6 6.6a4 4 0 1 1-8 0a4 4 0 1 1 8 0Z';
const PATHS: Record<Is, string> = { good: 'M2.5 7.2L5.4 10L11 3.6', bad: 'M3.2 3.2L10 10M10 3.2L3.2 10', open: RING, waits: RING, unknown: 'M4 4.6C4 2.9 5.1 2 6.6 2S9.2 3 9.2 4.4C9.2 6.3 6.6 6.3 6.6 8.2M6.6 11V11.1' };
const SAYS: Record<Is, string> = { good: 'Certain', bad: 'Failed', open: 'Not proven', unknown: 'Not known', waits: 'Waits for you' };

export const Mark = ({ is }: { is: Is }) => (
  <svg className="t-mark" data-is={is} viewBox="0 0 13 13" width="13" height="13" role="img" aria-label={SAYS[is]}>
    <path d={PATHS[is]} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
