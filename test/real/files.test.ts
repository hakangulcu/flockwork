// How the real test (npm run real-test) reads what Claude wrote down of subagents in the background: invented lines, in the
// shape and order of the CLI's own.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { saidIn } from './check.js';
import { claudeSessions } from './files.js';

const text = (lines: object[]) => lines.map((l, i) => JSON.stringify({ uuid: `u${i}`, timestamp: `${i}`, ...l })).join('\n');
// An account's folder, whose chats work in that same folder, and the folder of their files.
function account(): [root: string, dir: string] {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'orch-real-test-')));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  return [root, dir];
}
function session(lines: object[]) {
  const [root, dir] = account();
  writeFileSync(path.join(dir, 's.jsonl'), text(lines));
  return claudeSessions(root, [root], [root])[0]!;
}
function read(lines: object[]) {
  const s = session(lines);
  return { end: s.end, wakes: s.wakes.map((w) => [w.at, w.order]), prompts: s.prompts.length };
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

it('a chat that moved has only its own lines, though since 2.1.357 its file does not name the one it came from', () => {
  const [root, dir] = account();
  const old = [user('Order L1. Read it.'), { type: 'assistant', error: 'rate_limit', message: { model: '<synthetic>', content: [{ type: 'text', text: 'You have hit your limit' }] } }];
  writeFileSync(path.join(dir, 'z-old.jsonl'), text(old));
  writeFileSync(path.join(dir, 'a-new.jsonl'), text([...old, user('Order L1. Read it.'), says('A train is late.')]));
  const all = claudeSessions(root, [root], [root]).map((s) => [s.sessionId, s.prompts.map((p) => p.at), s.end]);
  expect(all).toEqual([['a-new', ['2'], 'answer'], ['z-old', ['0'], 'limit']]);
});

it('an answer is all that the chat said from some text on to the end of its turn, also after a question that came in the middle', () => {
  const s = session([user('What is a route?'), says('I look.'), says('A name and points.'), user('And the hour?\n[From the app] This question came in the middle of your turn.'), says('I told the scout.'), user('Thanks.'), says('Bye.')]);
  for (const answer of ['A name and points.\n\nI told the scout.', 'I look.\n\nA name and points.\n\nI told the scout.', 'I told the scout.', 'Bye.']) expect([answer, saidIn(s, answer)]).toEqual([answer, true]);
  // Another order, a part missing at the end, in the middle or inside a text, words of the next turn, other words.
  for (const answer of ['I told the scout.\n\nA name and points.', 'A name and points.', 'I look.\n\nI told the scout.', 'told the scout.', 'I told the scout.\n\nBye.', 'A name.']) expect([answer, saidIn(s, answer)]).toEqual([answer, false]);
});

it('an agent that the user interrupted was stopped, and one whose file just ends was not', () => {
  const [root, dir] = account();
  const agents = path.join(dir, 's/subagents');
  mkdirSync(agents, { recursive: true });
  writeFileSync(path.join(dir, 's.jsonl'), text(started));
  for (const [id, last] of [['a1', user('[Request interrupted by user]')], ['a2', user('its result')], ['a3', says('12')]] as const) {
    writeFileSync(path.join(agents, `agent-${id}.meta.json`), JSON.stringify({ toolUseId: id, description: id }));
    writeFileSync(path.join(agents, `agent-${id}.jsonl`), text([user('Count them.'), last]));
  }
  expect(claudeSessions(root, [root], [root])[0]!.agents.map((a) => [a.id, a.end])).toEqual([['a1', 'stopped'], ['a2', 'cut'], ['a3', 'answer']]);
});
