// What the demo's tasks would bring into their base: three files, or eighty for the crowd's task.
import type { FileDiff, MergeChanges, MergeFile } from '../../shared/protocol';

const few: MergeFile[] = [
  { path: 'src/checkout/totals.ts', kind: 'changed', from: null, lines: { added: 2, removed: 1 } },
  { path: 'src/checkout/rounding rules.ts', kind: 'new', from: null, lines: { added: 3, removed: 0 } },
  { path: 'assets/receipt.png', kind: 'new', from: null, lines: null },
];
const KINDS: MergeFile['kind'][] = ['changed', 'changed', 'new', 'renamed', 'deleted'];
const many: MergeFile[] = Array.from({ length: 80 }, (_, i) => {
  const kind = KINDS[i % KINDS.length]!;
  const path = `src/screens/settings/section-${String(i + 1).padStart(2, '0')}/SettingsSectionView.tsx`;
  return { path, kind, from: kind === 'renamed' ? path.replace('settings/', 'preferences/') : null, lines: { added: kind === 'deleted' ? 0 : 60, removed: kind === 'new' ? 0 : 60 } };
});

const filesOf = (branch: string) => (branch === 'task/settings-redesign' ? many : few);

export function demoChanges(branch: string): MergeChanges {
  const files = filesOf(branch);
  const commits = ['Show the rounded total on the receipt', 'Keep the amount in cents', 'Round once per order'];
  if (files === many) commits.push('Move the sections into their own folders', 'Start the new settings screen');
  const sum = (side: 'added' | 'removed') => files.reduce((n, f) => n + (f.lines?.[side] ?? 0), 0);
  return { commits, commitCount: files === many ? 17 : 3, files, fileCount: files.length, added: sum('added'), removed: sum('removed') };
}

export function demoDiff(branch: string, path: string): FileDiff {
  const file = filesOf(branch).find((f) => f.path === path);
  if (!file?.lines) throw new Error(`${path} has no lines to show.`);
  const { added, removed } = file.lines;
  const line = (sign: string) => (_: unknown, i: number) => `${sign}  const total${i + 1} = ${sign === '-' ? 'amount * 100' : 'toCents(amount)'};`;
  const lines = [...Array.from({ length: removed }, line('-')), ...Array.from({ length: added }, line('+'))];
  if (file.kind === 'changed') lines.unshift(' export function total(amount: number) {');
  return { path, created: file.kind === 'new', hunks: [{ oldStart: 1, newStart: 1, lines }], truncated: false };
}
