// The numbers of a run against their targets.
import { load } from './app.mjs';

const TARGETS = { delay95: 1_000, kind95: 2_000, pause: 100, block: 100, idle: 5 };
const KINDS = { app: ['chats of the app', 'their agents', 'how many agents these have'], terminal: ['chats in terminals', 'the agents of those', 'how many agents those have'], command: ['chats that a command started', 'the agents of those too', 'how many agents those too have'] };
const NO_VIEW = 5_000; // what began this short before the view changed need not have shown; what is wrong for so long is a fault
const FEW = 20; // so few of a kind say nothing about 95 % of it
const PAGES = { near: 'the map of a project', all: 'All projects', home: 'Home' };
const LEAST_FRAMES = 10; // a second: with fewer the pauses of the window were not measured

/* ---------- from the CLI to the map ---------- */

// How long each step took from the CLI to `seen`. counts: when the step had to show, until when; null: not at all. A step
// that a newer one replaced before it showed took until that one: the newest is what the user sees. called: when an agent
// started one of its own after this step: then that call is its newest.
function delays(steps, seen, counts, called = () => Infinity) {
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
      if (ms === Infinity && Math.min(until, called(source, at)) - at < NO_VIEW) continue;
      out.push({ source, step: i + 1, at, until, ms });
    }
  }
  return out.sort((a, b) => a.ms - b.ms);
}

// What the map showed of each chat (page.js, shown), and when a chat stood in front, near enough to be read.
class Shown {
  unsaid = 0; // steps of whom the map said no step then
  constructor({ played, views, to, window }) {
    Object.assign(this, { played, to });
    const near = window.layers.flatMap(({ at, is }, i) => (is === 'near' ? [{ from: at, to: window.layers[i + 1]?.at ?? Infinity }] : []));
    this.fronts = views.flatMap(({ at, project }, i) =>
      typeof project !== 'number' ? [] : near.map((n) => ({ project, stands: n.from, from: Math.max(at, n.from), to: Math.min(views[i + 1]?.at ?? to, n.to, to) })).filter((f) => f.from < f.to),
    );
    this.facts = Map.groupBy(
      window.shown.map(([chat, at, is]) => ({ chat, at, is })).sort((a, b) => a.at - b.at),
      (f) => f.chat,
    );
  }
  // While the map of its project stood in front, and since a second already.
  inFront(chat, at) {
    const { project } = this.played.chats.get(chat);
    return this.fronts.find((f) => f.project === project && at >= f.from + 1_000 && at < f.to) ?? null;
  }
  // On a large map only a part of the chats stands in the window: it counts for as long as its card is one of them and says how
  // many agents it has.
  front(chat, at) {
    const front = this.inFront(chat, at);
    if (!front) return null;
    const facts = this.since(chat, at, front);
    const out = facts.findIndex(({ is }) => (is?.working ?? null) === null);
    return out === 0 ? null : { ...front, to: facts[out]?.at ?? front.to };
  }
  // What stood there of a chat from `at` on: what it was then, first. is null: it stood outside the window.
  since(chat, at, front, until = front.to) {
    const all = this.facts.get(chat) ?? [];
    const i = all.findLastIndex((f) => f.at <= at);
    const then = all[i]?.at >= front.stands - 50 ? all[i] : { chat, is: null };
    return [{ ...then, at }, ...all.slice(i + 1).filter((f) => f.at < until)];
  }
  // A turn that was cut takes its step along.
  cutAfter(chat, at) {
    return Math.min(...this.played.chats.get(chat).cuts.map((cut) => cut.at).filter((cut) => cut >= at));
  }
  // Until when a step that began then had to show: null when the map did not have to show it. Few chats and agents have room for
  // what they do now: those whose step before it stands there.
  due = (source, at) => {
    const [chat] = source.split('.');
    const front = this.inFront(chat, at);
    if (!front) return null;
    const until = Math.min(front.to, this.cutAfter(chat, at));
    const facts = this.since(chat, at, front, until);
    const unsaid = facts.findIndex(({ is }) => !is?.steps.includes(source));
    if (unsaid === 0) this.unsaid++;
    return unsaid === 0 ? null : (facts[unsaid]?.at ?? until);
  };
  called = (source, at) => Math.min(...[...this.played.agents.values()].filter((a) => a.parent === source && a.at >= at).map((a) => a.at));
  // How long each change of the number of agents of a chat took to the map: until the map says that number, or a newer one.
  counts() {
    const out = [];
    for (const [chat, list] of this.played.counts) {
      for (const [i, { at, cut: ends }] of list.entries()) {
        const front = !ends && this.front(chat, at);
        if (!front) continue;
        const cut = list.findIndex((x, j) => j > i && x.cut);
        const until = Math.min(front.to, this.cutAfter(chat, at), list[cut]?.at ?? Infinity);
        const was = list.slice(i, cut < 0 ? undefined : cut).filter((c) => c.at < until);
        const facts = this.since(chat, at, front, until);
        const right = facts.flatMap((f, k) => was.filter((c) => c.at < (facts[k + 1]?.at ?? until) && c.working === f.is?.working).map((c) => Math.max(f.at, c.at)));
        const ms = Math.min(...right) - at;
        if (ms === Infinity && until - at < NO_VIEW) continue;
        out.push({ source: chat, count: true, at, until, ms, now: was.at(-1), is: facts.at(-1).is });
      }
    }
    return out;
  }
  // What stood on the map for five seconds or more although it was not so: an agent that was never started, in a state that it
  // did not have, or there twice.
  wrong() {
    const { played } = this;
    const out = [];
    const problems = (chat, { at, is }, end) => {
      const all = [];
      const names = new Set();
      for (const [name, state] of is?.named ?? []) {
        const a = played.agents.get(name);
        if (names.has(name)) all.push([`agent ${name} stands there twice`, at]);
        names.add(name);
        if (!a) {
          all.push([`agent ${name} stands there and was never started`, at]);
          continue;
        }
        if (state === 'working' && a.endAt && a.endAt < end) all.push([`agent ${name} stands as at work and ended at ${time(a.endAt)}`, Math.max(at, a.endAt)]);
        if (state !== 'working' && (a.endAt ?? Infinity) > at + NO_VIEW) all.push([`agent ${name} stands as "${state}" and is at work`, at]);
        if (state === 'failed' && a.end === 'done') all.push([`agent ${name} stands as "failed" and is done`, at]);
      }
      return new Map(all);
    };
    for (const front of this.fronts)
      for (const [chat] of this.facts) {
        const facts = this.since(chat, front.from, front);
        let open = new Map();
        for (const [i, f] of [...facts, { at: front.to, is: null }].entries()) {
          const now = i < facts.length ? problems(chat, f, facts[i + 1]?.at ?? front.to) : new Map();
          for (const [what, at] of open) if (!now.has(what) && f.at - at >= NO_VIEW) out.push({ what: `on the map: ${what}, for ${Math.round((f.at - at) / 1000)} s`, chat, message: null, at });
          open = new Map([...now].map(([what, at]) => [what, open.get(what) ?? at]));
        }
      }
    return out;
  }
}
// What never came to the map, a line for each chat and agent.
function neverCame(never) {
  return [...Map.groupBy(never, (d) => `${d.source} ${!!d.count}`).values()].map((list) => {
    const first = list.reduce((a, b) => (a.at < b.at ? a : b));
    const { source, step, at, until, now, is } = first;
    const more = list.length > 1 ? ` (${list.length - 1} more like this)` : '';
    const what = first.count ? `has ${now.working} agents at work, and the map says ${is?.working ?? 'nothing'}` : `step ${step} of ${source} did not come`;
    return { what: `on the map: ${what}, for ${Math.round((until - at) / 1000)} s${more}`, chat: source.split('.')[0], message: null, at };
  });
}

const share = (list, p) => (list.length ? list[Math.min(list.length - 1, Math.floor(list.length * p))].ms : null);
const three = (list) => ({ steps: list.length, median: share(list, 0.5), p95: share(list, 0.95), worst: list.at(-1)?.ms ?? null, neverShown: list.filter((d) => d.ms === Infinity).length, worstOnes: list.slice(-5).reverse() });

export function results(r) {
  const { played, app, views, samples, from, to, window } = r;
  const map = new Shown(r);
  const kindOf = (d) => KINDS[played.chats.get(d.source.split('.')[0]).kind][d.count ? 2 : d.source.includes('.') ? 1 : 0];
  const kinds = Object.groupBy([...delays(played.steps, window.seen, map.due, map.called), ...map.counts()].sort((a, b) => a.ms - b.ms), kindOf);
  const all = Object.values(kinds).flat().sort((a, b) => a.ms - b.ms);
  const wrong = [...r.wrong, ...map.wrong(), ...neverCame(all.filter((d) => d.ms === Infinity))];
  // What happened just before it: the trouble first, then what the user did in the window.
  const near = (at, ...lists) => lists.map((list) => list.findLast((e) => e.at <= at + 200 && at - e.at < 4_500)?.what).find(Boolean) ?? null;
  const hands = r.moves.map((m) => ({ at: m, what: 'the map is moved and zoomed' }));
  const others = views.filter((v) => v.project !== undefined).map((v) => ({ at: v.at, what: 'another view' }));
  const during = (list, ...what) => list.filter((x) => x.at >= from && x.at <= to).map((x) => ({ ...x, near: near(x.at, ...what) })).sort((a, b) => b.ms - a.ms);
  // A long task shows as a gap between two frames too: once is enough.
  const tasks = window.pauses.filter((p) => p.kind === 'task');
  const pauses = during(window.pauses.filter((p) => p.kind === 'task' || !tasks.some((t) => t.at < p.at + p.ms && p.at < t.at + t.ms)), hands, played.events, others);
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
  const byKind = Object.fromEntries(Object.entries(kinds).map(([k, l]) => [k, { ...three(l), ...(l.length < FEW ? {} : { ok: three(l).p95 <= TARGETS.kind95 }) }]));
  const sum = (k) => Object.values(window.pages).reduce((n, p) => n + p[k], 0);
  const perSecond = Math.round((1000 * sum('frames')) / (sum('ms') || 1));
  // The same for each page, while it stood in front: how soon it stood there, and how smooth it was.
  const pageAt = (at) => window.layers.findLast((l) => l.at <= at)?.is;
  const pages = Object.fromEntries(
    Object.keys(PAGES).map((page) => {
      const { frames = 0, ms = 0 } = window.pages[page] ?? {};
      const its = pauses.filter((p) => pageAt(p.at) === page);
      const long = window.pauses.filter((p) => p.kind === 'task' && p.at >= from && p.at <= to && pageAt(p.at) === page);
      const opens = r.opened.filter((o) => o.page === page && o.at >= from && o.at <= to).map((o) => ({ ms: o.ms })).sort((a, b) => a.ms - b.ms);
      return [page, { seconds: Math.round(ms / 1000), frames: ms ? Math.round((1000 * frames) / ms) : null, longest: its[0]?.ms ?? null, above: its.filter((p) => p.ms > TARGETS.pause).length, longTasks: long.length, inLongTasks: ms ? round((100 * long.reduce((n, p) => n + p.ms, 0)) / ms) : null, opens: { times: opens.length, median: share(opens, 0.5), worst: opens.at(-1)?.ms ?? null } }];
    }),
  );
  const report = {
    asked: r.want,
    ok: false,
    delay: { ...d, target: TARGETS.delay95, ok: d.p95 !== null && d.p95 <= TARGETS.delay95 && Object.values(byKind).every((k) => k.ok !== false), byKind, unsaid: map.unsaid, toTheEngine: three(delays(played.steps, app.steps, (source, at) => (at < from || at > to - 2_000 ? null : Math.min(at + 30_000, map.cutAfter(source.split('.')[0], at))))) },
    window: { frames: perSecond, longest: pauses[0]?.ms ?? 0, above: long.length, moving: long.filter((p) => p.near?.startsWith('the map is')).length, target: TARGETS.pause, ok: !long.length && perSecond >= LEAST_FRAMES, longestOnes: pauses.slice(0, 15) },
    pages,
    buttons: { ...window.said, share: window.said.looks ? round((100 * window.said.old) / window.said.looks) : null },
    engine: { longest: blocks[0]?.ms ?? 0, above: shut.length, target: TARGETS.block, ok: !shut.length, longestOnes: blocks.slice(0, 15) },
    processor: { work: { engine: cpu('engine'), window: cpu('window') }, idle: { engine: round(r.idle.engine), window: round(r.idle.window) }, target: TARGETS.idle, ok: r.idle.engine + r.idle.window < TARGETS.idle, helpers: app.helpers },
    memory: { engine: mb('engine'), window: mb('window'), test: mb('test') },
    database: { start: r.dbStart, end: r.dbEnd, perHour: Math.round(((r.dbEnd - r.dbStart) / (to - from)) * 3600_000), firstStartMs: r.startMs, startMs: r.restartMs, engineStartMs: r.restartEngineMs },
    truth: { messages: r.messages, chats: [...played.chats.values()].filter((c) => c.opened).length, agents: played.agents.size, agentsAtOnce: Math.max(...inWork.map((s) => s.agents)), steps: [...played.steps.values()].reduce((n, l) => n + l.length, 0), faults: wrong, ok: !wrong.length },
    test: { longestBlock: Math.round(r.lag), looksAtMap: round((100 * window.cost) / (to - from)), faults: r.faults },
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
  row('From a line to the window', `median ${ms(d.median)}, 95 % ${ms(d.p95)}, worst ${ms(d.worst)} (${d.steps} times)`, '95 % within 1 s, of each kind within 2 s', d.ok);
  for (const kind of Object.values(KINDS).flat().filter((k) => d.byKind[k])) {
    const x = d.byKind[kind];
    row(`  ${kind}`, `median ${ms(x.median)}, 95 % ${ms(x.p95)}, worst ${ms(x.worst)} (${x.steps} times)`, '', x.ok === false ? false : undefined);
  }
  if (d.unsaid) row('  not in these', `${d.unsaid} steps of chats and agents of whom the map said no step then`, '');
  row('  as far as the engine', `median ${ms(d.toTheEngine.median)}, 95 % ${ms(d.toTheEngine.p95)}, worst ${ms(d.toTheEngine.worst)}`, '');
  const [late] = d.worstOnes;
  if (late?.ms > TARGETS.delay95) row('  the worst', `${late.count ? 'the number of agents' : `step ${late.step}`} of ${late.source}, begun at ${time(late.at)}: ${ms(late.ms)}${d.neverShown > 1 ? `; never shown: ${d.neverShown}` : ''}`, '');
  row('Longest pause of the window', w.frames < LEAST_FRAMES ? `not measured: ${w.frames} frames a second` : `${w.longest ? w.longest : 'under 50'} ms; above 100 ms: ${w.above}, ${w.moving} of them while the map moves`, 'none above 100 ms', w.ok);
  for (const [page, name] of Object.entries(PAGES)) {
    const x = r.pages[page];
    row(`  ${name}`, x.seconds ? `${x.seconds} s, ${x.frames} frames a second, longest pause ${x.longest === null ? 'under 50' : x.longest} ms; above 100 ms: ${x.above}` : 'not measured', '');
    if (x.seconds) row('', `${x.longTasks} long tasks, ${x.inLongTasks} % of its time; stands there after ${ms(x.opens.median)}, worst ${ms(x.opens.worst)} (${x.opens.times} times)`, '');
  }
  if (r.buttons.looks) row('For keyboard and screen reader', `${r.buttons.share} % of the cards say another number there, for ${Math.round(r.buttons.longest / 1000)} s at most`, '');
  row('Longest block of the engine', `${e.longest} ms; of 100 ms or more: ${e.above}`, 'under 100 ms', e.ok);
  row('Processor when nothing happens', `engine ${p.idle.engine} %, window ${p.idle.window} % of one core`, 'under 5 % together', p.ok);
  row('Processor in work', `engine ${p.work.engine} %, window ${p.work.window} %; helpers: ${Object.entries(p.helpers).map(([k, n]) => `${k} ${n}`).join(', ')}`, '');
  for (const k of ['engine', 'window']) row(`Memory of the ${k}`, `${m[k].start} MB at the start, ${m[k].end} at the end (second half: ${m[k].perHour} MB an hour), most ${m[k].most}`, '');
  row('Database', `${size(b.start)} at the start, ${size(b.end)} at the end (${size(b.perHour)} an hour)`, '');
  row('A new start with it', `engine ${ms(b.engineStartMs)}, until the page ${ms(b.startMs)} (empty: ${ms(b.firstStartMs)})`, '');
  const n = t.messages;
  row('Truth', `${t.faults.length} faults in ${n.sent} messages, ${t.chats} chats, ${t.agents} agents`, 'none', t.ok);
  row('  messages', `${n.answered} answered, ${n.refused} refused, ${n.failed} failed and named, ${n.waits} wait for a stopped chat`, '');
  for (const f of t.faults.slice(0, 40)) console.log(`         ${time(f.at)}  ${f.chat}  ${f.message ?? ''} ${f.what}`);
  if (t.faults.length > 40) console.log(`         and ${t.faults.length - 40} more`);
  for (const [what, list] of [['Pauses of the window', w.longestOnes.filter((x) => x.ms > 100)], ['Blocks of the engine', e.longestOnes.filter((x) => x.ms >= 100)]])
    if (list.length) console.log(`\n${what}:\n${list.map((x) => `         ${time(x.at)}  ${x.ms} ms${x.cpu === undefined ? ` (${x.kind})` : `, ${x.cpu} ms of them at work`}${x.near ? `, ${x.near}` : ''}`).join('\n')}`);
  console.log(`\nThe test itself stood still for ${r.test.longestBlock} ms at most${r.test.longestBlock > 200 ? ': some of the delays above can be its own' : ''}. Its look at the map took ${r.test.looksAtMap} % of the window's time.`);
  for (const f of r.test.faults.slice(0, 10)) console.log(`FAULT OF THE TEST: ${f}`);
  console.log(r.ok ? '\nAll targets are met.\n' : '\nNot all targets are met.\n');
  return r.ok;
}
