// How the real test (npm run real-test) reads what Claude wrote down of subagents in the background: invented lines, in the
// shape and order of the CLI's own.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { claudeSessions } from './files.js';

function read(lines: object[]) {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'orch-real-test-')));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 's.jsonl'), lines.map((l, i) => JSON.stringify({ uuid: `u${i}`, timestamp: `${i}`, ...l })).join('\n'));
  const [s] = claudeSessions(root, [root], [root]);
  return { end: s!.end, wakes: s!.wakes.map((w) => [w.at, w.order]), prompts: s!.prompts.length };
}
const user = (content: string, more: object = {}) => ({ type: 'user', message: { role: 'user', content }, ...more });
const says = (text: string) => ({ type: 'assistant', message: { id: text, model: 'm', content: [{ type: 'text', text }], stop_reason: 'end_turn' } });
const report = (id: string) => `<agent-message from="${id}">\n[Subagent hand-back] It has 3 lines.\n</agent-message>`;
const handback = (id: string) => user(`Another Claude session sent a message:\n${report(id)}`, { isMeta: true, origin: { kind: 'peer', from: id, handback: true } });
const notice = (id: string) => user(`<task-notification>\n<task-id>${id}</task-id>\n</task-notification>`, { origin: { kind: 'task-notification' } });
const inTurn = (prompt: string, commandMode: string) => ({ type: 'attachment', attachment: { type: 'queued_command', prompt, commandMode } });
const started = [user('Order S4. Start them.'), says('They work.')];

it('a report is a turn once, and the notice that the CLI answers by itself neither wakes the chat nor cuts it', () => {
  expect(read([...started, handback('a1'), says('waiting'), notice('a1'), handback('a2'), says('6'), notice('a2')])).toEqual({ end: 'answer', wakes: [['2', 'S4'], ['5', 'S4']], prompts: 1 });
  // Two that one reply answers, and one that a turn had read before its notice came.
  expect(read([...started, handback('a1'), notice('a1'), handback('a2'), says('6'), notice('a2')])).toMatchObject({ end: 'answer', wakes: [['2', 'S4']] });
  expect(read([...started, handback('a1'), inTurn(report('a2'), 'prompt'), says('6'), notice('a1'), notice('a2')])).toMatchObject({ end: 'answer', wakes: [['2', 'S4']] });
  expect(read([...started, handback('a1')])).toMatchObject({ end: 'cut' });
});

it('before 2.1.354 the notice itself was the report', () => {
  expect(read([...started, notice('a1'), says('waiting'), notice('a2'), says('6')])).toMatchObject({ end: 'answer', wakes: [['2', 'S4'], ['4', 'S4']] });
  expect(read([...started, notice('a1')])).toMatchObject({ end: 'cut' });
});
