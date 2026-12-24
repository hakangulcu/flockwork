// Claude Code as the app meets it (2.1.353): on a screen of the app with its hooks, in a terminal outside the app, and as
// `claude -p`. What it writes follows src/engine/adapters/__fixtures__/fake-claude-screen.mjs.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { callTool, Gone, sleep } from './clis.mjs';
import { cutOff } from './work.mjs';

const VERSION = '2.1.353';
const MODEL = 'claude-opus-5-5';
const LIMIT = "You've hit your limit";
const sh = (command, input) =>
  new Promise((resolve) => {
    const child = execFile('/bin/sh', ['-c', command], () => resolve());
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
const json = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // The real one replaces such a file as a whole.
  fs.writeFileSync(`${file}.new`, JSON.stringify(value));
  fs.renameSync(`${file}.new`, file);
};
export const rootOf = (cli) => cli.configDir || path.join(cli.home, '.claude');

class ClaudeVoice {
  hooks = {}; // of the app; none outside it
  server = null; // the app's tools
  statusLine = null;
  cost = 0;
  fork = null; // lines of a copied session, written with its first own line
  turn = new AbortController();

  constructor(cli, session, facts = {}) {
    Object.assign(this, { cli, session, root: rootOf(cli) }, facts);
  }
  get signal() {
    return this.turn.signal;
  }
  get file() {
    return path.join(this.root, 'projects', fs.realpathSync(this.cli.cwd).replace(/[^a-zA-Z0-9]/g, '-'), `${this.session}.jsonl`);
  }
  begins() {
    this.turn = new AbortController();
    const { dead } = this.cli;
    if (dead.signal.aborted) this.turn.abort(new Gone());
    dead.signal.addEventListener('abort', () => this.turn.abort(new Gone()), { once: true });
  }

  /* ---------- its files ---------- */

  line(file, l) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const about = { isSidechain: false, uuid: randomUUID(), timestamp: new Date().toISOString(), sessionId: this.session, cwd: this.cli.cwd, version: VERSION, entrypoint: this.headless ? 'sdk-cli' : 'cli', ...l };
    fs.appendFileSync(file, `${JSON.stringify(about)}\n`);
  }
  // by: the agent that says it; without one the chat itself.
  write(l, by = null) {
    if (by) return this.line(this.agentFile(by, 'jsonl'), { ...l, isSidechain: true, agentId: by.id });
    if (this.fork) {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.appendFileSync(this.file, this.fork.map((x) => `${JSON.stringify(x)}\n`).join(''));
      this.fork = null;
    }
    this.line(this.file, l);
  }
  user(content, by) {
    this.write({ type: 'user', message: { role: 'user', content } }, by);
  }
  says(block, by, end = false) {
    this.write({ type: 'assistant', message: { id: `msg_${randomUUID()}`, role: 'assistant', model: MODEL, content: [block], stop_reason: end ? 'end_turn' : 'tool_use', usage: { input_tokens: 10, output_tokens: 5 } } }, by);
  }
  agentFile(agent, end) {
    return path.join(this.file.replace(/\.jsonl$/, ''), 'subagents', `agent-${agent.id}.${end}`);
  }
  status(status) {
    const { pid, cwd } = this.cli;
    json(path.join(this.root, 'sessions', `${pid}.json`), { pid, sessionId: this.session, cwd, procStart: this.began, version: VERSION, kind: 'interactive', entrypoint: this.headless ? 'sdk-cli' : 'cli', ...(this.name && !this.headless ? { name: this.name } : {}), status, statusUpdatedAt: Date.now() });
  }

  /* ---------- the hooks of the app ---------- */

  async hook(event, body = {}) {
    const [h] = this.hooks[event]?.[0].hooks ?? [];
    if (!h) return null;
    const payload = JSON.stringify({ session_id: this.session, transcript_path: this.file, cwd: this.cli.cwd, permission_mode: this.mode, hook_event_name: event, ...body });
    if (h.type === 'command') return sh(h.command, payload);
    try {
      const res = await fetch(h.url, { method: 'POST', headers: { 'content-type': 'application/json', ...h.headers }, body: payload, signal: this.signal });
      const text = await res.text();
      return text ? JSON.parse(text).hookSpecificOutput : null;
    } catch (err) {
      if (this.signal.aborted) throw this.signal.reason;
      return null; // the engine is gone, and so will this process be
    }
  }
  tells(rates) {
    if (!this.statusLine) return null;
    return sh(this.statusLine, JSON.stringify({ session_id: this.session, model: { id: MODEL, display_name: 'Opus' }, cost: { total_cost_usd: (this.cost += 0.01) }, context_window: { context_window_size: 200_000 }, ...(rates ? { rate_limits: rates } : {}) }));
  }

  /* ---------- what a turn does (work.mjs) ---------- */

  async call(name, input, run, by) {
    const id = `toolu_${randomUUID()}`;
    const who = by ? { agent_id: by.id, agent_type: by.kind } : {};
    this.says({ type: 'tool_use', id, name, input }, by);
    await this.hook('PreToolUse', { tool_name: name, tool_input: input, tool_use_id: id, ...who });
    const { text, isError = false, ...more } = await run();
    if (this.signal.aborted) throw this.signal.reason;
    await this.hook(isError ? 'PostToolUseFailure' : 'PostToolUse', { tool_name: name, tool_input: input, tool_use_id: id, ...(isError ? { error: text } : { tool_response: { stdout: text } }), ...who });
    this.user([{ type: 'tool_result', tool_use_id: id, content: text, is_error: isError }], by);
    return { text, isError, ...more };
  }
  async command(command, run, by) {
    return (await this.call('Bash', { command }, async () => ({ text: await run() }), by)).text;
  }
  tool(name, args) {
    return this.call(`mcp__${this.server.name}__${name}`, args, () => callTool(this.server, name, args, this.signal));
  }
  async queued(prompt) {
    this.write({ type: 'attachment', attachment: { type: 'queued_command', prompt } });
  }
  async agentBegins(agent, parent) {
    const input = { description: agent.name, prompt: `Look at part ${agent.name}`, subagent_type: 'general-purpose' };
    agent.kind = 'general-purpose';
    agent.id = randomUUID().replaceAll('-', '').slice(0, 17);
    const who = parent ? { agent_id: parent.id, agent_type: parent.kind } : {};
    let call;
    // The app may refuse the first one of a turn, to say that a chat of its own could do it: it is called again.
    for (let refused = true; refused; ) {
      call = `toolu_${randomUUID()}`;
      this.says({ type: 'tool_use', id: call, name: 'Agent', input }, parent);
      const answer = await this.hook('PreToolUse', { tool_name: 'Agent', tool_input: input, tool_use_id: call, ...who });
      refused = answer?.permissionDecision === 'deny';
      if (refused) this.user([{ type: 'tool_result', tool_use_id: call, content: answer.permissionDecisionReason, is_error: true }], parent);
    }
    await this.hook('SubagentStart', { agent_id: agent.id, agent_type: agent.kind });
    agent.about = { agentType: agent.kind, description: agent.name, toolUseId: call, ...(parent ? { parentAgentId: parent.id } : {}), spawnDepth: parent ? 2 : 1 };
    this.user(input.prompt, agent);
    json(this.agentFile(agent, 'meta.json'), agent.about);
    return call;
  }
  async agentEnds(agent, parent, call) {
    const text = `${agent.name} is done`;
    this.says({ type: 'text', text }, agent, true);
    await this.hook('SubagentStop', { agent_id: agent.id, agent_type: agent.kind, last_assistant_message: text });
    json(this.agentFile(agent, 'meta.json'), { ...agent.about, finished: true });
    await this.hook('PostToolUse', { tool_name: 'Agent', tool_use_id: call, tool_response: { status: 'completed', agentId: agent.id }, ...(parent ? { agent_id: parent.id, agent_type: parent.kind } : {}) });
    this.user([{ type: 'tool_result', tool_use_id: call, content: text }], parent);
  }
}

/* ---------- on a screen of the app ---------- */

async function onScreen(cli, world) {
  const settings = JSON.parse(fs.readFileSync(cli.arg('--settings'), 'utf8'));
  const [[name, server]] = Object.entries(JSON.parse(fs.readFileSync(cli.arg('--mcp-config'), 'utf8')).mcpServers);
  const chat = world.chat(/You are "(.*?)"/.exec(fs.readFileSync(cli.arg('--append-system-prompt-file'), 'utf8'))?.[1]);
  if (!chat) return cli.exit(1);
  const resumed = cli.arg('--resume');
  const v = new ClaudeVoice(cli, resumed ?? cli.arg('--session-id'), { began: await startOf(cli.pid), hooks: settings.hooks, statusLine: settings.statusLine?.command, server: { name, ...server }, mode: cli.arg('--permission-mode') });
  if (fs.existsSync(v.file) !== !!resumed) {
    cli.write(resumed ? `No conversation found with session ID: ${resumed}\r\n` : `Error: Session ID ${v.session} is already in use.\r\n`);
    return cli.exit(1);
  }
  if (resumed && cli.args.includes('--fork-session')) {
    const copied = fs.readFileSync(v.file, 'utf8').split('\n').filter(Boolean).flatMap((l) => (l.endsWith('}') ? [JSON.parse(l)] : []));
    v.session = randomUUID();
    v.fork = [{ type: 'derived-from', sessionId: v.session, sourceSessionId: resumed }, { type: 'session-owner', sessionId: v.session }, { type: 'permission-mode', sessionId: v.session, permissionMode: 'default' }, ...copied.map((l) => ({ ...l, sessionId: v.session }))];
  }
  chat.cli = cli;
  chat.limited = false;
  v.begins();

  let [line, stash, ready, dialog, running] = ['', null, false, false, false];
  const draw = () => cli.write(`\r\x1b[K> ${line.slice(-80).replace(/\s/g, ' ')}`);

  async function run(prompt) {
    running = true;
    for (let next = prompt; next !== null; ) {
      v.begins();
      v.status('busy');
      v.user(next);
      try {
        const { turn } = v;
        void world.limitOf(v.root)?.then(() => turn.abort(new Error('limit')));
        const reply = await chat.take(v, next, world, next !== prompt);
        await v.hook('MessageDisplay', { message_id: randomUUID(), index: 0, delta: reply, final: false });
        v.says({ type: 'text', text: reply }, null, true);
        await v.hook('Stop', { last_assistant_message: reply, background_tasks: [] });
        v.write({ type: 'system', subtype: 'turn_duration' });
        v.status('idle');
      } catch (err) {
        if (cli.dead.signal.aborted) return void chat.cut();
        const limit = err.message === 'limit';
        if (!limit && !cutOff(err)) world.wrong(chat, err);
        chat.cut(limit);
        v.begins();
        if (limit) {
          await v.hook('StopFailure', { error: 'rate_limit', last_assistant_message: `${LIMIT} · resets ${world.resets}` });
          dialog = chat.limited = true;
          v.status('waiting');
        } else {
          v.user('[Request interrupted by user]');
          v.status('idle');
        }
      }
      void v.tells();
      draw();
      next = chat.waiting.splice(0).join('\n') || null;
    }
    running = false;
  }
  async function enter() {
    const text = line;
    line = stash ?? '';
    stash = null;
    draw();
    if (!text) return;
    if (!running) v.begins();
    await v.hook('UserPromptSubmit', { prompt: text }).catch(() => {});
    if (running) chat.waiting.push(text);
    else await run(text);
  }
  function key(k) {
    if (dialog) {
      if (k === '\x1b') (dialog = false), v.status('idle');
      return;
    }
    if (k.startsWith('\x1b[200~')) line += k.slice(6, -6);
    else if (k === '\r') {
      if (!ready) return;
      if (line.endsWith('\\')) line = `${line.slice(0, -1)}\n`;
      else return void enter().catch((err) => cutOff(err) || world.wrong(chat, err));
    } else if (k === '\x1b' || (k === '\x03' && running)) v.turn.abort(new Gone());
    else if (k === '\x03') line = '';
    else if (k === '\x13') [line, stash] = [stash ?? '', line];
    else if (k === '\x7f') line = line.slice(0, -1);
    else line += k;
    draw();
  }
  const text = new StringDecoder('utf8');
  let pending = '';
  let soon = null;
  cli.onInput = (data) => {
    pending += text.write(data);
    clearTimeout(soon);
    // A piece can end in the middle of the sign that begins a paste. Esc alone is a key: nothing follows it.
    if (/\x1b(\[(20{0,2})?)?$/.test(pending)) soon = setTimeout(keys, 30);
    else keys();
  };
  function keys() {
    if (pending.lastIndexOf('\x1b[200~') > pending.lastIndexOf('\x1b[201~')) return; // the rest of the paste follows
    const all = pending;
    pending = '';
    for (const k of all.match(/\x1b\[200~[\s\S]*?\x1b\[201~|[\s\S]/gu) ?? []) key(k);
  }
  cli.write('\x1b[?2004hClaude\r\n');
  v.status('idle');
  await v.hook('SessionStart', { source: resumed ? 'resume' : 'startup' });
  await sleep(150, cli.dead.signal);
  ready = true;
  await v.tells();
  draw();
}

/* ---------- outside the app ---------- */

const startOf = (pid) => new Promise((resolve) => execFile('ps', ['-o', 'lstart=', '-p', String(pid)], { env: { PATH: '/bin', TZ: 'UTC', LC_ALL: 'C' } }, (_, out) => resolve(out.trim())));

// In a terminal: the user there writes to it now and then.
async function inTerminal(cli, world) {
  const chat = world.chat(cli.chat);
  const v = new ClaudeVoice(cli, randomUUID(), { began: await startOf(cli.pid), name: chat.name });
  Object.assign(chat, { cli, session: v.session, file: v.file });
  v.status('idle');
  while (!cli.dead.signal.aborted) {
    if (!world.closing || world.lastTree?.has(chat.name)) {
      v.begins();
      const { text } = chat.played.message('user', chat.name, 'user', 'go on with the work');
      v.status('busy');
      v.user(text);
      const reply = await chat.take(v, text, world);
      v.says({ type: 'text', text: reply }, null, true);
      v.write({ type: 'system', subtype: 'turn_duration' });
      v.status('idle');
    }
    await sleep(chat.rnd.between(3_000, 10_000), cli.dead.signal);
  }
}

// `claude -p <prompt>`, which a command of another chat runs.
async function headless(cli, world) {
  const prompt = cli.arg('-p');
  const chat = world.chat(/^M-\d+ run to (\S+):/.exec(prompt)?.[1]);
  const v = new ClaudeVoice(cli, randomUUID(), { began: await startOf(cli.pid), headless: true });
  // It runs on the account of the chat whose command it is.
  Object.assign(chat, { cli, session: v.session, file: v.file, account: v.root.endsWith('personal') ? 'personal' : 'work' });
  v.begins();
  v.status('busy');
  v.user(prompt);
  const reply = await chat.take(v, prompt, world);
  v.says({ type: 'text', text: reply }, null, true);
  v.write({ type: 'system', subtype: 'turn_duration' });
  cli.write(`${reply}\n`);
  await sleep(500, cli.dead.signal); // the next look of the app sees it with its last line
  fs.rmSync(path.join(v.root, 'sessions', `${cli.pid}.json`), { force: true });
  cli.exit(0);
  chat.endedAt = Date.now();
}

// What the app asks the CLI about its account.
function answers(cli, world) {
  const email = path.basename(rootOf(cli)).replace('.claude', 'work').replace('work-', '') + '@example.com';
  const { args } = cli;
  // As many as a user with skills and plugins has.
  const COMMANDS = Array.from({ length: 80 }, (_, i) => ({ name: `skill-${i}`, description: `Use this when the user asks for thing ${i}. `.padEnd(250, 'words and more words '), argumentHint: '' }));
  if (args[0] === '--version') cli.write(`${VERSION} (Claude Code)\n`);
  else if (args[0] === 'auth') cli.write(JSON.stringify({ loggedIn: true, email, orgName: 'Example', subscriptionType: 'max' }));
  else if (args.includes('stream-json')) {
    cli.onInput = (data) => {
      const m = JSON.parse(String(data).split('\n')[0]);
      if (m.request?.subtype !== 'initialize') return;
      const models = [{ value: 'opus', displayName: 'Opus', description: 'Opus 5.5', supportedEffortLevels: ['low', 'medium', 'high'] }];
      cli.write(`${JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { commands: COMMANDS, models, account: { email, subscriptionType: 'max' } } } })}\n`);
    };
    cli.onEnd = () => cli.exit(0);
    return true;
  } else if (args.includes('--output-format')) {
    const used = world.atLimit(rootOf(cli)) ? 100 : 10;
    cli.write(JSON.stringify({ type: 'result', result: `Current session: ${used}% used · resets ${world.resets}\nCurrent week (all models): 20% used` }));
  } else return false;
  cli.exit(0);
  return true;
}

export function claude(cli, world) {
  if (cli.args.includes('--settings')) return onScreen(cli, world);
  if (cli.chat && cli.tty) return inTerminal(cli, world);
  if (answers(cli, world)) return null;
  return headless(cli, world);
}
