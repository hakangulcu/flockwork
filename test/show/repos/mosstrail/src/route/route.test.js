import assert from 'node:assert/strict';
import { test } from 'node:test';
import { trailOf } from '../trails/trails.js';
import { climbOf, lengthOf, routeOf } from './route.js';
import { hoursInWords, hoursOf } from './time.js';

test('a route has a length and a climb', () => {
  const route = routeOf(trailOf('ridge-loop'));
  assert.equal(lengthOf(route).toFixed(1), '5.3');
  assert.equal(climbOf(route), 230);
});

test('a part of a route is shorter', () => {
  const trail = trailOf('ridge-loop');
  assert.ok(lengthOf(routeOf(trail, 0, 2)) < lengthOf(routeOf(trail)));
});

test('a climb takes time', () => {
  assert.equal(hoursInWords(hoursOf(routeOf(trailOf('ridge-loop')))), '1 h 33');
});
