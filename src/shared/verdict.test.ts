import { expect, it } from 'vitest';
import type { MergeState, PullNews, TaskCheck, TaskChecks } from './protocol.js';
import { verdictOf, type Facts } from './verdict.js';

const at = '2026-12-29T11:41:00Z';
const now = Date.parse(at) + 4 * 60_000;
const tests = (x: Partial<TaskCheck> = {}): TaskChecks => ({ failed: 0, kinds: [{ kind: 'test', is: 'passed', at, files: 0, ...x }] });
const git = (step: MergeState['step'], x: object = {}) => ({ step, way: 'merge' as const, ...x });
const blocked = (x: object) => git('blocked', { blocker: { text: 'git is at work in /wt', items: [], fix: '', ask: null, ...x } });
const facts = ({ task, ...x }: Omit<Partial<Facts>, 'task'> & { task?: object } = {}): Facts => ({
  task: { status: 'open', branch: 'task/b', baseBranch: 'main', worktreePath: '/wt', log: [{ at, level: 'info', text: '' }], checks: tests(), ...task } as Facts['task'],
  ...{ coder: 'Coder', asks: { names: [], since: null }, failed: null, cut: null, untrusted: null, works: false, held: null, agentsFailed: 0, stopped: null, unheard: 0, unchecked: null, restedAt: at },
  ...{ merge: git('ready'), clock: () => '11:41 AM', span: (ms: number) => `${ms / 60_000} min`, now },
  ...x,
});
const hub = (x: Partial<PullNews> = {}, checks: Partial<PullNews['checks']> = {}, task: object = {}) =>
  facts({ merge: git('pushed', { way: 'push' }), task: { pull: { repo: 'a/b', number: 212 }, pullNews: { at, failed: null, asks: null, now: true, checks: { count: 12, running: 0, asks: 0, passed: 12, unclear: 0, unread: false, ...checks }, needsReview: false, comments: 0, draft: false, ...x }, ...task } });
const says = (f: Facts) => {
  const { words, sign, button } = verdictOf(f);
  return [words, sign, button && `${button.label}${button.filled ? '' : ' (plain)'}`];
};
const one = { names: ['Coder'], since: now - 240_000 };

// Each stands before all below it: the first that is true counts.
it.each<[string, Facts, string, string | null, string | null]>([
  ['done', facts({ asks: one, task: { status: 'done', worktreePath: null } }), 'Finished 11:41 AM', 'tick', null],
  ['its worktree stays', facts({ task: { status: 'done' } }), 'Finished, its worktree is still there', 'ring', 'Finish again (plain)'],
  ['asks, also behind a merge', facts({ asks: one, task: { merged: { at } }, failed: { name: 'Coder', at, outside: false }, works: true }), 'Coder asks you, 4 min', 'triangle', 'Answer it'],
  ['two ask', facts({ asks: { names: ['Coder', 'Lead'], since: now - 240_000 } }), '2 chats ask you, 4 min', 'triangle', 'Answer it'],
  ['failed', facts({ failed: { name: 'Coder', at, outside: false }, works: true }), 'Coder failed 11:41 AM', 'cross', 'Restart'],
  ['cut off', facts({ cut: { name: 'Coder', at }, untrusted: 'shop' }), 'Coder was cut off 11:41 AM', 'triangle', 'Open the chat'],
  ['not trusted', facts({ untrusted: 'shop', works: true }), 'Not ready: you do not trust shop yet', 'ring', null],
  ['merges', facts({ merge: git('ready', { running: 'merge' }), works: true }), 'Merging into main…', 'dot', 'Cancel (plain)'],
  ['works, also behind a merge', facts({ works: true, task: { merged: { at } }, held: { is: 'limit', says: 'Used up', move: null }, merge: blocked({}) }), 'At work', 'dot', null],
  ['somebody still reads it', facts({ merge: git('waits') }), 'At work', 'dot', null],
  ['git heard that its coder is busy', facts({ merge: blocked({ is: 'busy' }) }), 'At work', 'dot', null],
  ['merged here', facts({ held: { is: 'limit', says: 'Used up', move: null }, task: { merged: { at } } }), 'Merged 11:41 AM', 'tick', 'Finish branch'],
  ['merged there', facts({ merge: git('landed') }), 'Merged', 'tick', 'Finish branch'],
  ['a pull request of before is merged', facts({ merge: git('ready', { at: { head: 'new' } }), task: { pull: { number: 1, merged: 'old' } } }), 'Ready to merge', 'tick', 'Merge into main'],
  ['used up', facts({ held: { is: 'limit', says: 'Used up until 1:41 PM', move: 'Second' }, merge: git('conflict') }), 'Used up until 1:41 PM', 'ring', 'Move to Second (plain)'],
  ['conflicts', facts({ merge: git('conflict'), task: { checks: { failed: 1, kinds: [] } } }), 'Not ready: conflicts with main', 'cross', 'Let Coder resolve it'],
  ['would conflict there', facts({ merge: git('ready', { way: 'push', conflicts: ['a.ts'] }) }), 'Not ready: conflicts with main', 'cross', 'Let Coder resolve it'],
  ['not committed', facts({ merge: blocked({ ask: 'commit', is: 'uncommitted', files: 2 }) }), 'Not ready: 2 files are not committed', 'ring', 'Let Coder commit'],
  ['a failed check, and one file is not committed', facts({ merge: blocked({ ask: 'commit', is: 'uncommitted', files: 1 }), task: { checks: { failed: 1, kinds: [] } } }), 'Not ready: 1 check failed, 1 file is not committed', 'cross', 'Send back…'],
  ['on another branch, and nobody writes the code', facts({ coder: null, merge: blocked({ ask: 'commit' }) }), 'Not ready: its code is on another branch', 'ring', 'Check again (plain)'],
  ['commits there', facts({ merge: blocked({ ask: 'pull' }) }), 'Not ready: GitHub has commits that are not here', 'ring', 'Let Coder merge them'],
  ['in the way', facts({ merge: blocked({ is: 'in the way' }) }), 'Not ready: files in your copy of main are in the way', 'ring', 'Check again (plain)'],
  ['any other', facts({ merge: blocked({}) }), 'Not ready: git is at work in /wt', 'ring', 'Check again (plain)'],
  ['git gave an error', facts({ merge: 'error' }), 'The app cannot say where its branch stands', 'ring', 'Check again (plain)'],
  ['git has not answered', facts({ merge: null, task: { checks: { failed: 1, kinds: [] } } }), 'Finished 11:41 AM', 'ring', null],
  ['nor did a turn end', facts({ merge: null, restedAt: null }), 'Reading its branch…', 'ring', null],
  ['nothing made', facts({ merge: git('empty') }), 'Nothing to merge yet', null, null],
  ['a check failed here, and one there', { ...hub({ failed: { of: '', count: 2, at } }), task: { ...hub({ failed: { of: '', count: 2, at } }).task, checks: { failed: 4, kinds: [] } } }, 'Not ready: 4 checks failed', 'cross', 'Send back…'],
  ['a check failed here, and there not all of them passed', hub({}, { passed: 11, unclear: 1 }, { checks: { failed: 1, kinds: [] } }), 'Not ready: 1 check failed', 'cross', 'Send back…'],
  ['failed there', hub({ failed: { of: '', count: 2, at }, asks: { of: '', by: ['mira-k'], at } }, { running: 3 }), 'Not ready: 2 checks failed on GitHub', 'cross', 'Give to Coder…'],
  ['changes there', hub({ asks: { of: '', by: ['mira-k'], at } }, { running: 3 }), 'Not ready: mira-k asked for changes', 'ring', 'Open on GitHub (plain)'],
  ['changes there, in comments', hub({ asks: { of: '', by: ['mira-k'], at }, comments: 2 }), 'Not ready: mira-k asked for changes', 'ring', 'Give to Coder…'],
  ['runs there', hub({ needsReview: true }, { running: 6, asks: 1, passed: 5 }), 'Waits for GitHub: 5 of 12 checks are done', 'ring', 'Open on GitHub (plain)'],
  ['somebody has to press there', hub({ needsReview: true }, { asks: 2, passed: 10 }), 'Waits for GitHub: 2 checks need somebody there', 'ring', 'Open on GitHub (plain)'],
  ['a review', hub({ needsReview: true }), 'Waits for a review on GitHub', 'ring', 'Open on GitHub (plain)'],
  ['an answer about an earlier commit', hub({ now: false, failed: { of: '', count: 2, at } }), 'Waits for GitHub: no answer yet for the last push', 'ring', 'Open on GitHub (plain)'],
  ['no answer at all', hub({}, {}, { pullNews: undefined }), 'Pull request 212 open, GitHub has not answered', 'ring', 'Open on GitHub (plain)'],
  ['not all read', hub({}, { unread: true }), 'Pull request 212 open, GitHub did not show all of it', 'ring', 'Open on GitHub (plain)'],
  ['one without a result', hub({}, { passed: 11, unclear: 1 }), 'Pull request 212 open, 1 check has no result', 'ring', 'Open on GitHub (plain)'],
  ['all skipped', hub({}, { passed: 0 }), 'Pull request 212 open, no check ran on GitHub', 'ring', 'Open on GitHub (plain)'],
  ['a draft', hub({ draft: true }), 'Pull request 212 is a draft', 'ring', 'Open on GitHub (plain)'],
  ['all is well there', hub(), 'Ready to merge on GitHub', 'tick', 'Open on GitHub'],
  ['well there, and comments', hub({ comments: 4 }), 'Ready to merge on GitHub, 4 open comments on GitHub', 'ring', 'Open on GitHub (plain)'],
  ['its checks passed there, and one failed here', hub({}, {}, { checks: { ...tests({ files: 1 }), failed: 1, partial: true } }), 'Ready to merge on GitHub, 1 check failed on this Mac', 'ring', 'Open on GitHub (plain)'],
  ['what is not known of the tests here counts for nothing there', hub({}, {}, { checks: { failed: 0, kinds: [] } }), 'Ready to merge on GitHub', 'tick', 'Open on GitHub'],
  ['but one that failed here before does', hub({}, {}, { checks: { failed: 0, notAgain: 1, kinds: [] } }), 'Ready to merge on GitHub, 1 failed check was not run again by itself', 'ring', 'Open on GitHub (plain)'],
  ['it has no checks there, and no test ran here', hub({}, { count: 0, passed: 0 }, { checks: { failed: 0, kinds: [] } }), 'Ready to merge on GitHub, no test run was seen', 'ring', 'Open on GitHub (plain)'],
  ['pushed', facts({ merge: git('pushed', { way: 'push' }) }), 'Pushed, no pull request yet', 'ring', 'Open pull request…'],
  ['ready', facts(), 'Ready to merge', 'tick', 'Merge into main'],
  ['ready to push', facts({ merge: git('ready', { way: 'push' }) }), 'Ready to push', 'tick', 'Push branch'],
])('%s', (_, f, words, sign, button) => expect(says(f)).toEqual([words, sign, button]));

it('says "ready" alone only when nothing is open: else the heaviest thing stands behind it, without the tick', () => {
  const all = facts({ agentsFailed: 2, stopped: { name: 'Coder', at }, unheard: 3, unchecked: 'the reports were not checked', task: { checks: { ...tests({ files: 1 }), partial: true } } });
  expect(says(all)).toEqual(['Ready to merge, 2 agents failed', 'ring', 'Merge into main (plain)']);
  expect(verdictOf(all).adds).toEqual(['2 agents failed', 'Coder was stopped', '3 things you may not have heard', '1 file changed after the tests', 'not all of the work was read', 'the reports were not checked']);
  const add = (checks: TaskChecks | undefined) => verdictOf(facts({ task: { checks } })).adds;
  expect([tests({ is: 'running' }), tests({ is: 'unknown' }), tests({ is: 'some' }), tests({ mayChange: true }), { failed: 0, kinds: [] }, undefined].map(add)).toEqual(
    ['tests still run', 'the result of the tests is not known', 'only some tests ran', 'files may have changed after the tests', 'no test run was seen', 'its checks are not read yet'].map((x) => [x]),
  );
  expect(verdictOf(facts({ unread: true })).words).toBe('Ready to merge, its agents are not read yet');
  // Of one that failed before nobody knows how it stands: that weighs, whatever kind it is, and is said once.
  expect(add({ failed: 0, noResult: 1, kinds: tests({ is: 'unknown' }).kinds })).toEqual(['1 check has no result']);
  expect(add({ ...tests(), notAgain: 2 })).toEqual(['2 failed checks were not run again by themselves']);
  // A linter that never proved anything is not a test: it weighs only when it failed.
  expect(add({ failed: 0, kinds: [...tests().kinds, { kind: 'lint', is: 'unknown', at, files: 3 }] })).toEqual([]);
});
