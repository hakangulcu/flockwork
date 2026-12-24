import { expect, it } from 'vitest';
import { whatGoes } from './Found';

it('removes from History only what stood there at the first press, and nothing once the search is another one', () => {
  const asks = { ids: ['a', 'b', 'c'], filter: 'queue' };
  expect(whatGoes(asks, 'queue', ['a', 'b', 'c'])).toEqual(['a', 'b', 'c']);
  expect(whatGoes(asks, 'queue', ['new', 'a', 'c'])).toEqual(['a', 'c']); // one closed meanwhile, and one left the list
  expect(whatGoes(asks, 'queues', ['a', 'b', 'c'])).toEqual([]);
  expect(whatGoes(asks, '', ['a', 'b', 'c', 'd'])).toEqual([]);
});
