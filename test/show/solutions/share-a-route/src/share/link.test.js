import assert from 'node:assert/strict';
import { test } from 'node:test';
import { routeOf } from '../route/route.js';
import { allTrails, trailOf } from '../trails/trails.js';
import { linkOf, routeOfLink } from './link.js';

test('a friend opens the same route', () => {
  for (const trail of allTrails()) {
    const { name, points } = routeOfLink(linkOf(routeOf(trail)));
    assert.equal(name, trail.name);
    points.forEach((p, i) => p.forEach((n, k) => assert.ok(Math.abs(n - trail.points[i][k]) < 0.001)));
  }
});

test('a broken link opens nothing', () => {
  assert.equal(routeOfLink(linkOf(routeOf(trailOf('fox-hill'))).slice(0, -4)), null);
  assert.equal(routeOfLink('https://example.com'), null);
});
