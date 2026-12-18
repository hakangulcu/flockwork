import { describe, expect, it } from 'vitest';
import { LOG_HEIGHT, SIDE_WIDTH, clampSize, logLimits, sideLimits } from './sizes';

describe('panel sizes', () => {
  it('a chosen size shows as far as the window has room, and a broken one as the usual size', () => {
    expect(clampSize(500, LOG_HEIGHT, logLimits(800))).toBe(500);
    for (const body of [380, 500, 800]) {
      const shown = clampSize(5000, LOG_HEIGHT, logLimits(body));
      expect(shown).toBeGreaterThan(100);
      expect(body - shown, `map in a body of ${body}`).toBeGreaterThanOrEqual(150);
    }
    expect(clampSize(1, LOG_HEIGHT, logLimits(800))).toBeGreaterThan(60); // its header and a message stay readable
    for (const broken of [null, 'wide', Number.NaN, {}]) expect(clampSize(broken, LOG_HEIGHT, logLimits(800))).toBe(LOG_HEIGHT);
  });

  it('the side panel leaves a strip of the map at every window width, also with a size from a bigger window', () => {
    for (const width of [480, 640, 860, 861, 900, 1080, 1081, 1440]) {
      const tree = width > 860 ? 246 : 0; // hidden below that
      expect(width - tree - clampSize(5000, SIDE_WIDTH, sideLimits(width)), `map left at ${width}`).toBeGreaterThanOrEqual(120);
    }
    expect(clampSize(5000, SIDE_WIDTH, sideLimits(320))).toBe(300); // only the panel's own minimum wins over the map
    expect(clampSize(10, SIDE_WIDTH, sideLimits(1440))).toBeGreaterThanOrEqual(280);
  });
});
