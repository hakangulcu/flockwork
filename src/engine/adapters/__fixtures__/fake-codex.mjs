// A fake `codex` for tests: `app-server` serves Codex's own protocol (0.167, as `codex app-server generate-ts` prints it) on
// a unix socket from a scenario file; `--version`, `login` and `logout` are there too. Every request it gets is recorded.
// Usage: node fake-codex.mjs <scenario.json> <codex args...>
// Scenario: { record, threadId?, version?, account?, models?, limits?, opened?, refuse?, crash?, slowMs?, turns: [[step, ...], ...] }
// account: what account/read says (null: signed out). opened: put over the answer to thread/start, resume and fork.
// refuse: { <method>: <message> or { message, code, times } } answers these with an error. crash: print this and exit at once.
// Each step is sent under the running turn. `thread` in a step (or in an item) names another thread: an agent's.
//   { start: item } { done: item } { item }   item/started, item/completed, or both
//   { say, phase? } { think }                 a message or a thought in two pieces, then its item
//   { ask: method, params }                   a request to the client: waits for its answer and records it
//   { note: method, params }                  a notification with these params; threadId and turnId are filled in
//   { raw }                                   a frame as it is
//   { run: command, id }                      a real command: the turn goes on, the command too, also after an interrupt
//   { hold: 1 }                               waits for so many messages into the turn, or an interrupt
//   { fail: turn error }                      the turn ends as failed
//   { die: text }                             the server prints this and is gone
// A message into the turn (turn/steer) goes before the model at the next step, or never when a scenario has `deafTo`: its text.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { WebSocketServer } from 'ws';

const [scenarioPath, ...args] = process.argv.slice(2);
const scenario = JSON.parse(fs.readFileSync(scenarioPath, 'utf8'));
const record = (entry) => fs.appendFileSync(scenario.record, JSON.stringify(entry) + '\n');
record({ kind: 'start', args, cwd: process.cwd(), pid: process.pid, codexHome: process.env.CODEX_HOME ?? null, apiKey: process.env.OPENAI_API_KEY ?? null, noProxy: process.env.no_proxy ?? null });

if (args[0] === '--version') {
  console.log(`codex-cli ${scenario.version ?? '0.167.0'}`);
  process.exit(0);
}
if (args[0] === 'logout') process.exit(scenario.logoutFails ? 1 : 0);
if (scenario.crash) {
  console.error(scenario.crash);
  process.exit(1);
}

const listen = args[args.indexOf('--listen') + 1].replace('unix://', '');
const turns = [...(scenario.turns ?? [])];
let threadId = scenario.threadId ?? '019b4000-0000-7000-8000-000000000001';
let nextTurn = 1;
let nextAsk = 0;
let turn = null; // { id, steers, wake, interrupted }
let settings = {};
const waiting = new Map(); // the server's own requests without an answer
const commands = new Map(); // process id -> { itemId, command, child, threadId }
const sockets = new Set();

const cast = (message) => {
  for (const s of sockets) s.send(JSON.stringify(message));
};
const note = (method, params) => cast({ method, params: { threadId, ...(turn ? { turnId: turn.id } : {}), ...params } });
const item = (method, it, thread) => note(method, { item: it, ...(thread ? { threadId: thread } : {}), [method === 'item/started' ? 'startedAtMs' : 'completedAtMs']: Date.now() });
const turnOf = (id, status, error = null) => ({ id, rootTurnId: null, items: [], itemsView: 'notLoaded', status, error, startedAt: 0, completedAt: null, durationMs: null });
const RUNS = { cwd: process.cwd(), processId: null, source: 'agent', status: 'inProgress', commandActions: [], aggregatedOutput: null, exitCode: null, durationMs: null, pluginId: null, scriptPath: null };
const interrupted = () => new Promise((resolve) => (turn.wake = resolve));

const takeSteers = () => {
  for (const m of turn.steers.splice(0)) {
    if (m.input.some((i) => i.text === scenario.deafTo)) continue;
    const it = { type: 'userMessage', id: `u-${m.clientUserMessageId}`, clientId: m.clientUserMessageId ?? null, content: m.input };
    item('item/started', it);
    item('item/completed', it);
  }
};

async function play(step) {
  const thread = step.thread;
  if (step.raw !== undefined) for (const s of sockets) s.send(step.raw);
  else if (step.note) note(step.note, { ...(thread ? { threadId: thread } : {}), ...step.params });
  else if (step.start) item('item/started', step.start, thread);
  else if (step.done) item('item/completed', step.done, thread);
  else if (step.item) {
    item('item/started', step.item, thread);
    item('item/completed', step.item, thread);
  } else if (step.say !== undefined || step.think !== undefined) {
    const text = step.say ?? step.think;
    const id = `i-${Math.random().toString(36).slice(2)}`;
    const it = step.say === undefined ? { type: 'reasoning', id, summary: [], content: [] } : { type: 'agentMessage', id, text: '', phase: step.phase ?? null, memoryCitation: null, delivery: null, questions: null };
    item('item/started', it, thread);
    for (const delta of [text.slice(0, 4), text.slice(4)]) {
      note(step.say === undefined ? 'item/reasoning/summaryTextDelta' : 'item/agentMessage/delta', { itemId: id, delta, ...(thread ? { threadId: thread } : {}), ...(step.say === undefined ? { summaryIndex: 0 } : {}) });
    }
    item('item/completed', step.say === undefined ? { ...it, summary: [text] } : { ...it, text }, thread);
  } else if (step.ask) {
    const id = nextAsk++;
    const answer = new Promise((resolve) => waiting.set(id, resolve));
    cast({ id, method: step.ask, params: { threadId: thread ?? threadId, turnId: turn.id, startedAtMs: 0, ...step.params } });
    const got = await Promise.race([answer, interrupted()]);
    waiting.delete(id);
    if (got) record({ kind: 'answer', method: step.ask, ...got });
    note('serverRequest/resolved', { requestId: id, ...(thread ? { threadId: thread } : {}) });
  } else if (step.run) {
    const child = spawn('/bin/sh', ['-c', step.run], { detached: true, stdio: 'ignore' }); // in a group of its own, as Codex's shells are
    record({ kind: 'command', pid: child.pid });
    commands.set(String(child.pid), { itemId: step.id, command: step.run, child, threadId: thread ?? threadId });
    item('item/started', { type: 'commandExecution', id: step.id, command: step.run, ...RUNS, processId: String(child.pid) }, thread);
  } else if (step.hold) {
    while (turn.steers.length < step.hold && !turn.interrupted) await interrupted();
  } else if (step.wait) await new Promise((r) => setTimeout(r, step.wait));
  else if (step.die !== undefined) {
    fs.writeSync(2, step.die);
    process.exit(3);
  }
}

async function runTurn(id, first) {
  turn = { id, steers: first ? [first] : [], wake: () => {}, interrupted: false };
  note('turn/started', { turn: turnOf(id, 'inProgress') });
  takeSteers();
  let error = null;
  for (const step of turns.shift() ?? [{ say: 'ok' }]) {
    if (turn.interrupted || error) break;
    if (step.fail) error = { codexErrorInfo: null, additionalDetails: null, misalignment: null, ...step.fail };
    else await play(step);
    if (!turn.interrupted) takeSteers();
  }
  const status = turn.interrupted ? 'interrupted' : error ? 'failed' : 'completed';
  const ended = turn;
  turn = null;
  note('turn/completed', { turnId: undefined, turn: turnOf(ended.id, status, error) });
}

const refusal = (message, code = -32600, data) => Object.assign(new Error(message), { code, data });
const ACCOUNT = { type: 'chatgpt', email: 'me@example.com', planType: 'plus' };
const MODELS = [
  { id: 'small', model: 'gpt-small', displayName: 'GPT Small', hidden: false, isDefault: false, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }], defaultReasoningEffort: 'low' },
  { id: 'big', model: 'gpt-big', displayName: 'GPT Big', hidden: false, isDefault: true, supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'ultra'].map((reasoningEffort) => ({ reasoningEffort })), defaultReasoningEffort: 'medium' },
];

const methods = {
  initialize: () => ({ userAgent: 'fake', codexHome: process.env.CODEX_HOME ?? '', platformFamily: 'unix', platformOs: 'macos' }),
  'account/read': () => ({ account: scenario.account === undefined ? ACCOUNT : scenario.account, requiresOpenaiAuth: true }),
  'account/rateLimits/read': () => {
    if (!scenario.limits) throw refusal('codex account authentication required to read rate limits');
    return { rateLimits: scenario.limits, rateLimitsByLimitId: { codex: scenario.limits } };
  },
  'model/list': ({ cursor }) => (cursor ? { data: MODELS.slice(1), nextCursor: null } : { data: MODELS.slice(0, 1), nextCursor: 'more' }),
  'thread/start': (p) => opened(p),
  'thread/resume': (p) => opened(p, (threadId = p.threadId)),
  'thread/fork': (p) => opened(p, (threadId = '019b4000-0000-7000-8000-00000000000f')),
  'turn/start': (p) => {
    settings = { ...settings, ...p };
    const id = `turn-${nextTurn++}`;
    setImmediate(() => void runTurn(id, p));
    return { turn: turnOf(id, 'inProgress') };
  },
  'turn/steer': (p) => {
    if (!turn) throw refusal('no active turn to steer');
    if (p.expectedTurnId !== turn.id) throw refusal(`expected active turn id ${p.expectedTurnId} but found ${turn.id}`);
    turn.steers.push(p);
    turn.wake(null);
    return { turnId: turn.id };
  },
  'turn/interrupt': (p) => {
    if (p.threadId !== threadId) note('turn/completed', { threadId: p.threadId, turn: turnOf(p.turnId, 'interrupted') });
    else if (!turn) throw refusal('no active turn to interrupt');
    else {
      turn.interrupted = true;
      turn.wake(null);
    }
    return {};
  },
  'turn/settings/update': () => ({}),
  'thread/backgroundTerminals/list': (p) => ({
    data: [...commands].filter(([, c]) => c.threadId === p.threadId && c.child.exitCode === null).map(([processId, c]) => ({ processId, itemId: c.itemId, command: c.command, cwd: process.cwd(), osPid: c.child.pid, cpuPercent: null, rssKb: null })),
    nextCursor: null,
  }),
  'thread/backgroundTerminals/terminate': (p) => {
    const c = commands.get(p.processId);
    if (!c) return { terminated: false };
    process.kill(-c.child.pid, 'SIGKILL');
    commands.delete(p.processId);
    item('item/completed', { type: 'commandExecution', id: c.itemId, command: c.command, ...RUNS, status: 'failed', exitCode: 137 }, c.threadId);
    return { terminated: true };
  },
};

function opened(p) {
  settings = p;
  return {
    thread: { id: threadId, sessionId: threadId, parentThreadId: null, status: { type: 'idle' }, cwd: p.cwd, turns: [], source: 'appServer' },
    model: p.model ?? 'gpt-big',
    modelProvider: 'openai',
    cwd: p.cwd,
    approvalPolicy: p.approvalPolicy,
    approvalsReviewer: p.approvalsReviewer ?? 'auto_review', // what Codex may choose by itself
    sandbox: { type: 'readOnly' },
    activePermissionProfile: p.permissions ? { id: p.permissions, extends: null } : null,
    reasoningEffort: null,
    ...scenario.opened,
  };
}

const refused = {};
const server = http.createServer();
new WebSocketServer({ server }).on('connection', (socket) => {
  sockets.add(socket);
  socket.on('close', () => sockets.delete(socket));
  socket.on('message', async (data) => {
    const m = JSON.parse(String(data));
    if (!m.method) return waiting.get(m.id)?.({ ...(m.error ? { error: m.error } : { result: m.result }) });
    record({ kind: 'request', method: m.method, params: m.params ?? null });
    if (m.id === undefined) return;
    const no = scenario.refuse?.[m.method];
    refused[m.method] = (refused[m.method] ?? 0) + 1;
    try {
      if (no && refused[m.method] <= (no.times ?? Infinity)) throw refusal(no.message ?? no, no.code);
      if (!methods[m.method]) throw refusal(`unknown method ${m.method}`);
      if (scenario.slowMs) await new Promise((r) => setTimeout(r, scenario.slowMs));
      socket.send(JSON.stringify({ id: m.id, result: methods[m.method](m.params ?? {}) }));
    } catch (error) {
      socket.send(JSON.stringify({ id: m.id, error: { code: error.code ?? -32600, message: error.message } }));
    }
  });
});
server.listen(listen);
process.on('SIGTERM', () => process.exit(0));
