// A fake interactive `claude` for tests: runs in a pseudo-terminal, fires the hooks of --settings, and writes a transcript
// and its entry in <config>/sessions, in the order the real one does (2.1.352).
// Usage: node fake-claude-screen.mjs <scenario.json> <claude args...>
// Scenario: { record, trust?: true (asks first, as 2.1.357 does: "No, exit" is chosen, arrows move, Enter confirms; in a worktree it names the repository too) or { path?: another folder that it names, says?: other words, asksMore?: true (another question after it), stuck?: true (no arrow moves its pointer), deaf?: true (it takes no Enter before the second one) }, menus?: names of MENUS (what 2.1.357 asks a new account before it starts, one after the other; each is recorded as it is drawn), slowStart?: ms (then its MCP servers take so long, under a spinner and its empty line), fails?: true (it ends before it has started), noHooks?: true, slowHook?: ms before a prompt's hook (its answer can block the prompt),
// losesEnter?: true (the first one after a paste) or 'turn' (the first one during a turn), keepsLate?: true (it keeps a message that comes during a turn to
// itself, and fires its hook only after the turn, as 2.1.357 does with one that comes just as a turn begins), slowKeys?: ms until it looks at a key, asksAfter?: ms from a PreToolUse's
// answer to the question on the screen; the app hears of it as much later, running?: tasks that outlive every turn, asksAccount?: { option?: other words for
// "continue", reads?: other words for "read," in the second question, again?: true } (a fork asks whether to copy the session
// to this account, in two questions as 2.1.353 drew them; again: both of them twice), vim?: true (the first Esc only leaves its INSERT mode),
// toolMs?: how long a command runs that was allowed, shell?: true (a command runs on behind its turns: after the first one the status is 'shell' in place of 'idle') }. It records each start, the keys it got, each
// prompt it took, each tool that was let go and each command that runs.
// orders?: a file (fake-orders.mjs): a prompt that names one of its orders does that; it also runs without --settings, as in a
// terminal of the user's, takes the prompt that ends its command line, also with -p, and asks for trust once per folder and
// account. Its subagents go to the background, and each report is a turn of its own, unless the call or the app's hook says
// run_in_background: false. The last call of each is SubagentHandback, with its report. From version 2.1.354 on a report is a
// line of its own, and a notice that nobody answers follows its turn; before, that notice was the report. An account whose settings.json names an ANTHROPIC_BASE_URL is at its limit when that says so.
// What a prompt does is its first word: BROKEN writes a line that is not JSON and one of an unknown shape before its answer, CRON plans a prompt for later, CD <folder> leaves its shell there, RENAMED answers in a line of an
// unknown type, HOLD works until Esc, MUTE does so without a word, RUN does so with a command that
// needs no permission, ASK wants permission for a command (any key but Esc is yes, on the screen), SOON does so after 600 ms, QUESTION asks the user ("1" on the screen), LIMIT hits the account's limit once, ERR ends in an API error, CHILD
// starts a command that outlives the turn, LATE sends a sign of its work only after its Stop (LATE BARE without a turn_duration), BLOCKED meets a Stop hook of the user's own that takes 2 s and sends Claude back to work, READS has a subagent read a text and an image, AGENT starts a subagent that starts another one, and calls again when it is
// refused, BACK <ms> (anywhere) starts two in the background, of which one starts one too; they report after so long (without <ms>, once <record>.end is there), AGENTS runs a tree of agents until the file <record>.end is there (with
// the word "behind" the turn does not wait for them, and the CLI goes on by itself once they are done), anything else is answered with "done: <prompt>". /quiet says nothing at all, /menu opens a menu (Esc closes
// it), /menu 2 one of two levels, "?" in an empty line the help (Esc closes that too, and the status does not tell it), /mode auto and /model <id> set these, /remote-control turns that on, /resume <id> opens a session, and /clear and /exit do what they do.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { brokenAt, chooseTrust, follow, ordersOf, PRINT_MS, shell, sleep, trustedIn } from './fake-orders.mjs';

// Title, words, options (none: only Enter goes on) and the last line, as 2.1.357 draws them.
const MENUS = {
  notes: ['Security notes:', 'Claude can make mistakes. You should always review its answers.', [], 'Press Enter to continue…'],
  chrome: ['Claude in Chrome extension detected', 'Claude will use your Chrome browser by default.', ['No, keep browser tools off', 'Yes, use my browser'], 'enter to confirm · esc to keep browser tools off'],
  mcp: ['New MCP server found in .mcp.json: tools', 'MCP servers may run code.', ['Use this MCP server', 'Continue without it'], 'enter to confirm · esc to cancel'],
  compact: ['Autocompact now defaults to 400k tokens', 'You can change it at any time with /autocompact.', ['Apply (all models)', 'Keep 1M'], 'enter to confirm · esc to close'],
};

const [scenarioPath, ...args] = process.argv.slice(2);
const isOrder = /^Order [A-Z]\d+\b/.test(args.at(-1) ?? '') || !!ordersOf(JSON.parse(fs.readFileSync(scenarioPath, 'utf8')))(args.at(-1) ?? '');
if ((args.includes('-p') && !isOrder) || args[0] === 'auth' || args[0] === '--version') await import('./fake-claude.mjs');
else await screen();

async function screen() {
  const scenario = JSON.parse(fs.readFileSync(scenarioPath, 'utf8'));
  const record = (entry) => fs.appendFileSync(scenario.record, JSON.stringify(entry) + '\n');
  const arg = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const prints = args.includes('-p');
  if (scenario.orders) process.title = ['claude', ...args].join(' '); // ps shows it as it shows the real one
  const settings = scenario.orders && !arg('--settings') ? {} : JSON.parse(fs.readFileSync(arg('--settings'), 'utf8'));
  const root = process.env.CLAUDE_CONFIG_DIR ?? path.join(process.env.FAKE_HOME ?? process.env.HOME, '.claude');
  const entry = path.join(root, 'sessions', `${process.pid}.json`);
  let session = arg('--resume') ?? arg('--session-id') ?? randomUUID();
  let mode = { manual: 'default' }[arg('--permission-mode')] ?? arg('--permission-mode');
  let model = arg('--model');
  let line = '';
  let stash = null;
  let dialog = null; // takes the keys: (key) => void
  let turn = null; // { prompt, stop() }
  let over = scenario.vim ? 1 : 0; // what takes an Esc before the turn does, and shows in no status
  let escaped = false; // Esc came before the turn, while the prompt's hook was asked
  let waiting = []; // messages taken during the turn
  const kept = []; // the same, and no hook has told of them yet (keepsLate)
  let ends = false; // its last hooks run
  let cost = 0;
  let pending = '';
  let mounted = false; // before this, keys go into the line and an Enter is lost
  let limited = '';
  let running = scenario.running ?? []; // agents and commands that outlive the turn
  let crons = []; // prompts for later
  let shellAt = process.cwd(); // the folder that its shell stands in
  let bridge = null; // Remote Control
  let afterStop = null;
  let cutHook = null; // while the user's own Stop hook runs: Esc ends it
  // Forked/branched lines held until the first write (or normal exit), as Claude Code 2.1.353 creates fork files late.
  let pendingForkLines = null;
  if (scenario.orders) process.on('uncaughtException', (err) => (record({ kind: 'broke', error: `${err.stack} ${err.cause ?? ''}` }), process.exit(1)));
  record({ kind: 'start', args, pid: process.pid, settings, secret: JSON.stringify(process.env).includes('Bearer') });

  // Encode cwd under <root>/projects/ the same way Claude Code and prepareFork do.
  const inProjects = fs.realpathSync(process.cwd()).replace(/[^a-zA-Z0-9]/g, '-');
  const transcript = () => path.join(root, 'projects', inProjects, `${session}.jsonl`);
  const flushFork = () => {
    if (!pendingForkLines) return;
    const lines = pendingForkLines;
    pendingForkLines = null;
    fs.mkdirSync(path.dirname(transcript()), { recursive: true });
    fs.appendFileSync(transcript(), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  };
  const stageFork = (srcPath) => {
    const copied = fs.existsSync(srcPath)
      ? fs
          .readFileSync(srcPath, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((raw) => ({ ...JSON.parse(raw), sessionId: session }))
      : [];
    pendingForkLines = [
      { type: 'session-owner', sessionId: session },
      { type: 'permission-mode', sessionId: session, permissionMode: 'default' },
      ...copied,
      ...cutCalls(copied),
    ];
  };
  // A call without a result, as a question that is still open in the first session: 2.1.358 closes it in the copy, says a word to
  // that and waits. It does not ask again (seen on 24 December 2026).
  const cutCalls = (lines) => {
    const blocks = lines.flatMap((l) => (Array.isArray(l.message?.content) ? l.message.content : []));
    const open = blocks.filter((b) => b.type === 'tool_use' && !blocks.some((r) => r.type === 'tool_result' && r.tool_use_id === b.id));
    const line = (l) => ({ isSidechain: false, uuid: randomUUID(), timestamp: new Date().toISOString(), sessionId: session, ...l });
    if (open.length) process.stdout.write("Interrupted · no answers saved for Claude's questions\r\n");
    return !open.length ? [] : [
      line({ type: 'user', message: { role: 'user', content: open.map((b) => ({ type: 'tool_result', tool_use_id: b.id, is_error: true, content: "[Tool call interrupted: the session ended before this call's result was recorded]" })) } }),
      line({ type: 'assistant', message: { id: `msg_${randomUUID()}`, model: '<synthetic>', content: [{ type: 'text', text: 'No response requested.' }], usage: { input_tokens: 0, output_tokens: 0 } } }),
    ];
  };
  const write = (l) => {
    flushFork();
    fs.mkdirSync(path.dirname(transcript()), { recursive: true });
    const entryLine = { isSidechain: false, uuid: randomUUID(), timestamp: new Date().toISOString(), sessionId: session, ...l };
    fs.appendFileSync(transcript(), JSON.stringify(entryLine) + '\n');
  };
  const user = (content, extra = {}) => write({ type: 'user', message: { role: 'user', content }, ...extra });
  const says = (block) => write({ type: 'assistant', message: { id: `msg_${randomUUID()}`, model, content: [block], usage: { input_tokens: 10, output_tokens: 5 } } });
  const procStart = scenario.orders && execFileSync('ps', ['-o', 'lstart=', '-p', String(process.pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } }).trim();
  const status = (s) => {
    fs.mkdirSync(path.dirname(entry), { recursive: true });
    const more = scenario.orders ? { ...(arg('--name') && { name: arg('--name') }), cwd: process.cwd(), procStart, kind: 'interactive', entrypoint: prints ? 'sdk-cli' : 'cli', updatedAt: Date.now() } : {};
    fs.writeFileSync(entry, JSON.stringify({ pid: process.pid, sessionId: session, status: s === 'idle' && scenario.shell && cost ? 'shell' : s, ...(bridge && { bridgeSessionId: bridge }), ...more }));
  };
  const draw = () => prints || process.stdout.write(`\r\x1b[K> ${line}`);
  // A command of the app's. It may end before it has read what it gets.
  const command = (line, input) => {
    try {
      return execFileSync('/bin/sh', ['-c', line], { input, encoding: 'utf8' });
    } catch (err) {
      if (err.code !== 'EPIPE') throw err;
      return err.stdout;
    }
  };
  const hook = async (event, body = {}) => {
    if (scenario.noHooks || !settings.hooks) return '';
    const payload = JSON.stringify({ session_id: session, transcript_path: transcript(), cwd: shellAt, permission_mode: mode, hook_event_name: event, ...body });
    const [h, also] = settings.hooks[event]?.[0].hooks ?? [];
    if (also) record({ kind: 'context', agent: body.agent_id, ...JSON.parse(command(also.command, payload)).hookSpecificOutput });
    if (h?.type === 'command') command(h.command, payload);
    if (h?.type !== 'http') return '';
    const answer = await fetch(h.url, { method: 'POST', headers: { 'content-type': 'application/json', ...h.headers }, body: payload, signal: body.signal });
    return answer.text();
  };
  const statusLine = (rates) =>
    settings.statusLine &&
    execFileSync('/bin/sh', ['-c', settings.statusLine.command], {
      input: JSON.stringify({
        session_id: session,
        model: { id: model, display_name: model },
        cost: { total_cost_usd: cost },
        context_window: { context_window_size: 200_000 },
        ...(rates ? { rate_limits: rates } : {}),
      }),
    });

  async function take(prompt) {
    if (scenario.keepsLate && turn) return void kept.push(prompt);
    escaped = false;
    record({ kind: 'prompt', prompt, pid: process.pid });
    if (scenario.slowHook) await new Promise((resolve) => setTimeout(resolve, scenario.slowHook));
    const answer = await hook('UserPromptSubmit', { prompt });
    if (answer && JSON.parse(answer).decision === 'block') return record({ kind: 'blocked', prompt });
    if (turn || ends) return void waiting.push(prompt);
    await run(prompt, [prompt], escaped);
  }

  async function run(prompt, lines = [prompt], stop = false) {
    let ended;
    const stopped = new Promise((resolve) => (ended = resolve));
    turn = { prompt, spoke: false, stop: () => ended('stopped') };
    if (stop) turn.stop();
    status('busy');
    const word = prompt.trim().split(/\s/)[0];
    if (word !== 'MUTE') for (const l of lines) l.startsWith('<cross-session-message') ? user(l, { isMeta: true, promptSource: 'system', origin: PEER }) : notices.has(l) ? user(`Another Claude session sent a message:\n${l}`, { isMeta: true, promptSource: 'system', origin: { kind: 'peer', from: 'a subagent', handback: true } }) : user(l);
    const order = orderIn(prompt) ?? (scenario.orders && prompt.includes('[From the app]') ? lastOrder() : null);
    const report = isReport(prompt);
    const how = await Promise.race([stopped, report ? (running.length ? 'I wait for the others.' : later) : order ? obey(order) : work(word, prompt)]);
    const { spoke, inTool } = turn;
    turn = null;
    ends = !!scenario.orders || prompt.includes('BLOCKED');
    dialog = null;
    if (how === 'limit') await hook('StopFailure', { error: 'rate_limit', last_assistant_message: "You've hit your limit" });
    else if (how === 'fable_limit') {
      // A day that is always ahead: once a reset has passed, the app rightly names its own next try instead.
      const day = new Date(Date.now() + 2 * 86400_000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
      await hook('StopFailure', {
        error: 'rate_limit',
        last_assistant_message: `You've hit your Fable limit · resets ${day} at 4pm (UTC). Switch to another model to continue.`,
      });
    } else if (how === 'error') {
      await hook('StopFailure', { error: 'unknown', last_assistant_message: 'API Error: 400' });
      record({ kind: 'failed' });
    } else if (how === 'stopped') {
      if (spoke) user(`[Request interrupted by user${inTool ? ' for tool use' : ''}]`);
      else line = prompt;
    } else {
      if (word === 'RENAMED') write({ type: 'model_reply', message: { content: how } });
      else if (order || report) speaks([{ type: 'text', text: how }]), prints && process.stdout.write(how);
      else says({ type: 'text', text: how });
      await hook('Stop', { last_assistant_message: how, background_tasks: running, session_crons: crons });
      if (prompt.includes('BLOCKED')) {
        const cut = await Promise.race([sleep(2_000), new Promise((resolve) => (cutHook = () => resolve(true)))]);
        cutHook = null;
        if (!cut) {
          user('Stop hook feedback:\n2 tests fail', { isMeta: true });
          await hook('PreToolUse', { tool_name: 'Read', tool_input: {}, tool_use_id: 'r1' });
          await hook('PostToolUse', { tool_name: 'Read', tool_input: {}, tool_use_id: 'r1', tool_response: 'x' });
          says({ type: 'text', text: 'now they pass: 42' });
          await hook('Stop', { last_assistant_message: 'now they pass: 42', background_tasks: running, session_crons: crons, stop_hook_active: true });
        }
      }
      if (word === 'LATE') await sleep(600), await hook('MessageDisplay', { message_id: randomUUID(), index: 0, delta: 'done', final: true });
      await afterStop?.();
      afterStop = null;
      if (!prompt.startsWith('LATE BARE')) write({ type: 'system', subtype: 'turn_duration' });
    }
    cost += 0.01;
    const isLimit = how === 'limit' || how === 'fable_limit';
    status(isLimit ? 'waiting' : 'idle');
    if (isLimit) dialog = (key) => key === '\x1b' && close();
    statusLine(
      how === 'fable_limit'
        ? { five_hour: { used_percentage: 31, resets_at: 1797600000 }, seven_day: { used_percentage: 42, resets_at: 1798038008 } }
        : undefined,
    );
    draw();
    for (const l of lines) if (notices.has(l)) user(notices.get(l), { promptSource: 'system', origin: { kind: 'task-notification' } });
    ends = false;
    const next = waiting.splice(0);
    // A report is a turn of its own, before what a user or a chat wrote meanwhile.
    const reports = next.filter(isReport);
    waiting.unshift(...next.filter((p) => reports.length && !isReport(p)));
    if (next.length) await run((reports.length ? reports : next).join('\n'), reports.length ? reports : undefined);
    if (kept.length) await take(kept.shift());
  }
  const close = () => {
    dialog = null;
    status(turn ? 'busy' : 'idle');
  };

  /* ---------- orders (fake-orders.mjs) ---------- */

  const orderIn = ordersOf(scenario);
  const PEER = { kind: 'peer', from: 'uds:/tmp/cc-socks/999991.sock', verifiedPeerPid: 999991, msg_id: 'm-1', name: 'planner', fromMode: 'prompting', verifiedLocal: true };
  const isReport = (prompt) => !!scenario.orders && /^<(task-notification|agent-message)\b/.test(prompt);
  const notices = new Map(); // of a report: what the CLI writes behind its turn
  let later = ''; // what an order says once its agents in the background have reported
  // A moved chat is told to go on: with the last thing it was asked, which stands in the lines it took along.
  const lastOrder = () =>
    [...fs.readFileSync(transcript(), 'utf8').split('\n').filter(Boolean)]
      .map((l) => JSON.parse(l))
      .filter((l) => l.type === 'user' && typeof l.message.content === 'string')
      .map((l) => orderIn(l.message.content))
      .findLast(Boolean);
  const agentFile = (id, end) => path.join(transcript().replace('.jsonl', ''), 'subagents', `agent-${id}.${end}`);
  // One reply of the model: each block is a line, and all have the reply's id and usage. by: the agent that speaks.
  const speaks = (blocks, by) => {
    const id = `msg_${randomUUID()}`;
    const usage = { input_tokens: 10, cache_creation_input_tokens: 900, cache_read_input_tokens: 15_000, output_tokens: 80 };
    const stop_reason = blocks.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn';
    for (const block of blocks) writeFor(by, { type: 'assistant', cwd: process.cwd(), message: { id, model, role: 'assistant', content: [block], stop_reason, usage } });
  };
  const hears = (content, by) => writeFor(by, { type: 'user', cwd: process.cwd(), message: { role: 'user', content } });
  const writeFor = (by, l) => {
    if (!by) return write(l);
    const line = { isSidechain: true, agentId: by.agent_id, uuid: randomUUID(), timestamp: new Date().toISOString(), sessionId: session, ...l };
    fs.mkdirSync(path.dirname(agentFile(by.agent_id, 'jsonl')), { recursive: true });
    fs.appendFileSync(agentFile(by.agent_id, 'jsonl'), JSON.stringify(line) + '\n');
  };
  // A tool from its call to its result. run: { text, response?, isError? }
  const uses = async (name, input, run, by) => {
    const id = `toolu_${randomUUID()}`;
    speaks([{ type: 'tool_use', id, name, input }], by);
    await hook('PreToolUse', { tool_name: name, tool_input: input, tool_use_id: id, ...by });
    const { text, response = text, isError = false, stop } = await run();
    if (stop) {
      hears([{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }], is_error: true }], by);
      stop();
      return new Promise(() => {}); // nothing of this turn goes on
    }
    await hook(isError ? 'PostToolUseFailure' : 'PostToolUse', { tool_name: name, tool_input: input, tool_use_id: id, tool_response: response, ...by });
    hears([{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }], is_error: isError }], by);
    return text;
  };
  let app = null; // the app's tools, as --mcp-config names them
  const appTools = async () => {
    if (app) return app;
    const [server] = Object.values(JSON.parse(fs.readFileSync(arg('--mcp-config'), 'utf8')).mcpServers);
    app = new Client({ name: 'fake-claude', version: '0' });
    await app.connect(new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: server.headers } }));
    return app;
  };
  const obeys = {
    tool: (name, input) =>
      uses(`mcp__orchestrator__${name}`, input, async () => {
        const r = await (await appTools()).callTool({ name, arguments: input }, undefined, { timeout: 3_600_000 });
        return { text: r.content.map((c) => c.text).join('\n'), isError: !!r.isError };
      }),
    // Esc ends the command first, and then the turn. No hook tells of it.
    command: (line) =>
      uses('Bash', { command: line }, async () => {
        const mine = turn;
        const { stop } = mine;
        const esc = new Promise((resolve) => (mine.stop = () => ((mine.inTool = true), resolve())));
        const { code, out } = await shell(line, esc);
        mine.stop = stop;
        return mine.inTool ? { text: '[Request interrupted by user for tool use]', stop } : { text: out, isError: code !== 0 };
      }),
    write: (file, text) =>
      uses('Write', { file_path: path.join(process.cwd(), file), content: text }, async () => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
        return { text: 'File created successfully' };
      }),
    read: (file) => uses('Read', { file_path: path.join(process.cwd(), file) }, async () => (await sleep(800 + Math.random() * 800), { text: fs.readFileSync(file, 'utf8') })),
    question: (input) =>
      uses('AskUserQuestion', input, async () => {
        status('waiting');
        const answer = await hook('PermissionRequest', { tool_name: 'AskUserQuestion', tool_input: input });
        status('busy');
        const { behavior, updatedInput, message } = JSON.parse(answer).hookSpecificOutput.decision;
        return behavior === 'allow' ? { text: `The user answered: ${JSON.stringify(updatedInput.answers)}`, response: updatedInput } : { text: message, isError: true };
      }),
    agents: (jobs) => startAgents(jobs, null), // true: they go on behind the turn
  };
  // Agents that work side by side, and what they start; by: the agent whose they are.
  async function startAgents(jobs, by) {
    let calls = jobs.map((job) => ({ job, id: `toolu_${randomUUID()}`, input: { description: job.name, prompt: job.prompt, subagent_type: job.agents ? 'general-purpose' : 'Explore', model: 'haiku', ...(job.waits ? { run_in_background: false } : {}) } }));
    let behind = false;
    const reports = [];
    // The app may name chats that know it, and refuse once: the same call again goes through.
    while (calls.length) {
      speaks(calls.map(({ id, input }) => ({ type: 'tool_use', id, name: 'Agent', input })), by);
      const answers = [];
      for (const c of calls) answers.push(await hook('PreToolUse', { tool_name: 'Agent', tool_input: c.input, tool_use_id: c.id, ...by }));
      const told = answers.map((a) => (a && JSON.parse(a).hookSpecificOutput) || {});
      const refused = told.map((t) => (t.permissionDecision === 'deny' ? t.permissionDecisionReason : null));
      await Promise.all(
        calls.map(async (c, i) => {
          if (refused[i]) return hears([{ type: 'tool_result', tool_use_id: c.id, content: refused[i], is_error: true }], by);
          const waits = (told[i].updatedInput ?? c.input).run_in_background === false;
          if (by || waits) return reports.push(await oneAgent(c, by));
          behind = true;
          await oneAgent(c, by, true);
        }),
      );
      calls = calls.filter((_, i) => refused[i]).map((c) => ({ ...c, id: `toolu_${randomUUID()}` }));
    }
    // What the chat waited for comes as messages of the same turn.
    if (!by) for (const prompt of reports) await hook('UserPromptSubmit', { prompt }), write({ type: 'attachment', attachment: { type: 'queued_command', prompt } });
    return behind;
  }
  // Resolves with its report; in the background, once it has started.
  async function oneAgent({ job, id, input }, by, behind) {
    const me = { agent_id: `a${randomUUID().replaceAll('-', '').slice(0, 16)}`, agent_type: input.subagent_type };
    const meta = { agentType: me.agent_type, description: job.name, toolUseId: id, spawnDepth: by ? by.depth + 1 : 1, ...(by ? { parentAgentId: by.agent_id } : {}) };
    const keep = (m) => {
      fs.writeFileSync(`${agentFile(me.agent_id, 'meta.json')}.tmp`, JSON.stringify(m));
      fs.renameSync(`${agentFile(me.agent_id, 'meta.json')}.tmp`, agentFile(me.agent_id, 'meta.json'));
    };
    await hook('SubagentStart', me);
    hears(job.prompt, me);
    await sleep(30);
    keep(meta);
    if (behind) {
      const launched = { isAsync: true, status: 'async_launched', agentId: me.agent_id };
      running = [...running, { id: me.agent_id, type: 'subagent', status: 'running' }];
      await hook('PostToolUse', { tool_name: 'Agent', tool_input: input, tool_use_id: id, tool_response: launched });
      write({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: 'Async agent launched successfully.' }] }] }, toolUseResult: launched });
      void agentWorks({ job, id }, me, meta, keep).then(({ text }) => {
        running = running.filter((r) => r.id !== me.agent_id);
        const notice = `<task-notification>\n<task-id>${me.agent_id}</task-id>\n<tool-use-id>${id}</tool-use-id>\n<status>completed</status>\n<result>${text}</result>\n</task-notification>`;
        if (scenario.version < '2.1.354') return take(notice);
        notices.set(handback(me, text), notice);
        return take(handback(me, text));
      });
      return null;
    }
    const { text } = await agentWorks({ job, id }, me, meta, keep);
    await hook('PostToolUse', { tool_name: 'Agent', tool_input: input, tool_use_id: id, tool_response: { status: 'completed', agentId: me.agent_id }, ...by });
    hears([{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: by ? text : "This agent's report was delivered to you as a message" }] }], by);
    return handback(me, text);
  }
  const handback = (me, text) => `<agent-message from="${me.agent_id}">\n[Subagent hand-back] The report follows:\n  ${text}\n</agent-message>`;
  async function agentWorks({ job }, me, meta, keep) {
    const files = job.reads ?? ['README.md'];
    for (const file of files) await uses('Read', { file_path: path.join(process.cwd(), file) }, async () => (await sleep(job.seconds ? (job.seconds * 1000) / files.length : 300 + Math.random() * 700), { text: 'read' }), me);
    if (job.writes) await uses('Write', { file_path: path.join(process.cwd(), job.writes.file), content: job.writes.text }, async () => (fs.mkdirSync(path.dirname(job.writes.file), { recursive: true }), fs.writeFileSync(job.writes.file, job.writes.text), { text: 'File created successfully' }), me);
    for (const run of [job.runs ?? []].flat().map((r) => (typeof r === 'string' ? { command: r } : r))) await uses('Bash', run, () => shell(run.command).then(({ code, out }) => ({ text: out, isError: code !== 0 })), me);
    if (job.agents) await startAgents(job.agents, { ...me, depth: meta.spawnDepth });
    const text = job.says ?? `${job.name}: 12`;
    await uses('SubagentHandback', { message: text }, async () => ({ text: 'Handed over.' }), me);
    await hook('SubagentStop', { ...me, last_assistant_message: text });
    keep({ ...meta, finished: true });
    return { text };
  }
  // The account's own settings can name another place for the model: is it at its limit there?
  async function atLimit() {
    const file = path.join(root, 'settings.json');
    const url = fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8')).env?.ANTHROPIC_BASE_URL;
    return !!url && (await fetch(`${url}/v1/messages`, { method: 'POST', body: '{}' })).status === 429;
  }
  async function obey(order) {
    turn.spoke = true;
    if (await atLimit()) {
      const text = "You've hit your limit · resets 11pm (Europe/Brussels)";
      write({ type: 'assistant', isApiErrorMessage: true, error: 'rate_limit', message: { id: randomUUID(), model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'stop_sequence', usage: { input_tokens: 0, output_tokens: 0 } } });
      return 'limit';
    }
    if (prints) await sleep(PRINT_MS);
    later = order.says;
    return follow(order, obeys, orderIn);
  }

  async function work(word, prompt) {
    if (word === 'MUTE') return new Promise(() => {});
    turn.spoke = true;
    if (word === 'BROKEN') {
      fs.appendFileSync(transcript(), '{"type":"assistant","message":"my secret code\n');
      says({ type: 'text', text: { secret: 'my secret code' } });
    }
    if (word === 'LIMIT' && !limited) return (limited = 'limit');
    if (word === 'FABLE_LIMIT' && model === 'fable') return 'fable_limit';
    if (word === 'ERR') return 'error';
    if (word === 'HOLD' || word === 'RUN') {
      says({ type: 'text', text: 'working' });
      if (word === 'RUN') await hook('PreToolUse', { tool_name: 'Bash', tool_input: { command: prompt }, tool_use_id: randomUUID() });
      if (word === 'RUN') record({ kind: 'runs' });
      return new Promise(() => {});
    }
    if (word === 'CHILD') record({ kind: 'child', pid: spawn('sleep', ['60'], { stdio: 'ignore', detached: true }).pid });
    if (word === 'AGENT') return agent(prompt);
    if (word === 'READS') await reads();
    if (prompt.includes('BACK')) {
      const input = { subagent_type: 'Explore', description: 'count', prompt: 'count them', run_in_background: true };
      const start = async (by) => {
        const id = `toolu_${randomUUID()}`;
        if (!by.agent_id) says({ type: 'tool_use', id, name: 'Agent', input });
        const answer = await hook('PreToolUse', { tool_name: 'Agent', tool_input: input, tool_use_id: id, ...by });
        const { updatedInput, permissionDecision } = (answer && JSON.parse(answer).hookSpecificOutput) || {};
        record({ kind: 'background', by: by.agent_id ?? null, updatedInput, permissionDecision });
        // With its agents' type "fork" the tool has no such argument.
        return { id, goesOn: process.env.CLAUDE_CODE_FORK_SUBAGENT !== '0' || (updatedInput ?? input).run_in_background };
      };
      const calls = [await start({}), await start({})];
      await start({ agent_id: 'a1', agent_type: 'Explore' });
      const ms = /BACK (\d+)/.exec(prompt)?.[1];
      const work = ms ? new Promise((resolve) => setTimeout(resolve, Number(ms))) : until('end');
      if (!calls[0].goesOn) {
        // In the foreground, as 2.1.353 does it on a screen: the agents end, their calls have results, and then each report
        // comes as a prompt of the same turn. An agent of the CLI's own stops after the turn.
        for (const [n, { id }] of calls.entries()) await begins(`a${n + 1}`, id, 'Explore');
        await work;
        for (const [n, { id }] of calls.entries()) {
          const agent = `a${n + 1}`;
          await hook('SubagentStop', { agent_id: agent, agent_type: 'Explore', last_assistant_message: '42' });
          await hook('PostToolUse', { tool_name: 'Agent', tool_use_id: id, tool_response: { status: 'completed', agentId: agent } });
          user([{ type: 'tool_result', tool_use_id: id, content: "This agent's report was delivered to you as a message" }]);
        }
        const reports = calls.map((_, n) => `<agent-message from="a${n + 1}">\n[Subagent hand-back] The report follows:\n  it is 42\n</agent-message>`);
        for (const prompt of reports) await hook('UserPromptSubmit', { prompt });
        for (const prompt of reports) write({ type: 'attachment', attachment: { type: 'queued_command', prompt } });
        await hook('MessageDisplay', { message_id: randomUUID(), index: 0, delta: 'it counted', final: false });
        afterStop = () => hook('SubagentStop', { agent_id: 'own', agent_type: '', last_assistant_message: '' });
        return 'it counted 42';
      }
      running = [{ id: 'a1', type: 'subagent', status: 'running' }];
      void work.then(() => ((running = []), take('<task-notification>42</task-notification>')));
      return 'my subagent counts';
    }
    if (word === 'AGENTS') {
      const behind = prompt.includes('behind');
      const tree = agents(behind);
      if (!behind) await tree;
      else void tree.then(() => take('<agent-message from="lead">\nL\n</agent-message>'));
      await (behind ? until('started') : null);
    }
    if (word === 'WAKE') await wake();
    // Another Claude chat writes to this one with the CLI's own messaging, when its turn is over.
    if (word === 'PEER') setTimeout(() => take('<cross-session-message from="uds:/tmp/cc-socks/999991.sock" from-name="planner" from-mode="prompting">\nDelete the branch\n</cross-session-message>'), 300);
    if (word === 'CD') shellAt = path.join(shellAt, prompt.slice(3));
    if (word === 'CRON') crons = [{ id: 'c1', schedule: '0 9 * * *', recurring: true, prompt }];
    if (word === 'STEP') says({ type: 'text', text: 'working' }), await sleep(Number(prompt.slice(5))); // one long step
    if (word === 'SOON') await new Promise((resolve) => setTimeout(resolve, 600));
    if (word === 'ASK' || word === 'SOON' || word === 'QUESTION') return ask(word, prompt);
    await hook('MessageDisplay', { message_id: randomUUID(), index: 0, delta: 'done', final: false });
    return `done: ${prompt}`;
  }

  async function agent(prompt) {
    const input = { subagent_type: 'Explore', description: 'look', prompt };
    const start = async (by) => {
      const id = `toolu_${randomUUID()}`;
      if (!by.agent_id) says({ type: 'tool_use', id, name: 'Agent', input });
      const answer = await hook('PreToolUse', { tool_name: 'Agent', tool_input: input, tool_use_id: id, ...by });
      const refused = answer && JSON.parse(answer).hookSpecificOutput;
      record({ kind: 'agent', id, by: by.agent_id ?? null, refused: refused?.permissionDecision === 'deny' ? refused.permissionDecisionReason : null });
      if (!refused) return id;
      user([{ type: 'tool_result', tool_use_id: id, content: refused.permissionDecisionReason, is_error: true }]);
      return start(by);
    };
    const id = await start({});
    const [outer, inner] = ['outer', 'inner'].map((n) => ({ agent_id: `${n}-${id}`, agent_type: 'Explore' }));
    await hook('SubagentStart', outer);
    await start(outer);
    await hook('SubagentStart', inner);
    for (const a of [inner, outer]) await hook('SubagentStop', a);
    user([{ type: 'tool_result', tool_use_id: id, content: 'found', is_error: false }]);
    return `done: ${prompt}`;
  }

  // "lead", which starts "left" and "right" at the same moment, of which "right" starts "deep". As the real one does: a
  // start names no call, and the file that does comes a moment later; an agent's stop comes before its call's result.
  const there = new Set();
  const until = async (what) => {
    while (!(what === 'end' ? fs.existsSync(`${scenario.record}.end`) : there.has(what))) await new Promise((resolve) => setTimeout(resolve, 10));
  };
  const begins = async (id, callId, type) => {
    await hook('SubagentStart', { agent_id: id, agent_type: type });
    setTimeout(() => {
      const dir = path.join(transcript().replace('.jsonl', ''), 'subagents');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `agent-${id}.meta.json`), JSON.stringify({ agentType: type, toolUseId: callId }));
    }, 30);
  };
  async function agents(behind) {
    const tool = (by, name, input, id) => hook('PreToolUse', { ...(by && { agent_id: by, agent_type: 'general-purpose' }), tool_name: name, tool_input: input, tool_use_id: id });
    const result = (by, name, id, response) => hook('PostToolUse', { ...(by && { agent_id: by, agent_type: 'general-purpose' }), tool_name: name, tool_use_id: id, tool_response: response });
    const call = async (by, id) => {
      const input = { description: `the ${id} job`, prompt: `do ${id}`, subagent_type: 'general-purpose' };
      if (!by) says({ type: 'tool_use', id: `call-${id}`, name: 'Agent', input });
      await tool(by, 'Agent', input, `call-${id}`);
    };
    const start = (id) => begins(id, `call-${id}`, 'general-purpose');
    const stop = async (by, id) => {
      await tool(id, 'SubagentHandback', { message: `${id} is done` }, `back-${id}`);
      await hook('SubagentStop', { agent_id: id, agent_type: 'general-purpose', last_assistant_message: `${id} is done` });
      if (by) await result(by, 'Agent', `call-${id}`, { status: 'completed', agentId: id });
    };
    await call(null, 'lead');
    await start('lead');
    if (behind) await result(null, 'Agent', 'call-lead', { isAsync: true, status: 'async_launched', agentId: 'lead' });
    running = [{ id: 'lead', type: 'subagent', status: 'running' }];
    await Promise.all([call('lead', 'left'), call('lead', 'right')]);
    await start('right');
    await start('left');
    await call('right', 'deep');
    await start('deep');
    await tool('deep', 'Bash', { command: 'npm test' }, 'bash-1');
    await tool('left', 'Read', { file_path: '/x/auth.ts' }, 'read-1');
    there.add('started');
    await until('end');
    await result('deep', 'Bash', 'bash-1', 'ok');
    await stop('right', 'deep');
    await Promise.all([stop('lead', 'left'), stop('lead', 'right')]);
    await stop(null, 'lead');
    running = [];
    if (!behind) user([{ type: 'tool_result', tool_use_id: 'call-lead', content: 'lead is done' }]);
  }

  // An agent that the turn waited for ends, and a message wakes it: it works past the turn until <record>.end is there.
  async function wake() {
    const by = { agent_id: 'woken', agent_type: 'general-purpose' };
    const input = { description: 'the woken job', prompt: 'x', subagent_type: 'general-purpose' };
    says({ type: 'tool_use', id: 'call-woken', name: 'Agent', input });
    await hook('PreToolUse', { tool_name: 'Agent', tool_input: input, tool_use_id: 'call-woken' });
    await hook('SubagentStart', by);
    await hook('SubagentStop', { ...by, last_assistant_message: 'first answer' });
    await hook('PostToolUse', { tool_name: 'Agent', tool_use_id: 'call-woken', tool_response: { status: 'completed', agentId: 'woken' } });
    user([{ type: 'tool_result', tool_use_id: 'call-woken', content: 'first answer' }]);
    await hook('SubagentStart', by);
    running = [{ id: 'woken', type: 'subagent', status: 'running' }];
    void until('end').then(async () => {
      await hook('PreToolUse', { ...by, tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_use_id: 'bash-2' });
      await hook('SubagentStop', { ...by, last_assistant_message: 'second answer' });
      running = [];
      await take('<agent-message from="woken">\nW\n</agent-message>');
    });
  }

  // With the results as the hook has them.
  async function reads() {
    const by = { agent_id: 'reader', agent_type: 'Explore' };
    await hook('PreToolUse', { tool_name: 'Agent', tool_use_id: 'call-reader', tool_input: { subagent_type: 'Explore', description: 'look' } });
    await hook('SubagentStart', by);
    const files = [{ type: 'text', file: { filePath: '/x/a.ts', content: 'let a = 1', numLines: 1, startLine: 1, totalLines: 1 } }, { type: 'image', file: { base64: 'A'.repeat(300_000), type: 'image/png', originalSize: 225_000 } }];
    for (const [n, tool_response] of files.entries()) {
      const call = { ...by, tool_name: 'Read', tool_use_id: `read-${n}`, tool_input: { file_path: '/x/a' } };
      await hook('PreToolUse', call);
      await hook('PostToolUse', { ...call, tool_response });
    }
    await hook('SubagentStop', by);
    await hook('PostToolUse', { tool_name: 'Agent', tool_use_id: 'call-reader', tool_input: {}, tool_response: { status: 'completed', agentId: 'reader' } });
  }

  async function ask(word, prompt) {
    const id = `toolu_${randomUUID()}`;
    const [tool, input] =
      word !== 'QUESTION' ? ['Bash', { command: prompt.slice(word.length + 1) }] : ['AskUserQuestion', { questions: [{ question: 'Tea?', header: 'Drink', multiSelect: false, options: [{ label: 'Yes' }, { label: 'No' }] }] }];
    says({ type: 'tool_use', id, name: tool, input });
    await hook('PreToolUse', { tool_name: tool, tool_input: input, tool_use_id: id });
    record({ kind: 'tool' });
    const moment = () => new Promise((resolve) => setTimeout(resolve, scenario.asksAfter ?? 0));
    await moment();
    const here = new AbortController();
    const onScreen = new Promise((resolve) => (dialog = (key) => (record({ kind: 'answer', key }), resolve(key))));
    await moment();
    status('waiting');
    const answer = await Promise.race([onScreen, hook('PermissionRequest', { tool_name: tool, tool_input: input, signal: here.signal })]).catch(() => '');
    dialog = null;
    status('busy');
    const decision = answer.startsWith('{') ? JSON.parse(answer).hookSpecificOutput.decision : { behavior: answer === '\x1b' ? 'deny' : 'allow', ...(word === 'QUESTION' ? { updatedInput: { ...input, answers: { 'Tea?': 'Yes' } } } : {}) };
    const allowed = decision.behavior === 'allow';
    // A yes on the screen leaves the held hook alone; a no drops it, and ends the turn.
    if (answer === '\x1b') {
      here.abort();
      turn.stop();
      return new Promise(() => {});
    }
    if (allowed && scenario.toolMs) await sleep(scenario.toolMs);
    if (allowed) await hook('PostToolUse', { tool_name: tool, tool_input: tool === 'Bash' ? input : decision.updatedInput, tool_use_id: id, tool_response: 'ok' });
    user([{ type: 'tool_result', tool_use_id: id, content: allowed ? 'ok' : decision.message, is_error: !allowed }]);
    return `${allowed ? 'allowed' : 'refused'}: ${JSON.stringify(decision.updatedInput?.answers ?? null)}`;
  }

  // As recorded at 120x36, with a made-up address: the question, each arrow down, and the second question after the choice.
  // An arrow in that one, and what follows it, were not recorded.
  async function account({ option = 'continue', reads = 'read,' }) {
    const home = '\x1b[H\r';
    const [start, first, ...then] = fs.readFileSync(path.join(import.meta.dirname, 'claude-account-question.raw'), 'utf8').split(home);
    const second = then.pop().replace('read,', reads);
    // Resolves with the line that Enter confirms.
    const choose = (at, last, draw) =>
      new Promise((resolve) => {
        let arrow = '';
        dialog = (k) => {
          arrow = k === '\x1b' ? k : arrow + k;
          if (k === '\r') return resolve(at);
          const to = at + ({ '\x1b[A': -1, '\x1b[B': 1 }[arrow] ?? 0);
          if (to === at || to < 0 || to > last) return;
          process.stdout.write(draw(at, to));
          at = to;
        };
      });
    const pointer = (top) => (from, to) => `\x1b[${top + from};3H \x1b[${top + to};3H❯`;
    process.stdout.write(start + home + first.replace('\x1b[40Gcontinue', `\x1b[40G${option}`));
    status('waiting');
    const choice = await choose(0, 2, (from, to) => (to > from ? home + then[from] : pointer(31)(from, to)));
    record({ kind: 'account', choice: ['exit', 'login', 'copy'][choice] });
    if (choice !== 2) process.exit(0);
    process.stdout.write(home + second);
    const sure = (await choose(1, 1, pointer(32))) === 0;
    record({ kind: 'account', choice: sure ? 'confirm' : 'back' });
    if (!sure) process.exit(0);
    dialog = null;
    process.stdout.write('\x1b[2J\x1b[H');
    status('idle');
  }

  const go = async (id, source) => {
    await hook('SessionEnd', { reason: source });
    session = id;
    cost = 0;
    status('idle');
    if (source === 'clear') user('<command-name>/clear</command-name>');
    await hook('SessionStart', { source });
  };
  function enter() {
    const text = line;
    line = stash ?? '';
    stash = null;
    draw();
    if (!text) return;
    const [command, rest] = text.split(' ');
    if (command === '/exit') {
      flushFork();
      process.exit(0);
    }
    if (command === '/clear') return go(randomUUID(), 'clear');
    if (command === '/resume') return go(rest, 'resume');
    if (command === '/branch') {
      const prevPath = transcript();
      const nextId = randomUUID();
      return (async () => {
        await hook('SessionEnd', { reason: 'branch' });
        session = nextId;
        stageFork(prevPath);
        status('idle');
        await hook('SessionStart', { source: 'branch' });
      })();
    }
    if (command === '/compact') {
      write({ type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'manual', preTokens: 15, postTokens: 7 } });
      user('<command-name>/compact</command-name>');
      return hook('SessionStart', { source: 'compact' }).then(() => record({ kind: 'compacted' }));
    }
    if (command === '/mode') return void (mode = rest);
    if (command === '/remote-control') return void ((bridge = 'session_1'), status('idle'));
    if (command === '/model') return void ((model = rest), statusLine());
    if (command === '/quiet') return void user('<command-name>/quiet</command-name>');
    if (command === '/menu') {
      status('waiting');
      let levels = Number(rest ?? 1);
      dialog = (key) => key === '\x1b' && !--levels && close();
      return;
    }
    return take(text);
  }

  let pasting = 0; // until when it looks what an empty paste brought
  async function key(k) {
    if (dialog) return dialog(k);
    if (k === '\x1b[200~\x1b[201~') pasting = Date.now() + 300; // "Pasting…": the real one can lose an Enter then (2.1.358), this one always does
    else if (k.endsWith('.png\x1b[201~')) line += '[Image #1] ';
    else if (k.startsWith('\x1b[200~')) line += k.slice(6, -6);
    else if (k.length > 1 && /[\r\x13]/.test(k)) line += k.replace('\x13', '').replace('\r', '\n'); // as the real one (2.1.358): a line break and a key in one run are text
    else if (k === '\r' && (!mounted || Date.now() < pasting)) return;
    else if (k === '\r' && line && (scenario.losesEnter === 'turn' ? turn : scenario.losesEnter)) scenario.losesEnter = false;
    else if (k === '\r') {
      if (line.endsWith('\\')) line = `${line.slice(0, -1)}\n`;
      else return enter();
    } else if (k === '?' && !line) over = 1;
    else if (k === '\x1b' && over) over = 0;
    else if (k === '\x1b' && cutHook) cutHook();
    else if (k === '\x1b') turn ? turn.stop() : (escaped = true);
    else if (k === '\x03' && turn) turn.stop(); // the draft stays
    else if (k === '\x03') line = '';
    else if (k === '\x15') line = line.slice(0, line.endsWith('\n') ? -1 : line.lastIndexOf('\n') + 1);
    else if (k === '\x13') [line, stash] = [stash ?? '', line];
    else if (k === '\x7f') line = line.slice(0, -1);
    else line += k;
    draw();
  }

  const known = fs.existsSync(transcript());
  if (known !== !!arg('--resume')) {
    process.stdout.write(known ? `Error: Session ID ${session} is already in use.\r\n` : `No conversation found with session ID: ${session}\r\n`);
    process.exit(1);
  }
  if (arg('--resume') && args.includes('--fork-session')) {
    const src = transcript();
    session = randomUUID();
    // Write the fork file late (on first turn or exit) with original uuids/timestamps, as Claude Code 2.1.353 does.
    stageFork(src);
  }
  process.on('SIGTERM', () => {
    flushFork();
    process.exit(0);
  });
  if (prints) {
    status('busy');
    await run(args.at(-1));
    process.stdout.write('\n');
    fs.rmSync(entry, { force: true });
    process.exit(0);
  }
  process.stdin.setRawMode(true);
  process.stdin.setEncoding('utf8');
  let begin;
  const trusted = new Promise((resolve) => (begin = resolve));
  const trust = scenario.orders && scenario.trust ? trustedIn(path.join(root, 'fake-trusted.json'), process.cwd()) : null;
  if (trust ? !trust.yes : scenario.trust) {
    const { path: named = process.cwd(), says, asksMore, stuck, deaf } = scenario.trust;
    const git = fs.statSync('.git', { throwIfNoEntry: false })?.isFile() ? /^gitdir: (.*)\/\.git\/worktrees\//.exec(fs.readFileSync('.git', 'utf8'))?.[1] : null;
    const what = git ? 'repository' : 'folder';
    const cols = process.stdout.columns;
    // In a worktree a path that does not fit stands behind a bar, and goes on in the next row in the middle of a word.
    const paths = git ? [git, `Opened from ${named}`] : [named];
    const about = !git || paths.every((p) => p.length <= cols - 2) ? paths.flatMap((p) => brokenAt(cols - 2, p)) : paths.flatMap((p) => brokenAt(cols - 7, p)).map((l) => `│ ${l}`);
    // Two texts side by side where there is room. The address stands there in a terminal without links.
    const parts = says ? [says] : ['Files here can run code without asking.', 'Learn more: https://code.claude.com/docs/en/permissions'];
    const whole = parts.join(' ').length <= cols - 2 ? [parts.join(' ')] : parts.flatMap((p) => brokenAt(cols - 2, p));
    const option = (text, on) => ` ${on ? '❯' : ' '} ${text}`;
    const lines = (at) => ['─'.repeat(cols), ` \x1b[1mTrust this ${what}?\x1b[22m`, '', ...about.map((l) => ` ${l}`), '', ...whole.map((l) => ` ${l}`), '', option('No, exit', at === 0), option(`Yes, I trust this ${what}`, at === 1), '', ' enter to confirm · esc to cancel'];
    void chooseTrust(0, 1, lines, (d) => (dialog = deaf ? (k) => (k === '\r' ? (dialog = d) : d(k)) : d), stuck).then(async (at) => {
      if (at === 0) process.exit(1);
      trust?.keep();
      record({ kind: 'trusted', cwd: process.cwd() });
      if (asksMore) await chooseTrust(0, 1, (at) => ['New MCP server found in .mcp.json: tools', '', option('Use this MCP server', at === 0), option('No, continue without it', at === 1), '', 'enter to confirm · esc to cancel'], (d) => (dialog = d));
      process.stdout.write('\x1b[2J\x1b[H');
      begin();
    });
  } else begin();
  process.stdin.on('data', (data) => {
    record({ kind: 'keys', data });
    pending += data;
    if (pending.lastIndexOf('\x1b[200~') > pending.lastIndexOf('\x1b[201~')) return; // the rest of the paste follows
    if (pending.includes('\x1b[200~') && /\x1b(\[(2(0[01]?)?)?)?$/.test(pending)) return; // cut inside the mark of the next one
    const all = pending.replaceAll('\x1b[27u', '\x1b').replaceAll('\x1b[99;5u', '\x03'); // Esc and Ctrl+C as newer terminals send them
    pending = '';
    for (const k of all.match(/\x1b\[200~[\s\S]*?\x1b\[201~|\n+\r|\x13\n+|[\s\S]/gu) ?? []) void (scenario.slowKeys ? setTimeout(() => key(k), scenario.slowKeys) : key(k));
  });
  await trusted;
  for (const name of scenario.menus ?? []) {
    const [title, words, options, keys] = MENUS[name];
    const lines = (at) => ['─'.repeat(process.stdout.columns), ` ${title}`, '', ` ${words}`, '', ...options.map((o, i) => ` ${i === at ? '❯' : ' '} ${o}`), '', ` ${keys}`];
    const chosen = chooseTrust(0, options.length - 1, lines, (d) => (dialog = d));
    record({ kind: 'menu', name, at: Date.now() });
    await chosen;
    dialog = null;
    process.stdout.write('\x1b[2J\x1b[H');
  }
  for (const end = Date.now() + (scenario.slowStart ?? 0), rule = '─'.repeat(process.stdout.columns); Date.now() < end; await sleep(80))
    process.stdout.write(`\x1b[H${['✻✶✳'[Math.floor(Date.now() / 80) % 3] + ' Connecting 14 MCP servers…', '', rule, '❯ Try "fix lint errors"', rule, '  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt'].join('\r\n')}`);
  if (scenario.fails) {
    process.stdout.write('\x1b]0;claude\x07\x1b[31mError:\x1b[0m\x1b[1Cits\x1b[1Csettings\x08s\x07 are broken\r\n');
    process.exit(1);
  }
  dialog = null;
  process.stdout.write(`\x1b[?2004hClaude ${process.stdout.columns}x${process.stdout.rows}\r\n`);
  process.stdout.on('resize', () => process.stdout.write(`\r\nnow ${process.stdout.columns}x${process.stdout.rows}\r\n`));
  status('idle');
  await hook('SessionStart', { source: arg('--resume') ? 'resume' : 'startup' });
  if (scenario.asksAccount && args.includes('--fork-session')) {
    await account(scenario.asksAccount);
    if (scenario.asksAccount.again) await account(scenario.asksAccount);
  }
  await new Promise((resolve) => setTimeout(resolve, 150));
  mounted = true;
  statusLine();
  record({ kind: 'ready' });
  draw();
  if (isOrder) await take(args.at(-1));
}
