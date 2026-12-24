// What both fakes on a screen do when their scenario names a file of orders (test/real/): a prompt that names one, such as
// "Order S1", is done step by step, with the tools, subagents and commands that a real chat would use for it.
// The file: { "<id>": { does: [step, ...], says: the reply } }. A step is { ask: { chat, message } }, { askMany: [{ chat, message },
// ...] }, { open: { name, account, model, effort?, purpose } }, { agents: [{ name, prompt, agents?, waits?, reads? }, ...] } (side by side; `agents`: what it starts itself; waits: not in
// the background; reads: the files that one of agy's reads), { run: a command }, { interrupt: { chat, reason } }, { thinks: ms before it goes on }
// { write: { file, text } }, { read: file } or { question: the input of AskUserQuestion }. An ask and an open can have a reason and a summary of their own.
// test/show/: an order with `phrase` is found by a line that begins with that, instead of a number; several in one prompt are done
// one after the other. An agent can have `seconds` (so long it works), `runs` (a command, or several with their
// descriptions), `writes` (a file) and `says` (its report).
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const why = { reason: 'the order says so', summary: 'Does a step of its order' };
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The arguments of agy's run_command, as every real call of agy 1.6 has them (December 2026).
export const agyRuns = (line) => ({ CommandLine: line, toolSummary: 'Runs a command', WaitMsBeforeAsync: 5000 });

export function ordersOf(scenario) {
  const orders = scenario.orders ? JSON.parse(fs.readFileSync(scenario.orders, 'utf8')) : {};
  const byPhrase = Object.values(orders).filter((o) => o.phrase);
  const phrased = (text) => {
    const at = (o) => (text.startsWith(o.phrase) ? 0 : text.indexOf(`\n${o.phrase}`));
    // A question that came in the middle of a turn says with which call it is answered; any other has the reply for its answer.
    const answers = (o) => {
      const [, chat, ticket] = /^[^]*?\n\n\[From the app\] This question came [^\n]*?with tell\(chat: "([^"]+)", ticket: "([^"]+)"/.exec(text.slice(at(o)).split('\n[From chat ')[0]) ?? [];
      return ticket ? { does: [...o.does, { tell: { chat, ticket, message: o.says, summary: `${o.says.split(/[.;] /)[0]}.` } }], says: 'The question is answered.' } : o;
    };
    const found = byPhrase.filter((o) => at(o) >= 0).map(answers);
    return found.length > 1 ? { does: found.flatMap((o) => o.does), says: found.map((o) => o.says).join('\n') } : found[0];
  };
  return (text) => orders[/^Order ([A-Z]\d+)\./m.exec(text)?.[1]] ?? phrased(text); // in the middle of a line, a note or another order quotes one
}

// cli: { tool(name, input): the text of the app's tool, agents(jobs): true if they go on in the background, command(line), write(file, text), read(file), question(input) }
export async function follow(order, cli, orderIn) {
  const call = async (name, input) => {
    let text = await cli.tool(name, input);
    // Another chat's question can end the call: the text says with which call it is answered, and that one waits on.
    for (let how; (how = /with (ask|tell)\(chat: "([^"]+)"(?:, ticket: "([^"]+)")?, message: \.\.\.\)/.exec(text)); ) {
      text = await cli.tool(how[1], { chat: how[2], ...(how[3] ? { ticket: how[3] } : {}), message: orderIn(text)?.says ?? 'yes', ...why });
    }
  };
  for (const step of order.does) {
    if (step.open) await call('open_chat', { reason: 'The user asked for it.', summary: `Opens ${step.open.name}`, ...step.open });
    if (step.ask) await call('ask', { ...why, ...step.ask });
    if (step.tell) await call('tell', { ...why, ...step.tell });
    if (step.askMany) await call('ask_many', { asks: step.askMany.map((a) => ({ ...a, ...why })) });
    if (step.agents && (await cli.agents(step.agents)) === true) return 'I wait for them.'; // it says the rest when they have reported
    if (step.interrupt) await cli.tool('interrupt', step.interrupt);
    if (step.thinks) await sleep(step.thinks);
    if (step.run) await cli.command(step.run);
    if (step.read) await cli.read(step.read);
    if (step.question) await cli.question(step.question);
    if (step.write) await cli.write(step.write.file, step.write.text);
  }
  return order.says;
}

// Runs a command as a CLI does: with a shell of its own, and until the CLI ends. stop: a promise that ends it before.
export const shell = (line, stop) =>
  new Promise((resolve) => {
    const child = spawn('/bin/sh', ['-c', line], { stdio: ['ignore', 'pipe', 'pipe'] });
    const end = () => child.kill('SIGKILL');
    process.once('exit', end);
    void stop?.then(end);
    let out = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (out += d));
    child.on('close', (code) => (process.off('exit', end), resolve({ code, out: out.trim() })));
  });

// Has the user trusted this folder for this account? Kept in a file, as the CLIs do.
export function trustedIn(file, folder) {
  const all = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n') : [];
  return { yes: all.includes(folder), keep: () => fs.appendFileSync(file, `${folder}\n`) }; // several of them write at once
}

// The question about the folder, as the CLIs draw it. lines(at): its rows with the pointer on the option `at`. Resolves with
// that option once Enter confirms it. dialog(key): takes the keys, one sign at a time. stuck: no arrow moves the pointer.
export const chooseTrust = (at, last, lines, dialog, stuck = false) =>
  new Promise((resolve) => {
    const draw = () => process.stdout.write(`\x1b[2J\x1b[H${lines(at).join('\r\n').replaceAll(/(?<=\w,?) (?=\w)/g, '\x1b[1C')}\r\n`);
    let arrow = '';
    dialog((k) => {
      arrow = k === '\x1b' ? k : arrow + k;
      if (k === '\r') return resolve(at);
      const to = at + ({ '\x1b[A': -1, '\x1b[B': 1 }[arrow] ?? 0);
      if (stuck || to === at || to < 0 || to > last) return;
      at = to;
      draw();
    });
    draw();
  });
export const brokenAt = (cols, text) => text.match(new RegExp(`.{1,${cols}}`, 'g')).map((l) => l.trim()); // a long path goes on in the next row

export const PRINT_MS = 300; // so long a run with -p takes, at the least: the app may never see its process

/* ---------- agy's subagents, as 1.6.1 writes them ---------- */

export const spent = { model: 'gemini-helium-low', input_tokens: 900, cache_read_tokens: 15_000, output_tokens: 80 }; // by one reply

// Side by side: each has a session of its own and a file beside the session `by` that started it, and tells that one what it
// found. log(entry, session): writes a line into the log of a session.
export async function agyAgents(jobs, by, cliDir, log) {
  const lines = (of) => ({
    calls: (name, args) => log({ source: 'MODEL', type: 'PLANNER_RESPONSE', ...spent, tool_calls: [{ name, args }] }, of),
    gets: (content) => log({ source: 'MODEL', type: 'GENERIC', content }, of),
    says: (content) => log({ source: 'MODEL', type: 'PLANNER_RESPONSE', ...spent, content }, of),
    told: (content) => log({ source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content }, of),
  });
  const parent = lines(by);
  const works = async (id, job) => {
    const me = lines(id);
    me.told(job.prompt);
    const files = job.reads ?? ['README.md'];
    for (const file of files) {
      me.calls('view_file', { AbsolutePath: path.join(process.cwd(), file) });
      await sleep(job.seconds ? (job.seconds * 1000) / files.length : 200 + Math.random() * 300);
      me.gets('read');
    }
    if (job.agents) await agyAgents(job.agents, id, cliDir, log);
    const report = job.says ?? `${job.name}: 12`;
    me.calls('send_message', { Message: report, Recipient: by });
    me.gets('Message sent');
    me.says('told it');
    parent.told(`<SYSTEM_MESSAGE>\n[Message] timestamp=now sender=${id} priority=MESSAGE_PRIORITY_HIGH content=${report}\n</SYSTEM_MESSAGE>`);
  };
  await Promise.all(
    jobs.map((job, i) => {
      const id = randomUUID();
      parent.calls('invoke_subagent', { Prompt: job.prompt, Role: job.name, TypeName: 'self' });
      const dir = path.join(cliDir, 'brain', by, '.system_generated/subagents');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ conversationId: id, subagentDescriptor: { typeName: 'self', role: job.name }, state: 'SUBAGENT_STATE_ALIVE', spawnStepIndex: i }));
      parent.gets(`Created At: now\nCreated the following subagent:\n{\n  "conversationId": "${id}"\n}`);
      return works(id, job);
    }),
  );
}

// What `agy acp` lists: every session that somebody wrote to, in the folder it worked in. The real one keeps that elsewhere.
const FOLDER = 'fake-folder';
export const worksIn = (cliDir, session) => fs.writeFileSync(path.join(cliDir, 'brain', session, FOLDER), process.cwd());
export function agySessions(cliDir) {
  const brain = path.join(cliDir, 'brain');
  return (fs.existsSync(brain) ? fs.readdirSync(brain) : []).flatMap((sessionId) => {
    const [folder, log] = [path.join(brain, sessionId, FOLDER), path.join(brain, sessionId, '.system_generated/logs/transcript_full.jsonl')];
    if (!fs.existsSync(folder)) return [];
    const title = /<USER_REQUEST>\\n(.*?)\\n<\/USER_REQUEST>/.exec(fs.readFileSync(log, 'utf8'))?.[1];
    return [{ sessionId, cwd: fs.readFileSync(folder, 'utf8'), title, updatedAt: fs.statSync(log).mtime.toISOString() }];
  });
}
