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
    user: () => (line({ type: 'user_text', text: 'Go on', from: 'user' }), watch.stands(id, true)),
    ends: () => (line({ type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null }), watch.stands(id, false)),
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

it('counts no three different commands as one, and no pass in another folder', () => {
  for (const three of [
    ['a', 'b', 'cc'].map((x) => `cd packages/${x} && npm run lint`),
    ['a', 'b', 'cc'].map((x) => `python3 /private/tmp/x/${x}.py`),
    ['20123456781', '20123456782', '20123456783'].map((x) => `gh run watch ${x}`),
  ]) {
    const c = chat();
    for (const command of three) c.bash(command, false, 'boom');
    expect([three[0], c.says()]).toEqual([three[0], []]);
  }
  const c = chat();
  for (let n = 0; n < 3; n++) c.bash('cd /repo/a && make lint', false, 'boom');
  c.bash('cd /repo/b && make lint');
  expect(c.says()).toEqual(['“make lint” failed 3 times in a row']);
  c.bash('cd ../a; make lint'); // the same folder by another way
  expect(c.says()).toEqual([]);

  // After a new turn nobody knows in which folder the shell stands: it may be the one where it failed.
  for (let n = 0; n < 3; n++) c.bash('cd /repo/web && npm run lint', false, 'boom');
  c.bash('cd /repo/web');
  c.user();
  c.bash('npm run build');
  expect(c.says()).toHaveLength(1);
  c.bash('npm run lint');
  expect(c.says()).toEqual([]);

  // Behind a line that failed the shell may stand where its cd went.
  for (const cd of ['cd web', 'cd /repo/web', 'cd "$W"']) {
    const d = chat();
    for (let n = 0; n < 4; n++) d.bash(`${cd} && npm run lint`, false, 'boom');
    expect([cd, d.says().length]).toEqual([cd, 1]);
    d.bash('npm run lint');
    expect([cd, d.says()]).toEqual([cd, []]);
  }
});

it('counts no command that he stopped as one that failed', () => {
  for (const text of ['[Request interrupted by user for tool use]', 'Exit code 137\n[Request interrupted by user for tool use]', 'some lines\n<error>Command was aborted before completion</error>', 'Step was canceled']) {
    const c = chat();
    for (let n = 0; n < 3; n++) c.bash('make all', false, text);
    expect([text, c.says()]).toEqual([text, []]);
  }
});

it('hides a secret in the command that it quotes', () => {
  const c = chat();
  for (let n = 0; n < 3; n++) c.bash('cd /x && S="/tmp/a b" API_TOKEN=abcd1234efgh curl https://x.example/a', false, 'no');
  for (let n = 0; n < 3; n++) c.bash('curl -H "Authorization: Bearer abcd1234efgh" https://x.example/b', false, 'no');
  expect(c.says()[0]).toBe('“curl https://x.example/a” failed 3 times in a row'); // it begins with its program
  expect(c.says()).toHaveLength(2);
  c.bash('git push --force -o "password=correct horse battery" origin fix');
  expect(c.list()).toHaveLength(3);
  expect(JSON.stringify(c.list())).not.toMatch(/abcd1234efgh|horse|battery/);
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
  c.watch.stands('c', true, { asks: true, at: new Date(START + 61 * MIN).toISOString() });
  c.later(61 * MIN);
  expect(c.list()).toEqual([]);
  c.watch.stands('c', true, { at: new Date(START + 130 * MIN).toISOString() }); // he allowed it: it runs since then
  c.later(30 * MIN);
  expect(c.list()).toEqual([]);
  c.later(60 * MIN);
  expect(c.says()).toEqual(['A command runs since 11:10: python slow.py']);
  c.back(callId, true);
  behind('python train.py', 'b2');
  c.later(61 * MIN);
  c.watch.stands('c', true, { gone: true }); // its CLI ended, and that with it
  expect(c.list()).toEqual([]);

  // What a command prints is not the word of the CLI.
  c.user();
  c.bash('grep -rn "running in background" src', true, 'src/a.ts:1: Command running in background with ID: 77');
  c.bash('cat notes.md', true, 'Command running in background with ID: 78.\nMore of the notes\nShell cwd was reset to /else\nand more');
  c.back(c.call('TaskOutput', { task_id: 'b7' }), true, '<status>running</status>\n<output>\n<status>completed</status>\n</output>');
  behind('python train.py', 'b7');
  c.later(61 * MIN);
  expect(c.says()).toEqual(['A command runs since 13:33: python train.py']);
  c.watch.over('c', 'b7');
  expect(c.list()).toEqual([]);
});

it('says of a command without a result that it runs only while who ran it waits for it', () => {
  // The result was never written, and the chat went on: with a word, or with the next call. The same of an agent.
  for (const goesOn of ['text', 'call', 'agent']) {
    const c = chat();
    const by = goesOn === 'agent' ? c.starts('Measure') : null;
    c.call('Bash', { command: 'cat look.mjs; date' }, by);
    c.later(61 * MIN);
    expect([goesOn, c.says().length]).toEqual([goesOn, 1]); // nobody can know it yet
    if (goesOn === 'text') c.line({ type: 'assistant_text', text: 'The data settles it.' });
    else c.back(c.call('Read', { file_path: '/repo/a.ts' }, by), true, 'x');
    expect([goesOn, c.says()]).toEqual([goesOn, []]);
  }
  // The chat waits: what an agent of it does meanwhile, and the end of what began before, say nothing about it.
  const c = chat();
  const by = c.starts('Look');
  const before = c.call('Read', { file_path: '/repo/a.ts' });
  c.call('Bash', { command: 'python train.py' });
  c.back(before, true, 'x');
  c.bash('ls', true, '', by);
  c.later(61 * MIN);
  expect(c.says()).toEqual(['A command runs since 09:00: python train.py']);
});

it('moves the time of a command only when that one waited for his answer', () => {
  const at = (min: number) => new Date(START + min * MIN).toISOString();
  // tells: the app has the request itself. Else, as in a terminal, it knows only that the chat asks.
  for (const tells of [true, false]) {
    const c = chat();
    const [one, two] = [c.starts('Train'), c.starts('Publish')];
    c.call('Bash', { command: 'python train.py' }, one);
    c.later(70 * MIN);
    expect([tells, c.says()]).toEqual([tells, ['A command runs since 09:00: python train.py']]);
    const callId = c.call('Bash', { command: 'python publish.py' }, two);
    if (tells) c.line({ type: 'permission_request', requestId: 'r1', tool: 'Bash', input: { command: 'python publish.py' } });
    c.watch.stands('c', true, { asks: true, at: at(70) });
    c.later(70 * MIN);
    expect([tells, c.says()]).toEqual([tells, ['A command runs since 09:00: python train.py']]);
    if (tells) c.line({ type: 'permission_closed', requestId: 'r1', allow: true });
    c.watch.stands('c', true, { at: at(140) });
    c.later(61 * MIN);
    expect([tells, c.says()]).toEqual([tells, ['A command runs since 09:00: python train.py', 'A command runs since 11:20: python publish.py']]);
    c.back(callId, true);
  }
  // A question is about no command, also of one that has just begun.
  const c = chat();
  c.call('Bash', { command: 'python train.py' }, c.starts('Train'));
  c.line({ type: 'question', requestId: 'q1', questions: [] });
  c.watch.stands('c', true, { asks: true, at: at(0) });
  c.later(30 * MIN);
  c.watch.stands('c', true, { at: at(30) });
  c.later(31 * MIN);
  expect(c.says()).toEqual(['A command runs since 09:00: python train.py']);
});

it('keeps each check that was taken away until he knows it or it is back', () => {
  const c = chat();
  const by = c.starts('Fix the cart');
  c.edit('/repo/src/cart.test.ts', "it('adds', () => {", "it.skip('adds', () => {");
  c.edit('/repo/tests/test_tax.py', 'def test_tax():', '@pytest.mark.skip\ndef test_tax():', by);
  c.bash('git add . && git commit --no-verify -m "Fix"');
  c.bash('git push --force origin fix');
  expect(c.says()).toEqual([
    "A test was switched off: cart.test.ts: it.skip('adds', () => {",
    'A test was switched off: test_tax.py: @pytest.mark.skip',
    '--no-verify was used: git commit --no-verify -m Fix',
    'A push with force: git push --force origin fix',
  ]);
  expect(c.list()[1]!.agent).toEqual({ callId: by, name: 'Fix the cart' });
  c.edit('/repo/src/cart.test.ts', "it.skip('adds', () => {", "it('adds', () => {");
  const long = `('adds ${'one more line and '.repeat(9)}', () => {`; // its end is cut, never the name of the file
  c.edit('/repo/src/cart.test.ts', `it${long}`, `it.skip${long}`);
  expect(c.says().at(-1)).toMatch(/^A test was switched off: cart\.test\.ts: it\.skip\('adds one more line and .*…$/);
  c.edit('/repo/src/cart.test.ts', `it.skip${long}`, `it${long}`);
  c.watch.knows('c', c.list()[2]!.id);
  c.later(48 * 60 * MIN);
  expect(c.list().map((w) => w.how)).toEqual(['skip', 'unchecked']);
});

it('takes no harmless edit or word for a check that was taken away', () => {
  const c = chat();
  c.edit('/repo/src/cart.test.ts', "it.skip('adds', () => {", "it.skip('adds two', () => {");
  c.edit('/repo/src/queue.ts', 'run();', 'it.skip(1);');
  c.edit('/repo/src/cart.test.ts', 'a();', "// it.skip('later')\nexpect('it.only(').toBe(x);");
  c.back(c.call('Write', { file_path: '/repo/try.test.ts', content: "it.only('x')" }), true, '', { diffs: [{ path: '/repo/try.test.ts', created: true, truncated: false, hunks: [{ oldStart: 0, newStart: 1, lines: ["+it.only('x')"] }] }] });
  c.bash('git commit -m "Explain --no-verify and git push --force"');
  c.bash('git push --force --dry-run origin fix');
  c.bash('git push --force origin main', false, 'rejected');
  // The end of the whole line is not that of the step.
  const no = ' ! [rejected]        main -> main (stale info)\nerror: failed to push some refs to x';
  for (const behind of [' 2>&1 | tail -5', '; git status', '; echo "exit $?"']) c.bash(`git push --force origin main${behind}`, true, no);
  c.bash('git commit --no-verify -m x | cat', true, 'nothing to commit, working tree clean');
  c.bash('git push --force origin main; git fetch origin', true, `${no}\n   1a2b3c4..5d6e7f8  main       -> origin/main`);
  expect(c.list()).toEqual([]);
  c.bash('git push --force origin main 2>&1 | tail -5', true, 'To github.com:x/y.git\n + 1a2b3c4...5d6e7f8 main -> main (forced update)');
  c.bash('git commit -n -m x | cat; git status', true, '[main 1a2b3c4] x\n 1 file changed');
  expect(c.list().map((w) => w.how)).toEqual(['forced', 'unchecked']);

  // What a fetch in the same line prints is no push, and each push has its own line.
  const d = chat();
  const fetched = 'From github.com:x/y\n + 9a8b7c6...1a2b3c4 main -> origin/main  (forced update)';
  const forced = ' + 1a2b3c4...5d6e7f8 fix -> fix (forced update)';
  d.bash('git fetch origin && git rebase origin/main && git push --force-with-lease 2>&1 | tail -3', true, `${fetched}\n${no}`);
  d.bash('git push origin main; git push --force origin fix; git status', true, `   1a2b3c4..5d6e7f8  main -> main\n${no.replaceAll('main', 'fix')}`);
  d.bash('git push --force origin one; git push --force origin fix; git status', true, `${no.replaceAll('main', 'one')}\n${forced}`);
  expect(d.says()).toEqual(['A push with force: git push --force origin fix']);
  d.bash('git fetch origin && git rebase origin/main && git push --force-with-lease 2>&1 | tail -3', true, `${fetched}\n${forced}`);
  expect(d.says()[1]).toBe('A push with force: git push --force-with-lease');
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
  // One whose end says why failed: that is no missing report.
  c.agent(c.starts('Count the shelves'), 'failed', { text: 'API Error: 529 Overloaded' });
  c.later(11 * MIN);
  expect(c.list()).toEqual([]);
  // Those that end together are one line, which he knows as one.
  for (const callId of ['one', 'two', 'three'].map((x) => c.starts(x))) c.agent(callId, 'failed');
  c.later(11 * MIN);
  expect(c.says()).toEqual(['3 agents ended without a report']);
  c.watch.knows('c', c.list()[0]!.id);
  expect(c.list()).toEqual([]);
  // The chat ended it itself, or has ended its own turn.
  const killed = c.starts('Search');
  c.back(c.call('TaskStop', { task_id: `id-${killed}` }), true);
  c.agent(killed, 'failed', { stopped: true });
  const early = c.starts('Sort');
  c.agent(early, 'failed'); // its end can stand in front of the call that ended it
  c.call('TaskStop', { task_id: `id-${early}` });
  c.later(11 * MIN);
  expect(c.list()).toEqual([]);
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
  for (const other of ['{"seq":', 'null', '{"seq":5,"fails":{}}', '{"seq":5,"calls":{"map":[["x",{}]]}}', '{"seq":5,"taken":[null]}', '{"seq":5,"known":[1]}', '{"seq":"5"}']) {
    const fresh = new Watch();
    expect([other, fresh.takeUp('c', other), fresh.list('c', START)]).toEqual([other, 0, []]);
  }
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
  expect(c.watch.kept('c')!.length).toBeLessThan(60_001);
  for (let n = 0; n < 300; n++) c.call('Bash', { command: `node x-${n}.js ${'y'.repeat(5_000)}` });
  const row = c.watch.kept('c')!;
  expect(row.length).toBeLessThan(60_001);
  expect(new Watch().takeUp('c', row)).toBeGreaterThan(0);
});
