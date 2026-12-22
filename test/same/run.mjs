// Does the engine of this checkout do exactly the same as another one? npm run same -- <folder of the other one>
//   <folder>      another checkout (it is compiled first), or a build of one (a folder with engine/engine.js in it)
//   --days <n>    how many days are played, 40 if not said; --first <n>: the number of the first one
//   --only <n>    one day
//   --workers <n> 4 if not said
//   --coverage    plays only one engine, this one if no folder is said, and says which lines of src/engine the days run
// With this checkout itself as the folder it checks the days: the same build must do the same twice.
// Each day is played once on each build, in a process and a folder of its own (day.mjs); then the two records are compared.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { SourceMap } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { difference } from './record.mjs';

const { values: o, positionals } = parseArgs({
  allowPositionals: true,
  options: { days: { type: 'string', default: '40' }, first: { type: 'string', default: '1' }, only: { type: 'string' }, workers: { type: 'string', default: '4' }, coverage: { type: 'boolean', default: false } },
});
const here = path.resolve(fileURLToPath(import.meta.url), '../../..');
const there = positionals[0] ? path.resolve(positionals[0]) : o.coverage && here;
if (!there || !fs.existsSync(there)) {
  console.error('npm run same -- <folder of another checkout, or of a build of it> [--days 40] [--only 7] [--workers 4], or npm run same -- --coverage');
  process.exit(2);
}
const began = Date.now();
const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-same-')));
const running = new Set();
const clean = () => {
  for (const p of running) p.kill('SIGKILL');
  fs.rmSync(work, { recursive: true, force: true });
};
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => (clean(), process.exit(1)));

// The days get only what they need of the environment, and the language and time zone from the start.
const run = (args, env = {}) =>
  new Promise((resolve) => {
    const p = spawn(process.execPath, args, { env: { PATH: process.env.PATH, TMPDIR: os.tmpdir(), HOME: work, TZ: 'UTC', LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    running.add(p);
    let said = '';
    p.stdout.on('data', (d) => (said += d));
    p.stderr.on('data', (d) => (said += d));
    p.on('close', (code) => {
      running.delete(p);
      resolve({ code, said });
    });
  });

async function buildOf(folder, name) {
  if (fs.existsSync(path.join(folder, 'engine/engine.js'))) return folder;
  const out = path.join(work, name);
  const modules = [folder, here].map((d) => path.join(d, 'node_modules')).find((d) => fs.existsSync(d));
  const { code, said } = await run([path.join(modules, 'typescript/bin/tsc'), '-p', path.join(folder, 'tsconfig.json'), '--outDir', out]);
  if (code) throw new Error(`${folder} does not compile:\n${said}`);
  fs.symlinkSync(modules, path.join(out, 'node_modules'), 'dir');
  return out;
}

async function play(build, day, side) {
  const record = path.join(work, `${day}.${side}.txt`);
  const folder = path.join(work, `day-${day}`); // the same for both: a path can go into a text that is cut, and into a hash
  const { code, said } = await run(['--no-warnings', path.join(here, 'test/same/day.mjs'), build, String(day), record, folder, path.join(work, `${day}.git.json`)], o.coverage ? { NODE_V8_COVERAGE: path.join(work, 'coverage') } : {});
  fs.rmSync(folder, { recursive: true, force: true });
  if (code || !fs.existsSync(record)) throw new Error(`Day ${day} could not be played on ${side === 'here' ? here : there}:\n${said.slice(-3_000)}`);
  return record;
}

/* ---------- what the days run ---------- */

const NAMED = 40; // so many of the longest parts that nobody runs are named
function coverage(build) {
  const hit = new Map(); // file -> for each letter: did any day run it
  for (const f of fs.readdirSync(path.join(work, 'coverage'))) {
    for (const { url, functions } of JSON.parse(fs.readFileSync(path.join(work, 'coverage', f), 'utf8')).result) {
      if (!url.startsWith('file:') || path.dirname(fileURLToPath(url)) !== path.join(build, 'engine')) continue;
      const file = fileURLToPath(url);
      const now = new Uint8Array(fs.readFileSync(file, 'utf8').length);
      // From the outside in: a part inside another says it better.
      for (const { startOffset, endOffset, count } of functions.flatMap((x) => x.ranges).sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset)) now.fill(count ? 1 : 0, startOffset, endOffset);
      const all = hit.get(file) ?? new Uint8Array(now.length);
      hit.set(file, all);
      for (let i = 0; i < now.length; i++) all[i] |= now[i];
    }
  }
  const rows = [...hit].map(([file, all]) => {
    const map = new SourceMap(JSON.parse(fs.readFileSync(`${file}.map`, 'utf8')));
    const lines = new Map(); // of the TypeScript -> run or not
    let at = 0;
    for (const [n, line] of fs.readFileSync(file, 'utf8').split('\n').entries()) {
      const begins = line.search(/[^\s}\]);,]/); // a line of closing brackets says nothing
      const { originalLine } = begins < 0 || line.trimStart().startsWith('//') ? {} : map.findEntry(n, begins);
      if (originalLine !== undefined) lines.set(originalLine + 1, lines.get(originalLine + 1) || !!all[at + begins]);
      at += line.length + 1;
    }
    return { file: `${path.basename(file, '.js')}.ts`, lines };
  });
  for (const { file, lines } of rows.sort((a, b) => b.lines.size - a.lines.size)) {
    const ran = [...lines.values()].filter(Boolean).length;
    console.log(`${((ran / lines.size) * 100).toFixed(1).padStart(5)} %  ${file} (${ran} of ${lines.size} lines)`);
  }
  const gaps = [];
  let gap = null;
  for (const [n, ran] of [...rows.find((r) => r.file === 'engine.ts').lines].sort(([a], [b]) => a - b)) {
    if (ran) gap = null;
    else if (gap) Object.assign(gap, { to: n, lines: gap.lines + 1 });
    else gaps.push((gap = { from: n, to: n, lines: 1 }));
  }
  const longest = gaps.sort((a, b) => b.lines - a.lines).slice(0, NAMED).sort((a, b) => a.from - b.from);
  console.log(`\nThe longest parts of engine.ts that no day runs: ${longest.map((g) => `${g.from}-${g.to}`).join(', ')}`);
}

/* ---------- all days ---------- */

async function main() {
  const days = o.only ? [Number(o.only)] : Array.from({ length: Number(o.days) }, (_, i) => Number(o.first) + i);
  const mine = o.coverage ? await buildOf(there, 'here') : await buildOf(here, 'here');
  const theirs = o.coverage || there === here ? mine : await buildOf(there, 'there');
  const compiled = Date.now();
  const differ = [];
  let lines = 0;
  const left = [...days];
  await Promise.all(
    Array.from({ length: Math.min(Number(o.workers), days.length) }, async () => {
      for (let day; (day = left.shift()) !== undefined; ) {
        const record = await play(mine, day, 'here');
        lines += fs.readFileSync(record, 'utf8').split('\n').length;
        if (o.coverage) continue;
        const other = await play(theirs, day, 'there');
        const d = difference(record, other);
        if (d) differ.push({ day, ...d });
        else for (const f of [record, other]) fs.rmSync(f);
      }
    }),
  );
  const seconds = (from, to = Date.now()) => `${Math.round((to - from) / 1000)} s`;
  const spent = `${days.length} day${days.length === 1 ? '' : 's'}, ${lines} lines of record, ${seconds(compiled)} and ${seconds(began, compiled)} to compile`;
  if (o.coverage) {
    coverage(mine);
    console.log(`\n${spent}`);
    return 0;
  }
  if (!differ.length) {
    console.log(`same: ${spent}`);
    return 0;
  }
  // What only moves a reply within its moment weighs less, and comes last.
  const { day, step, replies, order, before, here: a, there: b } = differ.sort((x, y) => x.replies - y.replies || x.day - y.day)[0];
  const kept = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-same-day-'));
  for (const side of ['here', 'there']) fs.copyFileSync(path.join(work, `${day}.${side}.txt`), path.join(kept, `${side}.txt`));
  const only = differ.filter((d) => d.replies).length;
  console.log(`different: ${differ.length} of ${spent}${only ? `. In ${only} of them only a reply comes earlier or later within its moment` : ''}`);
  console.log(`\nThe first difference${replies ? '' : only ? ' that is more than that' : ''} is on day ${day}${order ? '. In this moment both do the same, in another order' : ''}.\nThe step before it: ${step.slice(0, 300)}\n`);
  for (const l of before) console.log(`    ${l}`);
  console.log(`  here  ${a}\n  there ${b}\n`);
  if (differ.length > 1) console.log(`Also: ${differ.slice(1, 12).map((d) => `day ${d.day}`).join(', ')}${differ.length > 12 ? ' ...' : ''}`);
  console.log(`Both records of the day: ${kept}`);
  return 1;
}

try {
  process.exitCode = await main();
} catch (err) {
  console.error(err.message);
  process.exitCode = 2;
} finally {
  clean();
}
