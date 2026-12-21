// What both fakes on a screen do when their scenario names a file of orders (test/real/): a prompt that names one, such as
// "Order S1", is done step by step, with the tools, subagents and commands that a real chat would use for it.
// The file: { "<id>": { does: [step, ...], says: the reply } }. A step is { ask: { chat, message } }, { askMany: [{ chat, message },
// ...] }, { agents: [{ name, prompt, agents? }, ...] } (side by side; `agents`: what it starts itself), { run: a command }
// or { write: { file, text } }.
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const why = { reason: 'the order says so', summary: 'Does a step of its order' };
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function ordersOf(scenario) {
  const orders = scenario.orders ? JSON.parse(fs.readFileSync(scenario.orders, 'utf8')) : {};
  return (text) => orders[[...String(text).matchAll(/\bOrder ([A-Z]\d+)\b/g)].map((m) => m[1]).find((id) => orders[id])];
}

// cli: { tool(name, input): the text of the app's tool, agents(jobs), command(line), write(file, text) }
export async function follow(order, cli, orderIn) {
  const call = async (name, input) => {
    let text = await cli.tool(name, input);
    // Another chat's question can end the call: the text says with which call it is answered, and that one waits on.
    for (let how; (how = /with (ask|tell)\(chat: "([^"]+)"(?:, ticket: "([^"]+)")?, message: \.\.\.\)/.exec(text)); ) {
      text = await cli.tool(how[1], { chat: how[2], ...(how[3] ? { ticket: how[3] } : {}), message: orderIn(text)?.says ?? 'yes', ...why });
    }
  };
  for (const step of order.does) {
    if (step.ask) await call('ask', { ...step.ask, ...why });
    if (step.askMany) await call('ask_many', { asks: step.askMany.map((a) => ({ ...a, ...why })) });
    if (step.agents) await cli.agents(step.agents);
    if (step.run) await cli.command(step.run);
    if (step.write) await cli.write(step.write.file, step.write.text);
  }
  return order.says;
}

// Runs a command as a CLI does: with a shell of its own, and until the CLI ends.
export const shell = (line) =>
  new Promise((resolve) => {
    const child = spawn('/bin/sh', ['-c', line], { stdio: ['ignore', 'pipe', 'pipe'] });
    const end = () => child.kill('SIGKILL');
    process.once('exit', end);
    let out = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (out += d));
    child.on('close', (code) => (process.off('exit', end), resolve({ code, out: out.trim() })));
  });

// Has the user trusted this folder for this account? Kept in a file, as the CLIs do.
export function trustedIn(file, folder) {
  const all = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
  return { yes: all.includes(folder), keep: () => fs.writeFileSync(file, JSON.stringify([...all, folder])) };
}
