// A fake `agy` for tests: `acp` serves the Agent Client Protocol from a scenario file, `models` and
// `--version` print fixed text. Every request it gets is recorded.
// Usage: node fake-agy.mjs <scenario.json> <agy args...>
// Scenario: { record, sessionId, configOptions, sessions?, replay?, crash?, modelsFail?, usage?, usageFail?, usageDelayMs?, refuses?, slowTo?, promptCapabilities?, sessionCapabilities?, afterOpen?, turns: [[step, ...], ...] }
// modelsFail: `models` prints this to stderr and exits 1. usage/usageFail/usageDelayMs: for `usage --json`.
// refuses: the value of a config option that it does not take. slowTo: one that it takes 300 ms to answer.
// promptCapabilities and sessionCapabilities go into initialize's agentCapabilities; afterOpen: session updates sent right after session/new
// answers (as agy sends available_commands_update).
// A step is { update: <session update> }, { raw: <a line as it is> }, { permission: <toolCall>, options?: other ones, givesUp? } (waits for the client's
// answer and records it; givesUp: 'call', 'empty' or 'cancel', it goes on without one after 50 ms and says so as failed call, as one without a word, as for the other questions of a step when one is denied, or with $/cancel_request), { fail: <message> } (the prompt fails), { respond: <prompt response> }, or { hold: true } (a command
// that runs until the next prompt or a cancel comes), or { subagent: { id, role, typeName?, lines, later? } }: as agy 1.6.1 starts
// one, <brain>/<session>/.system_generated/subagents/<id>.json and the log of its own session, with `lines`; `later` goes into
// that log once the test lets agents end (letAgentsEnd), while the turn goes on. The scenario's `brain` says where. Like agy 1.6.4:
// when its question (a permission for "<id>:call_…") is refused, or the turn is cancelled, the call that it is in ends with
// "Step was canceled", and no other line follows by itself.
// orders: a file (fake-orders.mjs): each session has an id of its own, a prompt that names one of the orders does that with the
// client's MCP server, commands and subagents, and what happens stands in the session's log below $HOME, as with the real one.
// crash: print this to stderr and exit at once.
// cliDir: an antigravity-cli folder; like agy, it writes the session's conversations/<id>.db there when it opens the
// session and in every prompt.
// Like agy 1.6.0: a prompt sent while another is open ends that one's request at once (end_turn), and the turn goes on
// under the new one: the steps left of the earlier turn run first, then its own. session/cancel ends the open prompt
// (stopReason cancelled) and drops its steps. Two prompts open at the same time are recorded.
// Like agy 1.6.4: while a question waits, and until it has left the question (leavesMs after the answer, 20 when not given), it refuses every
// prompt; those are recorded as refused, and no turn is used up. takes: only so many prompts are taken, all later ones are refused.
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import * as acp from '@agentclientprotocol/sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { agyAgents, agyRuns, agySessions, follow, ordersOf, shell, sleep, spent } from './fake-orders.mjs';

const [scenarioPath, ...rawArgs] = process.argv.slice(2);
const baseScenario = JSON.parse(fs.readFileSync(scenarioPath, 'utf8'));
const homeOverride = baseScenario.byHome?.[process.env.HOME ?? ''] ?? {};
const scenario = { ...baseScenario, ...homeOverride };
const record = (entry) => fs.appendFileSync(scenario.record, JSON.stringify(entry) + '\n');

// Like real agy 1.6.1: `agy acp --settings <file>` exits 1 with "Usage: agy acp", while `agy --settings <file> acp`
// starts but ignores --settings. Rules count ONLY from $HOME/.gemini/antigravity-cli/settings.json.
const args = [...rawArgs];
if (args[0] === '--settings' && args.length >= 3 && args[2] === 'acp') {
  args.splice(0, 2); // accepted before `acp`, ignored
}
let homeSettings = null;
if (process.env.HOME) {
  const settingsFile = path.join(process.env.HOME, '.gemini', 'antigravity-cli', 'settings.json');
  try {
    if (fs.existsSync(settingsFile)) homeSettings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  } catch {
    homeSettings = null;
  }
}
record({
  kind: 'start',
  args: rawArgs,
  cwd: process.cwd(),
  home: process.env.HOME ?? null,
  zdotdir: process.env.ZDOTDIR ?? null,
  bashenv: process.env.BASH_ENV ?? null,
  gitConfigGlobal: process.env.GIT_CONFIG_GLOBAL ?? null,
  forceFileTokenStorage: process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE ?? null,
  realHome: process.env.ORCHESTRATOR_REAL_HOME ?? null,
  ...(homeSettings ? { settings: homeSettings } : {}),
});
if (args[0] === 'acp' && args.length > 1) {
  process.stderr.write('Usage: agy acp\n');
  process.exit(1);
}

if (args[0] === '--version') {
  process.stdout.write('1.6.0\n');
  process.exit(0);
}
if (args[0] === 'login') {
  if (args.includes('--status')) {
    if (scenario.loginStatus !== undefined) {
      if (scenario.loginStatus === null) {
        process.stderr.write('Error: not signed in; run agy login\n');
        process.exit(1);
      }
      process.stdout.write(String(scenario.loginStatus) + '\n');
      process.exit(scenario.loginStatusExit ?? 0);
    }
    process.stderr.write('unknown option --status\n');
    process.exit(1);
  }
  process.stdout.write('Opening your browser to sign in with Google...\nIf the browser didn\'t open, visit: https://accounts.example/oauth?code=SECRET_ONE_TIME_CODE\nWaiting for sign-in to complete...\n');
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
if (args[0] === 'logout') {
  if (scenario.logoutFail) {
    process.stderr.write(scenario.logoutFail + '\n');
    process.exit(1);
  }
  process.stdout.write('Signed out.\n');
  process.exit(0);
}
if (args[0] === 'models') {
  if (scenario.modelsFail) {
    process.stderr.write(scenario.modelsFail + '\n');
    process.exit(1);
  }
  process.stdout.write(
    scenario.modelsOutput ??
      'Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-neon-low\tGemini 4 Neon (Low)\ngemini-pro-orchestrator\tOrchestrator (Carbon)\n',
  );
  process.exit(0);
}
if (args[0] === 'usage') {
  if (scenario.usageDelayMs) await new Promise((r) => setTimeout(r, scenario.usageDelayMs));
  if (scenario.usageFail) {
    process.stderr.write(scenario.usageFail + '\n');
    process.exit(1);
  }
  const out = typeof scenario.usage === 'string' ? scenario.usage : JSON.stringify(scenario.usage ?? {});
  process.stdout.write(out + '\n');
  process.exit(0);
}
if (scenario.crash) {
  process.stderr.write(scenario.crash + '\n');
  process.exit(1);
}

const wrote = (sessionId) => {
  if (!scenario.cliDir) return;
  const dir = path.join(scenario.cliDir, 'conversations');
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, `${sessionId}.db`), 'x');
};

let turn = 0;
const inCall = new Map(); // subagent in a call → ends that one as cancelled
const cancelCall = (id) => {
  inCall.get(id)?.();
  inCall.delete(id);
};
// One subagent: its file beside the session that started it, and its own log.
function subagent(parent, { id, role, typeName = 'self', lines, later = [] }) {
  const dir = path.join(scenario.brain, parent, '.system_generated/subagents');
  fs.mkdirSync(dir, { recursive: true });
  const descriptor = { conversationId: id, subagentDescriptor: { typeName, role }, state: 'SUBAGENT_STATE_ALIVE', spawnStepIndex: 3, workspaceUris: [] };
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(descriptor));
  const log = path.join(scenario.brain, id, '.system_generated/logs/transcript_full.jsonl');
  fs.mkdirSync(path.dirname(log), { recursive: true });
  let step = 0;
  const write = (ls) => fs.appendFileSync(log, ls.map((l) => JSON.stringify({ step_index: step++, status: 'DONE', created_at: new Date().toISOString(), ...l }) + '\n').join(''));
  write(lines);
  if (lines.at(-1)?.tool_calls) inCall.set(id, () => write([{ type: 'GENERIC', status: 'CANCELED', content: 'Created At: 2026-12-28T12:25:21+01:00\nCompleted At: 2026-12-28T12:25:24+01:00\nStep was canceled' }]));
  void (async () => {
    while (!fs.existsSync(`${scenario.record}.end`)) await new Promise((r) => setTimeout(r, 10));
    write(later);
  })();
}
// Does one order in a session, and tells the client and the session's log of it.
const orderIn = ordersOf(scenario);
let servers = []; // the client's MCP servers
async function obey(order, text, sessionId, client) {
  const cliDir = path.join(process.env.HOME, '.gemini/antigravity-cli');
  const log = (entry, of = sessionId) => {
    const dir = path.join(cliDir, 'brain', of, '.system_generated/logs');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'transcript_full.jsonl'), JSON.stringify({ step_index: 0, status: 'DONE', created_at: new Date().toISOString().replace(/\.\d+/, ''), ...entry }) + '\n');
  };
  const tell = (update) => client.notify('session/update', { sessionId, update });
  const uses = async (name, rawInput, run) => {
    const toolCallId = randomUUID();
    log({ source: 'MODEL', type: 'PLANNER_RESPONSE', ...spent, tool_calls: [{ name, args: rawInput }] });
    await tell({ sessionUpdate: 'tool_call', toolCallId, name, title: name, status: 'in_progress', rawInput });
    const { out, ok } = await run();
    log({ source: 'MODEL', type: 'GENERIC', content: out, ...(ok ? {} : { status: 'ERROR' }) });
    await tell({ sessionUpdate: 'tool_call_update', toolCallId, status: ok ? 'completed' : 'failed', content: [{ type: 'content', content: { type: 'text', text: out } }] });
    return out;
  };
  let app = null;
  const cli = {
    tool: (name, input) =>
      uses('call_mcp_tool', { ServerName: 'orchestrator', ToolName: name, Arguments: input }, async () => {
        if (!app) {
          app = new Client({ name: 'fake-agy', version: '0' });
          const headers = Object.fromEntries(servers[0].headers.map((h) => [h.name, h.value]));
          await app.connect(new StreamableHTTPClientTransport(new URL(servers[0].url), { requestInit: { headers } }));
        }
        const r = await app.callTool({ name, arguments: input }, undefined, { timeout: 3_600_000 });
        return { out: r.content.map((c) => c.text).join('\n'), ok: !r.isError };
      }),
    command: (line) => uses('run_command', agyRuns(line), () => shell(line).then(({ code, out }) => ({ out, ok: code === 0 }))),
    write: (file, content) => uses('write_file', { Path: path.join(process.cwd(), file), Content: content, Overwrite: true }, async () => (fs.writeFileSync(file, content), { out: 'ok', ok: true })),
    read: (file) => uses('view_file', { AbsolutePath: path.join(process.cwd(), file) }, async () => (await sleep(800 + Math.random() * 800), { out: fs.readFileSync(file, 'utf8'), ok: true })),
    agents: async (jobs) => {
      const calls = jobs.map((job) => ({ toolCallId: randomUUID(), name: 'invoke_subagent', title: 'invoke_subagent', rawInput: { Prompt: job.prompt, Role: job.name, TypeName: 'self' } }));
      for (const c of calls) await tell({ sessionUpdate: 'tool_call', ...c, status: 'in_progress' });
      const all = agyAgents(jobs, sessionId, cliDir, log);
      for (const c of calls) await tell({ sessionUpdate: 'tool_call_update', toolCallId: c.toolCallId, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'Created a subagent.' } }] });
      await all;
    },
  };
  log({ source: 'USER_EXPLICIT', type: 'USER_INPUT', content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` });
  const says = await follow(order, cli, orderIn);
  log({ source: 'MODEL', type: 'PLANNER_RESPONSE', ...spent, content: says });
  await tell({ sessionUpdate: 'agent_message_chunk', messageId: randomUUID(), content: { type: 'text', text: says } });
  return { stopReason: 'end_turn', usage: { inputTokens: spent.input_tokens, outputTokens: spent.output_tokens, cachedReadTokens: spent.cache_read_tokens } };
}
let open = null; // the open prompt: { answer(response), steps (a promise), cancelled }
let nudge = () => {}; // ends a { hold: true }
let asking = 0; // questions that it has not left yet
let taken = 0;
async function ask(client, sessionId, { permission, options, givesUp }) {
  asking++;
  const givenUp = new AbortController();
  const answer = client.request(
    'session/request_permission',
    {
      sessionId,
      toolCall: permission,
      options: options ?? [
        { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
        { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
      ],
    },
    { cancellationSignal: givenUp.signal },
  );
  const recorded = answer.then((a) => record({ kind: 'answer', answer: a }));
  if (givesUp) {
    recorded.catch(() => {});
    await sleep(50);
    if (givesUp === 'cancel') givenUp.abort();
    else await client.notify('session/update', { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: permission.toolCallId, status: 'failed', rawOutput: givesUp === 'empty' ? { output: '' } : 'timed out waiting for user response after 60s' } });
  } else {
    await recorded;
    if ((await answer).outcome.optionId !== 'allow') cancelCall(String(permission.toolCallId).split(':')[0]);
    await sleep(scenario.leavesMs ?? 20);
  }
  asking--;
}
let configOptions = scenario.configOptions;
const app = acp
  .agent()
  .onRequest('initialize', () => ({
    protocolVersion: acp.PROTOCOL_VERSION,
    agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, ...scenario.sessionCapabilities }, promptCapabilities: scenario.promptCapabilities ?? {} },
  }))
  .onRequest('session/new', ({ params, client }) => {
    record({ kind: 'request', method: 'session/new', params });
    if (scenario.orders) {
      servers = params.mcpServers;
      return { sessionId: randomUUID(), configOptions };
    }
    wrote(scenario.sessionId);
    setTimeout(async () => {
      for (const update of scenario.afterOpen ?? []) await client.notify('session/update', { sessionId: scenario.sessionId, update });
    }, 0);
    const meta = scenario.tier ? { _meta: { antigravity: { tier: { name: scenario.tier } } } } : {};
    return { sessionId: scenario.sessionId, configOptions, ...meta };
  })
  .onRequest('session/load', async ({ params, client }) => {
    record({ kind: 'request', method: 'session/load', params });
    servers = params.mcpServers;
    if (scenario.loadFail) throw new acp.RequestError(-32603, scenario.loadFail);
    wrote(params.sessionId);
    for (const update of scenario.replay ?? []) await client.notify('session/update', { sessionId: params.sessionId, update });
    const meta = scenario.tier ? { _meta: { antigravity: { tier: { name: scenario.tier } } } } : {};
    return { configOptions, ...meta };
  })
  .onRequest('session/list', () => ({ sessions: scenario.sessions ?? (scenario.orders ? agySessions(path.join(process.env.HOME, '.gemini/antigravity-cli')) : []) }))
  .onRequest('session/set_config_option', async ({ params }) => {
    record({ kind: 'request', method: 'session/set_config_option', params });
    if (scenario.refuses === params.value) throw new acp.RequestError(-32603, `${params.value} is turned off by your organization`);
    configOptions = configOptions.map((o) => (o.id === params.configId ? { ...o, currentValue: params.value } : o));
    if (scenario.slowTo === params.value) await new Promise((r) => setTimeout(r, 300));
    return { configOptions };
  })
  .onRequest('session/prompt', ({ params, client }) => {
    const text = params.prompt.map((b) => b.text ?? '').join('\n');
    if (asking || taken >= (scenario.takes ?? Infinity)) {
      record({ kind: 'refused', text });
      throw new acp.RequestError(
        -32603,
        `Can't add this prompt to session ${params.sessionId}: the running prompt is waiting for a permission or question answer; answer it or send session/cancel, then send this prompt again`,
      );
    }
    taken++;
    record({ kind: 'request', method: 'session/prompt', params });
    const order = orderIn(text);
    if (order) return obey(order, text, params.sessionId, client);
    wrote(params.sessionId);
    const steps = scenario.turns?.[turn++] ?? [];
    const before = open;
    if (before) record({ kind: 'overlap' });
    before?.answer({ stopReason: 'end_turn' });
    nudge();
    return new Promise((resolve, reject) => {
      const me = { answer: resolve, cancelled: false };
      open = me;
      me.steps = (async () => {
        await before?.steps;
        let response = { stopReason: 'end_turn' };
        for (const step of steps) {
          if (me.cancelled) return;
          if (step.hold && open === me) await new Promise((r) => (nudge = r));
          if (step.subagent) subagent(params.sessionId, step.subagent);
          if (step.raw) process.stdout.write(`${step.raw}\n`);
          if (step.update) await client.notify('session/update', { sessionId: params.sessionId, update: step.update });
          if (step.permission) await ask(client, params.sessionId, step);
          if (step.fail) {
            open = null;
            return reject(new acp.RequestError(-32603, step.fail));
          }
          if (step.respond) response = step.respond;
        }
        if (open !== me) return; // the turn goes on under a newer prompt
        open = null;
        resolve(response);
      })();
    });
  })
  .onNotification('session/cancel', () => {
    record({ kind: 'cancel' });
    for (const id of [...inCall.keys()]) cancelCall(id);
    if (!open) return;
    open.cancelled = true;
    open.answer({ stopReason: 'cancelled' });
    open = null;
    nudge();
  });
app.connect(acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
