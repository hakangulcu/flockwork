import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { PullChecks, PullReview, PullSaid, Task } from '../../../shared/protocol';
import { clock } from '../../model';
import { OnGitHub } from './OnGitHub';
import { checksLine, commentsLine, gistOf, reviewLines, whenLine } from './pullLines';

const none: PullChecks = { key: 'k', count: 0, passed: 0, skipped: 0, running: 0, cancelled: 0, asks: 0, unclear: 0, unread: 0, failed: [] };
const failed = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `${i}`, name: `c${i}`, page: 'p', how: 'failed' as const }));
const says = (x: Partial<PullChecks>, is: 'last' | 'before' | 'elsewhere' = 'last') => {
  const line = checksLine({ checks: { ...none, ...x }, is });
  return [line.is, line.text];
};

it('says that the checks passed only when all of them ran for what is pushed, and none is missing', () => {
  expect(says({ count: 12, passed: 12 })).toEqual(['good', 'All 12 checks passed on GitHub']);
  expect(says({ count: 12, passed: 9, skipped: 3 })).toEqual(['good', '9 checks passed on GitHub, 3 were skipped']);
  expect(says({ count: 12, passed: 12 }, 'before')).toEqual(['open', 'All 12 checks passed on GitHub, before the last push']);
  expect(says({ count: 12, passed: 11, cancelled: 1 })).toEqual(['open', '11 checks passed on GitHub, 1 was cancelled']);
  expect(says({ count: 3, skipped: 3 })).toEqual(['open', 'All 3 checks were skipped on GitHub']);
  expect(says({ count: 100, passed: 100, unread: 30 })).toEqual(['open', 'None of the 100 checks that the app read failed on GitHub, but there are more']);
  expect(says({ count: 12, passed: 7, running: 5 })).toEqual(['open', 'Checks run on GitHub: 7 of 12 are done']);
  expect(says({ count: 12, passed: 7, running: 4, failed: failed(1) })).toEqual(['bad', '1 check failed on GitHub, 4 still run']);
  expect(says({ count: 12, passed: 10, failed: failed(2) })).toEqual(['bad', '2 of 12 checks failed on GitHub']);
  expect(says({})).toEqual([undefined, 'GitHub has no checks for this commit']);
  expect(says({ unread: 3 })).toEqual([undefined, 'GitHub did not show the checks for this commit']);
});

it('names who approved and who asked for changes, and claims nothing where nobody did', () => {
  const by = (name: string, is: PullReview['is'], before = false): PullReview => ({ by: name, is, before });
  const says = (reviews: PullReview[], x: Partial<Parameters<typeof reviewLines>[0]> = {}) => reviewLines({ reviews, needsReview: false, is: 'last', hidden: [], ...x });
  expect(says([by('mira-k', 'changes'), by('jonas-w', 'approved'), by('ada', 'approved', true)], { needsReview: true })).toEqual([
    { text: 'mira-k asked for changes' },
    { text: 'Approved by jonas-w', is: 'good' },
    { text: 'Approved by ada, before the last push', is: 'open' },
  ]);
  expect(says([])).toEqual([]);
  // GitHub does not know the last push yet: whoever approved did not see it.
  expect(says([by('jonas-w', 'approved'), by('ada', 'approved', true)], { is: 'before' })).toEqual([{ text: 'Approved by jonas-w and ada, before the last push', is: 'open' }]);
  expect(says([by('jonas-w', 'approved')], { is: 'elsewhere' })).toEqual([{ text: 'Approved by jonas-w, for a commit that is not here', is: 'open' }]);
  expect(says([], { hidden: ['reviews'] })).toEqual([{ text: 'GitHub did not show the reviews' }]);
  expect(commentsLine({ comments: [], more: false, hidden: ['comments'] })).toBe('GitHub did not show the comments');
});

it('shows the first words of a comment that say something, and from when an answer is', () => {
  const gist = (text: string) => gistOf({ key: 'k', page: 'p', file: null, line: null, outdated: false, said: [{ by: 'bot', text }], more: 0 });
  expect(gist('<!-- bot:v1\n-->\n\n<details>\n**Round** the last\u202e card')).toBe('Round the last⟨U+202E⟩ card');
  expect(gist('<!-- all of it')).toBe('…');
  const [at, then] = ['2026-12-24T10:00:00Z', '2026-12-24T10:20:00Z'];
  expect(whenLine(at, { at: then })).toBe(`GitHub did not answer at ${clock(then)}. This is from ${clock(at)}.`);
});

it('says in one line which checks failed, and folds the comments, also a single one: the end stays low', () => {
  const checks = { ...none, count: 12, passed: 7, failed: failed(5).map((c, i) => (i ? c : { ...c, how: 'late' as const })) };
  const comments = [{ key: 'c:1', page: 'p', file: 'a.ts', line: 4, outdated: false, more: 0, said: [{ by: 'mira-k', text: 'One cent gets lost.' }] }];
  const said: PullSaid = { at: '2026-12-24T10:00:00Z', draft: false, commit: 'h', is: 'before', checks, reviews: [{ by: 'mira-k', is: 'changes', before: false }], needsReview: false, comments, more: true, hidden: [] };
  const html = renderToStaticMarkup(createElement(OnGitHub, { t: { id: 't' } as Task, said, late: null, why: null, run: async () => {} }));
  const text = html.replace(/<\/div>/g, '\n').replace(/<[^>]+>/g, '');
  expect(text).toContain('5 of 12 checks failed on GitHub, before the last push: c0, c1, c2 and 2 more\n');
  expect(html).toContain('title="Ran out of time. Open it on GitHub"'); // that it ran out of time is no longer in the line
  expect(text).toContain('mira-k asked for changes, before the last push\nAt least 1 open comment');
  expect(text).not.toContain('One cent gets lost.');
});
