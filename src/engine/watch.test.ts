import { expect, it } from 'vitest';
import type { TranscriptItem } from '../shared/protocol.js';
import { watchedWords } from '../shared/watched.js';
import { Watch } from './watch.js';

const MIN = 60_000;
const START = Date.parse('2026-12-28T09:00:00.000Z');

// One chat, with a clock that goes on by a second with each line.
function chat(watch = new Watch(), id = 'c', home = '/repo') {
  let [now, seq, calls] = [START, 0, 0];
  const line = (item: TranscriptItem) => watch.line({ chatId: id, seq: ++seq, at: new Date((now += 1_000)).toISOString(), item }, home);
  const call = (name: string, input: unknown, by: string | null = null) => {
    line({ type: 'tool_call', callId: `call-${id}-${++calls}`, name, input, subagentOf: by });
    return `call-${id}-${calls}`;
  };
  const back = (callId: string, ok: boolean, text = '', more: object = {}) => line({ type: 'tool_result', callId, ok, text, ...(ok ? {} : { exitCode: 2 }), ...more });
  const agent = (callId: string, status: 'started' | 'done' | 'failed', more: object = {}) => line({ type: 'subagent', callId, status, description: '', agentId: `id-${callId}`, ...more });
  return {
    watch, line, call, back, agent,
    user: () => (line({ type: 'user_text', text: 'Go on', from: 'user' }), watch.stands(id, 'works')),
    ends: () => (line({ type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null }), watch.stands(id, 'ended')),
    bash: (command: string, ok = true, text = '', by: string | null = null, input: object = {}) => back(call('Bash', { command, ...input }, by), ok, text),
    edit: (file: string, was: string, now_: string, by: string | null = null) => {
      const callId = call('Edit', { file_path: file, old_string: was, new_string: now_ }, by);
      back(callId, true, 'Edited', by ? {} : { diffs: [{ path: file, created: false, truncated: false, hunks: [{ oldStart: 1, newStart: 1, lines: [...was.split('\n').map((l) => `-${l}`), ...now_.split('\n').map((l) => `+${l}`)] }] }] });
    },
    starts: (description: string, by: string | null = null) => {
      const callId = call('Agent', { description, prompt: 'Do it' }, by);
      agent(callId, 'started');
      return callId;
    },
    later: (ms: number) => void (now += ms),
    list: () => watch.list(id, now),
    says: () => watch.list(id, now).map((w) => watchedWords(w, (at) => at.slice(11, 16))),
  };
}
const FAIL = ' Tests  1 failed | 3 passed (4)\n';
const PASS = ' Tests  4 passed (4)\n';

it('says that the same command failed three times in a row, until it passes', () => {
  const c = chat();
  for (const n of [1, 2]) c.bash(`node check.js --out /tmp/run-${n}/x.log 2>&1 | tail -${n}0`, false, 'boom');
  c.bash('git status');
  c.bash('grep -r nothing src', false, '', null);
  expect(c.says()).toEqual([]);
  c.bash('node check.js --out /tmp/run-3/x.log', false, 'boom');
  c.bash('node check.js --out /tmp/run-4/x.log', false, 'boom');
  expect(c.says()).toEqual(['“node check.js --out /tmp/run-1/x.log 2>&1 | tail -10” failed 4 times in a row']);
  // Of an agent alone, and what one answers with 1, or nobody allowed, did not fail.
  const by = c.starts('Look');
  for (let n = 0; n < 3; n++) {
    c.bash('node check.js', false, 'boom', n ? by : null);
    c.back(c.call('Bash', { command: 'grep x y' }), false, '', { exitCode: 1 });
    c.back(c.call('Bash', { command: 'node never.js' }), false, 'no', { refused: true });
  }
  expect(c.list()).toHaveLength(1);
  c.bash('node check.js --out /tmp/run-5/x.log', true, 'fine');
  expect(c.list()).toEqual([]);
});

it('hides a secret in the command that it quotes', () => {
  const c = chat();
  for (let n = 0; n < 3; n++) c.bash('API_TOKEN=abcd1234efgh curl https://x.example/a', false, 'no');
  expect(c.says()[0]).toContain('failed 3 times');
  expect(JSON.stringify(c.list())).not.toContain('abcd1234efgh');
});

it('says since when a command runs, unless it is made to stay or may wait for him, until it ended', () => {
  const c = chat();
  const behind = (command: string, id: string) => c.bash(command, true, `Command running in background with ID: ${id}. Output is being written to: /tmp/${id}.output`, null, { run_in_background: true });
  behind('python train.py', 'b1');
  for (const [n, stays] of ['npm run dev', 'tail -f app.log', 'npx tsc --watch', 'until curl -s localhost; do sleep 5; done'].entries()) behind(stays, `s${n}`);
  c.watch.over('c', 'b9'); // it had ended before its result said that it runs
  behind('python short.py', 'b9');
  c.later(59 * MIN);
  expect(c.list()).toEqual([]);
  c.later(2 * MIN);
  expect(c.says()).toEqual(['A command runs since 09:00: python train.py']);
  c.watch.over('c', 'b1');
  expect(c.list()).toEqual([]);

  const callId = c.call('Bash', { command: 'python slow.py' });
  c.watch.stands('c', 'works', { asks: true });
  c.later(61 * MIN);
  expect(c.list()).toEqual([]);
  c.watch.stands('c', 'works', { at: new Date(START + 130 * MIN).toISOString() }); // he allowed it: it runs since then
  c.later(30 * MIN);
  expect(c.list()).toEqual([]);
  c.later(60 * MIN);
  expect(c.says()).toEqual(['A command runs since 11:10: python slow.py']);
  c.back(callId, true);
  behind('python train.py', 'b2');
  c.later(61 * MIN);
  c.watch.stands('c', 'works', { gone: true }); // its CLI ended, and that with it
  expect(c.list()).toEqual([]);
});

it('keeps each check that was taken away until he knows it or it is back', () => {
  const c = chat();
  const by = c.starts('Fix the cart');
  c.edit('/repo/src/cart.test.ts', "it('adds', () => {", "it.skip('adds', () => {");
  c.edit('/repo/tests/test_tax.py', 'def test_tax():', '@pytest.mark.skip\ndef test_tax():', by);
  c.bash('rm src/old.test.ts');
  c.bash('git add . && git commit --no-verify -m "Fix"');
  c.bash('git push --force origin fix');
  expect(c.says()).toEqual([
    "A test was switched off: it.skip('adds', () => { in cart.test.ts",
    'A test was switched off: @pytest.mark.skip in test_tax.py',
    'A test file was deleted: src/old.test.ts',
    '--no-verify was used: git commit --no-verify -m Fix',
    'A push with force: git push --force origin fix',
  ]);
  expect(c.list()[1]!.agent).toEqual({ callId: by, name: 'Fix the cart' });
  c.edit('/repo/src/cart.test.ts', "it.skip('adds', () => {", "it('adds', () => {");
  c.watch.knows('c', c.list()[3]!.id);
  c.later(48 * 60 * MIN);
  expect(c.list().map((w) => w.how)).toEqual(['skip', 'deleted', 'unchecked']);
});

it('takes no harmless edit, move or word for a check that was taken away', () => {
  const c = chat();
  c.edit('/repo/src/cart.test.ts', "it.skip('adds', () => {", "it.skip('adds two', () => {");
  c.edit('/repo/src/queue.ts', 'run();', 'it.skip(1);');
  c.edit('/repo/src/cart.test.ts', 'a();', "// it.skip('later')\nexpect('it.only(').toBe(x);");
  c.bash('git mv src/a.test.ts src/b.test.ts');
  c.bash('cp src/c.test.ts test/c.test.ts && rm src/c.test.ts');
  c.back(c.call('Write', { file_path: '/repo/try.test.ts', content: "it.only('x')" }), true, '', { diffs: [{ path: '/repo/try.test.ts', created: true, truncated: false, hunks: [{ oldStart: 0, newStart: 1, lines: ["+it.only('x')"] }] }] });
  c.bash('rm try.test.ts /tmp/other.test.ts');
  c.bash('git commit -m "Explain --no-verify and git push --force"');
  c.bash('git push --force --dry-run origin fix');
  c.bash('git push --force origin main', false, 'rejected');
  expect(c.list()).toEqual([]);
});

it('says that a turn or an agent ended while a check was red, until it passes in that folder', () => {
  const watch = new Watch();
  const c = chat(watch);
  c.user();
  c.bash('npx vitest run', false, FAIL);
  c.bash('npx vitest run src/a.test.ts', true, PASS);
  c.bash('npx vitest run', false, FAIL);
  expect(c.list()).toEqual([]); // it is at it
  c.ends();
  expect(c.says()).toEqual(['Ended while “vitest run” was red']);
  c.user();
  expect(c.list()).toEqual([]);
  c.ends();
  expect(c.list()).toHaveLength(1);
  const other = chat(watch, 'other', '/repo');
  other.bash('cd web && npx vitest run', true, PASS); // elsewhere
  expect(c.list()).toHaveLength(1);
  other.bash('cd /repo && npx vitest run', true, PASS);
  expect(c.list()).toEqual([]);

  const by = c.starts('Fix the cart');
  c.bash('pytest -q', false, '1 failed, 3 passed in 0.12s\n', by);
  c.agent(by, 'done', { text: 'All good' });
  expect(c.list()).toMatchObject([{ kind: 'red', what: 'pytest', agent: { callId: by, name: 'Fix the cart' } }]);
  c.bash('pytest', true, '4 passed in 0.12s\n');
  expect(c.list()).toEqual([]);
});

it('says that an agent ended without a report when who started it goes on for ten minutes without another one', () => {
  const c = chat();
  const lost = (name: string) => c.agent(c.starts(name), 'failed');
  lost('Review the cart');
  c.later(9 * MIN);
  expect(c.list()).toEqual([]);
  c.later(2 * MIN);
  expect(c.says()).toEqual(['Agent “Review the cart” ended without a report']);
  c.starts('Count the lines');
  expect(c.list()).toHaveLength(1);
  c.starts('Review the cart again');
  expect(c.list()).toEqual([]);
  // The chat ended it itself, or has ended its own turn.
  const killed = c.starts('Search');
  c.back(c.call('TaskStop', { task_id: `id-${killed}` }), true);
  c.agent(killed, 'failed', { stopped: true });
  lost('Write the docs');
  c.ends();
  c.later(20 * MIN);
  c.user();
  expect(c.list()).toEqual([]);
});

it('knows after a restart what is open and what he knows', () => {
  const c = chat();
  for (let n = 0; n < 3; n++) c.bash('make all', false, 'boom'), c.bash('make docs', false, 'boom');
  c.bash('git push -f', true);
  c.watch.knows('c', c.list()[1]!.id);
  const again = new Watch();
  expect(again.takeUp('c', c.watch.kept('c')!)).toBe(14);
  expect(again.list('c', START + 5 * MIN)).toEqual(c.list());
  expect(c.list().map((w) => w.what)).toEqual(['make all', 'git push -f']);
  expect(new Watch().takeUp('c', '{"seq":')).toBe(0);
});

it('costs next to nothing for each line of a chat with 20,000 of them, and keeps little', () => {
  const c = chat();
  const from = performance.now();
  for (let n = 0; n < 5_000; n++) {
    c.bash(`node job-${n}.js`, n % 3 > 0, 'x'.repeat(2_000));
    c.edit(`/repo/src/${n}.test.ts`, 'a', 'b');
    if (n % 5 === 0) c.list();
  }
  expect((performance.now() - from) / 20_000).toBeLessThan(0.2); // ms: about 0.02 on an idle Mac
  expect(c.watch.kept('c')!.length).toBeLessThan(100_000);
});
