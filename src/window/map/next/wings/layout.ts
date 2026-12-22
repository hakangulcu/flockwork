// Where all of it stands: him, then who he leads, then whom they lead, from left to right; the agents of a chat left and right of
// it. Each frame asks this again: it says where each wants to be and moves him a step nearer. Nobody moves until room is needed.
import { farRoom, pick } from './beyond';
import { brief, calmWings, fewOf } from './calm';
import { HALVES, MIN, WINGS, calm, clamp, countOf, ease, isLive, level, mix, lerp, one, talkOf, wide, type Agent, type Came, type Card, type Chat, type Half, type Model } from './model';
import { agentCurve, at, half, moved, reach, winged } from './paths';
import { frames, led, stand } from '../hands/places';
import { width, wrap } from './text';
import { AGAIN, when, doneIn, lastOf, newest, parts, plural, stateOf } from './world';

/* ---------- a card and its words ---------- */

function cardOf(m: Model, c: Chat): Card {
  const Z = m.Z;
  const st = stateOf(m, c);
  const n = countOf(m, c.agents, c.past);
  const [size, small] = [one(m, 'type-words'), one(m, 'type-small')];
  const room = 2 * half(m) - 2 * one(m, 'card-pad');
  const most = level(m, 'say');
  const lines = (i: number) => (c.says[i] ? whole(m, c.says[i].text, room) : []);
  const [name, about] = parts(c);
  let nm = wrap(m, name, one(m, 'type-name'), 600, room, 4);
  let ab = about && c.asks === null ? wrap(m, about, size, 400, room, m.level < 2 ? 2 : 1) : [];
  const last = c.says.length - 1;
  const close = brisk(m, c);
  let say = c.askH ? [] : c.asks !== null ? wrap(m, c.asks, size, 500, room, 5) : st.k === 'rests' && c.restarted !== null ? whole(m, AGAIN, room) : lines(last);

  // The card keeps the room of its longest sentence, so that nothing below it moves with every word.
  const key = `${room}|${most}|${Z}`;
  if (c.roomKey !== key) {
    c.roomKey = key;
    c.room = Math.max(0, ...c.says.map((_, i) => lines(i).length));
  }
  c.room = Math.max(c.room, c.asks === null && !c.askH ? say.length : 0);
  let rows = c.asks === null && !c.askH ? c.room : say.length; // buttons over the canvas bring their own words
  let foot: Card['foot'] = [];
  const step = st.k === 'silent' && !c.askH ? c.now.step?.text : undefined; // its buttons say it too
  const counts = m.unfolded === c.id && !c.listOn && c.done.length + n.stopped > 0; // nothing else says it
  if (close || level(m, 'foot') || c.kids.length || c.big || counts || step) {
    const leads = c.kids.length;
    if (leads) foot.push({ text: `Leads ${plural(leads, 'chat')}${n.work ? ` and ${plural(n.work, 'agent')}` : ''}`, is: 'work' });
    else if (n.work) foot.push({ text: `${plural(n.work, 'agent')} at work`, is: 'work' });
    if (n.failed) foot.push({ text: `${n.failed} failed`, is: 'failed' });
    if (!c.listOn && c.done.length) foot.push({ text: `${n.done} finished`, is: 'over', opens: true });
    if (!c.listOn && n.stopped) foot.push({ text: `${n.stopped} stopped`, is: 'over', opens: true });
    const wide = () => foot.reduce((x, f) => x + width(m, f.text, small, f.is === 'work' ? 600 : 400) + 16, -16);
    if (wide() > room && n.work) foot[0] = { text: leads ? `${plural(leads, 'chat')}, ${plural(n.work, 'agent')}` : `${n.work} at work`, is: 'work' };
    while (wide() > room && foot.at(-1)!.is === 'over') foot.pop(); // who failed stays
    if (step && room - wide() > 100) foot.push({ text: wrap(m, step, small, 400, room - wide() - 16, 1)[0]!, is: 'over' });
  }
  const [other, ...rest] = c.ends;
  const tail = other ? `${rest.length ? ` and ${rest.length} more` : ''}, ${when(m, other.at)}` : '';
  let end = other ? wrap(m, other.text, small, 400, room - width(m, tail, small), 1)[0]! + tail : '';
  if (close) {
    const line = foot.length ? [] : c.says[last] ? wrap(m, c.says[last].text, size, 400, room, 1) : [];
    return { h: 40 + nm.length * 24 * Z + (foot.length || line.length ? 26 * Z : 0) + 22 + (end ? 24 * Z : 0), st, n, name: nm, about: [], say: line, end, foot };
  }
  const high = () => 44 + nm.length * 24 * Z + ab.length * 20 * Z + (rows ? 8 + rows * 21 * Z : 0) + (c.askH ? c.askH + 12 : 0) + (foot.length ? 14 + 18 : 0) + 18 + (end ? 24 * Z : 0);
  // What can also be read in the side goes first; what he must answer never does.
  const less = [
    () => c.askH && (foot = foot.filter((f) => f.is !== 'over')),
    () => (ab = ab.length ? wrap(m, about, size, 400, room, 1) : ab),
    () => (end = ''),
    () => (ab = []),
    () => (nm = wrap(m, name, one(m, 'type-name'), 600, room, 2)),
    () => rows > most && ([rows, say] = [most, say.length > most ? wrap(m, say.join(' '), size, 400, room, most) : say]),
    () => (nm = wrap(m, name, one(m, 'type-name'), 600, room, 1)),
  ];
  for (const go of less) if (high() > one(m, 'card-h') * Z) go();
  return { h: high(), st, n, name: nm, about: ab, say, end, foot };
}

// Among many chats, one that needs nothing from him and is not looked at is shown in few lines.
const brisk = (m: Model, c: Chat): boolean => m.chats.length > one(m, 'many') && !c.kept && c.asks === null && !c.askH && c.now.state !== 'crashed' && ![m.first, m.unfolded, m.sel].includes(c.id);

// Whole sentences only: as many as stand in the lines there are. One long sentence may take two more.
function whole(m: Model, s: string, room: number): string[] {
  const size = one(m, 'type-words');
  const most = level(m, 'say');
  const l = wrap(m, s, size, 400, room, most);
  if (!l.at(-1)?.endsWith('…')) return l;
  const end = s.search(/[.!?](\s|$)/);
  return wrap(m, end > 0 ? s.slice(0, end + 1) : s, size, 400, room, most + 2);
}

// How far apart two stand: far while they talk, so that the last words of both stand between them.
function gap(m: Model, a: Chat, b: Chat): number {
  const t = talkOf(m, a, b);
  if (!t) return brisk(m, a) && brisk(m, b) ? one(m, 'gap-many') : level(m, 'gap');
  const last = t.list.at(-1);
  if (!last || !t.now) return level(m, 'talk-shut') * m.Z;
  return level(m, 'talk-open') * m.Z * (lastOf(t, last.to) ? 1 : 0.6);
}

// What came back last, each with what it brought, as many as there is room for (rows.ts). A piece of work with steps is one line.
function cameOf(m: Model, c: Chat): number {
  const [Z, w] = [m.Z, 2 * half(m) - 66];
  const most = level(m, 'list') * 40.5 * Z;
  const all = new Map<string, Agent[]>();
  const past = c.past.filter((a) => a.state === 'done' && a.run);
  for (const a of c.done) {
    const key = a.now.run ? `run ${a.now.run.id}` : a.id;
    if (all.has(key)) all.get(key)!.push(a);
    else all.set(key, [a]);
  }
  const list: Came[] = [];
  let [h, n] = [0, 0];
  for (const l of all.values()) {
    const a = l[0]!;
    const time = a.end === null ? '' : when(m, a.end);
    const of = l.length + past.filter((o) => o.run!.id === a.now.run?.id).length;
    const run = of > 1 ? a.now.run : undefined;
    const lines = brief(m, run ? `${of} finished` : a.now.result || a.name, one(m, 'type-words'), w, 3);
    const under = run ? `${run.name}, ${time}` : a.now.result ? wrap(m, `${a.name}, ${time}`, one(m, 'type-small'), 400, w, 1)[0]! : `Finished ${time}`;
    const q = (lines.length * 20 + 17 + 12) * Z;
    if (list.length && (h + q > most || list.length >= m.rows)) break;
    list.push({ id: run ? `done:${c.id}` : a.id, agent: a, lines, under, result: !!run || !!a.now.result, y: h, h: q });
    h += q;
    n += of;
  }
  c.list = list;
  c.listN = n;
  return h;
}

/* ---------- all of it ---------- */

export function layout(m: Model): void {
  m.moving = false;
  newest(m);
  pick(m);
  for (const c of m.chats) {
    const row = c.parent ? c.parent.kids : m.roots;
    const next = row[row.indexOf(c) + 1];
    ease(m, c, 'vis', 1, 5);
    c.lone = m.chats.length === 1 && !c.big;
    c.listOn = c.done.length > 0 && !c.lone && m.unfolded === c.id && m.rowsOf === c.id && m.rows > 0 && !(next && talkOf(m, c, next));
    c.few = fewOf(m, c);
    for (const a of c.agents) {
      // It stands under the card, not in the wing. Where a talk goes on below the card, or a list has no room, the card counts it, in a
      // small chat after some minutes beside its dot. Who has left the wing does not come back when the list goes.
      const over = (i: number) => m.now - (a.end ?? 0) > one(m, 'stay', i) * MIN;
      if (c.big) a.listed = !!c.few && (a.st === 'done' || (a.st === 'stopped' && over(0)));
      else a.listed = !c.lone && (a.st === 'done' ? a.listed || c.listOn || over(0) : a.st === 'stopped' && over(1));
      if (c.open < 0.02 && a.listed && !isLive(a)) a.app = 0; // nobody saw it there
      ease(m, a, 'app', a.listed ? 0 : 1, 5);
    }
    const high = c.listOn ? cameOf(m, c) : 0;
    ease(m, c, 'listH', c.listOn ? 30 + (1 + (doneIn(c) > c.listN ? 1 : 0)) * 27 * m.Z + high : 0, 5);
    c.t = cardOf(m, c);
    if (c.asks !== null || c.askH) c.kept = Math.max(c.kept, c.t.h);
    ease(m, c, 'h', c.t.h, 7);
    wings(m, c);
    fold(m, c);
    farRoom(m, c);
  }

  if (m.held) hold(m);
  else place(m);
  for (const o of [m.him, ...m.chats]) {
    if (Number.isNaN(o.x)) [o.x, o.y] = [o.X, o.Y]; // who is new comes where he will stand
    ease(m, o, 'x', o.X, 7);
    ease(m, o, 'y', o.Y, 7);
  }
  if (m.held) m.hand = new Set([m.held.id, ...m.held.all.map(([c]) => c.id)]);
  else if (m.hand.size && !m.chats.some((c) => m.hand.has(c.id) && Math.hypot(c.X - c.x, c.Y - c.y) > 0.5)) m.hand = new Set();
  frames(m);
  moved(m);
  for (const c of m.chats)
    for (const a of c.agents) {
      a.sg = (calm(m, c) ? a.spot?.side : a.side) === 'L' ? -1 : 1;
      a.x = c.x + lerp(a.fx, a.sg * a.rx, c.open);
      a.y = c.y + lerp(a.fy, a.ry, c.open);
    }
  for (const a of m.agents) [a.gx, a.gy] = a.app < 0.995 ? at(agentCurve(m, a), a.app * (2 - a.app)) : [a.x, a.y];
}

// While he holds something all others stand still; who comes meanwhile gets his place when he lets go.
function hold(m: Model): void {
  const { all, by } = m.held!;
  for (const [c, x, y] of all) [c.x, c.y] = [c.X, c.Y] = [x + by.x, y + by.y];
  for (const c of m.chats) {
    if (!Number.isNaN(c.x)) continue;
    [c.X, c.Y] = c.parent ? [c.parent.X, c.parent.Y] : [m.him.X, m.him.Y];
    c.vis = 0;
  }
}
function place(m: Model): void {
  // How much room a chat takes with all below it, then where each stands.
  const size = (c: Chat): void => {
    const kids = led(c);
    const s = kids.reduce((sum, q, i) => {
      size(q);
      if (i) ease(m, q, 'gp', gap(m, kids[i - 1]!, q), 5);
      return sum + (i ? q.gp! : 0) + q.sU + q.sD;
    }, 0);
    c.sU = Math.max(c.U, s / 2);
    c.sD = Math.max(c.D, s / 2);
  };
  const stack = (row: Chat[], x: number, y: number): void => {
    const all = row.reduce((sum, q, i) => sum + (i ? q.gp! : 0) + q.sU + q.sD, 0);
    let down = y - all / 2;
    row.forEach((q, i) => {
      if (i) down += q.gp!;
      down += q.sU;
      q.X = x + q.ext.L;
      q.Y = down;
      if (led(q).length) stack(led(q), q.X + reach(m, q), down);
      down += q.sD;
    });
  };
  const line = m.roots.filter((q) => !q.away);
  for (const q of m.chats) if (q.away) size(q);
  line.forEach((q, i) => {
    size(q);
    if (i) ease(m, q, 'gp', gap(m, line[i - 1]!, q), 5);
  });
  // His chats stand in one line, close below each other. Those they lead stand at the right, each group below the one before.
  const x = Math.max(...line.map((r) => r.ext.L), 0);
  // Among many chats the leads do not wait for the group beside the one above: more of them are in sight.
  let [below, right] = [-Infinity, -Infinity];
  const many = m.chats.length > one(m, 'many');
  line.forEach((q, i) => {
    const kids = led(q);
    q.broken = false;
    const s = kids.reduce((sum, o, j) => sum + (j ? o.gp! : 0) + o.sU + o.sD, 0);
    const wing = winged(m, q, 'R');
    const gp = i ? q.gp! : 0;
    q.X = x;
    q.Y = i ? Math.max(below + gp + q.U, wing || (kids.length && !many) ? right + gp + Math.max(wing ? q.U : 0, many ? 0 : s / 2) : -Infinity) : 0;
    below = q.Y + q.D;
    if (kids.length) {
      const y = Math.max(q.Y, right + gp + s / 2);
      stack(kids, q.X + reach(m, q), y);
      right = y + s / 2;
    }
    if (wing) right = Math.max(right, q.Y + q.D);
  });
  stand(m, line, (c) => {
    [c.X, c.Y] = [0, 0];
    stack(led(c), reach(m, c), 0);
  });
  const all = [...line, ...m.chats.filter((c) => c.away)];
  if (all.length) {
    // Beside a wing there is room for what he said; before a bare card it needs some.
    const card = Math.min(...all.map((r) => r.X)) - half(m);
    const left = Math.min(...all.map((r) => r.X - r.ext.L));
    m.him.X = Math.min(left - (m.roots.length > 1 ? one(m, 'him-r') + (m.roots.length > 3 ? 66 : wide(m, 'fork')) + 12 : wide(m, 'him-wing')), card - wide(m, m.roots.length > 1 ? 'him-many' : 'him-bare'));
    const his = m.roots.map((r) => r.Y);
    m.him.Y = m.roots.length > 3 ? Math.min(...his) : (Math.min(...his) + Math.max(...his)) / 2;
  }
}

/* ---------- the wings of one chat ---------- */

// Each stands on his own ground. The room between two has a few fixed steps, and how far out one stands depends only on his
// height. When room is needed the marks of what ended long ago close up first, then the lines of names, then the steps.
function wings(m: Model, c: Chat): void {
  const H = half(m);
  const Z = m.Z;
  const kids = c.kids.length > 0;
  const quiet = !m.chats.some((x) => x.works); // nobody is at work: what came out keeps its name
  const bottom = 34; // under the spine there are no words
  ease(m, c, 'lane', kids && c.agents.length ? 1 : 0, 5);
  c.ext = { L: H, R: H };
  const high = Math.max(c.h!, c.kept);
  c.U = high / 2;
  c.D = high / 2 + c.listH!; // when a talk begins its room grows as that of the list closes
  if (!c.agents.length) return;
  if (!m.alive) c.lev = { L: 0, R: 0 };
  if (calm(m, c)) return calmWings(m, c);
  const big = c.big;
  const steps = m.v.steps;
  const mark = level(m, 'mark');
  const teams = c.groups.length > 0;
  for (const sd of WINGS) {
    const most = big ? Math.max(m.VH - mix(m, 150, 190), 540) / 2 : 1e5;
    const nameW = !big ? one(m, 'name-w') : sd === 'L' || !kids ? one(m, 'name-w-many') : mix(m, 200, 310);
    const pitch = () => (big ? steps[c.lev[sd]]! : level(m, 'row') * Z);
    const rest = () => (big ? pitch() : 27 * Z);
    const ended = (a: Agent) => !isLive(a) && !a.indent;
    const extra = (a: Agent) => ((a.nl ?? 1) - 1) * 17;
    const long = (a: Agent) => !quiet && m.now - (a.end ?? m.now) > one(m, 'stay', a.st === 'done' ? 0 : 1) * MIN;
    const start = (hf: Half) => (sd === 'L' || kids ? (hf === 'up' ? level(m, 'lane') * Z : bottom) : 4) + (hf === 'up' && teams ? 38 : 0);
    const need = (hf: Half) =>
      c[hf][sd].filter((a) => !a.listed).reduce((f, a) => f + (a.head ? 62 : 0) + (isLive(a) ? pitch() + extra(a) : a.indent ? (a.up!.st === 'work' ? mark : 0) : a.fold ? mark : rest() + extra(a)), start(hf));
    const all = HALVES.flatMap((hf) => c[hf][sd]);
    for (const a of all) {
      a.nw = nameW;
      if (!m.alive) {
        a.fold = false;
        a.nl = undefined;
      }
      if (a.nl === undefined) {
        a.nl = 1;
        const n = m.level < 2 ? Math.min(3, wrap(m, a.name, one(m, 'type-words'), 600, nameW, 9).length) : 1;
        if (n > 1 && need(a.half) + (n - 1) * 17 < most - 20) a.nl = n;
      }
      if (!big && m.level > 1 && ended(a) && long(a)) a.fold = true;
    }
    if (big) {
      for (let i = 0; i < 14; i++) {
        const over = HALVES.filter((hf) => need(hf) > most);
        if (!over.length) break;
        const of = (t: (a: Agent) => boolean) => over.flatMap((hf) => c[hf][sd].filter(t));
        const marks = of((a) => ended(a) && !a.fold && long(a));
        const two = of((a) => a.nl! > 1);
        const names = of((a) => ended(a) && !a.fold);
        if (marks.length) for (const a of marks) a.fold = true;
        else if (two.length) for (const a of two) a.nl = 1;
        else if (c.lev[sd] < steps.length - 1) c.lev[sd]++;
        else if (names.length) for (const a of names) a.fold = true;
        else break;
      }
      if (c.lev[sd]) {
        c.lev[sd]--;
        if (HALVES.some((hf) => need(hf) > most * 0.6)) c.lev[sd]++;
      }
    }
    ease(m, c, sd === 'L' ? 'pL' : 'pR', pitch(), 5);
    for (const a of all) {
      let [hp, w, u] = [0, 0, 0];
      if (isLive(a)) [hp, w, u] = [pitch() + extra(a), 1, !big && level(m, 'row') > 30 ? 1 : 0];
      else if (a.indent) hp = a.up!.st === 'work' ? mark : 0;
      else [hp, w] = [a.fold ? mark : rest() + extra(a), !a.fold && (!(big || m.level > 1) || !long(a)) ? 1 : 0];
      ease(m, a, 'hp', hp, 5);
      ease(m, a, 'w', w, 5);
      ease(m, a, 'u', u, 5);
    }

    const lane = sd === 'L' ? 1 : c.lane!;
    const high: Record<Half, number> = { up: 0, dn: 0 };
    for (const hf of HALVES) {
      let y = 3 + ((hf === 'up' ? level(m, 'lane') * Z : bottom) - 3) * lane;
      let any = 0;
      for (const a of c[hf][sd]) {
        if (a.head) y += 62 * Math.max(...c.groups.find((g) => g.list[0] === a)!.list.map((o) => o.app)); // also when its first one left
        const p = a.app * a.hp!;
        a.ry = (hf === 'up' ? -1 : 1) * (y + p / 2);
        y += p;
        any += a.app;
      }
      high[hf] = any < 0.01 ? 0 : y;
    }
    if (Math.max(high.up, high.dn) < 4) continue;
    const bow = H + wide(m, big ? 'wing-many' : 'wing');
    const bend = wide(m, 'bend');
    const off = (y: number) => {
      if (!big) return all.length > 12 ? Math.min(bow - H - 44, 0.0016 * y * y) : 0; // the names of a small team begin below each other
      const p = Math.min(1.04, Math.abs(y) / 480);
      return (bend * (1 - Math.sqrt(1 - 0.9 * p * p))) / 0.684;
    };
    c.bow[sd] = bow;
    for (const a of all) a.rx = bow - off(a.ry) + (a.indent ? 26 : 0);
    ease(m, c, sd === 'L' ? 'eL' : 'eR', bow + (sd === 'R' && c.brief.R ? mix(m, 214, 310) : sd === 'L' ? mix(m, 262, 310) : kids ? mix(m, 250, 310) : 330), 7);
    c.ext[sd] = sd === 'L' ? c.eL! : c.eR!;
    c.U = Math.max(c.U, high.up + (teams ? 38 : 0));
    c.D = Math.max(c.D, high.dn);
  }
}

// All chats but one are folded: their agents are a small block of dots at the right, with a count. It unfolds from there.
const DOT = 9; // px between two of them
function fold(m: Model, c: Chat): void {
  ease(m, c, 'open', m.unfolded === c.id ? 1 : 0, 6);
  const H = half(m);
  const live = c.agents.filter(isLive);
  const free = c.kids.length ? 12 : DOT / 2; // the line to those it leads goes through the middle
  const rows = Math.max(2, Math.floor((Math.min(c.h!, 190) / 2 - free - 14) / DOT));
  live.forEach((a, i) => {
    a.fx = H + 44 + Math.floor(i / (2 * rows)) * DOT;
    a.fy = (i % 2 ? 1 : -1) * (free + Math.floor((i % (2 * rows)) / 2) * DOT);
  });
  for (const a of c.agents) if (!isLive(a)) [a.fx, a.fy] = [H, 0];
  c.foldW = live.length ? 44 + Math.floor((live.length - 1) / (2 * rows)) * DOT : 0;
  c.foldH = live.length ? free + (Math.min(rows, Math.ceil(live.length / 2)) - 1) * DOT : 0;
  const words = Math.max(0, ...foldedWords(m, c).map((s) => width(m, s, one(m, 'type-small'))));
  const right = H + (words ? (c.foldW || 0) + (c.kids.length ? 0 : 16 + words) : 0);
  c.ext.L = lerp(H, c.ext.L, c.open);
  c.ext.R = lerp(right, c.ext.R, c.open);
  c.bow.R = lerp(right, c.bow.R || right, c.open);
  const high = Math.max(c.h!, c.kept);
  c.U = lerp(high / 2, c.U, c.open);
  c.D = lerp(high / 2, c.D, c.open);
}
export function foldedWords(m: Model, c: Chat): string[] {
  const n = countOf(m, c.agents);
  return [n.work ? `${n.work} at work` : '', n.failed ? `${n.failed} failed` : ''].filter(Boolean);
}

export function bounds(m: Model): [number, number, number, number] {
  let [x0, y0, x1, y1] = [m.him.x - 40, m.him.y - 40, m.him.x + 60, m.him.y + 40];
  for (const c of m.chats) {
    if (c.vis < 0.3) continue;
    x0 = Math.min(x0, c.x - c.ext.L);
    x1 = Math.max(x1, c.x + c.ext.R);
    y0 = Math.min(y0, c.y - c.U);
    y1 = Math.max(y1, c.y + c.D);
  }
  for (const g of m.bunches) y0 = Math.min(y0, g.frame.y);
  return [x0, y0, x1, y1];
}

/* ---------- how close: a small window shows less, not smaller ---------- */

export function sized(m: Model, w: number, h: number): void {
  m.VW = w;
  m.VH = h;
  m.F = clamp((w - one(m, 'window')) / (one(m, 'window', 1) - one(m, 'window')));
}
