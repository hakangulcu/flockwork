// How a `claude` with a screen of its own tells the app what it does: through its hooks and its status line. Both are
// given to this one process with --settings, so nothing is written to the user's settings, and the user's own hooks run
// beside them (claude 2.1.352, checked live).
//
// The calls go to a small server on 127.0.0.1. Each chat has a secret; it is in files only the user can read, as every
// program on the Mac can list a command line, and not in the environment, which the chat's own commands get. Those commands
// run as the user all the same: one that looks for the files can call the hooks itself. So nothing that comes here counts
// as the user's word by itself: a prompt, an answer and a looser permission mode need keys of the user's on the screen
// before them (claude-screen.ts).

import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { readPlain } from '../plain-file.js';
import { READER_SUBAGENT_HOOK, type Json } from './claude-common.js';
import { wholeJson } from '../../shared/text.js';

export interface HookCall {
  event: string; // the hook's name; 'StatusLine' for the status line's data
  body: Json;
  reply(answer?: Json): void;
  onDropped(then: () => void): void; // the CLI does not wait for the answer any more
}

// A permission request is held until somebody answers it, here or on the screen; so is the start of an agent that the user is
// asked about: the CLI waits for these hooks too before the agent begins.
const HELD_S = 24 * 60 * 60;
const EVENTS = ['SessionEnd', 'UserPromptSubmit', 'Stop', 'StopFailure', 'MessageDisplay', 'PostToolUse', 'PostToolUseFailure', 'SubagentStop'];
const HELD = ['PermissionRequest', 'PreToolUse', 'SubagentStart'];

export class HookServer {
  private readonly chats = new Map<string, (call: HookCall) => void>();
  private readonly server = http.createServer((req, res) => this.take(req, res));
  private listening: Promise<string> | null = null;

  // Starts to listen with the first chat.
  url(): Promise<string> {
    this.listening ??= new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.requestTimeout = 0;
      this.server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(this.server.address() as AddressInfo).port}`));
      this.server.unref();
    });
    return this.listening;
  }

  add(onCall: (call: HookCall) => void): { secret: string; remove(): void } {
    const secret = randomBytes(24).toString('hex');
    this.chats.set(secret, onCall);
    return { secret, remove: () => void this.chats.delete(secret) };
  }

  private take(req: http.IncomingMessage, res: http.ServerResponse): void {
    const onCall = this.chats.get(/^Bearer (\w+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '');
    if (!onCall) return void res.writeHead(403).end();
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('error', () => {});
    req.on('end', () => {
      let body: Json;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Json;
      } catch {
        return void res.writeHead(400).end();
      }
      onCall({
        event: req.url === '/status' ? 'StatusLine' : String(body.hook_event_name),
        body,
        // Empty when there is nothing to say: the CLI shows the text of some answers to the user.
        reply: (answer) => void (res.writableEnded || res.writeHead(200, { 'content-type': 'application/json' }).end(answer && wholeJson(answer))),
        onDropped: (then) => void res.on('close', () => res.writableFinished || then()),
      });
    });
  }
}

// Writes the chat's settings file into its folder and returns its path.
export function writeSettings(dir: string, url: string, secret: string, ownStatusLine: Json | null, readOnly: boolean, noAuto = false): string {
  const file = (name: string, text: string) => {
    const at = path.join(dir, name);
    writeFileSync(at, text, { mode: 0o600, flag: 'wx' });
    return at;
  };
  const quoted = (at: string) => `'${at.replaceAll("'", `'\\''`)}'`;
  // noproxy: the user's shell can name a proxy, which must get neither the secret nor what the chat does.
  const post = (to: string) =>
    `/usr/bin/curl -K ${quoted(file(`${to}.curl`, `url = "${url}/${to}"\nheader = "Authorization: Bearer ${secret}"\ndata-binary = "@-"\nnoproxy = "*"\nsilent\noutput = "/dev/null"\nmax-time = 5\n`))}`;
  const hook = { type: 'http', url: `${url}/hook`, headers: { Authorization: `Bearer ${secret}` } };
  // The CLI has one status line, and runs it again and again while the chat works. When the user has one of their own, this one passes
  // its data on and shows what theirs prints. Else it is the one program that passes the data on, without a shell and its helpers.
  const line = ownStatusLine
    ? `/bin/sh ${quoted(file('status.sh', [`data=$(cat)`, `printf '%s' "$data" | ${post('status')} &`, `printf '%s' "$data" | { ${ownStatusLine.command}\n}`, 'wait', ''].join('\n')))}`
    : post('status');
  const settings = {
    // At the account's limit the CLI would go on by itself when it resets: in the app only the user starts work again.
    autoContinueAtUsageLimit: false,
    ...(noAuto ? { disableAutoMode: 'disable', permissions: { disableBypassPermissionsMode: 'disable' } } : {}),
    statusLine: { ...(ownStatusLine ?? { type: 'command' }), command: line },
    hooks: {
      SessionStart: [{ hooks: [{ type: 'command', command: post('hook') }] }], // the CLI runs no http hook this early
      ...Object.fromEntries(EVENTS.map((e) => [e, [{ hooks: [hook] }]])),
      ...Object.fromEntries(HELD.map((e) => [e, [{ hooks: [{ ...hook, timeout: HELD_S }, ...(readOnly && e === 'SubagentStart' ? [READER_SUBAGENT_HOOK] : [])] }]])),
    },
  };
  return file('settings.json', JSON.stringify(settings));
}

// The user's own status line as the CLI would pick it: the project's local settings, the project's, the account's.
export function statusLineOf(cwd: string, configRoot: string): Json | null {
  for (const file of [path.join(cwd, '.claude/settings.local.json'), path.join(cwd, '.claude/settings.json'), path.join(configRoot, 'settings.json')]) {
    try {
      const line = (JSON.parse(readPlain(file)) as Json).statusLine;
      if (line?.type === 'command' && typeof line.command === 'string') return line;
    } catch {
      // not there, or not readable
    }
  }
  return null;
}
