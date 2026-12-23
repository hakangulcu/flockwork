// The CLIs of a played day: Claude, Gemini and a local model, as the engine meets them through its adapters. What a turn
// does is drawn from the seed, the chat's name and the number of the turn. A tool call goes the way of a real one, through
// the engine's MCP server. What a CLI writes on disk is what the engine reads there: its session file.
import fs from 'node:fs';
import path from 'node:path';
import { agyRuns } from '../../src/engine/adapters/__fixtures__/fake-orders.mjs';
import { clock, files, git, processes, sleep } from './room.mjs';

const DAY = 24 * 60 * 60_000;
const MINUTE = 60_000;
export const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');
export const MODELS = { claude: ['sonnet', 'haiku', 'opus'], gemini: ['gemini-neon', 'gemini-flash'], local: ['qwen', 'llama'] };
const COMMANDS = [{ name: 'compact', description: 'Shorten the chat', hint: '' }, { name: 'review', description: 'Look at the code', hint: '[file]' }];
const lines = (list) => list.map((l) => `${JSON.stringify(l)}\n`).join('');

/* ---------- session files ---------- */

export const encoded = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, '-');
export const homeOf = (account, home) => (account.configDir ? account.configDir.replace(/^~/, home) : account.provider === 'claude' ? path.join(home, '.claude') : home);

// One session of Claude Code or agy on disk.
export class Session {
  constructor(world, provider, root, cwd, id) {
    Object.assign(this, { world, provider, root, cwd, id });
    this.gemini = provider === 'gemini';
    this.brain = path.join(root, '.gemini/antigravity-cli/brain', id);
    this.file = this.gemini ? path.join(this.brain, '.system_generated/logs/transcript_full.jsonl') : path.join(root, 'projects', encoded(cwd), `${id}.jsonl`);
    this.db = path.join(root, '.gemini/antigravity-cli/conversations', `${id}.db`);
  }
  get there() {
    return fs.existsSync(this.file);
  }
  copyTo(other) {
    if (!this.there) return;
    files.write(other.file, fs.readFileSync(this.file));
  }
  write(...list) {
    const at = clock.iso();
    if (this.gemini) {
      const step = this.there ? fs.readFileSync(this.file, 'utf8').split('\n').length - 1 : 0;
      files.append(this.file, lines(list.map((l, i) => ({ step_index: step + i, created_at: at, status: 'DONE', ...l }))));
      files.write(this.db, `${this.id} ${clock.now()}`);
    } else files.append(this.file, lines(list.map((l) => ({ uuid: this.world.id('line'), timestamp: at, sessionId: this.id, cwd: this.cwd, version: '2.1.353', entrypoint: 'cli', ...l }))));
  }
  user(text) {
    this.write(this.gemini ? { type: 'USER_INPUT', content: text } : { type: 'user', message: { role: 'user', content: text } });
  }
  says(text, ends = true) {
    if (this.gemini) return this.write({ type: 'PLANNER_RESPONSE', content: text });
    this.write({ type: 'assistant', message: { id: this.world.id('msg'), model: 'claude-opus-5-5', role: 'assistant', stop_reason: ends ? 'end_turn' : 'tool_use', usage: { input_tokens: 300, output_tokens: 20 }, content: [{ type: 'text', text }] } });
    if (ends) this.write({ type: 'system', subtype: 'turn_duration', durationMs: 1000 });
  }
  calls(name, input, result, ok = true) {
    if (this.gemini) {
      this.write({ type: 'PLANNER_RESPONSE', tool_calls: [{ name: name === 'Bash' ? 'run_command' : 'edit_file', args: name === 'Bash' ? agyRuns(input.command) : { Path: input.file_path, Edits: [{ Target: 'a', Replacement: 'b' }] } }] });
      if (result !== null) this.write({ type: name === 'Bash' ? 'RUN_COMMAND' : 'CODE_ACTION', content: result, ...(ok ? {} : { status: 'ERROR', error: result }) });
      return;
    }
    const id = this.world.id('toolu');
    this.write({ type: 'assistant', message: { id: this.world.id('msg'), model: 'claude-opus-5-5', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] } });
    if (result !== null) this.write({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: result, is_error: !ok }] } });
  }
}

/* ---------- a terminal that a CLI draws on ---------- */

export class FakeScreen {
  text = 'Welcome\r\n> ';
  constructor(size, says) {
    Object.assign(this, { size: { ...(size ?? { cols: 80, rows: 24 }) }, says, hears: new Set() });
  }
  onData(f) {
    this.hears.add(f);
  }
  draw(text) {
    this.text = (this.text + text).slice(-2_000);
    for (const f of this.hears) f(text);
  }
  type(data) {
    this.says(`keys: ${JSON.stringify(data)}`);
    this.draw(data);
    this.onKeys?.(data);
  }
  resize(cols, rows) {
    this.says(`resize ${cols}x${rows}`);
    this.size = { cols, rows };
  }
  repaint() {
    this.says('repaint');
  }
}

/* ---------- a CLI that runs a chat ---------- */

export class Cli {
  constructor(life, name, options) {
    Object.assign(this, { life, name, options, world: life.world });
    this.provider = options.account.provider;
    this.id = options.mcp.url.split('/').pop(); // of its chat, which can get another name
    this.listeners = new Set();
    this.turnNo = 0;
    this.inTurn = false;
    this.ended = false;
    this.sent = [];
    this.asked = []; // questions that came in the middle of a turn: how to answer them, as the app put it
    this.session = null;
    this.waits = new Map(); // requestId -> goes on
    this.cost = options.sessionCostUsd ?? 0;
    this.context = (options.resumeSessionId && this.chat?.contextTokens) || 1_000;
    this.deaf = life.luck('deaf', name, life.clis.length).chance(0.04); // does not end when it is told to
    this.pid = processes.add({ command: `${this.provider}-cli ${name}`, ppid: process.pid, onSignal: (s) => this.signalled(s) });
    if (options.screen) {
      this.screen = new FakeScreen(options.screen, (line) => this.say(line));
      this.screen.onKeys = (data) => this.keys(data);
    }
    this.sessionOpened = !this.screen;
  }
  say(line) {
    this.life.say(`cli ${this.name}: ${line}`);
  }
  luck(...what) {
    return this.life.luck(...what, this.name);
  }
  get account() {
    return this.options.account;
  }
  // Does the engine still use it? One listener stays when it has let go, and only logs the end.
  get used() {
    return !this.ended && !this.life.over && this.listeners.size > 1;
  }
  get chat() {
    return this.world.state.chats.find((c) => c.id === this.id);
  }
  on(f) {
    this.listeners.add(f);
    return () => this.listeners.delete(f);
  }
  emit(e) {
    if (this.life.over || this.ended) return;
    if (e.type === 'exit') {
      this.ended = true;
      this.inTurn = false;
      processes.drop(this.pid);
    }
    for (const f of [...this.listeners]) f(e);
  }
  item(item) {
    this.emit({ type: 'item', item });
  }
  signalled(signal) {
    if (this.deaf && signal !== 'SIGKILL') return false;
    queueMicrotask(() => this.emit({ type: 'exit', code: null, signal, error: null }));
    return true;
  }

  /* ---------- what the engine tells it ---------- */

  prompt(text, images) {
    this.say(`prompt${images?.length ? ` with ${images.length} image(s)` : ''}: ${text}`);
    if (this.inTurn) this.say('BUG: a prompt during a turn');
    if (this.luck('takes', this.turnNo, text.length).chance(0.015)) throw new Error('it takes nothing now');
    this.heard(text);
    this.begins(text);
  }
  sendNow(text, images) {
    this.say(`sendNow${images?.length ? ` with ${images.length} image(s)` : ''}: ${text}`);
    this.sent.push(text);
    this.heard(text);
  }
  heard(text) {
    for (const [, tool, chat, ticket] of text.matchAll(/\b(ask|tell)\(chat: "([^"]+)"(?:, ticket: "([0-9a-f]{8})")?/g)) this.asked.push({ tool, chat, ticket });
  }
  answerPermission(requestId, allow) {
    this.say(`${allow ? 'allows' : 'refuses'} ${requestId}`);
    this.waits.get(requestId)?.();
  }
  answerQuestion(requestId, answers, note) {
    this.say(`answers ${requestId}: ${JSON.stringify(answers)}${note ? ` (${note})` : ''}`);
    this.waits.get(requestId)?.();
  }
  async set(what, value) {
    this.say(`set ${what} ${value}`);
    const luck = this.luck('set', what, value, this.turnNo);
    if (luck.chance(0.1)) throw new Error(`${what} cannot be set now`);
    await sleep(luck.ms(200));
    return this.provider === 'claude' && luck.chance(0.8) ? undefined : 'restart';
  }
  setModel(model) {
    return this.set('model', model);
  }
  setEffort(effort) {
    return this.set('effort', effort);
  }
  setPermissionMode(mode) {
    return this.set('mode', mode);
  }
  canRestart() {
    return !this.inTurn && !this.typing;
  }
  goesOnWith() {
    return this.taken ?? [];
  }
  async interrupt() {
    this.say('interrupt');
    const luck = this.luck('interrupt', this.turnNo);
    if (luck.chance(0.15)) return new Promise(() => {});
    await sleep(luck.ms(400));
    const sent = this.sent.splice(0);
    if (this.inTurn && !this.ended) this.ends('');
    if (!sent.length || luck.chance(0.4)) return sent;
    // It cannot give them back: they are its next turn.
    this.taken = sent;
    void sleep(50).then(() => this.used && !this.inTurn && (this.emit({ type: 'typed', text: null }), this.begins(sent.join('\n'))));
    return [];
  }
  async stop() {
    this.say('stop');
    if (this.ended) return;
    const luck = this.luck('stop', this.turnNo);
    this.turnNo++;
    if (this.deaf) return new Promise(() => {});
    if (luck.chance(0.03)) throw new Error('stop failed');
    await sleep(luck.ms(1_200));
    this.emit({ type: 'exit', code: 0, error: null });
  }
  async kill() {
    this.say('kill');
    await sleep(20);
    this.emit({ type: 'exit', code: null, signal: 'SIGKILL', error: null });
  }

  /* ---------- on its screen ---------- */

  // Where a CLI on a screen begins: it may ask something first, and the user answers there or ends it.
  async opens() {
    const luck = this.luck('opens', this.life.clis.length);
    await sleep(luck.ms(600));
    if (luck.chance(0.12)) {
      this.emit({ type: 'waits', why: 'Do you trust the files in this folder?' });
      const at = luck.ms(3);
      await sleep(5_000 + luck.ms(60_000));
      if (at === 0) return this.emit({ type: 'exit', code: 1, error: 'It ended at a question.', asked: true });
      this.emit({ type: 'waits', why: null });
    }
    if (this.ended) return;
    this.sessionOpened = true;
    this.emit({ type: 'started' });
  }
  keys(data) {
    if (!this.used || !this.sessionOpened) return;
    const luck = this.luck('keys', data, this.turnNo);
    const what = data.trim();
    if (what === '/exit') return void sleep(100).then(() => this.emit({ type: 'exit', code: 0, error: null, byUser: true }));
    if (what === '/clear') {
      if (this.inTurn) return;
      this.session = null;
      return this.opensSession(false);
    }
    if (what === '/branch') return this.inTurn ? undefined : this.opensSession(true);
    if (what === '/model') return this.emit({ type: 'settings', model: { id: luck.pick(MODELS[this.provider]), label: null } });
    if (what === '/effort') return this.emit({ type: 'settings', effort: luck.pick(['low', 'high']) });
    if (what === '/plan') return this.emit({ type: 'settings', permissionMode: luck.pick(['auto', 'manual']) });
    if (what === 'y' && this.waits.size) {
      const [requestId, goesOn] = [...this.waits][0];
      this.emit({ type: 'request_closed', requestId, answer: 'Yes' });
      return goesOn();
    }
    this.typed(what || null);
  }
  // The user types, or (null) the CLI goes on by itself.
  typed(text) {
    if (!this.used || (this.inTurn && text === null)) return;
    if (!this.session) this.opensSession(false);
    this.emit({ type: 'typed', text });
    if (!this.inTurn) this.begins(text ?? 'a task ended');
  }

  /* ---------- a turn ---------- */

  opensSession(branched) {
    const { resumeSessionId, forkSession, account, cwd } = this.options;
    const again = !branched && !this.hadSession && resumeSessionId && !forkSession;
    const before = this.session ?? (this.hadSession ? null : resumeSessionId);
    this.hadSession = true;
    this.session = again ? resumeSessionId : this.world.id('session');
    const root = homeOf(account, this.world.home);
    this.log = new Session(this.world, this.provider, root, cwd, this.session);
    if (before && !again) new Session(this.world, this.provider, root, cwd, before).copyTo(this.log);
    this.emit({ type: 'session', sessionId: this.session, ...(branched ? { branched: true } : {}) });
  }
  live(no) {
    return this.inTurn && no === this.turnNo && !this.ended && !this.life.over;
  }
  begins(prompt) {
    const no = ++this.turnNo;
    const luck = this.luck('turn', this.life.count(this.name));
    this.inTurn = true;
    this.sent = [];
    this.taken = null;
    if (!this.session) this.opensSession(false);
    this.log.user(prompt.slice(0, 2_000));
    this.emit({ type: 'state', state: 'working' });
    this.turn(no, luck, prompt).catch((err) => this.say(`BUG: ${err.stack}`));
  }
  async turn(no, luck, prompt) {
    const live = () => this.live(no);
    const { world } = this;
    const full = () => world.fullness(this.account.name, this.chat?.model ?? this.options.model);
    const atOnce = !!full() && luck.chance(0.5);
    await sleep(luck.ms(atOnce ? 100 : 2_000));
    if (!live()) return;
    if (/^\/\w/.test(prompt)) {
      if (prompt.startsWith('/compact')) (this.context = 2_000), this.emit({ type: 'compacted' });
      return this.ends('Compacted.');
    }
    if (this.context > (this.provider === 'local' ? 58_000 : 180_000)) (this.context = 2_000), this.emit({ type: 'compacted' }); // it is full
    if (!atOnce) {
      this.emit({ type: 'works' });
      this.emit({ type: 'alive' });
      if (luck.chance(0.03)) return; // no sign any more
      for (let acts = 1 + luck.ms(5); acts > 0; acts--) {
        await this.act(luck, live);
        if (!live()) return;
        await sleep(luck.ms(4_000));
        if (!live()) return;
      }
    }
    const at = full();
    if (at) {
      this.emit({ type: 'account_limit', resetsAt: at.says === 'when' ? clock.iso(at.until) : at.says === 'past' ? clock.iso(clock.now() - MINUTE) : null, ...(at.model ? { model: at.model } : {}) });
      if (luck.chance(0.1)) return this.emit({ type: 'exit', code: 1, error: 'gone at the limit' });
      if (luck.chance(0.3)) await sleep(luck.ms(2_000));
      return live() ? this.ends('') : undefined;
    }
    if (luck.chance(0.04)) return this.emit({ type: 'exit', code: 1, ...(luck.chance(0.3) ? { signal: 'SIGSEGV' } : {}), error: 'It broke.' });
    if (luck.chance(0.04)) {
      this.item({ type: 'error', text: 'API Error: 529' });
      return this.ends('', 'API Error: 529');
    }
    if (luck.chance(0.03)) return this.ends('', 'Your login has expired. Please run /login');
    if (this.sent.length && luck.chance(0.3)) {
      const rest = this.sent.splice(luck.ms(this.sent.length));
      this.emit({ type: 'answered', waits: rest });
      await sleep(luck.ms(2_000));
      if (!live()) return;
    }
    const text = luck.chance(0.08) ? '' : `Answer ${world.count('answer')} of ${this.name}.${luck.chance(0.05) ? ' More of it.'.repeat(900) : ''}`;
    if (text) {
      this.emit({ type: 'partial', kind: 'assistant_text', text: text.slice(0, 5) });
      this.item({ type: 'assistant_text', text });
      this.log.says(text);
    }
    this.ends(text, undefined, luck.chance(0.1) ? 'Before that.' : undefined);
  }
  ends(resultText, error, earlierText) {
    const luck = this.luck('usage', this.turnNo);
    this.turnNo++;
    this.context += luck.ms(this.provider === 'local' ? 40_000 : 30_000);
    if (luck.chance(0.12)) this.context = Math.round(this.context / 2); // it dropped old tool results
    this.cost += 0.25;
    const known = !luck.chance(0.1);
    this.emit({
      type: 'turn_end', resultText, ...(earlierText ? { earlierText } : {}), ...(error ? { error } : {}),
      usage: {
        inputTokens: known ? luck.ms(900) : null, outputTokens: known ? luck.ms(900) : null, cacheReadTokens: known ? luck.ms(9_000) : null, costUsd: this.provider === 'claude' ? 0.25 : null,
        ...(this.provider === 'claude' ? { sessionCostUsd: this.cost } : {}), contextTokens: known ? this.context : null, contextWindow: this.provider === 'local' ? 65_536 : 200_000,
      },
    });
    this.inTurn = false;
    this.waits.clear();
  }

  async act(luck, live) {
    const draw = () => {
      let at = luck() * ALL;
      return ACTS.find(([often]) => (at -= often) < 0);
    };
    const { asked } = this;
    if (asked.length && luck.chance(0.6)) {
      const { tool, chat, ticket } = asked.pop();
      return void (await this.app(luck, tool, { chat, message: `It works like this (${this.world.count('told')}).`, reason: 'it asked', summary: 'How it works', ...(ticket ? { ticket } : {}) }));
    }
    const late = luck.chance(0.25) && this.world.own.find((c) => c.parentId === this.id && c.state === 'working');
    if (late) return void (await this.app(luck, 'interrupt', { chat: late.name, reason: 'it takes too long' }));
    let act = draw();
    // A local model only answers: it is refused these, and mostly knows it.
    if (this.provider === 'local' && String(act[2]).includes('c.app(') && luck.chance(0.8)) act = ACTS[0];
    await act[2](this, luck, live);
  }
  // A call of one of the CLI's own tools.
  async uses(luck, name, input, run, more = {}) {
    const callId = this.world.id('call');
    this.item({ type: 'tool_call', callId, name, input, subagentOf: null, ...more.call });
    await sleep(luck.ms(more.ms ?? 1_500));
    if (this.ended) return;
    const { ok = true, text = 'done', ...rest } = (await run?.()) ?? {};
    this.item({ type: 'tool_result', callId, ok, text, ...rest });
    if (this.log && ['Bash', 'Edit', 'Write'].includes(name)) this.log.calls(name, input, text, ok);
  }
  // One of the app's tools.
  async app(luck, tool, args, more) {
    this.emit({ type: 'works' });
    const callId = this.world.id('call');
    this.item({ type: 'tool_call', callId, name: `mcp__${this.options.mcp.name}__${tool}`, input: args, subagentOf: null });
    const r = await this.world.call(this.life, this.name, this.options.mcp, tool, args, { progress: this.provider === 'claude', ...more });
    if (r && !this.ended) this.item({ type: 'tool_result', callId, ok: !r.isError, text: r.text });
    if (r) this.heard(r.text);
    return r;
  }
}

const edit = (file, was, is) => ({ path: file, created: false, truncated: false, hunks: [{ oldStart: 1, newStart: 1, lines: [`-${was}`, `+${is}`] }] });
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

async function asksUser(c, luck, live) {
  const requestId = c.world.id('request');
  const question = luck.chance(c.provider === 'local' ? 0.1 : 0.45);
  const waits = new Promise((r) => c.waits.set(requestId, r));
  if (question) c.item({ type: 'question', requestId, questions: [{ question: 'Which one?', header: 'Pick', multiSelect: false, options: [{ label: 'This', description: 'the first' }, { label: 'That', description: 'the second' }] }], ...(luck.chance(0.1) ? { raw: '{"q":1}' } : {}) });
  else c.item({ type: 'permission_request', requestId, tool: luck.pick(['Bash', 'Edit', 'ExitPlanMode']), input: { command: 'rm x', plan: 'First this.' } });
  c.emit({ type: 'state', state: 'needs_permission' });
  c.world.asked(c.life, { chatId: c.id, requestId, question });
  if (luck.chance(0.15)) {
    await sleep(luck.ms(60_000));
    if (!live() || !c.waits.has(requestId)) return;
    c.emit({ type: 'request_closed', requestId, ...(luck.chance(0.5) ? { answer: 'This' } : {}) });
  } else await waits;
  c.waits.delete(requestId);
  if (live()) c.emit({ type: 'state', state: 'working' });
}

// What a turn may do, each as often as its number says.
const ACTS = [
  [8, 'thinks', async (c, luck) => {
    c.emit({ type: 'partial', kind: 'thinking', text: 'Hm' });
    await sleep(luck.ms(500));
    c.item({ type: 'thinking', text: 'Hmm, the parser.' });
  }],
  [6, 'says', async (c) => c.item({ type: 'assistant_text', text: 'I look at it now.' })],
  [8, 'reads', (c, luck) => c.uses(luck, 'Read', { file_path: path.join(c.options.cwd, 'README.md') }, () => ({ text: 'demo' }))],
  [16, 'edits', (c, luck) => {
    const own = c.options.cwd;
    const inTask = c.world.worktrees.some((w) => own.startsWith(w));
    const file = path.join(luck.chance(0.9) ? own : luck.pick([own, ...c.world.worktrees]), luck.pick(['src/parser.js', 'README.md', 'notes.txt']));
    return c.uses(luck, luck.pick(['Edit', 'Write']), { file_path: file, old_string: 'a', new_string: 'b' }, () => {
      if (inTask && !c.options.readOnly) write(file, `line ${c.world.count('edit')}\n`);
      return { diffs: [edit(file, 'a', 'b')] };
    });
  }],
  [14, 'runs', (c, luck) => {
    const own = c.options.cwd;
    const command = luck.pick(['git commit -am "work"', 'git commit -am "work"', 'git push', 'npm test', 'ls', 'gh pr create', 'cd .. && ls']);
    return c.uses(luck, 'Bash', { command, description: 'as asked' }, () => {
      if (command.startsWith('git commit') && c.world.worktrees.some((w) => own.startsWith(w)) && !c.life.over) {
        try {
          git(own, 'add', '-A');
          git(own, 'commit', '--quiet', '-m', `work ${c.world.count('commit')}`);
        } catch {
          return { ok: false, text: 'nothing to commit', exitCode: 1 };
        }
      }
      return command === 'npm test' && luck.chance(0.5) ? { ok: false, text: '1 failed', exitCode: 1 } : { text: 'ok' };
    }, { ms: 8_000 });
  }],
  [8, 'starts an agent', async (c, luck, live) => {
    const input = { description: luck.pick(['Read the parser', 'Review the change', 'Write the tests', `Ask ${c.world.other(luck, c.id)}`]), prompt: 'Look at src/parser.js and say what it does.', subagent_type: 'general-purpose' };
    const no = c.options.nudge?.(input.description, input.prompt);
    if (no) c.say(`its agent is refused: ${no}`);
    if (no && luck.chance(0.5)) return;
    const callId = c.world.id('call');
    const agentId = c.world.id('agent');
    c.item({ type: 'tool_call', callId, name: 'Agent', input, subagentOf: null });
    c.item({ type: 'subagent', callId, status: 'started', description: input.description, agentId, kind: 'general-purpose' });
    const inFront = c.options.answersChat?.();
    if (inFront) c.say('its agent stays in front');
    const work = async () => {
      await sleep(luck.ms(5_000));
      const inner = c.world.id('call');
      c.item({ type: 'tool_call', callId: inner, name: 'Read', input: { file_path: 'src/parser.js' }, subagentOf: callId });
      c.item({ type: 'tool_result', callId: inner, ok: true, text: 'the parser' });
      c.item({ type: 'subagent', callId, status: 'progress', description: 'reads' });
      await sleep(luck.ms(20_000));
      if (luck.chance(0.1)) return c.item({ type: 'subagent', callId, status: 'failed', description: input.description, agentId });
      c.item({ type: 'subagent', callId, status: 'done', description: input.description, agentId, text: 'It parses.' });
      c.item({ type: 'tool_result', callId, ok: true, text: 'It parses.' });
      if (luck.chance(0.5)) c.emit({ type: 'agents_rest' });
      if (!live() && luck.chance(0.6)) c.typed(null); // it goes on by itself
    };
    if (inFront || luck.chance(0.6)) await work();
    else void work();
  }],
  [3, 'gets an image', (c, luck) => c.uses(luck, 'Read', { file_path: 'shot.png' }, () => {
    const image = c.options.saveImage('image/png', luck.chance(0.8) ? PNG : 'AAAA');
    return { text: image ? 'an image' : 'no image', ...(image ? { images: [image] } : {}) };
  })],
  [14, 'asks', (c, luck) => c.app(luck, 'ask', { chat: c.world.other(luck, c.id), message: `Question ${c.world.count('ask')} of ${c.name}: how does it work?`, reason: 'it knows', ...(luck.chance(0.8) ? { summary: 'How it works' } : {}) }, luck.chance(0.07) ? { gives: luck.ms(15_000) } : {})],
  [6, 'asks many', (c, luck) => {
    const ask = () => ({ chat: c.world.other(luck, c.id), message: `Question ${c.world.count('ask')} of ${c.name} to several`, reason: 'they know', summary: 'All of them' });
    return c.app(luck, 'ask_many', { asks: [ask(), ask(), ...(luck.chance(0.3) ? [ask()] : [])] }, luck.chance(0.05) ? { gives: luck.ms(15_000) } : {});
  }],
  [12, 'tells', (c, luck) => c.app(luck, 'tell', { chat: c.world.other(luck, c.id), message: `Note ${c.world.count('tell')} of ${c.name}`, reason: 'it asked', summary: 'A note', ...(luck.chance(0.05) ? { ticket: 'deadbeef' } : {}) })],
  [2, 'interrupts', (c, luck) => c.app(luck, 'interrupt', { chat: c.world.kid(luck, c.id), reason: 'it takes too long' })],
  [5, 'opens a chat', (c, luck) => c.app(luck, 'open_chat', {
    name: luck.chance(0.8) ? `Helper ${c.world.count('helper')}` : c.world.other(luck, c.id), purpose: 'reads the parser', reason: 'the other provider', summary: 'A helper', ...(luck.chance(0.6) ? { account: luck.pick(c.world.accountNames) } : {}),
    ...(luck.chance(0.3) ? { model: luck.pick(Object.values(MODELS).flat()) } : {}), ...(luck.chance(0.3) ? { effort: luck.pick(['low', 'max']) } : {}), ...(luck.chance(0.3) ? { sendMe: 'files', asksUserFirst: 'nothing' } : {}),
    ...(luck.chance(0.3) ? { taskId: c.world.taskName(luck), coder: luck.chance(0.6) } : {}),
  })],
  [3, 'makes a task', (c, luck) => c.app(luck, 'new_task', { name: `Task ${c.world.count('task')}`, reason: 'a job of its own', ...(luck.chance(0.4) ? { startNow: true } : {}) })],
  [5, 'needs the user', (c, luck) => c.app(luck, 'need_user', { what: `Please look at number ${c.world.count('need')}`, ...(luck.chance(0.5) ? { mergeOf: c.world.taskName(luck) } : {}) })],
  [5, 'lists', (c, luck) => c.app(luck, 'list_chats', {})],
  [1, 'calls wrongly', (c, luck) => c.app(luck, luck.pick(['ask', 'fly']), { chat: 'X' })],
  [9, 'asks the user', async (c, luck, live) => {
    // A local model asks again when it is refused.
    for (let more = c.provider === 'local' ? 4 : 1; more > 0 && live(); more--) await asksUser(c, luck, live);
  }],
  [4, 'says its limits', async (c, luck) => c.emit({ type: 'limits', fiveHour: { usedPct: luck.ms(101), resetsAt: clock.iso(clock.now() + 3 * 60 * MINUTE) }, weekly: luck.chance(0.5) ? { usedPct: luck.ms(99), resetsAt: clock.iso(clock.now() + 3 * DAY) } : null })],
  [2, 'says its commands', async (c) => (c.emit({ type: 'commands', commands: COMMANDS }), c.emit({ type: 'image_input', supported: c.provider !== 'local' }))],
  [2, 'is compacted', async (c) => ((c.context = 2_000), c.emit({ type: 'compacted' }))],
  [1, 'cannot be read', async (c) => c.emit({ type: 'unreadable', lines: [{ type: 'assistant', why: 'TypeError' }] })],
  [5, 'starts a CLI', (c, luck) => c.world.runs(c, luck)],
  [4, 'works long', (c, luck) => sleep(20_000 + luck.ms(150_000))],
];
const ALL = ACTS.reduce((n, [often]) => n + often, 0);
