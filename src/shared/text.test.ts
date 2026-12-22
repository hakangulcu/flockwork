import { expect, it } from 'vitest';
import { cutTo, holds, wholeJson } from './text.js';

it.each([
  ['izmir', 'İzmir gezisi'],
  ['İZMİR', 'izmir gezisi'],
  ['ışık', 'IŞIK raporu'],
  ['calişma gun', 'Çalışma, 3. gün'.normalize('NFD')],
  ['öğren', 'OGRENCI'],
])('a filter for "%s" lets "%s" through', (typed, name) => {
  expect([holds(typed)!(name), holds(`${typed} x9`)!(name), holds('  ')]).toEqual([true, false, null]);
});

it('a cut text never ends in the middle of a sign', () => {
  const family = '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}';
  expect([cutTo('abc🚀d', 4), cutTo('abc🚀d', 5), cutTo(`ab${family}c`, 6), cutTo('gu\u0308n', 2), cutTo('short', 9)]).toEqual(['abc', 'abc🚀', 'ab', 'g', 'short']);
  expect(cutTo('🚀'.repeat(50), 71)).toBe('🚀'.repeat(35));
});

it('JSON for a CLI holds no half emoji', () => {
  expect(JSON.parse(wholeJson({ content: ['a\ud83d', 'b 🚀'] }))).toEqual({ content: ['a\ufffd', 'b 🚀'] });
});
