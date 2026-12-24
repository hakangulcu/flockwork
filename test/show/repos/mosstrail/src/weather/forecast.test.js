import assert from 'node:assert/strict';
import { test } from 'node:test';
import { forecast } from '../../data/forecast.js';
import { rainAt, rainInWords } from './forecast.js';

test('says what the forecast has for an hour', () => {
  assert.equal(rainInWords(rainAt(forecast, 8.5)), 'dry');
  assert.equal(rainInWords(rainAt(forecast, 13)), 'rain');
});

test('does not guess an hour that is not there', () => {
  assert.equal(rainInWords(rainAt(forecast, 23)), 'not known');
});
