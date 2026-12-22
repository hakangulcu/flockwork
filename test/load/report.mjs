// The numbers of a run against their targets.
import { load } from './app.mjs';

const TARGETS = { delay95: 1_000, pause: 100, block: 100, idle: 5 };
const KINDS = { app: ['chats of the app', 'their agents'], terminal: ['chats in terminals', 'the agents of those'], command: ['chats that a command started', 'the agents of those too'] };
const NO_VIEW = 5_000; // a step that began this short before the view changed need not have shown

// How long each step took from the CLI to `seen`. counts: when the step had to show, until when; null: not at all. A step
// that a newer one replaced before it showed took until that one: the newest is what the user sees.
function delays(steps, seen, counts) {
  const by = Map.groupBy(
    seen.toSorted((a, b) => a[2] - b[2]),
    ([source]) => source,
  );
  const out = [];
  for (const [source, begins] of steps) {
    const shown = by.get(source) ?? [];
    let next = 0;
    for (const [i, at] of begins.entries()) {
      while (next < shown.length && shown[next][1] < i + 1) next++;
      const until = counts(source, at);
      if (until === null) continue;
      const ms = shown[next] && shown[next][2] <= until ? Math.max(0, shown[next][2] - at) : Infinity;
      if (ms === Infinity && until - at < NO_VIEW) continue;
      out.push({ source, step: i + 1, at, ms });
    }
  }
  return out.sort((a, b) => a.ms - b.ms);
}
const share = (list, p) => (list.length ? list[Math.min(list.length - 1, Math.floor(list.length * p))].ms : null);
const three = (list) => ({ steps: list.length, median: share(list, 0.5), p95: share(list, 0.95), worst: list.at(-1)?.ms ?? null, neverShown: list.filter((d) => d.ms === Infinity).length, worstOnes: list.slice(-5).reverse() });

export function results(r) {
  const { played, app, views, samples, from, to } = r;
  const chatOf = (source) => played.chats.get(source.split('.')[0]);
  // A turn that was cut takes its step along.
  const cutAfter = (source, at) => Math.min(...chatOf(source).cuts.map((cut) => cut.at).filter((cut) => cut >= at));
  // What the window had to show: the chats of the project in front.
  const inFront = (source, at) => {
    const i = views.findLastIndex((v) => v.at <= at);
    if (at > to || views[i]?.project !== chatOf(source).project || at < views[i].at + 1_000) return null;
    return Math.min(views[i + 1]?.at ?? to, cutAfter(source, at));
  };
  const kinds = Object.groupBy(delays(played.steps, r.seen, inFront), (d) => KINDS[chatOf(d.source).kind][d.source.includes('.') ? 1 : 0]);
  const all = Object.values(kinds).flat().sort((a, b) => a.ms - b.ms);
  // What happened just before it: the trouble first, then what the user did in the window.
  const near = (at, ...lists) => lists.map((list) => list.findLast((e) => e.at <= at + 200 && at - e.at < 4_500)?.what).find(Boolean) ?? null;
  const hands = r.moves.map((m) => ({ at: m, what: 'the map is moved and zoomed' }));
  const others = views.filter((v) => v.project !== undefined).map((v) => ({ at: v.at, what: 'another view' }));
  const during = (list, ...what) => list.filter((x) => x.at >= from && x.at <= to).map((x) => ({ ...x, near: near(x.at, ...what) })).sort((a, b) => b.ms - a.ms);
  // A long task shows as a gap between two frames too: once is enough.
  const tasks = r.pauses.filter((p) => p.kind === 'task');
  const pauses = during(r.pauses.filter((p) => p.kind === 'task' || !tasks.some((t) => t.at < p.at + p.ms && p.at < t.at + t.ms)), hands, played.events, others);
  // An engine that starts loads its code first: nobody waits for that one yet.
  const blocks = during(app.blocks.filter((b) => !app.starts.some((s) => b.at - b.ms < s.ready && b.at > s.from)), played.events);
  const long = pauses.filter((p) => p.ms > TARGETS.pause);
  const shut = blocks.filter((b) => b.ms >= TARGETS.block);
  const inWork = samples.filter((s) => s.at >= from && s.at <= to);
  const mb = (of) => {
    const [first, middle, last] = [inWork[0], inWork[Math.floor(inWork.length / 2)], inWork.at(-1)];
    // Of the second half: at first the app only fills up.
    return { start: first[of].mb, end: last[of].mb, most: Math.max(...inWork.map((s) => s[of].mb)), perHour: Math.round(((last[of].mb - middle[of].mb) / (last.at - middle.at)) * 3600_000) };
  };
  const cpu = (of) => {
    // The engine is another process after it was killed: only between two looks at the same one.
    const pairs = inWork.slice(1).map((s, i) => [inWork[i], s]).filter(([a, b]) => [...b[of].cpu.keys()].some((pid) => a[of].cpu.has(pid)));
    return Math.round(pairs.reduce((n, [a, b]) => n + load(a, b, of), 0) / pairs.length);
  };
  const d = three(all);
  const report = {
    asked: r.want,
    ok: false,
    delay: { ...d, target: TARGETS.delay95, ok: d.p95 !== null && d.p95 <= TARGETS.delay95, byKind: Object.fromEntries(Object.entries(kinds).map(([k, l]) => [k, three(l)])), toTheEngine: three(delays(played.steps, app.steps, (source, at) => (at < from || at > to - 2_000 ? null : Math.min(at + 30_000, cutAfter(source, at))))) },
    window: { longest: pauses[0]?.ms ?? 0, above: long.length, moving: long.filter((p) => p.near?.startsWith('the map is')).length, target: TARGETS.pause, ok: !long.length, longestOnes: pauses.slice(0, 15) },
    engine: { longest: blocks[0]?.ms ?? 0, above: shut.length, target: TARGETS.block, ok: !shut.length, longestOnes: blocks.slice(0, 15) },
    processor: { work: { engine: cpu('engine'), window: cpu('window') }, idle: { engine: round(r.idle.engine), window: round(r.idle.window) }, target: TARGETS.idle, ok: r.idle.engine + r.idle.window < TARGETS.idle, helpers: app.helpers },
    memory: { engine: mb('engine'), window: mb('window'), test: mb('test') },
    database: { start: r.dbStart, end: r.dbEnd, perHour: Math.round(((r.dbEnd - r.dbStart) / (to - from)) * 3600_000), firstStartMs: r.startMs, startMs: r.restartMs, engineStartMs: r.restartEngineMs },
    truth: { messages: r.messages, chats: [...played.chats.values()].filter((c) => c.opened).length, agents: played.agents.size, agentsAtOnce: Math.max(...inWork.map((s) => s.agents)), steps: [...played.steps.values()].reduce((n, l) => n + l.length, 0), faults: r.wrong, ok: !r.wrong.length },
    test: { longestBlock: Math.round(r.lag), faults: r.faults },
    events: played.events,
    views,
    everyStep: all.toSorted((a, b) => a.at - b.at).map((d) => [d.source, d.step, d.at, d.ms]),
  };
  report.ok = report.delay.ok && report.window.ok && report.engine.ok && report.processor.ok && report.truth.ok && !r.faults.length;
  return report;
}
const round = (x) => Math.round(x * 10) / 10;

const ms = (x) => (x === null ? 'none' : x === Infinity ? 'never' : `${Math.round(x)} ms`);
const time = (at) => new Date(at).toTimeString().slice(0, 8);
const size = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export function print(r) {
  const { delay: d, window: w, engine: e, processor: p, memory: m, database: b, truth: t } = r;
  const row = (what, got, target, ok) => console.log(`${(ok === undefined ? '' : ok ? 'ok' : 'MISSED').padEnd(7)}${what.padEnd(34)}${got.padEnd(62)}${target}`);
  console.log(`\n${r.asked.chats} chats, ${r.asked.agents} agents at once wanted (${t.agentsAtOnce} reached), ${r.asked.minutes} min, seed ${r.asked.seed}\n`);
  row('From a line to the window', `median ${ms(d.median)}, 95 % ${ms(d.p95)}, worst ${ms(d.worst)} (${d.steps} steps)`, '95 % within 1 s', d.ok);
  for (const kind of Object.values(KINDS).flat().filter((k) => d.byKind[k])) {
    const x = d.byKind[kind];
    row(`  ${kind}`, `median ${ms(x.median)}, 95 % ${ms(x.p95)}, worst ${ms(x.worst)} (${x.steps} steps)`, '');
  }
  row('  as far as the engine', `median ${ms(d.toTheEngine.median)}, 95 % ${ms(d.toTheEngine.p95)}, worst ${ms(d.toTheEngine.worst)}`, '');
  const [late] = d.worstOnes;
  if (late?.ms > TARGETS.delay95) row('  the worst', `step ${late.step} of ${late.source}, begun at ${time(late.at)}: ${ms(late.ms)}${d.neverShown > 1 ? `; never shown: ${d.neverShown}` : ''}`, '');
  row('Longest pause of the window', `${w.longest} ms; above 100 ms: ${w.above}, ${w.moving} of them while the map moves`, 'none above 100 ms', w.ok);
  row('Longest block of the engine', `${e.longest} ms; of 100 ms or more: ${e.above}`, 'under 100 ms', e.ok);
  row('Processor when nothing happens', `engine ${p.idle.engine} %, window ${p.idle.window} % of one core`, 'under 5 % together', p.ok);
  row('Processor in work', `engine ${p.work.engine} %, window ${p.work.window} %; helpers: ${Object.entries(p.helpers).map(([k, n]) => `${k} ${n}`).join(', ')}`, '');
  for (const k of ['engine', 'window']) row(`Memory of the ${k}`, `${m[k].start} MB at the start, ${m[k].end} at the end (second half: ${m[k].perHour} MB an hour), most ${m[k].most}`, '');
  row('Database', `${size(b.start)} at the start, ${size(b.end)} at the end (${size(b.perHour)} an hour)`, '');
  row('A new start with it', `engine ${ms(b.engineStartMs)}, until the map ${ms(b.startMs)} (empty: ${ms(b.firstStartMs)})`, '');
  const n = t.messages;
  row('Truth', `${t.faults.length} faults in ${n.sent} messages, ${t.chats} chats, ${t.agents} agents`, 'none', t.ok);
  row('  messages', `${n.answered} answered, ${n.refused} refused, ${n.failed} failed and named, ${n.waits} wait for a stopped chat`, '');
  for (const f of t.faults.slice(0, 40)) console.log(`         ${time(f.at)}  ${f.chat}  ${f.message ?? ''} ${f.what}`);
  if (t.faults.length > 40) console.log(`         and ${t.faults.length - 40} more`);
  for (const [what, list] of [['Pauses of the window', w.longestOnes.filter((x) => x.ms > 100)], ['Blocks of the engine', e.longestOnes.filter((x) => x.ms >= 100)]])
    if (list.length) console.log(`\n${what}:\n${list.map((x) => `         ${time(x.at)}  ${x.ms} ms${x.cpu === undefined ? ` (${x.kind})` : `, ${x.cpu} ms of them at work`}${x.near ? `, ${x.near}` : ''}`).join('\n')}`);
  console.log(`\nThe test itself stood still for ${r.test.longestBlock} ms at most${r.test.longestBlock > 200 ? ': some of the delays above can be its own' : ''}.`);
  for (const f of r.test.faults.slice(0, 10)) console.log(`FAULT OF THE TEST: ${f}`);
  console.log(r.ok ? '\nAll targets are met.\n' : '\nNot all targets are met.\n');
  return r.ok;
}
