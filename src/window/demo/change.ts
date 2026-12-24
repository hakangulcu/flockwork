// The change of one task that is worth reading (?task=ready): refunds over two cards. Files of every kind, a line that is longer
// than any window, and prices of 5,000 lines, of which the engine sends the first 2,000. Every name in it is made up.
import type { FileDiff, MergeFile } from '../../shared/protocol';

const SENT_LINES = 2000; // adapters/diff.ts
const split = `@@ 1 1
 import type { Order, Payment, Refund } from '../order';
-import { round } from '../money';
+import { cents, type Cents } from '../money';
 
 // Which card gets how much back.
-export function splitRefund(order: Order, amount: number): Refund[] {
-  const card = order.payments[0];
-  if (!card) throw new Error('This order has no payment.');
-  return [{ card: card.id, amount: round(amount) }];
+export function splitRefund(order: Order, amount: Cents): Refund[] {
+  const paid = order.payments.filter((p) => p.state === 'captured').sort(byTime);
+  if (!paid.length) throw new Error('This order has no payment.');
+
+  const refunds: Refund[] = [];
+  let left = amount;
+  for (const p of paid) {
+    const back = Math.min(left, p.amount - p.refunded);
+    if (back <= 0) continue;
+    refunds.push({ card: p.card, amount: cents(back) });
+    left -= back;
+  }
+  return refunds;
 }
 
+const byTime = (a: Payment, b: Payment) => a.capturedAt.localeCompare(b.capturedAt);
+
 // What the shop sees in the list of its refunds.
 export function describe(refunds: readonly Refund[]): string {
@@ 41 52
   const names = refunds.map((r) => r.card);
-  return names[0] ?? 'no card';
+  if (names.length < 2) return names[0] ?? 'no card';
+  return \`\${names.slice(0, -1).join(', ')} and \${names.at(-1)}\`;
 }
 
 export function total(refunds: readonly Refund[]): number {
-  return refunds.reduce((sum, r) => sum + r.amount, 0);
+  return refunds.reduce((sum, r) => cents(sum + r.amount), cents(0));
 }`;
const test = `@@ 0 1
+import { expect, it } from 'vitest';
+import { splitRefund } from '../src/refunds/split';
+
+const order = (...amounts: number[]) => ({ payments: amounts.map((amount, i) => ({ card: \`card-\${i + 1}\`, amount, refunded: 0, state: 'captured', capturedAt: \`2026-03-0\${i + 1}\` })) });
+
+it('gives the money back to the card that was charged first', () => {
+  expect(splitRefund(order(3000, 2000), 2500)).toEqual([{ card: 'card-1', amount: 2500 }]);
+});
+
+it('goes on with the next card when the first one is used up', () => {
+  expect(splitRefund(order(3000, 2000), 4500)).toEqual([{ card: 'card-1', amount: 3000 }, { card: 'card-2', amount: 1500 }]);
+});`;
const docs = `@@ 12 12
 ## Orders paid with several cards
 
-Only the first card gets money back.
+The card that was charged first gets its money back first. What is left goes to the next one, so that no card gets more than it paid.
 
 A refund cannot be taken back.`;
const old = `@@ 1 0
-// The earlier way: everything goes to one card.
-export const refundOneCard = (id: string, amount: number) => ({ card: id, amount });
-
-export const canRefund = (amount: number) => amount > 0;`;
const moved = `@@ 3 3
 export interface Payment {
-  id: string;
+  card: string;
   amount: number;
+  refunded: number;
+  state: 'open' | 'captured' | 'failed';
+  capturedAt: string;
 }`;
const prices = ['@@ 0 1', '+sku,price,currency,since', ...Array.from({ length: 4999 }, (_, i) => `+A-${String(i + 1).padStart(5, '0')},${((i * 37) % 9000) / 100 + 5},EUR,2026-0${(i % 9) + 1}-01`)].join('\n');

const FILES: [Pick<MergeFile, 'path' | 'kind'> & { from?: string }, string | null][] = [
  [{ path: 'docs/refund-flow.png', kind: 'new' }, null],
  [{ path: 'docs/refunds.md', kind: 'changed' }, docs],
  [{ path: 'src/order.ts', kind: 'renamed', from: 'src/orders/types.ts' }, moved],
  [{ path: 'src/refunds/one-card.ts', kind: 'deleted' }, old],
  [{ path: 'src/refunds/split.ts', kind: 'changed' }, split],
  [{ path: 'test/prices.csv', kind: 'new' }, prices],
  [{ path: 'test/split.test.ts', kind: 'new' }, test],
];
const count = (text: string, sign: string) => text.split('\n').filter((l) => l.startsWith(sign)).length;
export const REFUNDS: MergeFile[] = FILES.map(([f, text]) => ({ from: null, ...f, lines: text === null ? null : { added: count(text, '+'), removed: count(text, '-') } }));

export function refundDiff(path: string): FileDiff | null {
  const found = FILES.find(([f]) => f.path === path);
  if (!found?.[1]) return null;
  const hunks: FileDiff['hunks'] = [];
  for (const line of found[1].split('\n')) {
    const head = /^@@ (\d+) (\d+)$/.exec(line);
    if (head) hunks.push({ oldStart: Number(head[1]), newStart: Number(head[2]), lines: [] });
    else hunks.at(-1)!.lines.push(line);
  }
  const truncated = hunks[0]!.lines.length > SENT_LINES;
  if (truncated) hunks[0]!.lines.length = SENT_LINES;
  return { path, created: found[0].kind === 'new', hunks, truncated };
}
