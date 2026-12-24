// The plan of the second show (flock.ts) holds together: a small model does what stands there, so a wrong name or file there costs a run.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { FLOCK, PARTS, SCRIPT } from './flock.js';

const names = { accounts: { claude1: 'Claude Work', claude2: 'Claude Personal', gemini: 'Gemini', local: 'Qwen' }, models: { claude: { id: 'haiku', effort: 'low' }, gemini: { id: 'gemini-helium', effort: 'low' } } };

it('every chat gets its steps, once, from its lead or the script, and every file in them is there', () => {
  const wrong: string[] = [];
  const all = Object.entries(PARTS).flatMap(([part, p]) => p.does.map((d) => ({ part, by: p.chat, d })));
  for (const c of FLOCK.chats) {
    if (c.opened && all.filter(({ by, d }) => 'open' in d && d.open === c.name && by === c.under).length !== 1) wrong.push(`${c.name} is not opened by ${c.under}`);
    if (!Object.values(PARTS).some((p) => p.chat === c.name)) wrong.push(`${c.name} has nothing to do`);
  }
  for (const [part, p] of Object.entries(PARTS)) {
    const chat = SCRIPT.chats.find((c) => c.name === p.chat)!;
    const given = all.filter(({ d }) => ('ask' in d || 'tell' in d) && d.part === part && ('ask' in d ? d.ask : d.tell) === p.chat).length;
    if (given !== (p.first ? 0 : 1)) wrong.push(`"${part}" is given ${given} times`);
    const plan = FLOCK.files!(names, chat.repo);
    const solutions = [chat.task, SCRIPT.planOf(part)?.solution].filter(Boolean).map((s) => path.join(import.meta.dirname, 'solutions', s!));
    const isThere = (f: string) => f in plan || [path.join(import.meta.dirname, 'repos', chat.repo), ...solutions].some((dir) => existsSync(path.join(dir, f)));
    for (const d of p.does) {
      for (const job of 'agents' in d ? d.agents : []) {
        for (const f of job.reads) if (!isThere(f)) wrong.push(`"${job.name}" of ${part} reads ${f}, which is not there`);
        if (chat.slot === 'gemini' && job.walks) wrong.push(`"${job.name}" of ${part} runs a command, and agy may ask before one`);
        if (job.name.split(' ').length > 5) wrong.push(`"${job.name}" is long`);
      }
    }
    if (SCRIPT.planOf(part) && !plan[SCRIPT.planOf(part)!.file]?.includes(`## ${part}\n`)) wrong.push(`no plan has "${part}"`);
  }
  expect(wrong).toEqual([]);
  // The one that goes ahead in each chat is back before the peak.
  const together = Object.values(PARTS).filter((p) => p.chat !== 'Code guide' && SCRIPT.chats.find((c) => c.name === p.chat)!.repo === FLOCK.peak!.repo).reduce((n, p) => n + Math.max(0, ...p.does.map((d) => ('agents' in d ? d.agents.length : 0))), 0);
  expect(together).toBeGreaterThan(FLOCK.peak!.agents);
});
