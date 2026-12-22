import { afterEach, expect, it, vi } from 'vitest';
import { clock, dayClock } from './times.js';

afterEach(() => vi.unstubAllEnvs());

it('writes times as the window does, in English, with the day when it is not today', () => {
  const now = new Date(2026, 11, 22, 15).getTime();
  const at = (days: number) => new Date(2026, 11, 22 - days, 4, 5).getTime();
  const all = () => [clock(at(0), now), clock(at(1), now), clock(at(7), now), dayClock(at(-3))].map((x) => x.replace(/\s/g, ' '));
  vi.stubEnv('ORCHESTRATOR_TIMES', 'en-BE-u-hc-h23');
  expect(all()).toEqual(['04:05', 'Mon 04:05', '15 Dec, 04:05', 'Fri 04:05']);
  vi.stubEnv('ORCHESTRATOR_TIMES', 'en-US-u-hc-h12');
  expect(all()).toEqual(['4:05 AM', 'Mon 4:05 AM', 'Dec 15, 4:05 AM', 'Fri 4:05 AM']);
});
