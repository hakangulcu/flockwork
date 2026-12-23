// A made-up Claude account that is at its limit: a folder of the run's own, whose settings send its `claude` to this small
// server on 127.0.0.1. The CLI gets the answer that the real one gives at a limit and prints what it prints then. No real
// account, no token of one and no quota is part of it.
import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

export interface LimitedAccount {
  configDir: string;
  close(): void;
}

export async function makeLimitedAccount(configDir: string): Promise<LimitedAccount> {
  const server: Server = createServer((req, res) => {
    req.resume();
    const [status, headers, error] = req.url?.split('?')[0]?.endsWith('/messages')
      ? ([429, full(), { type: 'rate_limit_error', message: "This request would exceed your account's rate limit. Please try again later." }] as const)
      : ([404, {}, { type: 'not_found_error', message: 'not here' }] as const);
    res.writeHead(status, { 'content-type': 'application/json', 'x-should-retry': 'false', ...headers }).end(JSON.stringify({ type: 'error', error }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fs.mkdirSync(configDir, { recursive: true });
  const env = { ANTHROPIC_BASE_URL: url, CLAUDE_CODE_OAUTH_TOKEN: 'made-up-token-for-a-local-stand-in', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  fs.writeFileSync(path.join(configDir, 'settings.json'), JSON.stringify({ env }));
  const state = path.join(configDir, '.claude.json'); // of an earlier run in this folder: with what the user answered there
  if (!fs.existsSync(state)) fs.writeFileSync(state, JSON.stringify({ hasCompletedOnboarding: true }));
  return { configDir, close: () => (server.closeAllConnections(), void server.close()) };
}

function full(): Record<string, string> {
  const now = Math.floor(Date.now() / 1000);
  const window = (id: string, status: string, used: string, hours: number) => ({
    [`anthropic-ratelimit-unified-${id}-status`]: status,
    [`anthropic-ratelimit-unified-${id}-reset`]: String(now + hours * 3600),
    [`anthropic-ratelimit-unified-${id}-utilization`]: used,
  });
  return {
    'anthropic-ratelimit-unified-status': 'rejected',
    'anthropic-ratelimit-unified-representative-claim': 'five_hour',
    'anthropic-ratelimit-unified-reset': String(now + 2 * 3600),
    ...window('5h', 'rejected', '1', 2),
    ...window('7d', 'allowed', '0.42', 72),
    'anthropic-ratelimit-unified-overage-status': 'rejected',
    'anthropic-ratelimit-unified-overage-disabled-reason': 'org_level_disabled',
  };
}
