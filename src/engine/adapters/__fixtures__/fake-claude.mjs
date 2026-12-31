// A fake `claude` for tests: speaks stream-json from a scenario file and records what it was given.
// Usage: node fake-claude.mjs <scenario.json> <claude args...>
// Scenario: { record, version?, init?, initFails?, stubborn?, turns: [[step, ...], ...] }
// Like the real CLI, a user message it has not taken (its turn's steps have not started) can be withdrawn with
// cancel_async_message, and one left in the queue runs after an interrupt.
// initFails: exit with this stderr text instead of answering initialize (a network or CLI error).
// turns[i] runs when the i-th user message arrives, after turns[i-1] has finished (as the CLI reads
// queued messages one after another). A step is:
//   { out: <line> }            print a stream-json line        { raw: <text> }  print a raw line
//   { echo: true }             replay this user message (--replay-user-messages)
//   { waitUsers: n }           wait until n user messages have arrived
//   { ask: { request_id, request } }  a control request; waits for the answer and records it
//   { hold: true }             a command that never ends: until an interrupt, which also drops the steps after it
//   { sleep: <ms> }            wait, so tool calls take visible time
//   { exit: <code> }
// stubborn: ignore SIGTERM and stdin's end, and start a `sleep` child (its pid is recorded), plus one like Claude Code's
// Bash commands: in its own process group, ignoring SIGTERM.
// leaves: start the same children, but end at once when stdin ends, as the real CLI does between turns.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import readline from 'node:readline';

const [scenarioPath, ...args] = process.argv.slice(2);
const scenario = JSON.parse(fs.readFileSync(scenarioPath, 'utf8'));
const record = (entry) => fs.appendFileSync(scenario.record, JSON.stringify(entry) + '\n');
const settingsIdx = args.indexOf('--settings');
let settingsContent = null;
if (scenario.recordLocal && settingsIdx >= 0 && args[settingsIdx + 1]) {
  const raw = args[settingsIdx + 1];
  try {
    settingsContent = raw.startsWith('{') ? JSON.parse(raw) : JSON.parse(fs.readFileSync(raw, 'utf8'));
  } catch {
    settingsContent = null;
  }
}
record({
  kind: 'start',
  args,
  pid: process.pid,
  env: scenario.recordLocal
    ? { ...process.env }
    : { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR ?? null, MCP_TOOL_TIMEOUT: process.env.MCP_TOOL_TIMEOUT ?? null },
  ...(scenario.recordLocal ? { settings: settingsContent } : {}),
});
if (args.includes('--version')) {
  process.stdout.write(`${scenario.version ?? '2.1.352'} (Claude Code)\n`);
  process.exit(0);
}
if (args[0] === 'auth') {
  if (args[1] === 'status') {
    if (scenario.authStatusReadsStdin) {
      await new Promise((resolve) => {
        process.stdin.resume();
        process.stdin.once('end', resolve);
      });
      process.exit(1);
    }
    if (scenario.authStatusDelayMs) {
      await new Promise((r) => setTimeout(r, scenario.authStatusDelayMs));
    }
    if (scenario.authStatus !== undefined) {
      if (typeof scenario.authStatus === 'string') process.stdout.write(scenario.authStatus + '\n');
      else process.stdout.write(JSON.stringify(scenario.authStatus) + '\n');
      process.exit(scenario.authStatusExit ?? (scenario.authStatus?.loggedIn === false ? 1 : 0));
    }
    process.stderr.write('unknown command auth\n');
    process.exit(1);
  }
  if (args[1] === 'logout') {
    if (scenario.logoutStubborn) {
      process.on('SIGTERM', () => record({ kind: 'logout_sigterm' }));
      const child = spawn('sleep', ['60'], { stdio: 'ignore' });
      record({ kind: 'logout_child', pid: child.pid });
      await new Promise(() => {});
    }
    if (scenario.logoutFail) {
      process.stderr.write(scenario.logoutFail + '\n');
      process.exit(1);
    }
    process.stdout.write('Logged out.\n');
    process.exit(0);
  }
  if (args[1] === 'login') {
    process.stdout.write('Opening browser to sign in…\nIf the browser didn\'t open, visit: https://claude.example/oauth?state=SECRET_ONE_TIME_TOKEN\nPaste code here if prompted > ');
    if (scenario.loginWaitMs) {
      process.stdin.on('data', (d) => record({ kind: 'auth_stdin', text: d.toString() }));
      setTimeout(() => process.exit(scenario.loginExit ?? 0), scenario.loginWaitMs);
      process.on('SIGTERM', () => {
        record({ kind: 'auth_sigterm' });
        process.exit(143);
      });
      await new Promise(() => {});
    } else {
      process.exit(scenario.loginExit ?? 0);
    }
  }
}
// One question without a chat. scenario.alone: { answer, unknown?, fails?, waits? }. Without one of the switches it answers as the real CLI
// could: with a tool, a hook, a server or the user's own words in it, and with a session kept.
if (scenario.alone) {
  let stdin = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) stdin += chunk;
  const { answer, unknown, fails, waits } = scenario.alone;
  record({ kind: 'alone', stdin, cwd: process.cwd(), files: fs.readdirSync('.') });
  if (args.includes(unknown)) {
    process.stderr.write(`error: unknown option '${unknown}'\n`);
    process.exit(1);
  }
  if (waits) await new Promise(() => setInterval(() => {}, 1_000));
  const after = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const around = [
    !args.includes('-p') && 'it waits for a user',
    after('--tools') !== '' && 'ran a tool',
    !args.includes('--safe-mode') && 'a hook, a plugin and CLAUDE.md had a word',
    !args.includes('--strict-mcp-config') && 'the servers of the user are there',
    args.includes('--mcp-config') && 'a server is there',
    !args.includes('--disable-slash-commands') && 'the skills of the user are there',
    !args.includes('--no-chrome') && 'the browser of the user is there',
    !args.includes('--no-session-persistence') && 'a session was kept',
    !after('--system-prompt') && 'the CLI told its model who it is',
  ].filter(Boolean);
  const usage = { input_tokens: 2, cache_creation_input_tokens: 8298, cache_read_input_tokens: 0, output_tokens: 500 };
  const result = fails ?? (around.length ? around.join(', ') : answer);
  if (after('--output-format') !== 'json') process.stdout.write(result);
  else process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: !!fails, num_turns: 1, result, total_cost_usd: 0.04, usage }));
  process.exit(fails ? 1 : 0);
}
if (args.includes('--output-format') && args[args.indexOf('--output-format') + 1] === 'json') {
  let stdin = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => (stdin += chunk));
  process.stdin.on('end', () => {
    let transcripts = 0; // that it can read, as the real one does for each `/usage`
    try {
      transcripts = fs.readdirSync(`${process.env.CLAUDE_CONFIG_DIR ?? `${process.env.HOME}/.claude`}/projects`).length;
    } catch {
      // closed, or none
    }
    record({ kind: 'usage', stdin, transcripts });
    if (scenario.usageUnknown && args.includes(scenario.usageUnknown)) {
      process.stderr.write(`error: unknown option '${scenario.usageUnknown}'\n`);
      process.exit(1);
    }
    if (scenario.usageSafe !== undefined && args.includes('--safe-mode')) {
      process.stdout.write(scenario.usageSafe);
      process.exit(0);
    }
    if (scenario.usageStderr) process.stderr.write(scenario.usageStderr);
    if (scenario.usageStdout !== undefined) process.stdout.write(scenario.usageStdout);
    process.exit(scenario.usageExit ?? 0);
  });
  process.stdin.resume();
  await new Promise(() => {});
}
if (scenario.stubborn) process.on('SIGTERM', () => record({ kind: 'sigterm' }));
if (scenario.stubborn || scenario.leaves) {
  const child = spawn('sleep', ['60'], { stdio: 'ignore' });
  record({ kind: 'grandchild', pid: child.pid });
  const bash = spawn('sh', ['-c', 'trap "" TERM; sleep 60'], { stdio: 'ignore', detached: true });
  record({ kind: 'bash', pid: bash.pid });
}

const out = (line) => process.stdout.write(JSON.stringify(line) + '\n');
const waiting = new Map();
const users = [];
let userWaiters = [];
let interrupted = () => {};
const taken = new Set();
const withdrawn = new Set();
let chain = Promise.resolve();

async function run(step, message) {
  if (step.out) out(step.out);
  if (step.raw) process.stdout.write(step.raw + '\n');
  if (step.sleep) await new Promise((resolve) => setTimeout(resolve, step.sleep));
  if (step.hold) await new Promise((resolve) => (interrupted = resolve));
  if (step.echo) out({ ...message, isReplay: true });
  if (step.waitUsers) {
    while (users.length < step.waitUsers) await new Promise((resolve) => userWaiters.push(resolve));
  }
  if (step.ask) {
    const answer = new Promise((resolve) => waiting.set(step.ask.request_id, resolve));
    out({ type: 'control_request', ...step.ask });
    record({ kind: 'answer', request_id: step.ask.request_id, response: await answer });
  }
  if (step.exit !== undefined) process.exit(step.exit);
}

readline
  .createInterface({ input: process.stdin })
  .on('line', (line) => {
    const m = JSON.parse(line);
    record({ kind: 'stdin', message: m });
    if (m.type === 'control_request') {
      if (m.request.subtype === 'initialize' && scenario.initFails) {
        process.stderr.write(scenario.initFails + '\n');
        process.exit(1);
      }
      let response = m.request.subtype === 'initialize' ? (scenario.init ?? {}) : {};
      if (m.request.subtype === 'cancel_async_message') {
        const id = m.request.message_uuid;
        const cancelled = !taken.has(id);
        if (cancelled) withdrawn.add(id);
        response = { cancelled };
      }
      if (m.request.subtype === 'interrupt') interrupted();
      out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response } });
    } else if (m.type === 'control_response') {
      waiting.get(m.response.request_id)?.(m.response.response);
    } else if (m.type === 'user') {
      const index = users.push(m) - 1;
      const wake = userWaiters;
      userWaiters = [];
      for (const resolve of wake) resolve();
      chain = chain.then(async () => {
        if (withdrawn.has(m.uuid)) return;
        taken.add(m.uuid);
        for (const step of scenario.turns?.[index] ?? []) await run(step, m);
      });
    }
  })
  .on('close', () => {
    if (!scenario.stubborn) process.exit(0);
  });
