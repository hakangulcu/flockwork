// A fake interactive `claude` for tests: runs in a pseudo-terminal, fires the hooks of --settings, and writes a transcript
// and its entry in <config>/sessions, in the order the real one does (2.1.352).
// Usage: node fake-claude-screen.mjs <scenario.json> <claude args...>
// Scenario: { record, trust?: true (asks first; "y" or Enter is yes, "2" is no, arrows move), fails?: true (it ends before it has started), noHooks?: true, slowHook?: ms before a prompt's hook (its answer can block the prompt),
// losesEnter?: true (the first one after a paste), slowKeys?: ms until it looks at a key, asksAfter?: ms from a PreToolUse's
// answer to the question on the screen; the app hears of it as much later, asksAccount?: { option?: other words for
// "continue", reads?: other words for "read," in the second question, again?: true } (a fork asks whether to copy the session
// to this account, in two questions as 2.1.353 drew them; again: both of them twice), vim?: true (the first Esc only leaves its INSERT mode) }. It records each start, the keys it got, each
// prompt it took, each tool that was let go and each command that runs.
// What a prompt does is its first word: BROKEN writes a line that is not JSON and one of an unknown shape before its answer, RENAMED answers in a line of an
// unknown type, HOLD works until Esc, MUTE does so without a word, RUN does so with a command that
// needs no permission, ASK wants permission for a command (any key but Esc is yes, on the screen), SOON does so after 600 ms, QUESTION asks the user ("1" on the screen), LIMIT hits the account's limit once, ERR ends in an API error, CHILD
// starts a command that outlives the turn, AGENT starts a subagent that starts another one, and calls again when it is
// refused, BACK <ms> (anywhere) starts two in the background, of which one starts one too; they report after so long (without <ms>, once <record>.end is there), AGENTS runs a tree of agents until the file <record>.end is there (with
// the word "behind" the turn does not wait for them, and the CLI goes on by itself once they are done), anything else is answered with "done: <prompt>". /menu opens a menu (Esc closes
// it), /menu 2 one of two levels, "?" in an empty line the help (Esc closes that too, and the status does not tell it), /mode auto and /model <id> set these, /resume <id> opens a session, and /clear and /exit do what they do.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const [scenarioPath, ...args] = process.argv.slice(2);
if (args.includes('-p')) await import('./fake-claude.mjs');
else await screen();

async function screen() {
  const scenario = JSON.parse(fs.readFileSync(scenarioPath, 'utf8'));
  const record = (entry) => fs.appendFileSync(scenario.record, JSON.stringify(entry) + '\n');
  const arg = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const settings = JSON.parse(fs.readFileSync(arg('--settings'), 'utf8'));
  const root = process.env.CLAUDE_CONFIG_DIR ?? path.join(process.env.FAKE_HOME, '.claude');
  const entry = path.join(root, 'sessions', `${process.pid}.json`);
  let session = arg('--resume') ?? arg('--session-id');
  let mode = { manual: 'default' }[arg('--permission-mode')] ?? arg('--permission-mode');
  let model = arg('--model');
  let line = '';
  let stash = null;
  let dialog = null; // takes the keys: (key) => void
  let turn = null; // { prompt, stop() }
  let over = scenario.vim ? 1 : 0; // what takes an Esc before the turn does, and shows in no status
  let escaped = false; // Esc came before the turn, while the prompt's hook was asked
  let waiting = []; // messages taken during the turn
  let cost = 0;
  let pending = '';
  let mounted = false; // before this, keys go into the line and an Enter is lost
  let limited = '';
  let running = []; // agents that outlive the turn
  let afterStop = null;
  // Forked/branched lines held until the first write (or normal exit), as Claude Code 2.1.353 creates fork files late.
  let pendingForkLines = null;
  record({ kind: 'start', args, pid: process.pid, settings, secret: JSON.stringify(process.env).includes('Bearer') });

  // Encode cwd under <root>/projects/ the same way Claude Code and prepareFork do.
  const folder = fs.realpathSync(process.cwd()).replace(/[^a-zA-Z0-9]/g, '-');
  const transcript = () => path.join(root, 'projects', folder, `${session}.jsonl`);
  const flushFork = () => {
    if (!pendingForkLines) return;
    const lines = pendingForkLines;
    pendingForkLines = null;
    fs.mkdirSync(path.dirname(transcript()), { recursive: true });
    fs.appendFileSync(transcript(), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  };
  const stageFork = (srcPath, srcId) => {
    const copied = fs.existsSync(srcPath)
      ? fs
          .readFileSync(srcPath, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((raw) => ({ ...JSON.parse(raw), sessionId: session }))
      : [];
    pendingForkLines = [
      { type: 'derived-from', sessionId: session, sourceSessionId: srcId },
      { type: 'session-owner', sessionId: session },
      { type: 'permission-mode', sessionId: session, permissionMode: 'default' },
      ...copied,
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
  const status = (s) => {
    fs.mkdirSync(path.dirname(entry), { recursive: true });
    fs.writeFileSync(entry, JSON.stringify({ pid: process.pid, sessionId: session, status: s }));
  };
  const draw = () => process.stdout.write(`\r\x1b[K> ${line}`);
  const hook = async (event, body = {}) => {
    if (scenario.noHooks) return '';
    const payload = JSON.stringify({ session_id: session, transcript_path: transcript(), permission_mode: mode, hook_event_name: event, ...body });
    const [h, also] = settings.hooks[event]?.[0].hooks ?? [];
    if (also) record({ kind: 'context', agent: body.agent_id, ...JSON.parse(execFileSync('/bin/sh', ['-c', also.command], { input: payload, encoding: 'utf8' })).hookSpecificOutput });
    if (h?.type === 'command') execFileSync('/bin/sh', ['-c', h.command], { input: payload });
    if (h?.type !== 'http') return '';
    const answer = await fetch(h.url, { method: 'POST', headers: { 'content-type': 'application/json', ...h.headers }, body: payload, signal: body.signal });
    return answer.text();
  };
  const statusLine = (rates) =>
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
    escaped = false;
    record({ kind: 'prompt', prompt });
    if (scenario.slowHook) await new Promise((resolve) => setTimeout(resolve, scenario.slowHook));
    const answer = await hook('UserPromptSubmit', { prompt });
    if (answer && JSON.parse(answer).decision === 'block') return record({ kind: 'blocked', prompt });
    if (turn) return void waiting.push(prompt);
    await run(prompt, escaped);
  }

  async function run(prompt, stop = false) {
    let ended;
    const stopped = new Promise((resolve) => (ended = resolve));
    turn = { prompt, spoke: false, stop: () => ended('stopped') };
    if (stop) turn.stop();
    status('busy');
    const word = prompt.trim().split(/\s/)[0];
    if (word !== 'MUTE') user(prompt);
    const how = await Promise.race([stopped, work(word, prompt)]);
    const { spoke } = turn;
    turn = null;
    dialog = null;
    if (how === 'limit') await hook('StopFailure', { error: 'rate_limit', last_assistant_message: "You've hit your limit" });
    else if (how === 'fable_limit') {
      await hook('StopFailure', {
        error: 'rate_limit',
        last_assistant_message: "You've hit your Fable limit · resets Dec 23 at 4pm (Europe/Brussels). Switch to another model to continue.",
      });
    } else if (how === 'error') {
      await hook('StopFailure', { error: 'unknown', last_assistant_message: 'API Error: 400' });
      record({ kind: 'failed' });
    } else if (how === 'stopped') {
      if (spoke) user('[Request interrupted by user]');
      else line = prompt;
    } else {
      if (word === 'RENAMED') write({ type: 'model_reply', message: { content: how } });
      else says({ type: 'text', text: how });
      await hook('Stop', { last_assistant_message: how, background_tasks: running });
      await afterStop?.();
      afterStop = null;
      write({ type: 'system', subtype: 'turn_duration' });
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
    const next = waiting.splice(0);
    if (next.length) await run(next.join('\n'));
  }
  const close = () => {
    dialog = null;
    status(turn ? 'busy' : 'idle');
  };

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
      const prevId = session;
      const nextId = randomUUID();
      return (async () => {
        await hook('SessionEnd', { reason: 'branch' });
        session = nextId;
        stageFork(prevPath, prevId);
        status('idle');
        await hook('SessionStart', { source: 'branch' });
      })();
    }
    if (command === '/compact') {
      user('<command-name>/compact</command-name>');
      return hook('SessionStart', { source: 'compact' }).then(() => record({ kind: 'compacted' }));
    }
    if (command === '/mode') return void (mode = rest);
    if (command === '/model') return void ((model = rest), statusLine());
    if (command === '/menu') {
      status('waiting');
      let levels = Number(rest ?? 1);
      dialog = (key) => key === '\x1b' && !--levels && close();
      return;
    }
    return take(text);
  }

  async function key(k) {
    if (dialog) return dialog(k);
    if (k.endsWith('.png\x1b[201~')) line += '[Image #1] ';
    else if (k.startsWith('\x1b[200~')) line += k.slice(6, -6);
    else if (k === '\r' && !mounted) return;
    else if (k === '\r' && scenario.losesEnter && line) scenario.losesEnter = false;
    else if (k === '\r') {
      if (line.endsWith('\\')) line = `${line.slice(0, -1)}\n`;
      else return enter();
    } else if (k === '?' && !line) over = 1;
    else if (k === '\x1b' && over) over = 0;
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
    const srcId = session;
    session = randomUUID();
    // Write the fork file late (on first turn or exit) with original uuids/timestamps, as Claude Code 2.1.353 does.
    stageFork(src, srcId);
  }
  process.on('SIGTERM', () => {
    flushFork();
    process.exit(0);
  });
  process.stdin.setRawMode(true);
  process.stdin.setEncoding('utf8');
  let begin;
  const trusted = new Promise((resolve) => (begin = resolve));
  if (scenario.trust) {
    process.stdout.write(`\x1b[1mAccessing\x1b[1Cworkspace:\x1b[0m\r\n\r\n${process.cwd()}\r\n\r\nIs this a project you created or one you trust?\r\n\r\n❯\x1b[1C1.\x1b[1CYes,\x1b[1CI\x1b[1Ctrust\x1b[1Cthis\x1b[1Cfolder\r\n  2. No, exit\r\n\r\nEnter to confirm · Esc to cancel`);
    dialog = (k) => {
      if (k === '2') process.exit(1);
      if (k !== 'y' && k !== '\r') return;
      process.stdout.write('\x1b[2J\x1b[H');
      begin();
    };
  } else begin();
  process.stdin.on('data', (data) => {
    record({ kind: 'keys', data });
    pending += data;
    if (pending.lastIndexOf('\x1b[200~') > pending.lastIndexOf('\x1b[201~')) return; // the rest of the paste follows
    const all = pending;
    pending = '';
    for (const k of all.match(/\x1b\[200~[\s\S]*?\x1b\[201~|[\s\S]/gu) ?? []) void (scenario.slowKeys ? setTimeout(() => key(k), scenario.slowKeys) : key(k));
  });
  await trusted;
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
}
