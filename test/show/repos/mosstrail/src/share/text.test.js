import assert from 'node:assert/strict';
import { test } from 'node:test';
import { routeOf } from '../route/route.js';
import { trailOf } from '../trails/trails.js';
import { routeText } from './text.js';

test('one line says what a friend wants to know', () => {
  assert.equal(routeText(routeOf(trailOf('ridge-loop'))), 'Ridge loop: 5.3 km, 230 m up, 1 h 33');
});
