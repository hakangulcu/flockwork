// The orders of a show as data. From it come the words that a real chat gets, short and one step after the other, so that the
// smallest model can follow them, and what the fake CLIs do for the same order.
import fs from 'node:fs';
import path from 'node:path';
import { commits, read, thinks, type FakeAgent, type FakeOrder, type FakeStep } from './fake.js';
import { providerOf, type Names, type PlannedChat } from './show.js';

export interface Job {
  name: string; // 3 to 5 words: the map shows them
  reads: string[];
  walks?: { command: string; doing: string }[]; // commands that go on until the evening, and what the map says meanwhile
  writes?: string; // this file, as the plan has it
  tells: string; // what it says at its end
  says: string; // in the rehearsal
}
export type Do =
  | { open: string; purpose: string; summary: string }
  | { ask: string; part?: string; words: string; summary: string } // part: of a plan. Without one, `words` is the whole question
  | { tell: string; part: string; words: string; summary: string }
  | { agents: Job[] }
  | { write: string }
  | { run: string }
  | { commit: string }
  | { question: { question: string; header: string; options: { label: string; description: string }[] } };
export interface Part {
  chat: string;
  first?: string; // of an order by the script: the wish that the user reads on the map
  about?: string; // more for the chat
  does: Do[];
  reply: string; // what to answer in the end
  says: string; // the answer in the rehearsal
  turns?: number; // of an order by the script, with those of the chats below it
}

export interface Script {
  chats: PlannedChat[];
  parts: Record<string, Part>; // "Maps implementer, part 1"; an order by the script has the name of its chat
  answers: { question: string; reads: string[]; says: string }[]; // in the rehearsal, to the questions that need no plan
  planOf(part: string): { file: string; solution: string } | null; // where the steps of a chat stand that another one opens
}

const textOf = (solution: string, file: string) => fs.readFileSync(path.join(import.meta.dirname, 'solutions', solution, file), 'utf8');
const messageOf = (s: Script, step: Extract<Do, { ask: string } | { tell: string }>): string =>
  step.part ? `${step.words}\nDo the steps under "${step.part}" in ${s.planOf(step.part)!.file}, one after the other, and nothing else.` : step.words;

const jobText = ({ reads, walks = [], writes, tells }: Job, plan: string | undefined): string => {
  const steps = [
    ...(writes ? [`write the file ${writes} with exactly the text that ${plan} has under "${writes}"`] : []),
    ...reads.slice(0, walks.length ? 1 : undefined).map((f) => `read ${f}`),
    ...walks.flatMap((w, i) => [`run "${w.command}" with the description "${w.doing}"`, ...(reads[i + 1] ? [`read ${reads[i + 1]}`] : [])]),
    ...(walks.length ? reads.slice(walks.length + 1).map((f) => `read ${f}`) : []),
  ];
  return `One call at a time, each when the one before has ended: ${steps.join('; ')}. ${writes ? 'Change no other file.' : 'Change no file.'} Then answer in one short sentence: ${tells}.`;
};

function stepText(s: Script, names: Names, by: PlannedChat, step: Do, plan: { file: string; solution: string } | null): string {
  if ('open' in step) {
    const { slot, coder, name } = s.chats.find((c) => c.name === step.open)!;
    const { id, effort } = names.models[slot === 'gemini' ? 'gemini' : 'claude'];
    return `Call open_chat with name "${name}", account "${names.accounts[slot]}", model "${id}"${effort ? `, effort "${effort}"` : ''}${coder ? ', coder true' : ''}, purpose "${step.purpose}", reason "The user asked for it", summary "${step.summary}".`;
  }
  if ('ask' in step) return `Call ask with chat "${step.ask}", reason "The plan says so", summary "${step.summary}", and this message: "${messageOf(s, step)}"`;
  if ('tell' in step) return `Call tell with chat "${step.tell}", reason "The plan says so", summary "${step.summary}", and this message: "${messageOf(s, step)}" Do not wait for its answer: go on.`;
  if ('agents' in step) {
    const writes = step.agents.some((j) => j.writes);
    const how =
      by.slot === 'gemini'
        ? 'with invoke_subagent, each with TypeName "self". The Role is the name in quotes, the Prompt is all that stands behind it'
        : `in one step, each a call of Agent with subagent_type "${writes ? 'general-purpose' : 'Explore'}", model "haiku" and run_in_background false. The description is the name in quotes, the prompt is all that stands behind it`;
    const [n, each] = [step.agents.length, step.agents.length > 1];
    return `Start ${each ? `these ${n} subagents side by side` : 'this subagent'} ${each ? how : how.replace('in one step, each', 'with').replace(', each with', ' and')}, word for word:\n${step.agents.map((j) => `   - "${j.name}": ${jobText(j, plan?.file)}`).join('\n')}\n   Wait until ${each ? 'all of them have' : 'it has'} answered.`;
  }
  if ('write' in step) return `Write the file ${step.write} with exactly the text under "${step.write}" below.`;
  if ('run' in step) return `Run "${step.run}".`;
  if ('commit' in step) return `Run "${commitOf(step.commit)}".`;
  return `Ask me with the AskUserQuestion tool: "${step.question.question}", header "${step.question.header}", with the options ${step.question.options.map((o) => `"${o.label}" (${o.description})`).join(', ')}.`;
}
const commitOf = (words: string) => (commits(words) as { run: string }).run;

const stepsText = (s: Script, names: Names, part: string): string => {
  const { chat, does, reply } = s.parts[part]!;
  const by = s.chats.find((c) => c.name === chat)!;
  return [...does.map((d) => stepText(s, names, by, d, s.planOf(part))), `Then answer in one or two short sentences: ${reply}.`].map((t, i) => `${i + 1}. ${t}`).join('\n');
};

// The orders that the script gives.
export const ordersIn = (s: Script, names: Names): Record<string, { text: string; turns: number }> =>
  Object.fromEntries(
    Object.entries(s.parts)
      .filter(([, p]) => p.first)
      .map(([key, p]) => [p.chat, { text: !p.does.length ? p.first! : `${p.first}\n${p.about ? `${p.about} ` : ''}Do these steps in this order, one after the other, and nothing else:\n${stepsText(s, names, key)}`, turns: p.turns ?? 1 }]),
  );

// The files with the steps of the chats that a lead opens.
export function plansIn(s: Script, names: Names, tasks: Record<string, { repo: string; name: string }>, repo: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const [key, task] of Object.entries(tasks)) {
    if (task.repo !== repo) continue;
    const parts = Object.keys(s.parts).filter((p) => s.planOf(p) && s.chats.find((c) => c.name === s.parts[p]!.chat)!.task === key);
    if (!parts.length) continue;
    const sections = parts.map((part) => {
      const files = s.parts[part]!.does.flatMap((d) => ('write' in d ? [d.write] : 'agents' in d ? d.agents.flatMap((j) => j.writes ?? []) : []));
      const texts = files.map((f) => `### ${f}\n\n\`\`\`${path.extname(f).slice(1)}\n${textOf(s.planOf(part)!.solution, f)}\`\`\`\n`);
      return `## ${part}\n\n${stepsText(s, names, part)}\n${texts.length ? `\n${texts.join('\n')}` : ''}`;
    });
    files[s.planOf(parts[0]!)!.file] = `# ${task.name}\n\nThe user wrote this plan. Each chat does the steps under its own name when it is asked to, one after the other.\n\n${sections.join('\n')}`;
  }
  return files;
}

const SECONDS = { claude: 6, gemini: 52 }; // so long an agent reads in the rehearsal

// What the fake CLIs do for each of them.
export function fakesIn(s: Script, names: Names, forgets?: string): Record<string, FakeOrder> {
  const orders: Record<string, FakeOrder> = {};
  const firstLine = (text: string) => text.split('\n')[0]!;
  const heard = (part: string | undefined, key: string) => {
    const said = part && firstLine(s.parts[part]!.says);
    if (said) orders[`heard ${key}`] = { phrase: said, does: [thinks(1)], says: `${s.parts[part]!.chat} is done: ${said[0]!.toLowerCase()}${said.slice(1)}` };
  };
  const fakeStep = (by: PlannedChat, d: Do, part: string): FakeStep[] => {
    const solution = s.planOf(part)?.solution ?? '';
    if ('open' in d) {
      const { slot, coder, name } = s.chats.find((c) => c.name === d.open)!;
      const { id: model, effort } = names.models[slot === 'gemini' ? 'gemini' : 'claude'];
      return [thinks(2), { open: { name, account: names.accounts[slot]!, model, ...(effort ? { effort } : {}), ...(coder ? { coder } : {}), purpose: d.purpose, reason: 'The user asked for it', summary: d.summary } }];
    }
    if ('ask' in d || 'tell' in d) {
      const chat = 'ask' in d ? d.ask : d.tell;
      const said = { chat, message: messageOf(s, d), reason: 'The plan says so', summary: d.summary };
      heard(d.part, `${part} ${chat}`);
      return [thinks(2), 'ask' in d ? { ask: said } : { tell: said }];
    }
    if ('agents' in d) {
      const agents = d.agents.map((j, i): FakeAgent => ({ name: j.name, prompt: jobText(j, s.planOf(part)?.file), waits: true, seconds: SECONDS[providerOf(by.slot) === 'gemini' ? 'gemini' : 'claude'] + (i % 5), reads: j.reads, says: j.says, ...(j.walks ? { runs: j.walks.map((w) => ({ command: w.command, description: w.doing })) } : {}), ...(j.writes ? { writes: { file: j.writes, text: textOf(solution, j.writes) } } : {}) }));
      return [thinks(2), { agents }];
    }
    if ('write' in d) return [thinks(4), { write: { file: d.write, text: textOf(solution, d.write) } }];
    if ('run' in d) return [thinks(1), { run: d.run }];
    if ('commit' in d) return [thinks(1), commits(d.commit)];
    return [thinks(2), { question: { questions: [{ ...d.question, multiSelect: false }] } }];
  };
  for (const [key, p] of Object.entries(s.parts)) {
    const by = s.chats.find((c) => c.name === p.chat)!;
    const words = p.first ?? Object.values(s.parts).flatMap((x) => x.does).flatMap((d) => (('ask' in d || 'tell' in d) && d.part === key ? [d.words] : []))[0];
    if (!words || by.slot === 'local') continue;
    orders[key] = { phrase: firstLine(words), does: key === forgets ? p.does.filter((d) => !('agents' in d)).flatMap((d) => fakeStep(by, d, key)) : p.does.flatMap((d) => fakeStep(by, d, key)), says: p.says };
  }
  // A question without a plan has its answer beside it.
  for (const { question, reads, says } of s.answers) orders[question] = { phrase: firstLine(question), does: [...read(...reads), thinks(1)], says };
  return orders;
}
