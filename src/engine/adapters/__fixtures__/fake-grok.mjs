// A fake `grok` for tests: `agent stdio` serves the Agent Client Protocol from a scenario file, in the way that xAI's pages and
// others' measurements describe Grok 1.0.45 to 2.0.21; `--version`, `login` and `logout` are there too. Every request it gets is recorded.
// Usage: node fake-grok.mjs <scenario.json> <grok args...>
// Scenario: { record, sessionId?, version?, ways?, models?, model?, option?, modes?, refuse?, crash?, turns: [[step, ...], ...], loadedTurns? }
// ways: the ids of authMethods (default: signed in). models: what _x.ai/models/list names; without it that call is unknown.
// model: the one the session is on; null: the session does not say. modes: goes into the answer to session/new and session/load.
// refuse: { <method>: { message, data?, code? } } answers these with an error. crash: print this and exit at once.
// loadedTurns: the turns of a process that continued the session, in place of `turns`.
// Like the real one: a session needs `authenticate` first, session/load tells the old conversation again before it answers, a refused
// request ends the turn as cancelled, a message by _x.ai/interject counts as queued whether a turn runs or not.
// A step is one of
//   { say } { think }           a message or a thought, in two pieces
//   { update }                  a session update as it is
//   { ask: toolCall }           asks for permission, waits for the answer and records it
//   { vendor: method, params }  a request of its own, whose answer is recorded; { note: method, params } a notification
//   { raw }                     a line as it is
//   { run: command }            a real command in a process group of its own: the turn goes on, and the command too
//   { hold: n }                 waits until n messages came into the turn, or for a cancel
//   { fail: { message, data } } the prompt fails with this error
//   { die: text }               prints this to stderr and is gone
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import readline from 'node:readline';

const [scenarioPath, ...args] = process.argv.slice(2);
const scenario = JSON.parse(fs.readFileSync(scenarioPath, 'utf8'));
const record = (entry) => fs.appendFileSync(scenario.record, JSON.stringify(entry) + '\n');
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(GROK_|XAI_)/.test(k)));
record({ kind: 'start', args, cwd: process.cwd(), pid: process.pid, env, noProxy: process.env.no_proxy ?? null });

if (args[0] === '--version') {
  console.log(`grok ${scenario.version ?? '2.0.21'} (0123456789ab) [stable]`);
  process.exit(0);
}
if (args[0] === 'logout') process.exit(0);
if (scenario.crash) {
  console.error(scenario.crash);
  process.exit(1);
}

const sessionId = scenario.sessionId ?? '01a15c7b-0000-7000-8000-000000000001';
const write = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
const update = (u) => write({ method: 'session/update', params: { sessionId, update: u } });
const waiting = new Map(); // its own requests without an answer
let turns = [...(scenario.turns ?? [])];
let nextId = 0;
let signedIn = false;
let model = scenario.model === undefined ? 'grok-4.6' : scenario.model;
let effort = 'medium';
let turn = null; // { cancelled, messages, wake }

const select = (id, category, currentValue, values) => ({ id, name: id, category, type: 'select', currentValue, options: values.map((value) => ({ value, name: value })) });
const configOptions = () => [
  ...(model === null ? [] : [select('model', 'model', model, ['grok-4.6', 'composer-2', 'claude-opus-5'])]),
  select('reasoning_effort', 'thought_level', effort, ['minimal', 'low', 'medium', 'high', 'xhigh']),
];
const session = () => ({ sessionId, configOptions: configOptions(), ...(scenario.modes ? { modes: scenario.modes } : {}) });
const error = (message, data, code = -32000) => ({ error: { code, message, ...(data === undefined ? {} : { data }) } });

const does = {
  initialize: () => ({
    protocolVersion: 1,
    agentCapabilities: { loadSession: true, promptCapabilities: { image: true }, mcpCapabilities: { http: true, sse: true }, sessionCapabilities: { list: {}, resume: {}, close: {} } },
    authMethods: (scenario.ways ?? ['cached_token', 'grok.com']).map((id) => ({ id, name: id })),
  }),
  authenticate: () => ((signedIn = true), {}),
  'session/new': session,
  'session/load': () => {
    turns = [...(scenario.loadedTurns ?? turns)];
    update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'said before' } });
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'answered before' } });
    write({ method: '_x.ai/session/update', params: { sessionId, update: { sessionUpdate: 'turn_completed' } } });
    return session();
  },
  'session/set_mode': () => ({}),
  'session/set_config_option': ({ configId, value }) => (configId === 'model' ? (model = value) : (effort = value), { configOptions: configOptions() }),
  '_x.ai/interject': ({ text }) => (turn?.messages.push(text), turn?.wake(), { status: 'queued' }),
  ...(scenario.models ? { '_x.ai/models/list': () => ({ result: { currentModelId: model, availableModels: scenario.models.map((modelId) => ({ modelId, name: modelId.toUpperCase() })) } }) } : {}),
};

const woken = () => new Promise((resolve) => (turn.wake = resolve));
async function request(method, params) {
  const id = `g${nextId++}`;
  const answer = new Promise((resolve) => waiting.set(id, resolve));
  write({ id, method, params: { sessionId, ...params } });
  const got = await answer;
  record({ kind: 'answer', method, ...(got.error ? { error: got.error } : { result: got.result }) });
  return got;
}

async function play(step) {
  if (step.say !== undefined || step.think !== undefined) {
    const text = step.say ?? step.think;
    for (const piece of [text.slice(0, 4), text.slice(4)]) update({ sessionUpdate: step.think === undefined ? 'agent_message_chunk' : 'agent_thought_chunk', content: { type: 'text', text: piece } });
  } else if (step.update) update(step.update);
  else if (step.raw !== undefined) process.stdout.write(`${step.raw}\n`);
  else if (step.note) write({ method: step.note, params: { sessionId, ...step.params } });
  else if (step.vendor) await request(step.vendor, step.params);
  else if (step.ask) {
    const options = [
      { optionId: 'allow-session', name: 'Always', kind: 'allow_always' },
      { optionId: 'allow-once', name: 'Yes', kind: 'allow_once' },
      { optionId: 'reject-once', name: 'No', kind: 'reject_once' },
    ];
    const { result } = await request('session/request_permission', { toolCall: step.ask, options });
    if (result?.outcome?.optionId !== 'allow-once') {
      update({ sessionUpdate: 'tool_call_update', toolCallId: step.ask.toolCallId, status: 'failed' });
      turn.cancelled = true;
    }
  } else if (step.run) {
    const child = spawn('/bin/sh', ['-c', step.run], { detached: true, stdio: 'ignore' });
    record({ kind: 'command', pid: child.pid });
  } else if (step.hold) while (turn.messages.length < step.hold && !turn.cancelled) await woken();
  else if (step.die !== undefined) {
    fs.writeSync(2, step.die);
    process.exit(3);
  }
}

async function runTurn(id) {
  turn = { cancelled: false, messages: [], wake: () => {} };
  let failed = null;
  for (const step of turns.shift() ?? [{ say: 'Done.' }]) {
    if (step.fail) failed = step.fail;
    else await play(step);
    if (failed || turn.cancelled) break;
  }
  const { cancelled } = turn;
  turn = null;
  write({ id, ...(failed ? error(failed.message, failed.data, failed.code) : { result: { stopReason: cancelled ? 'cancelled' : 'end_turn' } }) });
}

readline
  .createInterface({ input: process.stdin })
  .on('line', (line) => {
    const { id, method, params, ...answer } = JSON.parse(line);
    if (!method) {
      waiting.get(id)?.(answer);
      return void waiting.delete(id);
    }
    record({ kind: 'request', method, params });
    const refused = scenario.refuse?.[method];
    if (method === 'session/cancel') {
      if (turn) (turn.cancelled = true), turn.wake();
    } else if (refused) write({ id, ...error(refused.message, refused.data, refused.code) });
    else if (method.startsWith('session/') && !signedIn) write({ id, ...error('Authentication required', undefined, -32000) });
    else if (method === 'session/prompt') void runTurn(id);
    else if (does[method]) {
      const result = does[method](params);
      write({ id, result });
    } else write({ id, ...error('Method not found', undefined, -32601) });
  })
  .on('close', () => process.exit(0));
