// Antigravity's CLI as the app meets it (1.6.1): `agy acp` for a chat of the app, `agy` in a terminal outside it, and `agy -p`.
// What it writes follows src/engine/adapters/__fixtures__/fake-agy.mjs and gemini-log.ts.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { agyRuns } from '../../src/engine/adapters/__fixtures__/fake-orders.mjs';
import { callTool, Gone, sleep } from './clis.mjs';
import { cutOff } from './work.mjs';

const MODELS = [['gemini-4-neon-high', 'Gemini 4 Neon (High)'], ['gemini-4-neon-low', 'Gemini 4 Neon (Low)']];
const CROSSES = 1_000; // ms: a busy engine reads an answer so late

class AgyVoice {
  turn = new AbortController();
  steps = new Map(); // session -> lines in its log
  last = new Map(); // session -> its last call: agy runs the calls of one session one after another

  constructor(cli, session, facts = {}) {
    Object.assign(this, { cli, session }, facts);
    this.dir = path.join(cli.home, '.gemini/antigravity-cli');
  }
  get signal() {
    return this.turn.signal;
  }
  get file() {
    return this.logOf(this.session);
  }
  logOf(session) {
    return path.join(this.dir, 'brain', session, '.system_generated/logs/transcript_full.jsonl');
  }
  begins() {
    this.turn = new AbortController();
    const { dead } = this.cli;
    if (dead.signal.aborted) this.turn.abort(new Gone());
    dead.signal.addEventListener('abort', () => this.turn.abort(new Gone()), { once: true });
  }
  log(session, l) {
    const file = this.logOf(session);
    const step = this.steps.get(session) ?? 0;
    this.steps.set(session, step + 1);
    if (!step) fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify({ step_index: step, status: 'DONE', created_at: new Date().toISOString(), ...l })}\n`);
  }

  // A call of the chat itself goes to the app over ACP, or into its log when it runs outside; an agent's into its own log.
  call(name, input, run, by = null) {
    const session = by?.id ?? this.session;
    const done = (this.last.get(session) ?? Promise.resolve()).catch(() => {}).then(() => this.runs(session, name, input, run, by));
    this.last.set(session, done);
    return done;
  }
  async runs(session, name, input, run, by) {
    if (this.signal.aborted) throw this.signal.reason;
    const id = randomUUID();
    const inLog = by || !this.update;
    if (inLog) this.log(session, { type: 'PLANNER_RESPONSE', tool_calls: [{ name, args: input }] });
    else this.update({ sessionUpdate: 'tool_call', toolCallId: id, name, title: name, kind: 'execute', status: 'in_progress', rawInput: input });
    const { text, isError = false, ...more } = await run();
    if (this.signal.aborted) throw this.signal.reason;
    if (inLog) this.log(session, { type: 'GENERIC', content: text, ...(isError ? { status: 'ERROR', error: text } : {}) });
    else this.update({ sessionUpdate: 'tool_call_update', toolCallId: id, status: isError ? 'failed' : 'completed', content: [{ type: 'content', content: { type: 'text', text } }] });
    return { text, isError, ...more };
  }
  async command(command, run, by) {
    return (await this.call('run_command', agyRuns(command), async () => ({ text: await run() }), by)).text;
  }
  tool(name, args) {
    return this.call('call_mcp_tool', { ServerName: this.server.name, ToolName: name, Arguments: args }, () => callTool(this.server, name, args, this.signal));
  }
  async queued() {}
  async agentBegins(agent, parent) {
    const from = parent?.id ?? this.session;
    agent.id = randomUUID();
    agent.kind = 'self';
    // Its call returns at once with the session it started; the agent's end is a message.
    await this.call('invoke_subagent', { Role: agent.name, TypeName: 'self', Prompt: `Look at part ${agent.name}` }, async () => {
      const file = path.join(this.dir, 'brain', from, '.system_generated/subagents', `${agent.id}.json`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ conversationId: agent.id, subagentDescriptor: { typeName: 'self', role: agent.name }, state: 'SUBAGENT_STATE_ALIVE', spawnStepIndex: this.steps.get(from) ?? 0, workspaceUris: [] }));
      this.log(agent.id, { type: 'USER_INPUT', content: `Look at part ${agent.name}` });
      return { text: JSON.stringify({ conversationId: agent.id }) };
    }, parent);
  }
  async agentEnds(agent, parent) {
    const to = parent?.id ?? this.session;
    const text = `${agent.name} is done`;
    this.log(agent.id, { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'send_message', args: { Recipient: to, Message: text } }] });
    this.log(agent.id, { type: 'GENERIC', content: 'Message sent.' });
    this.log(agent.id, { type: 'PLANNER_RESPONSE', content: text });
    this.log(to, { type: 'SYSTEM_MESSAGE', content: `[Message] timestamp=${new Date().toISOString()} sender=${agent.id} priority=MESSAGE_PRIORITY_HIGH content=${text}` });
  }
}

/* ---------- a chat of the app ---------- */

function acp(cli, world) {
  const send = (m) => cli.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  const select = (id, ...values) => ({ id, name: id, category: id, type: 'select', currentValue: values[0], options: values.map((value) => ({ value, name: value })) });
  let options = [select('model', 'gemini-4-neon'), select('thought_level', 'high', 'low'), select('mode', 'default', 'auto')];
  let v = null;
  let chat = null;
  let open = null; // the id of the prompt that waits for its answer
  let endedAt = 0;
  const start = (session, servers) => {
    const [s] = servers ?? [];
    v = new AgyVoice(cli, session, {
      server: s && { name: s.name, url: s.url, headers: Object.fromEntries(s.headers.map((h) => [h.name, h.value])) },
      update: (update) => send({ method: 'session/update', params: { sessionId: session, update } }),
    });
    chat = world.chatOf(session) ?? null;
    if (chat) chat.cli = cli;
  };
  async function run(prompt) {
    // The app sent this one before it read the answer to the last: for the app they are one turn.
    const crossed = Date.now() - endedAt < CROSSES;
    for (let next = prompt; next !== null; ) {
      v.begins();
      try {
        const reply = await chat.take(v, next, world, crossed || next !== prompt);
        v.update({ sessionUpdate: 'agent_message_chunk', messageId: randomUUID(), content: { type: 'text', text: reply } });
        next = chat.waiting.splice(0).join('\n') || null;
      } catch (err) {
        if (cli.dead.signal.aborted) return void chat.cut();
        if (!cutOff(err)) world.wrong(chat, err);
        chat.cut();
        send({ id: open, result: { stopReason: 'cancelled' } });
        return void (open = null);
      }
    }
    send({ id: open, result: { stopReason: 'end_turn' } });
    open = null;
    endedAt = Date.now();
  }
  function got({ id, method, params }) {
    const answer = (result) => send({ id, result });
    if (method === 'initialize') return answer({ protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} }, promptCapabilities: {} } });
    if (method === 'session/new' || method === 'session/load') {
      const sessionId = params.sessionId ?? randomUUID();
      start(sessionId, params.mcpServers);
      return answer({ sessionId, configOptions: options });
    }
    if (method === 'session/list') return answer({ sessions: [] });
    if (method === 'session/set_config_option') {
      options = options.map((o) => (o.id === params.configId ? { ...o, currentValue: params.value } : o));
      return answer({ configOptions: options });
    }
    if (method === 'session/cancel') return void v?.turn.abort(new Gone());
    if (method !== 'session/prompt') return id !== undefined && send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
    const text = params.prompt.map((p) => p.text ?? '').join('');
    if (!chat) {
      chat = world.chat(/You are "(.*?)"/.exec(text)?.[1]);
      if (!chat) return send({ id, error: { code: -32603, message: 'The load test does not know this chat.' } });
      Object.assign(chat, { cli, session: v.session });
    }
    // As the real one: a second prompt ends the request of the first, and the turn goes on under the new one.
    const before = open;
    open = id;
    if (before === null) return void run(text);
    send({ id: before, result: { stopReason: 'end_turn' } });
    chat.waiting.push(text);
  }
  const text = new StringDecoder('utf8');
  let rest = '';
  cli.onInput = (data) => {
    const lines = (rest + text.write(data)).split('\n');
    rest = lines.pop();
    for (const l of lines) if (l.trim()) got(JSON.parse(l));
  };
  cli.onEnd = () => cli.exit(0);
}

/* ---------- outside the app ---------- */

async function outside(cli, world, chat, prompt) {
  const v = new AgyVoice(cli, randomUUID());
  Object.assign(chat, { cli, session: v.session, file: v.file });
  const lock = path.join(v.dir, 'presence', `${v.session}.lock`);
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  cli.hold(lock);
  while (!cli.dead.signal.aborted) {
    if (!world.closing || world.lastTree?.has(chat.name)) {
      v.begins();
      const text = prompt ?? chat.played.message('user', chat.name, 'user', 'go on with the work').text;
      v.log(v.session, { type: 'USER_INPUT', content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` });
      const reply = await chat.take(v, text, world);
      v.log(v.session, { type: 'PLANNER_RESPONSE', content: reply });
      if (prompt) {
        cli.write(`${reply}\n`);
        await sleep(500, cli.dead.signal);
        cli.exit(0);
        return void (chat.endedAt = Date.now());
      }
    }
    await sleep(chat.rnd.between(3_000, 10_000), cli.dead.signal);
  }
}

export function agy(cli, world) {
  const [first] = cli.args;
  const says = { '--version': '1.6.1\n', login: 'Signed in as someone@example.com (Google OAuth).\n', models: MODELS.map((m) => `${m.join('\t')}\n`).join(''), usage: '{}\n' }[first];
  if (says) return cli.write(says), cli.exit(0);
  if (first === 'acp') return acp(cli, world);
  const prompt = cli.arg('-p');
  return outside(cli, world, world.chat(prompt ? /^M-\d+ run to (\S+):/.exec(prompt)?.[1] : cli.chat), prompt);
}
