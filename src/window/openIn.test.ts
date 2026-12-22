import { expect, it } from 'vitest';
import type { OpenWith, WindowCommandBody } from '../shared/protocol';
import { openLines } from './openIn';

it('offers only what is there, and sends an id and a kind but no path or address', () => {
  const sent: WindowCommandBody[] = [];
  const run = async (body: WindowCommandBody) => void sent.push(body);
  const w: OpenWith = { editors: [{ id: 'zed', name: 'Zed' }], terminals: [], editor: 'zed', terminal: null };
  const lines = openLines(w, run, { taskId: 't1' }, '/Users/me/app', 'https://github.com/me/app');
  expect(lines.map((x) => x.label)).toEqual(['Open in Zed', 'Show in Finder', 'Open on GitHub']);
  for (const x of lines) x.onPick();
  expect(sent).toEqual(['editor', 'finder', 'github'].map((what) => ({ type: 'open_in', of: { taskId: 't1' }, what })));
  // After Finish the worktree is gone, the branch is not.
  expect(openLines(w, run, { taskId: 't1' }, null, 'https://github.com/me/app').map((x) => x.label)).toEqual(['Open on GitHub']);
});
