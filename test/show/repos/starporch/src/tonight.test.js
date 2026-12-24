import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stars } from '../data/stars.js';
import { placeOf } from './sky.js';
import { tonight } from './tonight.js';

const LAT = 50;

test('a star stands highest in the south when its hour has come', () => {
  const { height, direction } = placeOf({ ra: 14.26, dec: 19.2 }, LAT, 14.26);
  assert.equal(height.toFixed(1), '59.2');
  assert.equal(direction.toFixed(0), '180');
});

test('shows what is up, the brightest first', () => {
  assert.deepEqual(tonight(stars, LAT, 15).map((s) => s.name), ['Arcturus', 'Vega', 'Capella', 'Altair', 'Spica', 'Deneb']);
});
