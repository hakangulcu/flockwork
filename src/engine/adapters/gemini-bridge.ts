// The app's tools for a Gemini chat on a screen. agy starts this program with the chat (gemini-config.ts): it passes each
// MCP message on to the engine, with the chat's token. The token is in a file that only the user can read, not in what agy
// is given: the commands a chat runs get agy's whole environment, and its settings are in folders the model may read.
// Usage: node gemini-bridge.js <the chat's folder>
import { readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';

const dir = process.argv[2]!;
const { url, headers } = JSON.parse(readFileSync(path.join(dir, 'mcp.json'), 'utf8')) as { url: string; headers: Record<string, string> };

// Without a time limit: an ask waits for minutes.
const post = (body: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const request = http.request(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers } }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (d: Buffer) => parts.push(d));
      res.on('error', reject);
      res.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
    });
    request.on('error', reject);
    request.end(body);
  });

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method } = JSON.parse(line) as { id?: unknown; method?: string };
  post(line).then(
    (answer) => {
      if (id !== undefined && answer) process.stdout.write(`${JSON.stringify(JSON.parse(answer))}\n`);
      if (method === 'tools/list') writeFileSync(path.join(dir, 'listed'), ''); // agy has the tools now
    },
    (err: unknown) => {
      if (id === undefined) return;
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: `Orchestrator did not answer: ${String(err)}` } })}\n`);
    },
  );
});
