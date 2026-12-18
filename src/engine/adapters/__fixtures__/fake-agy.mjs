// A fake `agy` for tests: `acp` serves the Agent Client Protocol from a scenario file, `models` and
// `--version` print fixed text. Every request it gets is recorded.
// Usage: node fake-agy.mjs <scenario.json> <agy args...>
// Scenario: { record, sessionId, configOptions, sessions?, replay?, crash?, modelsFail?, promptCapabilities?, afterOpen?, turns: [[step, ...], ...] }
// modelsFail: `models` prints this to stderr and exits 1.
// promptCapabilities goes into initialize's agentCapabilities; afterOpen: session updates sent right after session/new
// answers (as agy sends available_commands_update).
// A step is { update: <session update> }, { permission: <toolCall> } (waits for the client's answer
// and records it), { fail: <message> } (the prompt fails), or { respond: <prompt response> }.
// crash: print this to stderr and exit at once. Two prompts open at the same time are recorded.
import fs from 'node:fs';
import { Readable, Writable } from 'node:stream';
import * as acp from '@agentclientprotocol/sdk';

const [scenarioPath, ...args] = process.argv.slice(2);
const scenario = JSON.parse(fs.readFileSync(scenarioPath, 'utf8'));
const record = (entry) => fs.appendFileSync(scenario.record, JSON.stringify(entry) + '\n');
record({ kind: 'start', args, cwd: process.cwd() });

if (args[0] === '--version') {
  process.stdout.write('1.6.0\n');
  process.exit(0);
}
if (args[0] === 'models') {
  if (scenario.modelsFail) {
    process.stderr.write(scenario.modelsFail + '\n');
    process.exit(1);
  }
  process.stdout.write('Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-neon-low\tGemini 4 Neon (Low)\ngemini-pro-orchestrator\tOrchestrator (Carbon)\n');
  process.exit(0);
}
if (scenario.crash) {
  process.stderr.write(scenario.crash + '\n');
  process.exit(1);
}

let turn = 0;
let openPrompts = 0;
let configOptions = scenario.configOptions;
const app = acp
  .agent()
  .onRequest('initialize', () => ({
    protocolVersion: acp.PROTOCOL_VERSION,
    agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} }, promptCapabilities: scenario.promptCapabilities ?? {} },
  }))
  .onRequest('session/new', ({ params, client }) => {
    record({ kind: 'request', method: 'session/new', params });
    setTimeout(async () => {
      for (const update of scenario.afterOpen ?? []) await client.notify('session/update', { sessionId: scenario.sessionId, update });
    }, 0);
    return { sessionId: scenario.sessionId, configOptions };
  })
  .onRequest('session/load', async ({ params, client }) => {
    record({ kind: 'request', method: 'session/load', params });
    for (const update of scenario.replay ?? []) await client.notify('session/update', { sessionId: params.sessionId, update });
    return { configOptions };
  })
  .onRequest('session/list', () => ({ sessions: scenario.sessions ?? [] }))
  .onRequest('session/set_config_option', ({ params }) => {
    record({ kind: 'request', method: 'session/set_config_option', params });
    configOptions = configOptions.map((o) => (o.id === params.configId ? { ...o, currentValue: params.value } : o));
    return { configOptions };
  })
  .onRequest('session/prompt', async ({ params, client }) => {
    record({ kind: 'request', method: 'session/prompt', params });
    if (++openPrompts > 1) record({ kind: 'overlap' });
    try {
      let response = { stopReason: 'end_turn' };
      for (const step of scenario.turns?.[turn++] ?? []) {
        if (step.update) await client.notify('session/update', { sessionId: params.sessionId, update: step.update });
        if (step.permission) {
          const answer = await client.request('session/request_permission', {
            sessionId: params.sessionId,
            toolCall: step.permission,
            options: [
              { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
              { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
            ],
          });
          record({ kind: 'answer', answer });
        }
        if (step.fail) throw new acp.RequestError(-32603, step.fail);
        if (step.respond) response = step.respond;
      }
      return response;
    } finally {
      openPrompts--;
    }
  })
  .onNotification('session/cancel', () => record({ kind: 'cancel' }));
app.connect(acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
