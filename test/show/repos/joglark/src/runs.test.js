import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runs } from '../data/runs.js';
import { paceInWords, paceOf } from './pace.js';
import { racePlan } from './race.js';
import { restAfter } from './rest.js';

test('says a pace in words', () => {
  assert.equal(paceInWords(paceOf(runs[0])), '7:20 a kilometre');
});

test('gives a day off after hard runs', () => {
  assert.equal(restAfter(runs), 0);
  assert.equal(restAfter(runs.slice(0, 4)), 1);
  assert.equal(restAfter(runs.slice(0, 5)), 2);
});

test('a race starts slowly and ends quickly', () => {
  const [first, , last] = racePlan(runs, 10);
  assert.ok(first.pace > last.pace);
  assert.equal(last.until, 10);
});
