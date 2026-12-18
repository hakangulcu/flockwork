import { describe, expect, it } from 'vitest';
import { ImageCache } from './images';

describe('image cache', () => {
  it('loads an image once, frees the least recently used unused ones over the cap, and never one on screen', async () => {
    const revoked: string[] = [];
    let n = 0;
    const cache = new ImageCache(100, { toUrl: () => `blob:${++n}`, revoke: (url) => revoked.push(url) });
    const loads: string[] = [];
    const load = (id: string, size: number) => async () => {
      loads.push(id);
      return { mimeType: 'image/png', data: btoa('x'.repeat(size)) };
    };
    const a = await cache.acquire('a', load('a', 60));
    expect(await cache.acquire('a', load('a', 60))).toBe(a); // the same image twice: one load, one URL
    cache.release('a');
    const b = await cache.acquire('b', load('b', 60));
    expect(revoked).toEqual([]); // a is still on screen once
    cache.release('a'); // now unused, and 120 bytes are over the cap: a goes, b stays
    expect(revoked).toEqual([a]);
    cache.release('b');
    expect(revoked).toEqual([a]); // 60 bytes fit
    await cache.acquire('a', load('a', 60));
    expect(loads).toEqual(['a', 'b', 'a']);
    expect(revoked).toEqual([a, b]);
  });
});
