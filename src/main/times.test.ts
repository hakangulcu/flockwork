import { expect, it } from 'vitest';
import { timesOf } from './times.js';

it.each([
  ['en-US', false, false, 'en-US-u-hc-h12'],
  ['en-US@rg=bezzzz', false, false, 'en-BE-u-hc-h23'], // English, region Belgium: Chromium alone says 12 hours
  ['tr_TR', false, false, 'en-TR-u-hc-h23'],
  ['en-US', true, false, 'en-US-u-hc-h23'], // the switch in System Settings
  ['de', false, true, 'en-DE-u-hc-h12'],
  ['', false, false, 'en'],
])('writes times as a Mac set to %s does (24 h on: %s, 12 h on: %s)', (locale, on24, on12, times) => {
  expect(timesOf(locale, on24, on12)).toBe(times);
});
