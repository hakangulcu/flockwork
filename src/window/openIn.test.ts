import { expect, it } from 'vitest';
import type { OpenWith, WindowCommandBody } from '../shared/protocol';
import { fileLine, openLines, withOpen } from './openIn';

it('offers only what is there, and sends an id and a kind but no path or address', () => {
  const sent: WindowCommandBody[] = [];
  const run = async (body: WindowCommandBody) => void sent.push(body);
  const w: OpenWith = { editors: [{ id: 'zed', name: 'Zed' }], terminals: [], editor: 'zed', terminal: null };
  const lines = openLines(w, run, { taskId: 't1' }, '/Users/me/app', 'https://github.com/me/app');
  expect(lines.map((x) => x.label)).toEqual(['Open in Zed', 'Show in Finder', 'Open on GitHub']);
  for (const x of lines) x.onPick();
  expect(sent).toEqual(['editor', 'finder', 'github'].map((what) => ({ type: 'open_in', of: { taskId: 't1' }, what })));
  const file = { at: { head: 'a', base: 'b' }, no: 3 };
  const label = (name: string) => fileLine(w, run, 't1', name, file)!.label;
  expect(['src/a.ts', 'app.code-workspace', 'Package.swift'].map(label)).toEqual(['Open in Zed', 'Show in Finder', 'Show in Finder']);
  // After Finish the worktree is gone, the branch is not.
  expect(openLines(w, run, { taskId: 't1' }, null, 'https://github.com/me/app').map((x) => x.label)).toEqual(['Open on GitHub']);
});

it('leaves the other lines of the menu in their place when the page of the branch comes later', () => {
  const w: OpenWith = { editors: [], terminals: [], editor: null, terminal: null };
  const items = ['Stop everyone', 'Finish branch'].map((label) => ({ label, onPick() {} }));
  const at = (link: string | null, folder: string | null = '/x') => withOpen(items, openLines(w, async () => null, { taskId: 't1' }, folder, link)).findIndex((x) => x !== 'line' && x.label === 'Stop everyone');
  expect(at('https://github.com/me/app')).toBe(at(null));
  expect(at(null, null)).toBe(at(null));
});
