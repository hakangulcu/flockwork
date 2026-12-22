// What the demo's tasks would bring into their base: three files, or eighty for the crowd's task.
import type { FileDiff, MergeChanges, MergeFile } from '../../shared/protocol';

const few: MergeFile[] = [
  { path: 'src/theme.ts', kind: 'changed', from: null, lines: { added: 2, removed: 1 } },
  { path: 'src/theme tokens.ts', kind: 'new', from: null, lines: { added: 3, removed: 0 } },
  { path: 'assets/dark-preview.png', kind: 'new', from: null, lines: null },
];
const KINDS: MergeFile['kind'][] = ['changed', 'changed', 'new', 'renamed', 'deleted'];
const many: MergeFile[] = Array.from({ length: 80 }, (_, i) => {
  const kind = KINDS[i % KINDS.length]!;
  const path = `src/screens/settings/section-${String(i + 1).padStart(2, '0')}/SettingsSectionView.tsx`;
  return { path, kind, from: kind === 'renamed' ? path.replace('settings/', 'preferences/') : null, lines: { added: kind === 'deleted' ? 0 : 60, removed: kind === 'new' ? 0 : 60 } };
});

// The tasks of ?task=… have a story of their own (task-days.ts).
const REFUNDS: MergeFile[] = [
  { path: 'docs/refunds.md', kind: 'changed', from: null, lines: { added: 1, removed: 0 } },
  { path: 'src/refunds/split.ts', kind: 'changed', from: null, lines: { added: 3, removed: 2 } },
  { path: 'test/split.test.ts', kind: 'new', from: null, lines: { added: 3, removed: 0 } },
];
const filesOf = (branch: string) => (branch === 'task/settings-redesign' || branch === 'task/many' ? many : branch === 'task/ready' ? REFUNDS : few);

export function demoChanges(branch: string): MergeChanges {
  const files = filesOf(branch);
  const commits = files === REFUNDS ? ['Split a refund over all cards of an order', 'Tests for two cards', 'Say in the docs which card comes first'] : ['Fix disabled button contrast in dark mode', 'Wire theme toggle to localStorage', 'Add dark mode colour tokens'];
  if (files === many) commits.push('Move the sections into their own folders', 'Start the new settings screen');
  const sum = (side: 'added' | 'removed') => files.reduce((n, f) => n + (f.lines?.[side] ?? 0), 0);
  return { commits, commitCount: files === many ? 17 : 3, files, fileCount: files.length, added: sum('added'), removed: sum('removed') };
}

export function demoDiff(branch: string, path: string): FileDiff {
  const file = filesOf(branch).find((f) => f.path === path);
  if (!file?.lines) throw new Error(`${path} has no lines to show.`);
  const { added, removed } = file.lines;
  const line = (sign: string) => (_: unknown, i: number) => `${sign}  const tone${i + 1} = ${sign === '-' ? "'#6b7280'" : 'tokens.disabledText'};`;
  const lines = [...Array.from({ length: removed }, line('-')), ...Array.from({ length: added }, line('+'))];
  if (file.kind === 'changed') lines.unshift(' export function buttonTheme(mode: ThemeMode) {');
  return { path, created: file.kind === 'new', hunks: [{ oldStart: 1, newStart: 1, lines }], truncated: false };
}
