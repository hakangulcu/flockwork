// npm run cli-check -- --real: one small turn with the real CLI through the app's own adapter, without a screen. The only
// part of the check that costs quota, so it says what, and runs only after a typed yes.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createClaudeAdapter } from '../../src/engine/adapters/claude.js';
import { withEmptyDir, withTimeout } from '../../src/engine/adapters/common.js';
import { createGeminiAdapter } from '../../src/engine/adapters/gemini.js';
import type { Adapter, ChatProcess, ChatProcessEvent } from '../../src/engine/adapters/types.js';
import type { Account } from '../../src/shared/protocol.js';

const TURN_MS = 180_000;
const WORD = 'pineapple';
const PLAN = {
  claude: { model: /haiku/i, account: 'your ~/.claude account', costs: 'less than 1 cent at list price' },
  gemini: { model: /helium/i, account: 'your ~/.gemini account', costs: 'about 10 cents at list price, and about 1 % of a 5-hour limit' },
};

// What went wrong, null: nothing, or it was not run. Never the CLI's own words: they can name the account.
export async function realTurn(provider: 'claude' | 'gemini', command: string, home: string, say: (line: string) => void, ask: (question: string) => Promise<string>): Promise<string | null> {
  const plan = PLAN[provider];
  say(`  A real turn: one prompt of a few words to the model ${plan.model.source} with ${plan.account}. It costs ${plan.costs} (an estimate from docs/real-test.md),`);
  say('  and leaves one chat of a temporary folder among the CLI\'s own sessions.');
  if ((await ask('  Type yes to run it: ')).trim().toLowerCase() !== 'yes') {
    say('  Not run.');
    return null;
  }
  const problem = await withEmptyDir((dir) => turn(provider, dir, { command, home, configDir: path.join(dir, 'config') })).catch(() => 'the CLI did not start or did not answer');
  say(`  The real turn: ${problem ?? 'the app got the reply and the end of the turn'}.`);
  return problem && `a real turn: ${problem}`;
}

async function turn(provider: 'claude' | 'gemini', cwd: string, options: { command: string; home: string; configDir: string }): Promise<string | null> {
  const adapter: Adapter = provider === 'claude' ? createClaudeAdapter(options) : createGeminiAdapter(options);
  const account: Account = {
    id: 'cli-check',
    name: 'cli-check',
    provider,
    configDir: null,
    look: { color: 'blue', icon: 'person' },
    installed: null,
    signedIn: null,
    plan: null,
    email: null,
    orgName: null,
    loginExpiresAt: null,
    models: [],
    cliVersion: null,
    testedVersion: null,
  };
  const probe = await adapter.probe(account);
  if (probe.signedIn === false) return 'the account is not signed in';
  const model = probe.models.find((m) => PLAN[provider].model.test(`${m.id} ${m.label}`));
  if (!model) return 'the CLI does not list the cheapest model';
  account.models = probe.models;
  const mcp = await emptyMcp();
  let chat: ChatProcess | null = null;
  try {
    chat = await adapter.start({
      account,
      cwd,
      model: model.id,
      effort: model.efforts.includes('low') ? 'low' : null,
      permissionMode: 'manual',
      readOnly: true,
      resumeSessionId: null,
      instructions: '',
      mcp: { name: 'orchestrator', url: mcp.url, headers: {} },
      saveImage: () => null,
    });
    const events: ChatProcessEvent[] = [];
    const over = new Promise<void>((resolve) =>
      chat!.on((e) => {
        events.push(e);
        if (e.type === 'turn_end' || e.type === 'exit') resolve();
      }),
    );
    chat.prompt(`Answer with the word ${WORD} and nothing else. Use no tool.`);
    await withTimeout(over, TURN_MS, 'the turn');
    const end = events.find((e) => e.type === 'turn_end');
    const odd = events.flatMap((e) => (e.type === 'unreadable' ? e.lines : []));
    if (!end) return 'the CLI ended in the middle of it';
    if (end.error) return 'it ended with an error';
    if (!events.some((e) => e.type === 'item' && e.item.type === 'assistant_text' && e.item.text.toLowerCase().includes(WORD))) return 'the app did not get the reply';
    return odd.length ? `the app could not read ${odd.length} lines` : null;
  } finally {
    await chat?.stop();
    mcp.close();
  }
}

// A server without tools in the place of the app's own.
async function emptyMcp(): Promise<{ url: string; close(): void }> {
  const server = http.createServer(async (req, res) => {
    const mcp = new Server({ name: 'orchestrator', version: '0.0.1' }, { capabilities: { tools: {} } });
    mcp.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [] }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => void mcp.close());
    await mcp.connect(transport);
    await transport.handleRequest(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}
