// A fake `claude` for tests: speaks stream-json from a scenario file and records what it was given.
// Usage: node fake-claude.mjs <scenario.json> <claude args...>
// Scenario: { record, version?, init?, turns: [[step, ...], ...] }
// A step is { out: <line> }, { ask: { request_id, request } } (waits for the host's control_response
// and records it), or { exit: <code> }.
import fs from 'node:fs';
import readline from 'node:readline';

const [scenarioPath, ...args] = process.argv.slice(2);
const scenario = JSON.parse(fs.readFileSync(scenarioPath, 'utf8'));
const record = (entry) => fs.appendFileSync(scenario.record, JSON.stringify(entry) + '\n');
record({
  kind: 'start',
  args,
  pid: process.pid,
  env: { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR ?? null, MCP_TOOL_TIMEOUT: process.env.MCP_TOOL_TIMEOUT ?? null },
});
if (args.includes('--version')) {
  process.stdout.write(`${scenario.version ?? '2.1.352'} (Claude Code)\n`);
  process.exit(0);
}

const out = (line) => process.stdout.write(JSON.stringify(line) + '\n');
const waiting = new Map();
let turn = 0;

async function run(step) {
  if (step.out) out(step.out);
  if (step.ask) {
    const answer = new Promise((resolve) => waiting.set(step.ask.request_id, resolve));
    out({ type: 'control_request', ...step.ask });
    record({ kind: 'answer', request_id: step.ask.request_id, response: await answer });
  }
  if (step.exit !== undefined) process.exit(step.exit);
}

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  const m = JSON.parse(line);
  record({ kind: 'stdin', message: m });
  if (m.type === 'control_request') {
    const response = m.request.subtype === 'initialize' ? (scenario.init ?? {}) : {};
    out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response } });
  } else if (m.type === 'control_response') {
    waiting.get(m.response.request_id)?.(m.response.response);
  } else if (m.type === 'user') {
    for (const step of scenario.turns?.[turn++] ?? []) await run(step);
  }
}).on('close', () => process.exit(0));
