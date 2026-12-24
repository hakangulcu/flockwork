import { paceOf } from './pace.js';

// Start slowly, end quickly: the pace for each third of a race.
export function racePlan(runs, km) {
  const usual = runs.reduce((sum, r) => sum + paceOf(r), 0) / runs.length;
  return [1.05, 1, 0.95].map((part, i) => ({ until: Math.round((km / 3) * (i + 1) * 10) / 10, pace: usual * part }));
}
