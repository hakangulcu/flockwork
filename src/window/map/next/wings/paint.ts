// Draws the map as it stands now (layout.ts), as one looks at it (camera.ts). Sizes are given for the map; no word gets smaller
// on the screen than --m-type-least. Colour says who it is; yellow only: waits for him; red only: failed.
import { signOf } from '../../../calm/parts';
import { farKey } from './beyond';
import { foundPlace } from '../../../model';
import { usedAccount } from '../../../../shared/protocol';
import { LOOK } from '../../../both/words';
import { BUNCH, OLDER, howMany, isPair, type Bunch } from '../hands/places';
import { bend, reading } from './calm';
import { closed, closes, ends, farOut, highest, isClear, isCut, isLoose, isSeen, low, rests, rightOf, seat, stands } from './edge';
import { HALVES, WINGS, ahead, calm, clamp, countOf, isLive, isSilent, lerp, mix, one, smooth, viewOf, wide, type Agent, type Chat, type Colour, type Far, type Frame, type Model, type Msg, type Talk } from './model';
import { agentCurve, at, half, jobCurves, lastBend, leadCurves, ownFrom, part, tripCurves, type Curve } from './paths';
import { farWay, isOnWay, isWay, orderOf, waysOf } from './heard';
import { isBeside, lineOf, meets, over, seenOn, type Box } from './beside';
import { PAD, SAID, isBetween, isOver, toldBy } from './groups';
import { headLine, stuckAt, stuckOf, type StuckHead } from './heads';
import { piecesOf, question, sentenceOf, type Piece, type Stands } from './pieces';
import { MORE, ROW, shownOf } from './questions';
import { headed, inSight, isHidden, lettering, ownPart, shownNow, thick, type Shown, type TalkLine } from './lettering';
import { roofOf } from './rows';
import { shortName } from '../../../components/icons';
import { across, clean, farAt, font, grown, width, widthAt, wrap, wrapAt } from './text';
import { foldedWords, RING } from './layout';
import { atWorkIn, branchOf, doesIn, doesOf, groundOf, nameOf, trackAt, wayOf, wordOf, type Track, type Way } from './tracks';
import { NOT_HEARD } from '../../../told';
import { calls, doing, inFrame, lasted, latest, overWords, questionState, plural, short, since, TOLD, when, why } from './world';

const ORDERS = 0.44; // how small the map still shows what he ordered: that goes first
export type Palette = Record<Colour, string> & { dark: boolean };
type Align = 'left' | 'right' | 'center';

export function paint(m: Model, g: CanvasRenderingContext2D, C: Palette, sharp: number, dragged: boolean): void {
  const [{ k }, kx] = [m, across(m)]; // of the height, and of the width: from afar it is the larger one
  const X = (x: number) => x * kx + m.tx;
  const Y = (y: number) => y * k + m.ty;
  const px = (v: number) => (m.still > 8 ? Math.round(v * sharp) / sharp : v);
  const least = one(m, 'type-least');
  const [words, small] = [one(m, 'type-words'), one(m, 'type-small')];
  const inkLead = one(m, C.dark ? 'ink-lead' : 'ink-lead-light');
  const ink = m.v[C.dark ? 'ink-agent' : 'ink-agent-light'];
  const Z = m.Z;
  const H = half(m);
  const vendor = (c: Pick<Chat, 'vendor'>) => (C as unknown as Record<string, string>)[c.vendor ?? ''] ?? C.ink2;
  let onTop = false; // what he holds is painted: above all others, and nothing of it is dimmed
  const lit = (...ids: string[]) => (!onTop && m.joined && !ids.some((i) => m.joined!.has(i) || calls(m.byId.get(i))) ? one(m, m.heard ? 'dim-heard' : 'dim') : 1);
  const inHand = (a: string, b: string) => m.hand.has(a) && m.hand.has(b);
  const both = (a: string, b: string) => (inHand(a, b) ? 1 : Math.min(lit(a), lit(b)));
  const open = trackAt(m, m.sel)?.id; // the line of the job that is open at the side
  const isOn = (id: string) => id === m.hov || id === m.sel || id === open;
  const speed = (rate: number) => (m.alive ? 1 - Math.exp(-m.dt * rate) : 1);
  // Words come and go in time once he crosses the size, not over a part of the zoom: wherever he stops they can be read, or are not there.
  const toward = (was: number, on: boolean): number => {
    const to = was + (Number(on) - was) * speed(16);
    if (was !== Number(on)) m.moving = true; // also in the frame in which it ends: what goes by it is drawn once more
    return Math.abs(to - Number(on)) < 0.03 ? Number(on) : to;
  };
  const near = (m.near = toward(m.near, k >= farAt(m))); // 0: so far away that its letters can not be read
  m.orders = toward(m.orders, near >= 0.5 || k >= ORDERS);
  const far = 1 - smooth(0.3, 0.62, near); // 1: then the same cards say less, in letters that keep their size
  const pieces = far > 0.01 || m.frames.length ? piecesOf(m) : [];
  const titles = new Map(pieces.map((p) => [p.first.id, p.first.group ? inFrame(p.first) : p.name])); // the first card of a piece has its name, those it leads their role
  m.hits = [];
  m.gone = [];
  let gone = false; // what is painted now belongs to a card outside: nobody presses it there, but the keyboard finds it
  const hit = (id: string, x: number, y: number, w: number, h: number) => (gone ? m.gone : m.hits).push([id, x, y, w, h]);

  /* ---------- the edge of the window (edge.ts) ---------- */

  ends(m);
  const you = seat(m);
  const slid = !you || !!you.on || m.hisX !== null || m.hisY !== null; // he is drawn at the edge, away from his place
  const loose = isLoose(m);
  const sides = closes(m);
  let whole = true; // words that belong together stand there all, or none of them does. In px of the map
  const unit = (y0?: number, y1 = 0, x?: number) => void (whole = y0 === undefined || !loose || (stands(m, Y(y0), Y(y1), onCard) && !(x !== undefined && isUnder(X(x), Y(y0)))));
  // y: of the window. x0, x1: at the sides only where the app shows it so; by hand he sees that a word goes on.
  const shown = (y: number, z: number) => whole && (!loose || stands(m, y - z * 0.75, y, onCard));
  const beside = (x0: number, long: number) => sides && (x0 < 4 || x0 + long > rightOf(m) - 4);

  /* ---------- tools ---------- */

  // The sentence at the top left has its own ground. Words that would be half behind it are left out; cards go under it.
  let onCard: Chat | null = null;
  const behind = (x0: number, y0: number, y1: number) => !onCard && x0 < m.top.right + 12 && y0 < m.top.bottom + 6 && y1 > 0;
  // Nor half under the head of a group that stands at the upper edge.
  let atEdge = stuckAt(m);
  const isUnder = (x: number, y0: number): boolean => atEdge.some(([l, r, end]) => x > l && x < r && y0 < end + 2);
  // px of the window: letters stay as large as one can read them, however small the map is
  function drawn(size: number): number {
    const z = grown(m, size) * k;
    return z < least && k > 0.5 ? least : z;
  }
  // Says whether it stands there.
  function text(s: string | undefined, x: number, y: number, size: number, weight: number, colour: string, align: Align, alpha: number): boolean {
    if (alpha <= 0.01 || !s) return false;
    const z = drawn(size);
    if (!shown(Y(y), z) || isUnder(X(x), Y(y) - z * 0.75)) return false;
    g.globalAlpha = Math.min(1, alpha);
    g.font = font(z, weight);
    g.fillStyle = colour;
    g.textAlign = align;
    const long = align === 'left' && !sides ? 0 : widthAt(m, s, z, weight);
    if (beside(X(x) - (align === 'left' ? 0 : align === 'center' ? long / 2 : long), long)) return false;
    if (behind(X(x) - (align === 'left' ? 0 : align === 'center' ? long / 2 : long), Y(y) - z, Y(y))) return false;
    g.fillText(s, px(X(x)), px(Y(y)));
    return true;
  }
  function trace(l: readonly Curve[]): void {
    l.forEach((s, i) => {
      if (!i) g.moveTo(X(s[0]), Y(s[1]));
      g.bezierCurveTo(X(s[2]), Y(s[3]), X(s[4]), Y(s[5]), X(s[6]), Y(s[7]));
    });
  }
  function stroke(l: readonly Curve[]): void {
    g.beginPath();
    trace(l);
    g.stroke();
  }
  function clear(x: number, y: number, w: number, h: number): void {
    if (near < 0.5) return;
    g.globalAlpha = 1;
    g.fillStyle = C.ground;
    g.fillRect(X(x - 4), Y(y), (w + 8) * kx, h * k);
  }
  function box(x: number, y: number, w: number, h: number, r: number): void {
    g.beginPath();
    g.roundRect(X(x), Y(y), w * kx, h * k, r * k);
  }
  function lift(on: boolean, s = k, held = false): void {
    g.shadowColor = on && s > 0.4 ? C[held ? 'held-lift' : 'lift'] : 'transparent';
    g.shadowBlur = on ? (held ? 44 : 26) * s * sharp : 0;
    g.shadowOffsetY = on ? (held ? 16 : 8) * s * sharp : 0;
  }
  function dot(x: number, y: number, r: number, colour: string, alpha: number): void {
    g.globalAlpha = alpha;
    g.fillStyle = colour;
    g.beginPath();
    g.arc(X(x), Y(y), r, 0, 7);
    g.fill();
  }
  function tick(x: number, y: number, s: number, colour: string, alpha: number): void {
    g.globalAlpha = alpha;
    g.strokeStyle = colour;
    g.lineWidth = 1.65 * k;
    g.lineJoin = 'round';
    g.beginPath();
    g.moveTo(X(x - 3.6 * s), Y(y + 0.2 * s));
    g.lineTo(X(x - 0.9 * s), Y(y + 3 * s));
    g.lineTo(X(x + 4.2 * s), Y(y - 3.6 * s));
    g.stroke();
  }
  function sign(c: Pick<Chat, 'vendor'>, x: number, y: number, r: number, alpha: number): void {
    const { d, line } = signOf(c.vendor);
    g.save();
    g.globalAlpha = alpha;
    g.strokeStyle = g.fillStyle = vendor(c);
    g.translate(X(x), Y(y));
    g.scale(r * k, r * k);
    g.lineWidth = line;
    const p = new Path2D(d);
    if (line) g.stroke(p);
    else g.fill(p);
    g.restore();
  }

  // Words from afar: in letters that keep their size, one line, cut at its end. x, y, room: px of the window. Returns how wide they are.
  function say(s: string, x: number, y: number, size: number, weight: number, colour: string, room: number, alpha: number, align: Align = 'left'): number {
    const [line] = s && room >= 24 && alpha > 0.02 && !isUnder(x, y - size * 0.75) ? wrapAt(m, s, size, weight, Math.floor(room), 1) : [];
    if (!line) return 0;
    g.globalAlpha = Math.min(1, alpha);
    g.font = font(size, weight);
    g.fillStyle = colour;
    g.textAlign = align;
    g.fillText(line, px(x), px(y));
    return widthAt(m, line, size, weight);
  }
  // Who works: a dot in the colour of its model, in a soft ring. It is the sign of every page (calm/work.css), but on the map it does not breathe.
  function light(x: number, y: number, colour: string, alpha: number): void {
    g.fillStyle = colour;
    for (const [r, a] of [[7.5, 0.28], [4, 1]] as const) {
      g.globalAlpha = alpha * a;
      g.beginPath();
      g.arc(x, y, r, 0, 7);
      g.fill();
    }
  }

  /* ---------- 1. who leads whom: calm and lasting ---------- */

  // Somebody of it works or asks, or somebody it leads.
  const goesOn = (c: Chat): boolean => !m.offline && (c.works || c.asks !== null || atWorkIn(m, c) || c.agents.some((a) => a.st === 'work') || c.kids.some(goesOn));
  function leads(): void {
    // One stroke for all that share a trunk, so that it is not darker than its branches.
    const sets = new Map<string, { alpha: number; ways: Curve[][]; colour?: string; on?: boolean }>();
    const own: { alpha: number; way: Curve[]; failed: boolean }[] = []; // to one that failed, or whose account is used up: behind the fork
    for (const c of m.chats) {
      if ((!c.parent && !c.his) || m.loud.has(c.id) || (m.heard && isWay(m, c))) continue; // a talk now is the line itself
      const from = c.parent?.id ?? 'you';
      const way = leadCurves(m, c);
      const alpha = c.vis * both(c.id, from) * isThere(c, way);
      const on = far > 0 && goesOn(c);
      const key = `${from}${alpha.toFixed(2)}${on ? ' on' : ''}`;
      if (!sets.has(key)) sets.set(key, { alpha, ways: [], on });
      const failed = c.t.st.k === 'failed';
      if (failed || c.t.st.k === 'limit') {
        const n = ownFrom(m, c, way);
        own.push({ alpha, way: way.slice(n), failed });
        if (n) sets.get(key)!.ways.push(way.slice(0, n));
      } else sets.get(key)!.ways.push(way);
    }
    const jobs: { alpha: number; way: Curve[]; colour: string }[] = []; // to a job at work, that asks or failed: also behind the fork
    // Where the lines of a lead part: one that goes straight on parts there too. null: it has only that one.
    const forks = new Map<Chat, number | null>();
    const forkOf = (c: Chat): number | null => {
      const xs = [...c.jobs.map((t) => jobCurves(m, t)), ...c.kids.filter((q) => !q.away && q.vis > 0.3).map((q) => leadCurves(m, q))].filter((w) => Math.abs(w[0]![1] - w.at(-1)![7]) > 0.5).map((w) => w[lastBend(w)]![0]);
      const x = xs.length ? Math.min(...xs) : null;
      forks.set(c, x);
      return x;
    };
    const split = (way: Curve[], x: number | null): [shared: Curve[], own: Curve[]] => {
      const n = lastBend(way);
      const [x0, y, , , , , x1] = way[0]!;
      if (n || way.length > 1 || x === null || x <= x0 || x >= x1 || Math.abs(y - way[0]![7]) > 0.5) return [way.slice(0, n), way.slice(n)];
      const level = (a: number, b: number): Curve => [a, y, lerp(a, b, 0.33), y, lerp(a, b, 0.67), y, b, y];
      return [[level(x0, x)], [level(x, x1)]];
    };
    for (const t of m.jobs) {
      const [way, look] = [jobCurves(m, t), lineLook(t)];
      const e = way.at(-1)!;
      const there = Math.min(inWindow(e[6], e[7]) ? t.inside : 1, inWindow(way[0]![0], way[0]![1]) ? t.lead.inside : 1);
      const alpha = t.vis * both(t.id, t.lead.id) * there;
      const [shared, own] = split(way, forks.get(t.lead) ?? forkOf(t.lead));
      if (look.own) jobs.push({ alpha: alpha * look.ink, way: own, colour: look.colour });
      // What all share has the colour of the model while one of them is at work, whichever stands at its height.
      const colour = t.lead.jobs.some((x) => wayOf(m, x) === 'works') ? vendor(t.lead) : undefined;
      const add = (ways: Curve[], colour?: string) => {
        const key = t.lead.id + alpha.toFixed(2) + (colour ?? '');
        if (!sets.has(key)) sets.set(key, { alpha, ways: [], ...(colour ? { colour } : {}) });
        sets.get(key)!.ways.push(ways);
      };
      if (shared.length) add(shared, colour);
      if (!look.own) add(own);
    }
    g.strokeStyle = C.ink;
    const wide = Math.max(1, one(m, 'line-lead') * k);
    g.lineWidth = wide;
    for (const { alpha, ways, colour, on } of [...sets.values()].sort((a, b) => Number(!!a.colour) - Number(!!b.colour) || Number(!!a.on) - Number(!!b.on) || a.alpha - b.alpha)) {
      if (colour) g.strokeStyle = colour; // these come last
      // From afar the way to work that goes on is the stronger one.
      g.lineWidth = lerp(wide, on || colour ? 1.8 : 1.4, far);
      g.globalAlpha = alpha * (colour ? lerp(ink[1]!, 0.95, far) : lerp(inkLead, on ? 0.62 : 0.24, far));
      g.beginPath();
      for (const w of ways) trace(w);
      g.stroke();
    }
    g.lineWidth = lerp(wide, 1.6, far);
    for (const { alpha, way, failed } of own) {
      g.globalAlpha = alpha * (failed ? 0.85 : 0.8);
      g.strokeStyle = failed ? C.failed : C.ink3;
      if (!failed) g.setLineDash([0.5, 6 * k]);
      stroke(way);
      g.setLineDash([]);
    }
    for (const { alpha, way, colour } of jobs) {
      g.globalAlpha = alpha;
      g.strokeStyle = colour;
      stroke(way);
    }
  }

  /* ---------- 2. who works for whom: even at work, dotted when silent for long ---------- */

  const hidden = (a: Agent) => isHidden(m, a);
  function agentLine(a: Agent): void {
    if (hidden(a)) return;
    const [hot, quiet, live] = [isOn(a.id), isSilent(m, a), isLive(a)];
    const dots = calm(m, a.chat);
    const way = agentCurve(m, a);
    g.globalAlpha = Math.min(1, hot ? 1 : quiet ? ink[1]! : live ? lerp(1, 1.4, far) * (dots ? lerp(ink[0]! * 0.8, 0.9, (a.na ?? 0) * a.chat.open) : ink[0]!) : (dots ? 0.4 : ink[2]!) * a.w! * a.chat.open) * lit(a.id) * a.chat.inside;
    g.strokeStyle = a.st === 'failed' ? C.failed : live ? vendor(a.chat) : C.ink3;
    g.lineWidth = Math.max(lerp(0.8, 1.2, far), (hot ? 2.2 : quiet ? one(m, 'line-agent', 1) : live ? one(m, 'line-agent') : one(m, 'line-agent', 2)) * k);
    if (quiet) g.setLineDash([0.5, 6 * k]);
    // Where the one that called it has left the wing, its line comes from the card.
    stroke([...(a.up?.listed && !dots && a.chat.open > 0.5 ? [agentCurve(m, a.up)] : []), a.app < 0.995 ? part(way, a.app * (2 - a.app)) : way]);
    if (quiet) g.setLineDash([]);
  }

  /* ---------- 3. who talks with whom: the loudest line. Its one head points to who got the last word ---------- */

  // Without a head when nobody knows who spoke last.
  function arrow(way: readonly Curve[], colour: string, alpha: number, wide: number, head: boolean): void {
    const w = Math.max(wide, lerp(1.4, 1.8, far) / k);
    g.globalAlpha = alpha;
    g.strokeStyle = g.fillStyle = colour;
    g.lineWidth = w * k;
    if (!head) return stroke(way);
    // In px of the window: from afar the map is wider than it is high, and the head keeps its form.
    const on = way.map((s) => s.map((v, i) => (i % 2 ? Y(v) : X(v)) / k) as unknown as Curve);
    const e = on.at(-1)!;
    const all = headed(on, w, k);
    const less = Math.min(1, (Math.hypot(e[6] - on[0]![0], e[7] - on[0]![1]) * 0.6) / all.long, lerp(1, 10 / (all.long * k), far)); // from afar no head is longer than 10 px, nor than its line
    const { line, ux, uy, long, high } = { ...all, long: all.long * less, high: all.high * less };
    g.lineCap = 'butt';
    g.beginPath();
    line.forEach((s, i) => {
      if (!i) g.moveTo(s[0] * k, s[1] * k);
      g.bezierCurveTo(s[2] * k, s[3] * k, s[4] * k, s[5] * k, s[6] * k, s[7] * k);
    });
    g.stroke();
    g.lineCap = 'round';
    g.setLineDash([]); // the head is whole
    const [x, y] = [e[6] - ux * 1.5, e[7] - uy * 1.5];
    g.beginPath();
    g.moveTo(x * k, y * k);
    g.lineTo((x - ux * long - uy * high) * k, (y - uy * long + ux * high) * k);
    g.lineTo((x - ux * long + uy * high) * k, (y - uy * long - ux * high) * k);
    g.closePath();
    g.fill();
  }
  // The line to who works for him or for another chat goes with his place, and with a card that is not drawn where the line would
  // begin or end in sight.
  function isThere(c: Chat, way: readonly Curve[]): number {
    const [[sx, sy], [ex, ey]] = [way[0]!, way.at(-1)!.slice(6) as [number, number]];
    const end = (!c.parent && you?.on !== null) || isSeen(m, X(ex), Y(ey)) ? c.inside : 1;
    return Math.min(end, c.parent && isSeen(m, X(sx), Y(sy)) ? c.parent.inside : 1);
  }
  const inWindow = (x: number, y: number): boolean => isSeen(m, X(x), Y(y));
  // Whether the line of such words is drawn, and he sees the part of it at which they stand.
  function hasLine({ of, who, box: b }: Shown['block']): boolean {
    const [c] = who;
    const line = of === 'you' ? ownPart(m, c) : viewOf(m).lettering?.lines.get(of);
    if (!line) return true;
    const led = of === 'you' ? c : leds.get(of);
    if (led && isThere(led, line.way) < 0.5) return false;
    return isBeside(line, b, inWindow);
  }
  function talkLine({ t, way, from, hot, lead }: TalkLine): void {
    const alpha = (inHand(t.a.id, t.b.id) ? 1 : lit(t.key)) * Math.min(t.a.vis, t.b.vis) * Math.max(t.a.inside, t.b.inside);
    if (t.now || hot || !lead) arrow(way, t.now && from ? vendor(from) : C.ink, alpha * (t.now || hot ? 1 : inkLead), thick(m, { t, hot }), !!from);
  }
  // Words on a line, whole or not at all: not at the edge of the window, nor under a band or behind the sentence, and not where both
  // who talk are outside. His order on the line on which he stands at the edge begins beside him.
  function boxNow(block: Shown['block']): Box | null {
    const { box, of, who, to } = block;
    if (who.every((c) => c.inside < 0.5)) return null;
    let b = box;
    if (you?.on || m.hisX !== null) {
      const R = Math.max(one(m, 'him-r') * k, 17) / k;
      const from = you!.x + (R * k + 10) / kx;
      if (of === 'you' && to !== undefined && who[0] === you!.on && from > b[0]) {
        b = [from, b[1], from + b[2] - b[0], b[3]];
        if (b[2] > to) return null;
      } else if (over(b, [-Infinity, you!.y - R, you!.x + (R * k) / kx, you!.y + R], 4 / k)) return null;
    }
    // His lines came nearer to words that had their place before he moved the map.
    if (his.some((l) => meets(l, b, 4))) return null;
    return inSight(m, b) && hasLine(block) ? b : null;
  }
  function letter({ block: { id, of, who, right, rows, after }, a }: Shown): void {
    const b = there.get(id);
    if (!b || (after && !there.has(after))) return;
    const [c, d] = who;
    const alpha = near * a * (d ? lit(of) * Math.min(c.vis, d.vis) : c.vis * both(c.id, 'you'));
    for (const r of rows) text(r.s, right ? b[2] : b[0], b[1] + r.y, r.size, r.weight, C[r.colour] ?? C.ink2, right ? 'right' : 'left', alpha);
    if (near >= 0.5) hit(of, b[0] - 6, b[1] - 6, b[2] - b[0] + 12, b[3] - b[1] + 12);
  }

  // Who heard a sentence: whole where they have it, broken where they only may have it. So is the way by which it came.
  function edgeOf(heard: 'has' | 'may'): void {
    g.strokeStyle = heard === 'has' ? C.ink : C.ink2;
    g.lineWidth = heard === 'has' ? 1.6 : 1.2;
    if (heard === 'may') g.setLineDash([5, 4]);
  }
  function heardWays(): void {
    const all = waysOf(m);
    const any = all.some((w) => w.on);
    for (const { from, to, way, holds, on } of all) {
      const e = way.at(-1)!;
      const bare = (c: Chat | null, x: number, y: number) => !!c && c.inside < 0.5 && inWindow(x, y); // it would begin or end at a card that is not drawn
      if (bare(to, e[6], e[7]) || bare(from, way[0]![0], way[0]![1])) continue;
      if (!holds) g.setLineDash([5, 5]);
      arrow(way, holds ? C.ink : C.ink2, (any && !on ? 0.4 : 1) * to.vis * (from?.vis ?? 1), (on ? 2.6 : holds ? 1.8 : 1.4) / k, true);
      g.setLineDash([]);
    }
  }

  // With a chat of another project: the same line with the last word on it, and that chat as a small quiet card at its end.
  function beyond(f: Far): void {
    const { here: c, now, lines } = f;
    const [key, d] = [farKey(f), f.below ? 1 : -1];
    const alpha = lit(key) * c.vis * c.inside * (farOut(m, f) ? 0 : 1);
    const [x, y0] = [c.x - H + 34, c.y + (d * c.h!) / 2];
    const y1 = y0 + d * f.long;
    const [from, to] = f.mine === false ? [y1, y0] : [y0, y1];
    const hot = isOn(key);
    const went = farWay(m, f);
    if (went) {
      const [s, e] = went.out ? [y0, y1] : [y1, y0];
      if (!went.holds) g.setLineDash([5, 5]);
      arrow([[x, s, x, lerp(s, e, 0.33), x, lerp(s, e, 0.67), x, e]], went.holds ? C.ink : C.ink2, alpha, (went.holds ? 1.8 : 1.4) / k, true);
      g.setLineDash([]);
    } else arrow([[x, from, x, lerp(from, to, 0.33), x, lerp(from, to, 0.67), x, to]], now && f.mine !== null ? vendor(f.mine ? c : f) : C.ink, alpha * (now || hot ? 1 : inkLead), (now ? one(m, 'line-talk') : one(m, 'line-talk', 1)) * (hot ? 1.25 : 1), f.mine !== null);
    const top = Math.min(y0, y1) + 31 * Z;
    const [says, tells] = !m.heard || went ? [lines, near] : [[], 0];
    says.forEach((l, i) => text(l, x + 25, top + i * 20 * Z, words, now ? 500 : 400, now ? C.ink : C.ink2, 'left', alpha * near));
    text(f.count > 1 || !lines.length ? `${plural(f.count, 'message')}, the last at ${when(m, f.last)}` : when(m, f.last), x + 25, top + lines.length * 20 * Z, small, 400, C.ink3, 'left', alpha * tells);
    hit(key, x - 14, Math.min(y0, y1) + 4, 2 * H - 20, f.long - 8);

    const [id, w, y] = [`beyond:${key}`, 2 * H - 40, f.below ? y1 : y1 - f.h];
    box(c.x - H, y, w, f.h, one(m, 'card-r'));
    g.globalAlpha = alpha;
    g.fillStyle = C.ground;
    g.fill();
    const heard = m.heard?.chats.get(f.id)?.heard;
    g.strokeStyle = isOn(id) ? vendor(f) : C.edge;
    g.lineWidth = 1;
    if (heard) edgeOf(heard);
    g.stroke();
    g.setLineDash([]);
    const L = c.x - H + one(m, 'card-pad');
    const room = w - 2 * one(m, 'card-pad');
    sign(f, L + 6.5, y + 22 * Z, 6.5, alpha * near);
    text(wrap(m, [`In ${f.project}`, m.heard?.words.get(f.id)?.short].filter(Boolean).join(' · '), small, 400, room - 20, 1)[0], L + 20, y + 26.5 * Z, small, 400, C.ink2, 'left', alpha * near);
    text(wrap(m, f.name, words, 500, room, 1)[0], L, y + 47 * Z, words, 500, C.ink1, 'left', alpha * near);
    if (far > 0.01 && f.h * k >= 17) {
      sign(f, c.x - H + 19 / kx, y + f.h / 2, 6 / k, alpha * far * 0.6);
      say(`${f.name}, ${f.project}`, X(c.x - H) + 34, Y(y + f.h / 2) + 4.5, 13, 400, C.ink2, w * kx - 47, alpha * far);
    }
    gone = c.inside < 0.5 || farOut(m, f);
    hit(id, c.x - H, y, w, f.h);
    gone = false;
  }

  /* ---------- 4. on its way: an order, words, a result ---------- */

  function trips(): void {
    m.trips = m.trips.filter((q) => m.clock - q.t0 < q.ms);
    for (const q of m.trips) {
      m.moving = true;
      const ends = 'result' in q.path ? [q.path.result.chat] : 'order' in q.path ? [q.path.order] : 'back' in q.path ? [q.path.back] : [q.path.from, q.path.to];
      if (ends.every((c) => c.inside < 0.5)) continue; // nor is its line there
      const u = (m.clock - q.t0) / q.ms;
      const e = u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) * (1 - u);
      const way = tripCurves(m, q.path);
      const along = (v: number) => {
        const w = clamp(v) * way.length;
        const i = Math.min(way.length - 1, Math.floor(w));
        return at(way[i]!, w - i);
      };
      const colour = 'order' in q.path ? C.ink : vendor('result' in q.path ? q.path.result.chat : 'back' in q.path ? q.path.back : q.path.from);
      const N = 18;
      g.strokeStyle = colour;
      g.lineWidth = Math.max(1.8, 3.2 * k);
      for (let i = 0; i < N; i++) {
        const [a, b] = [along(e - 0.28 * (1 - i / N)), along(e - 0.28 * (1 - (i + 1) / N))];
        g.globalAlpha = ((i + 1) / N) ** 1.4;
        g.beginPath();
        g.moveTo(X(a[0]), Y(a[1]));
        g.lineTo(X(b[0]), Y(b[1]));
        g.stroke();
      }
      const head = along(e);
      dot(head[0], head[1], Math.max(2.4, 3.6 * k), C.dark ? C.ink : colour, 1);
    }
  }

  /* ---------- him ---------- */

  function him(): void {
    const r = one(m, 'him-r');
    const { x, y } = you ?? m.him;
    const seen = !!you;
    gone = !seen;
    hit('you', x - r, y - r, 2 * r, 2 * r);
    gone = slid;
    // Where its words are drawn below: from afar they keep their size, so the place to press does too.
    const [wide, high] = [Math.max(120 * k, 90), Math.max(24 * k, 24)];
    if (m.older.length) hit('older', x - wide / 2 / kx, lerp(Y(y) + Math.max(r * k, 17) + 13, Y(olderAt.y) - 4 * k, near) / k - m.ty / k - high / 2 / k, wide / kx, high / k);
    gone = false;
    if (!seen) return;
    if (you.on) {
      // At the edge: nothing of the line goes on at his left, and he is joined to it where it comes from farther right.
      g.globalAlpha = 1;
      g.fillStyle = C.ground;
      g.fillRect(0, Y(y) - 4, X(x) + Math.max(r * k, 17), 8);
      const [x0] = leadCurves(m, you.on).at(-1)!;
      if (x0 > x + r) {
        g.strokeStyle = C.ink;
        g.lineWidth = Math.max(1, one(m, 'line-lead') * k);
        g.globalAlpha = inkLead * you.on.vis * both(you.on.id, 'you');
        stroke([[x, y, lerp(x, x0, 0.33), y, lerp(x, x0, 0.67), y, x0, y]]);
      }
    }
    dot(x, y, Math.max(r * k, 17), C.ink, lit('you'));
    if (isOn('you')) {
      g.strokeStyle = C.ink;
      g.lineWidth = 1.4;
      g.beginPath();
      g.arc(X(x), Y(y), Math.max(r * k, 17) + 4, 0, 7);
      g.stroke();
    }
    g.globalAlpha = 1;
    g.fillStyle = C.ground;
    g.font = font(Math.max(least, 15 * k), 600);
    g.textAlign = 'center';
    g.fillText('You', X(x), Y(y) + Math.max(4.2, 5 * k));
    if (!m.older.length || slid) return;
    text(older, x, olderAt.y, small, 400, isOn('older') ? C.ink : C.ink3, 'center', near * lit('older'));
    say(`${m.older.length} older`, X(x), Y(y) + Math.max(r * k, 17) + 17, 12, 400, isOn('older') ? C.ink : C.ink3, 90, far * lit('older'), 'center');
  }

  /* ---------- what he put together: its name, and how many it is ---------- */

  function names(bunches: readonly Bunch[]): void {
    for (const b of bunches) {
      const id = BUNCH + b.id;
      const own = m.held?.own?.id === b.id ? m.held.own : null; // he took one of it: the name waits where it is
      const x = own?.x ?? Math.min(...b.chats.map((c) => c.x - H));
      const { y, h, w } = b.frame;
      const alpha = Math.max(...b.chats.map((c) => c.vis * c.inside)) * Math.max(...b.chats.map((c) => lit(c.id)));
      // While something is held the ground it can be put on is seen, also that of its own group as long as it stays in it.
      if (m.held && m.held.id !== id && m.held.into === b.id) {
        if (own) box(own.ground.x, own.ground.y, own.ground.w, own.ground.h, one(m, 'card-r'));
        else box(b.frame.x - 10, y, w + 20, h + 10, one(m, 'card-r'));
        g.globalAlpha = 1;
        g.strokeStyle = C.edge;
        g.lineWidth = 1;
        g.stroke();
      }
      if (m.naming?.id === b.id) continue;
      // Never smaller than a word one can read, and high enough for the hand: he moves the group by it. Far away nothing stands beside it.
      const size = Math.max(least + 1, grown(m, words) * k);
      const top = y + m.head;
      const others = m.chats.filter((c) => c.vis > 0.3 && !(own && m.hand.has(c.id)));
      const above = Math.max(-Infinity, ...others.filter((c) => c.x + H > x && c.x - H < x + 2 * H && c.y < top).map((c) => c.y + c.h! / 2));
      if ((top - above) * k < size + 5) continue; // no room for it above the card
      // From far it may be longer than the card is wide, up to what stands next to it at that height.
      const next = Math.min(b.frame.x + Math.max(w, 260 / kx), ...others.filter((c) => c.x - H > x + H && c.y - c.h! / 2 < top && c.y + c.h! / 2 > top - 31 / k).map((c) => c.x - H - 10 / kx));
      const pair = isPair(b.id) && near > 0.5; // what the two do is never cut off by the question
      const s = wrapAt(m, b.name, size, 600, Math.floor((near < 0.5 ? next - x : 2 * H) * kx - (pair ? 14 + widthAt(m, howMany(m, b), Math.max(least, grown(m, small) * k)) : 0)), 1)[0]!;
      const [sx, sy] = [X(x), Y(top) - Math.max(5, 14 * k)];
      const long = widthAt(m, s, size, 600);
      if (!shown(sy, size) || beside(sx, long)) continue;
      const few = Math.max(least, grown(m, small) * k);
      const count = howMany(m, b);
      const ends = long + 12 + widthAt(m, count, few);
      const both = near > 0.5 && !!count && (pair || s === b.name) && ends <= 2 * H * kx + 1;
      const all = both ? ends : long;
      if (alpha > 0.5) {
        g.globalAlpha = 1; // a line that comes by stops at it
        g.fillStyle = C.ground;
        g.fillRect(sx - 4, sy - size, all + 8, size + 4);
        g.fillStyle = C.ink;
        if (id === m.hov) g.fillRect(px(sx), px(sy) + 3, long, m.keyed ? 2 : 1);
      }
      g.globalAlpha = alpha;
      g.font = font(size, 600);
      g.fillStyle = C.ink;
      g.textAlign = 'left';
      g.fillText(s, px(sx), px(sy));
      if (both) {
        g.font = font(few);
        const look = count === LOOK;
        g.fillStyle = look ? C.ink : C.ink2;
        g.fillText(count, px(sx + long + 12), px(sy));
        if (look) {
          g.fillStyle = C.ink3;
          g.fillRect(px(sx + long + 12), px(sy) + 3, widthAt(m, count, few), 1);
        }
      }
      const high = Math.max(28 * k, 26);
      hit(id, x - 8 / kx, top - high / k, (all + 16) / kx, high / k);
    }
  }

  /* ---------- a job of agents: no card, but the line of its lead that goes on, as a branch in git (tracks.ts) ---------- */

  // At work it has the colour of the model, as the line to an agent.
  function lineLook(t: Track): { colour: string; ink: number; own: boolean } {
    const is = wayOf(m, t);
    if (is === 'works') return { colour: vendor(t.lead), ink: ink[1]!, own: true };
    if (is === 'asks' || is === 'failed') return { colour: is === 'asks' ? C.waits : C.failed, ink: 0.85, own: true };
    return { colour: C.ink, ink: inkLead, own: false };
  }
  // The sign of a branch, as the menus have it: a line, and one that leaves it. x, y: px of the window, the middle of the line; u: one of 12.
  function branchSign(x: number, y: number, u: number, colour: string, alpha: number): void {
    if (alpha < 0.02) return;
    const circle = (cx: number, cy: number) => {
      g.moveTo(cx + 1.7 * u, cy);
      g.arc(cx, cy, 1.7 * u, 0, 7);
    };
    g.globalAlpha = alpha;
    g.strokeStyle = colour;
    g.lineWidth = Math.max(0.9, 1.25 * u);
    g.beginPath();
    circle(x, y + 4.4 * u);
    circle(x, y - 4.4 * u);
    circle(x + 7 * u, y - 3 * u);
    g.moveTo(x, y - 2.7 * u);
    g.lineTo(x, y + 2.7 * u);
    g.moveTo(x + 7 * u, y - 1.3 * u);
    g.bezierCurveTo(x + 7 * u, y + 1.6 * u, x, y - 0.4 * u, x, y + 2.7 * u);
    g.stroke();
  }
  const [FIRST, NEXT, APART, MANY] = [5.2, 3.6, 17, 12]; // px: the bead of the one that does the job, those of the others, from one to the next; so many have room
  function track(t: Track): void {
    const alpha = t.vis * lit(t.id) * t.inside;
    const [x0, x1, y] = [t.x - H, t.x + H, t.y];
    const [is, { colour, ink: strong }, hot] = [wayOf(m, t), lineLook(t), isOn(t.id)];
    gone = t.inside < 0.5;
    const [, top, , low] = groundOf(m, t);
    hit(t.id, x0 - 6, top, 2 * H + 16, low - top);
    gone = false;
    if (alpha < 0.01) return;
    if (hot) {
      const [up, dn] = near >= 0.6 ? [y - top, low - y] : [Math.min(y - top, 24 / k), Math.min(low - y, 22 / k)];
      g.globalAlpha = alpha;
      g.fillStyle = C.card;
      box(x0 - 6, y - up, 2 * H + 16, up + dn, 10);
      g.fill();
    }
    // At work its end is open: it fades out. Else it ends at the sign of how it stands.
    const [opens, ground] = [is === 'works' || is === 'unknown', hot ? C.card : C.ground];
    const end = X(x1) - (opens ? 0 : lerp(20 * k, 18, far));
    const fade = opens ? g.createLinearGradient(X(x0), 0, end, 0) : null;
    for (const [at, c] of [[0, colour], [0.45, colour], [1, ground]] as const) fade?.addColorStop(at, c);
    g.globalAlpha = alpha * lerp(strong, is === 'works' ? 0.95 : is === 'asks' || is === 'failed' ? strong : 0.4, far);
    g.lineWidth = lerp(Math.max(1, one(m, 'line-lead') * k), is === 'works' ? 1.8 : 1.4, far);
    g.strokeStyle = fade ?? colour;
    g.beginPath();
    g.moveTo(X(x0), Y(y));
    g.lineTo(end, Y(y));
    g.stroke();
    const r = Math.max(3.2, 6.5 * k);
    if (is === 'silent') shape('bar', end, Y(y), r, alpha);
    else if (!opens) shape(is === 'asks' || is === 'failed' ? is : 'over', X(x1) - lerp(7 * k, 8, far), Y(y), lerp(r, 5.6, far), alpha * (is === 'asks' || is === 'failed' ? 1 : 0.9));
    // Its agents: the first one does the job, the others in the order in which they came.
    const all = t.now?.agents ?? [];
    const beads = all.length > MANY ? all.slice(0, MANY - 1) : all;
    const alpha1 = alpha * (1 - far);
    if (far > 0.01) fewWords(t, is, alpha * far, ground);
    if (far > 0.99) return;
    const a = alpha * smooth(0.4, 1, near);
    beads.forEach((o, i) => {
      const [x, r] = [x0 + 12 + i * APART, i ? NEXT : FIRST];
      const alpha = alpha1;
      dot(x, y, (r + 1.6) * k, ground, alpha);
      if (o.state === 'failed' && i) return shape('failed', X(x), Y(y), 5.4 * k, alpha);
      dot(x, y, Math.max(1.4, r * k), o.state === 'failed' ? C.failed : o.state === 'working' && !m.offline ? vendor(t.lead) : C.ink3, alpha); // the cross of the first one stands at the end of the line
    });
    if (all.length > beads.length) {
      const [s, x] = [`+${all.length - beads.length}`, x0 + 12 + beads.length * APART - NEXT];
      if (a > 0.02) {
        g.globalAlpha = alpha;
        g.fillStyle = ground;
        g.fillRect(X(x - 3), Y(y - 8 * Z), (width(m, s, small) + 6) * kx, 16 * Z * k);
      }
      text(s, x, y + 4.5 * Z, small, 400, C.ink3, 'left', a);
    }
    if (a < 0.02) return;
    const [L, says, room] = [x0 + 6, doesOf(t), 2 * H - 6];
    if (!t.now) {
      text(nameOf(t), L, y - 12 * Z, words, 400, C.ink2, 'left', a);
      let x = L;
      doesIn(t).forEach(({ s, bad }, i) => {
        const words = (i ? ' · ' : '') + s;
        text(wrap(m, words, small, bad ? 600 : 400, room - x + L, 1)[0], x, y + 25 * Z, small, bad ? 600 : 400, bad ? C.failed : C.ink3, 'left', a);
        x += width(m, words, small, bad ? 600 : 400);
      });
      return;
    }
    const [st, calls] = [wordOf(m, t), is === 'asks' || is === 'failed'];
    text(st, x1, y - 15 * Z, small, calls ? 600 : 400, calls ? colour : C.ink3, 'right', a);
    text(wrap(m, nameOf(t), 16, 600, room - width(m, st, small, 600) - 14, 1)[0], L, y - 14 * Z, 16, 600, C.ink, 'left', a);
    text(wrap(m, says, words, 400, room, 1)[0], L, y + 27 * Z, words, 400, opens || calls ? C.ink : C.ink2, 'left', a);
    const [pull, branch] = [t.now.pull?.text ?? '', branchOf(t)];
    text(pull, x1, y + 48 * Z, small, 400, t.now.job.pull?.state === 'open' ? C.ink1 : C.ink3, 'right', a);
    const left = room - 16 * Z - (pull ? width(m, pull, small) + 16 : 0);
    if (text(wrap(m, branch, small, 400, left, 1)[0], L + 16 * Z, y + 48 * Z, small, 400, C.ink3, 'left', a)) branchSign(X(L + 3), Y(y + 43.5 * Z), 1.05 * Z * k, C.ink3, a);
  }
  // From afar all of its agents are one sign at the beginning of its line. Its name and its state stand on the line, and what it does below
  // it while there is room; where the lines come close to each other the name moves down onto its own one.
  function fewWords(t: Track, is: Way, alpha: number, ground: string): void {
    const [x0, x1, y] = [X(t.x - H), X(t.x + H), Y(t.y)];
    const [works, calls] = [is === 'works', is === 'asks' || is === 'failed'];
    const colour = works ? vendor(t.lead) : is === 'failed' ? C.failed : is === 'asks' ? C.waits : C.ink3;
    if (works) light(x0 + 5, y, colour, alpha);
    else dot(t.x - H + 5 / kx, t.y, 3.4, colour, alpha);
    const apart = (t.now ? 116 : 92) * Z * k; // px to the next line
    if (apart < 16 || (loose && !stands(m, y - 20, y + 8))) return;
    const [mid, on] = [smooth(0.42, 0.46, k), smooth(28, 23, apart)];
    const [weight, base] = [works || calls ? 600 : 400, y + lerp(-7, 4.5, on)];
    const right = x1 - (works ? 0 : 20);
    const word = calls || mid > 0.02 ? wordOf(m, t) : '';
    const long = word ? widthAt(m, word, 12, calls ? 600 : 400) + 14 : 0;
    const st = calls || right - x0 - 16 - long >= 90 ? word : ''; // else its name needs the room, and the sign says it
    const wide = st ? long : 0;
    const line = nameOf(t);
    const room = right - x0 - 16 - wide * (calls ? 1 : Math.min(1, mid * 6));
    if (on > 0.02) {
      g.globalAlpha = alpha * on;
      g.fillStyle = ground;
      const [cut] = wrapAt(m, line, 13, weight, Math.floor(Math.max(30, room)), 1);
      g.fillRect(x0 + 12, y - 8, widthAt(m, cut!, 13, weight) + 6, 16);
      if (st) g.fillRect(right - wide + 9, y - 8, wide - 5, 16);
    }
    say(line, x0 + 15, base, 13, weight, weight === 600 ? C.ink : C.ink2, room, alpha);
    say(st, right, base, 12, calls ? 600 : 400, calls ? colour : C.ink3, wide + 20, alpha * (calls ? 1 : mid), 'right');
    if (apart >= 40) say(doesOf(t), x0 + 15, y + 16, 12, 400, C.ink2, x1 - x0 - 16, alpha * mid);
  }

  /* ---------- a chat ---------- */

  function card(c: Chat): void {
    onCard = c;
    cardOf(c);
    onCard = null;
  }
  function cardOf(c: Chat): void {
    const alpha = c.vis * lit(c.id) * c.inside;
    const { t } = c;
    const [cx, cy, cx1, cy1] = closed(m, c); // what is seen of it: at the edge it is closed
    const h = c.h!;
    const [x, y, asks] = [c.x - H, c.y - h / 2, c.asks !== null];
    const r = lerp(one(m, 'card-r'), Math.max(one(m, 'card-r'), 8 / k), far);
    // From afar who is idle steps back, and a card is a little higher than the map says, but never as high as the gap.
    const [works, needs] = [!m.offline && (c.works || c.agents.some((a) => a.st === 'work')), asks || t.st.k === 'failed'];
    const more = c.shut || c.opens !== null ? 0 : (far * Math.max(0, Math.min(41, h * k * 1.14) - h * k)) / k / 2;
    if ((m.heard || far > 0) && alpha > 0.05) {
      // Who stepped back is still a card: no line shows through it.
      g.globalAlpha = c.vis * c.inside;
      g.fillStyle = C.ground;
      box(cx, cy - more, cx1 - cx, cy1 - cy + 2 * more, r);
      g.fill();
    }
    g.globalAlpha = alpha * (works || needs ? 1 : lerp(1, 0.55, far));
    g.fillStyle = C.card;
    box(cx, cy - more, cx1 - cx, cy1 - cy + 2 * more, r);
    lift(far < 0.5 || m.hand.has(c.id), k, m.hand.has(c.id));
    g.fill();
    lift(false);
    g.globalAlpha = alpha;
    if (asks) {
      g.fillStyle = C['waits-tint'];
      g.fill();
    }
    g.strokeStyle = asks ? C['waits-edge'] : t.st.k === 'failed' ? C.failed : m.picked.has(c.id) ? C.ink : isOn(c.id) || c.id === m.held?.id ? vendor(c) : works && far > 0.5 ? C.ink3 : C.edge;
    g.lineWidth = asks || m.picked.has(c.id) ? 1.6 : 1;
    const heard = m.heard?.chats.get(c.id)?.heard;
    if (heard && !asks) edgeOf(heard);
    const says = asks || t.st.k === 'failed' || m.picked.has(c.id) || heard;
    const bright = c.vis * c.inside; // where he is he sees also on a card that stepped back
    if (isOn(c.id) && !says) g.globalAlpha = bright;
    g.stroke();
    g.setLineDash([]);
    // Its edge says something else already: that he is on it, or has it open, stands around it.
    if (isOn(c.id) && says) {
      g.globalAlpha = bright;
      const [out, up] = [4 / kx, 4 / k + more];
      g.strokeStyle = vendor(c);
      g.lineWidth = 1.6;
      box(cx - out, cy - up, cx1 - cx + 2 * out, cy1 - cy + 2 * up, r + 4 / k);
      g.stroke();
    }
    g.globalAlpha = alpha;
    if (gone) hit(c.id, x, y, 2 * H, h);
    else hit(c.id, cx, cy, cx1 - cx, cy1 - cy);
    // The words of one that stepped back stay as strong as they are today in such a case: 4.5:1.
    const strong = m.heard && lit(c.id) < 1 ? (alpha * one(m, 'dim')) / one(m, 'dim-heard') : alpha;
    const from = Math.max(Y(cy - more), ...atEdge.filter(([l, r]) => X(cx) > l && X(cx) < r).map(([, , end]) => end)); // the head at the edge lies over it
    if (far > 0.01 && Y(cy1 + more) > from) smallCard(c, strong * far, works, needs, [X(cx), from, X(cx1), Y(cy1 + more)]);
    const a = strong * smooth(0.4, 1, near);
    if (a < 0.02) return;

    const said = t.say.join(' ');
    if (c.words !== said) {
      c.words = said;
      c.fresh = m.alive ? 0 : 1;
    }
    if (c.fresh < 1) {
      c.fresh = Math.min(1, c.fresh + m.dt * 3);
      m.moving = true;
    }
    const pad = one(m, 'card-pad');
    const [L, R] = [x + pad, x + 2 * H - pad];
    let yy = y + 33;
    g.save();
    box(cx, cy, cx1 - cx, cy1 - cy, r);
    g.clip();
    unit(yy - 11, yy);
    if (whole) sign(c, L + 6.5, yy - 4.5, 6.5, a);
    // Where it runs when that is outside the app, unless that stands in place of an account nobody knows, and for whom it works.
    const by = c.parent ? short(c.parent, c) : c.by;
    // A long time does not lie on the account; the card says it below.
    const word = m.heard?.words.get(c.id);
    const long = (s: string, w: number) => widthAt(m, s, drawn(small), w) / k;
    const cut = (s: string, w: number, room: number) => (long(s, w) <= room ? s : room > 0 ? wrapAt(m, s, drawn(small), w, Math.floor(room * k), 1)[0]! : '');
    const room = R - L - 20;
    const full = room - 8 - long(c.account, 500); // beside its account
    const wl = word ? long(word.short, 600) + 16 : 0;
    const st = word ? (long(t.st.text, 600) + wl <= full - 4 ? t.st.text : asks || t.st.k === 'failed' || t.st.k === 'limit' || t.st.k === 'silent' ? (t.st.short ?? t.st.text) : '') : width(m, t.st.text, small, 600) > full ? wrap(m, t.st.short ?? t.st.text, small, 600, full, 1)[0]! : t.st.text;
    // What it heard and that it needs him stand whole as long as they can; its account gives way, its sign says whose model it is.
    const heardOf = word && cut(word.short, 600, room - (st ? long(st, 600) + 16 : 0));
    const beyond = heardOf === undefined ? 0 : long(heardOf, 600) + (st ? long(st, 600) + 16 : 0) + 12;
    const account = !beyond ? c.account : ([c.account, shortName({ id: '', name: c.account })].find((s) => long(s, 500) <= room - beyond) ?? '');
    text(account, L + 20, yy, small, 500, vendor(c), 'left', a);
    const x1 = L + 28 + long(account, 500);
    const place = usedAccount(c.now) && (c.now.found || c.now.openElsewhere) ? `in ${foundPlace(c.now)}` : '';
    const beside = [place && by ? `${place}, for ${by}` : '', place, by ? `for ${by}` : ''].find((s) => s && width(m, s, small) <= R - wl - width(m, st, small, 600) - 16 - x1);
    text(beside, x1, yy, small, 400, C.ink2, 'left', a);
    const loud = t.st.k === 'limit' || t.st.k === 'silent'; // it stands still, but nothing failed
    const open = !asks && !!question(m, c); // it ended with a question to him
    if (open) text('?', R, yy, small, 600, C.waits, 'right', a);
    text(st, R - (open ? 14 : 0), yy, small, asks || t.st.k === 'failed' || loud ? 600 : 400, asks ? C.waits : t.st.k === 'failed' ? C.failed : loud ? C.ink : C.ink3, 'right', a);
    if (word) {
      const weight = asks || t.st.k === 'failed' || loud ? 600 : 400;
      const x2 = st ? R - long(st, weight) - 8 : R;
      if (st) text('·', x2, yy, small, 400, C.ink3, 'center', a);
      text(heardOf, st ? x2 - 8 : R, yy, small, word.strong ? 600 : 400, word.strong ? C.ink : C.ink2, 'right', a);
    }
    yy += 6;
    unit(yy + 10 * Z, yy + t.name.length * 24 * Z);
    for (const s of t.name) text(s, L, (yy += 24 * Z), one(m, 'type-name'), 600, C.ink, 'left', a);
    unit();
    for (const s of c.shut?.about ?? t.about) text(s, L, (yy += (c.builds ? 23 : 20) * Z), words, c.builds ? 500 : 400, c.builds ? C.ink : C.ink2, 'left', a);
    yy = y + 47 + (t.name.length * 24 + t.about.length * (c.builds ? 23 : 20)) * Z;
    c.askY = yy + t.say.length * 21 * Z + 14 - c.y;
    const say = c.shut?.say ?? c.begins ?? t.say;
    unit(yy + 7 * Z, yy + say.length * 21 * Z);
    if (t.told) notHeard(c, say, L, R, yy, a * c.fresh);
    else for (const s of say) text(s, L, (yy += 21 * Z), words, c.shut?.weight ?? (asks && !c.folded ? 500 : 400), c.shut && t.st.k === 'failed' ? C.failed : t.st.k === 'rests' ? C.ink2 : C.ink, 'left', a * c.fresh);
    unit();
    if (c.shut) return g.restore(); // nothing hangs below its last line
    text(t.end, L, y + h - 20, small, 400, C.ink3, 'left', a);
    let fx = L;
    for (const f of t.foot) {
      const weight = f.is === 'work' ? 600 : 400;
      const [id, fy, w] = [`done:${c.id}`, y + h - 20 - (t.end ? 24 * Z : 0), width(m, f.text, small, weight)];
      text(f.text, fx, fy, small, weight, f.is === 'work' ? vendor(c) : f.is === 'failed' ? C.failed : f.opens && isOn(id) ? C.ink : C.ink3, 'left', a);
      if (f.opens && near > 0.5) hit(id, fx - 8, fy - 19, w + 16, 27 * Z);
      fx += w + 16;
    }
    g.restore();
  }
  // What nobody told him, as the line of a task's end: the ring, the words of the app stronger than those of an agent or the model, and a
  // line below all of it, as they are pressed for themselves. y: the last line above it stands there.
  function notHeard(c: Chat, say: readonly string[], x0: number, x1: number, y: number, alpha: number): void {
    const id = TOLD + c.id;
    const head = `${NOT_HEARD}:`;
    const x = x0 + RING;
    say.forEach((s, i) => {
      const at = y + (i + 1) * 21 * Z;
      const bold = !i && s.startsWith(head) ? head : '';
      const wide = bold ? widthAt(m, bold, drawn(words), 500) / k : 0;
      const rest = s.slice(bold.length);
      const there = [text(bold, x, at, words, 500, C.ink, 'left', alpha), text(rest, x + wide, at, words, 400, C.ink1, 'left', alpha)];
      if (!there.includes(true)) return;
      g.strokeStyle = isOn(id) ? C.ink1 : C.edge;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(X(x), Y(at + 4));
      g.lineTo(X(x + wide) + widthAt(m, rest, drawn(words)), Y(at + 4));
      g.stroke();
      if (i) return;
      g.strokeStyle = C.ink2;
      g.lineWidth = 1.6 * k;
      g.beginPath();
      g.arc(X(x0 + 5.5), Y(at - 5), 4 * k, 0, 7);
      g.stroke();
    });
    if (near > 0.5) hit(id, x0 - 6, y + 3 * Z, x1 - x0 + 12, say.length * 21 * Z + 4);
  }
  // From afar: whose model it is, its name and how it stands, and as long as there is room what it does now or what came of it. Of one that
  // heard the sentence what it heard. y0, y1: its edges, in px of the window.
  function smallCard(c: Chat, alpha: number, works: boolean, loud: boolean, [x0, y0, x1, y1]: readonly [number, number, number, number]): void {
    if (alpha < 0.02) return;
    const [high, y] = [y1 - y0, (y0 + y1) / 2];
    const { st } = c.t;
    const word = m.heard?.words.get(c.id);
    const [asks, open] = [c.asks !== null, !!question(m, c)];
    if (high < 17) {
      // So low that no word has room: only who needs him or works says so.
      if (works || loud || open) stateSign((x0 + x1) / 2, y, c, works && !loud && !open, alpha);
      return;
    }
    const strong = works || loud;
    const [L, R] = [x0 + 13, x1 - 13];
    const mid = k > 0.44;
    const two = !!word || (high >= 40 && (strong || open || mid || c.h! * k >= 41)); // else the name alone has room
    const { s, is } = word ? { s: word.short, is: 'works' as const } : sentenceOf(m, c);
    const lines = two && s ? wrapAt(m, s, 12, 400, Math.max(40, Math.floor(R - L - 21)), Math.max(1, Math.min(2, Math.floor((high - 26) / 16)))) : [];
    const base = y - (15 + lines.length * 16) / 2 + 12;
    if (loose && !stands(m, base - 12, base)) return;
    const over = st.k === 'rests' && st.text.startsWith('Finished');
    const room = R - L - 21;
    const name = c.builds || titles.get(c.id) || (c.now.taskId ? c.role : c.name);
    // As much of its state as leaves the name whole, else the sign alone says it; who works or needs him says it also beside a name that is cut.
    const time = st.text.replace('Finished ', '');
    const all = loud ? [st.text, st.short ?? st.text] : works ? ['At work'] : over ? (mid ? [st.text, time] : [time]) : [st.text.startsWith('Waits') ? 'Waits' : (st.short ?? st.text)];
    const long = widthAt(m, name, 13, strong ? 600 : open ? 500 : 400);
    const fits = (s: string, least: number) => room - 29 - widthAt(m, s, 12, strong ? 600 : 400) >= least;
    const says = all.find((s) => fits(s, long)) ?? (strong && fits(all.at(-1)!, 90) ? all.at(-1)! : '');
    const has = !!says;
    const wide = widthAt(m, says, 12, strong ? 600 : 400);
    const colour = asks ? C.waits : st.k === 'failed' ? C.failed : works ? C.ink : C.ink3;
    stateSign(R - 6, base - 4.5, c, works && !loud && !open, alpha);
    if (has) say(says, R - 17, base, 12, strong ? 600 : 400, colour, wide + 20, alpha, 'right');
    if (R - L > 50) sign(c, (L + 6 - m.tx) / kx, (base - 4.5 - m.ty) / k, 6 / k, alpha * (strong ? 1 : 0.6));
    say(name, L + 21, base, 13, strong ? 600 : open ? 500 : 400, strong || open ? C.ink : C.ink2, room - 17 - (has ? wide + 12 : 4), alpha);
    g.font = font(12);
    g.fillStyle = is === 'failed' ? C.failed : asks || (word && word.strong) ? C.ink : strong || open || word ? C.ink1 : C.ink3;
    g.textAlign = 'left';
    g.globalAlpha = alpha;
    lines.forEach((l, i) => (!loose || stands(m, base, base + 16 * (i + 1))) && g.fillText(l, px(L + 21), px(base + 16 * (i + 1))));
  }

  /* ---------- the signs from afar ---------- */

  // How a chat stands, as on every page. at: it works, and nothing of it needs him.
  function stateSign(x: number, y: number, c: Chat, at: boolean, alpha: number): void {
    const { st } = c.t;
    if (c.asks !== null || st.k === 'failed') return shape(c.asks !== null ? 'asks' : 'failed', x, y, 5.6, alpha);
    if (question(m, c)) return void say('?', x, y + 5, 14, 600, C.waits, 30, alpha, 'center');
    if (at) return light(x, y, vendor(c), alpha);
    if (st.k === 'limit' || st.k === 'silent') return shape('still', x, y, 6, alpha);
    if (st.k !== 'rests' || m.offline) return;
    if (st.text.startsWith('Finished')) return shape('over', x, y, 5, alpha);
    if (!st.text.startsWith('Waits')) return shape('rests', x, y, 5, alpha);
    g.globalAlpha = alpha;
    g.fillStyle = C.ink3;
    for (const d of [-1, 1]) g.fillRect(x + d * 2.4 - 1, y - 3.5, 2, 7);
  }
  // x, y, r: px of the window. bar: at the end of the line of a job that ended without a report, never the tick.
  function shape(is: Exclude<Stands, 'works' | 'ended'> | 'bar', x: number, y: number, r: number, alpha: number): void {
    const way = (all: readonly (readonly [number, number])[]) => all.forEach(([dx, dy], i) => (i ? g.lineTo(x + dx * r, y + dy * r) : g.moveTo(x + dx * r, y + dy * r)));
    g.globalAlpha = alpha;
    g.fillStyle = g.strokeStyle = is === 'asks' ? C.waits : is === 'failed' ? C.failed : is === 'still' ? C.ink : is === 'bar' ? C.ink2 : near > 0.5 ? C.ink2 : C.ink3;
    g.lineJoin = 'round';
    g.beginPath();
    if (is === 'asks') {
      way([[0, -1], [1.08, 0.86], [-1.08, 0.86]]);
      g.closePath();
      return g.fill();
    }
    g.lineWidth = r * (is === 'failed' ? 0.44 : is === 'over' ? 0.36 : 0.3);
    if (is === 'failed') for (const d of [1, -1]) way([[-0.72, -0.72 * d], [0.72, 0.72 * d]]);
    else if (is === 'bar') way([[0, -0.85], [0, 0.85]]);
    else if (is === 'over') way([[-0.85, 0.08], [-0.22, 0.7], [0.95, -0.72]]);
    else if (is === 'rests') way([[-0.65, 0], [0.65, 0]]);
    else g.arc(x, y, r * 0.66, 0, 7);
    g.stroke();
  }

  // What came out, under the one it came back to. One chat alone shows what it said before instead.
  function cameOut(c: Chat): void {
    const [L, R, alpha] = [c.x - H + 22, c.x + H - 22, c.vis * c.inside * near * (c.lone ? 1 : c.open)];
    if (c.lone) {
      let y = c.y + c.h! / 2 + 34;
      const all = (c.doing?.step ? c.says : c.says.slice(0, -1)).slice(-4).reverse();
      const room = Math.min(2 * H - 100, R - L - 14 - Math.max(0, ...all.map((s) => width(m, when(m, s.at), small)))); // the time beside them may have its day
      for (const s of all) {
        const lines = wrap(m, s.text, words, 400, room, 3);
        lines.forEach((l, i) => text(l, L, y + i * 20 * Z, words, 400, C.ink2, 'left', alpha));
        text(when(m, s.at), R, y, small, 400, C.ink3, 'right', alpha);
        y += lines.length * 20 * Z + 16;
      }
      return;
    }
    if (!c.listOn) return;
    const lh = 27 * Z;
    const top = c.y + c.h! / 2 + 38;
    // What stands below may still glide away: a row comes, and can be pressed, once its room is there.
    const roof = roofOf(m, c);
    const n = c.list.findIndex((o) => top + lh + o.y + ((o.lines.length - 1) * 20 + 21) * Z > roof);
    const there = n < 0 ? c.list : c.list.slice(0, n);
    if (there.length) {
      const over = overWords(m, c, 'agent');
      while (over.length > 1 && width(m, over.join(', '), small, 600) > R - L) over.pop();
      text(over.join(', '), L, top, small, 600, C.ink2, 'left', alpha * lit(c.id));
    }
    for (const { id, agent: a, lines, under, result, y: to, h } of there) {
      let o = c.rows.get(id);
      if (!o) c.rows.set(id, (o = m.alive ? { y: to - lh, a: 0 } : { y: to, a: 1 }));
      if (Math.abs(to - o.y) > 0.1 || o.a < 0.99) m.moving = true;
      o.y += (to - o.y) * speed(9);
      o.a += (1 - o.a) * speed(6.5);
      const [y, hot, al] = [top + lh + o.y, isOn(id), alpha * o.a * lit(id, a.id)];
      unit(y - 12 * Z, y + ((lines.length - 1) * 20 + 17) * Z, c.x);
      if (whole) tick(L + 5.5, y - 5, 1.25, hot ? C.ink : C.ink2, al);
      lines.forEach((l, i) => text(l, L + 20, y + i * 20 * Z, words, result ? 500 : 400, result || hot ? C.ink : C.ink1, 'left', al));
      text(under, L + 20, y + ((lines.length - 1) * 20 + 17) * Z, small, 400, C.ink3, 'left', al);
      if (whole) hit(id, c.x - H, y - 19, 2 * H, h);
      unit();
    }
    for (const id of c.rows.keys()) if (!there.some((o) => o.id === id)) c.rows.delete(id);
    const more = c.t.n.done - c.listN + (c.now.agentsMore ?? 0);
    const last = c.list.at(-1);
    const [id, y] = [`done:${c.id}`, top + lh + (last ? last.y + last.h : 0)];
    if (more <= 0 || y + 4 * Z > roof) return;
    text(`${more} more`, L + 20, y, small, 400, isOn(id) ? C.ink : C.ink3, 'left', alpha * lit(id));
    hit(id, c.x - H, y - 19, 2 * H, lh);
  }

  // The short questions that a card stands for, each with its answer's time. There as soon as its room is.
  function asked(c: Chat): void {
    const list = shownOf(m, c);
    const top = c.y + c.h! / 2;
    const [L, alpha] = [c.x - H + one(m, 'card-pad'), c.vis * c.inside * near * lit(c.id)];
    const has = (y: number) => y - top <= (c.askedH ?? 0) + 1;
    list.forEach((q, i) => {
      const y = top + (38 + i * ROW) * Z;
      if (!has(y + 18 * Z)) return;
      unit(y - 12 * Z, y + 19 * Z, L);
      if (whole && q.is === 'works') sign(c, L + 5.5, y - 5, 5.5, alpha);
      else if (whole && q.is === 'over') tick(L + 5.5, y - 5, 1.25, C.ink2, alpha);
      else if (whole) shape('failed', X(L + 5.5), Y(y - 5), 5.5 * k, alpha);
      text(wrap(m, q.text, words, 500, 2 * H - 2 * one(m, 'card-pad') - 22, 1)[0], L + 22, y, words, 500, isOn(q.id) || q.is === 'works' ? C.ink : C.ink1, 'left', alpha);
      text(questionState(m, q), L + 22, y + 19 * Z, small, 400, q.is === 'failed' ? C.failed : C.ink3, 'left', alpha);
      if (whole && near > 0.5) hit(q.id, c.x - H, y - 21 * Z, 2 * H, ROW * Z);
      unit();
    });
    const [n, id, y] = [(c.asked?.length ?? 0) - list.length, `${c.id}:all`, top + (38 + list.length * ROW) * Z];
    if (!list.length || n <= 0 || !has(y)) return;
    text(`${n} more`, L + 22, y, small, 400, isOn(id) ? C.ink : C.ink3, 'left', alpha);
    if (near > 0.5) hit(id, c.x - H, y - 19 * Z, 2 * H, MORE * Z);
  }

  /* ---------- several pieces of work: each in its frame (groups.ts), near and from afar ---------- */

  const occupied: Area[] = []; // where other words have no room
  // Neither behind the sentence, nor under a band, nor half outside.
  const clears = (x: number, y0: number, y1: number): boolean => (loose ? stands(m, y0, y1, null) : isClear(m, Math.max(0, x), y0, Math.max(0, x) + 1, y1, 0));
  const orderIn = smooth(0, 1, m.orders);
  const sized = (least: number, size: number) => Math.max(least, grown(m, size) * k);
  function frameOf(f: Frame): void {
    const { root, x0, y0, x1, y1 } = f;
    const p = pieces.find((q) => q.first === root);
    const [l, t, r, b] = [X(x0), Y(y0), X(x1), Y(y1)];
    if (!p || r < 0 || b < 0 || l > m.VW || t > m.VH) return;
    const [quiet, loud] = [p.is === 'over' || p.is === 'rests', p.is === 'asks' || p.is === 'failed' || p.is === 'ended'];
    const needs = p.is === 'asks' || p.is === 'ended';
    const alpha = root.vis * Math.max(...p.chats.map((c) => lit(c.id)));
    g.beginPath();
    g.roundRect(l, t, r - l, b - t, 14);
    g.globalAlpha = alpha * (quiet ? 0.22 : 0.42);
    g.fillStyle = C.card;
    g.fill();
    g.globalAlpha = alpha * (loud ? 1 : quiet ? 0.85 : 0.6);
    g.strokeStyle = needs ? C['waits-edge'] : p.is === 'failed' ? C.failed : quiet ? C.edge : C.ink3;
    g.lineWidth = loud ? 1.5 : 1;
    g.stroke();
    const told = toldBy(m, root);
    if (told) toldAt(told, l + PAD * kx, b - 30 * m.Z * k, Math.min(r - PAD * kx, sides ? rightOf(m) - 16 : Infinity), alpha);
    // Its head: its name, and below it what he ordered.
    const { high, two, big, small, y } = headLine(m, { root, y0 });
    const order = root.order;
    const [sx, R] = [l + PAD * kx + 7, Math.min(r - PAD * kx, sides ? rightOf(m) - 16 : Infinity)];
    if (high < least || (sides && sx < 12)) return;
    const at = stuckOf(m, f);
    if (at) return void stuck.push({ p, at, x: [l, r, sx, R], alpha });
    if (behind(l, t, t + high) || !clears(sx, y - big, y + 4)) return;
    nameLine(p, [sx, R], y, [big, small], alpha);
    press(p, p.id, l, t, r - l, high);
    occupied.push([l, t, r, t + high]);
    const ey = y + small + 7;
    if (order && two > 0.02 && clears(sx, ey - small, ey + 4)) {
      const w = say(`You, ${when(m, order.at)}: ${clean(order.text)}`, sx + 16, ey, small, 400, C.ink2, R - sx - 16, alpha * two * both2(root));
      if (w && two > 0.5) press(p, `you|${root.id}`, sx + 12, ey - small, w + 8, small + 6);
    }
  }
  const stuck: { p: Piece; at: StuckHead; x: readonly [l: number, r: number, sx: number, R: number]; alpha: number }[] = [];
  function stuckHead({ p, at: { y, end, size }, x: [l, r, sx, R], alpha }: (typeof stuck)[number]): void {
    for (const [colour, a, h, y] of [[C.ground, 1, end, 0], [C.card, 0.42, end, 0], [C.edge, 1, 1, end]] as const) {
      [g.globalAlpha, g.fillStyle] = [a, colour];
      g.fillRect(l + 1, y, r - l - 2, h);
    }
    atEdge = []; // it lies over all of them
    nameLine(p, [sx, R], y, size, alpha);
    press(p, p.id, l, 0, r - l, end);
  }
  const press = (p: Piece, id: string, x: number, y: number, w: number, h: number) => (p.first.inside < 0.5 && p.chats.every((c) => c.inside < 0.5) ? m.gone : m.hits).push([id, (x - m.tx) / kx, (y - m.ty) / k, w / kx, h / k]);
  // How it stands, its name, and how many of it work: one line.
  function nameLine(p: Piece, [sx, R]: readonly [number, number], y: number, [big, small]: readonly [number, number], alpha: number): void {
    const [quiet, needs] = [p.is === 'over' || p.is === 'rests', p.is === 'asks' || p.is === 'ended'];
    const grey = quiet ? C.ink3 : C.ink;
    if (p.is === 'works') light(sx, y - big * 0.34, vendor(p), alpha);
    else if (p.is === 'ended') say('?', sx, y, big, 600, C.waits, 40, alpha, 'center');
    else shape(p.sign === 'works' || p.sign === 'ended' ? 'rests' : p.sign, sx, y - big * 0.34, 5.6, alpha);
    const [state, room] = [p.is === 'works' ? 'At work' : p.state, R - sx - 16];
    const name = widthAt(m, p.name, big, 600);
    const wide = widthAt(m, state, small, quiet ? 400 : 600);
    const has = room - wide - 16 >= Math.min(name, 90);
    if (has) say(state, R, y, small, quiet ? 400 : 600, needs ? C.waits : p.is === 'failed' ? C.failed : grey, wide + 8, alpha, 'right');
    const count = widthAt(m, p.count, small);
    const under = Math.min(Infinity, ...p.jobs.map((t) => (X(t.x + H) > R - wide - 14 - count ? Y(t.y) - 20 : Infinity))); // the name of the first job
    const both = has && !!p.count && room - wide - count - 44 >= name && y + 2 < under;
    if (both) say(p.count, R - wide - 14, y, small, 400, C.ink3, count + 8, alpha, 'right');
    const long = say(p.name, sx + 16, y, big, 600, quiet ? C.ink2 : C.ink, room - (has ? wide + 16 : 0) - (both ? count + 14 : 0), alpha);
    if (m.hov === p.id) {
      g.fillStyle = C.ink;
      g.globalAlpha = alpha;
      g.fillRect(px(sx + 16), px(y) + 3, long, m.keyed ? 2 : 1);
    }
  }
  const both2 = (c: Chat): number => both(c.id, 'you');
  // What another group told it: who, and the words, behind the end of the line.
  function toldAt(x: Msg, x0: number, y: number, R: number, alpha: number): void {
    const size = sized(12, 13);
    if ((SAID + (x.to.group ? PAD : 0)) * m.Z * k < size + 3 || behind(x0, y - size, y + 4) || !clears(x0, y - size, y + 5)) return;
    const from = titles.get((x.from.group ?? x.from).id) && x.from.group ? (pieces.find((p) => p.first === x.from.group)?.name ?? short(x.from)) : short(x.from);
    const base = y + size * 0.35;
    const w = say(`${from}:`, x0 + 12, base, size, 600, C.ink2, (R - x0) / 2, alpha) + 6;
    const s = say(clean(x.text), x0 + 12 + w, base, size, 400, C.ink2, R - x0 - 12 - w, alpha);
    const key = x.from.id < x.to.id ? `${x.from.id}|${x.to.id}` : `${x.to.id}|${x.from.id}`;
    if (s) (x.to.inside < 0.5 ? m.gone : m.hits).push([key, (x0 + 8 - m.tx) / kx, (y - size - m.ty) / k, (w + s + 8) / kx, (2 * size) / k]);
  }
  // A single chat has no head: his order stands above its card where the lines have no room, and what another group told it below.
  function wordsBeside(): void {
    for (const c of m.chats) {
      if (c.group || c.inside < 0.5) continue;
      const [l, r] = [X(c.x - H), X(c.x + H)];
      if (isOver(m, c)) {
        const [size, y] = [sized(12, 13), Y(c.y - c.h! / 2) - 7];
        const alpha = orderIn * c.vis * both2(c);
        if (alpha > 0.02 && !behind(l, y - size, y) && clears(l, y - size, y + 4)) {
          const w = say(`You, ${when(m, c.order!.at)}: ${clean(c.order!.text)}`, l + 2, y, size, 400, C.ink2, r - l - 4, alpha);
          if (w && alpha > 0.5) hit(`you|${c.id}`, c.x - H, (y - size - m.ty) / k, w / kx, (size + 4) / k);
        }
      }
      const told = toldBy(m, c);
      if (told) toldAt(told, l, Y(c.y + c.h! / 2) + (SAID / 2) * m.Z * k, r, c.vis * lit(c.id));
    }
  }

  /* ---------- from afar: the words between the cards, one line each, where nothing else stands ---------- */

  type Area = readonly [x0: number, y0: number, x1: number, y1: number]; // px of the window
  function wordsBetween(): void {
    const cards = m.chats.filter((c) => c.vis > 0.3).map((c): Area => [X(c.x - H) - 4, Y(c.y - c.h! / 2) - 3, X(c.x + H) + 4, Y(c.y + c.h! / 2) + 3]);
    const taken: Area[] = [...cards, ...occupied, ...m.jobs.map((t): Area => [X(t.x - H) - 4, Y(t.y) - 20, X(t.x + H) + 4, Y(t.y) + 8])];
    const right = rightOf(m) - 12;
    // Up to the next thing at that height.
    const roomAt = (x: number, y: number) => Math.min(right, ...taken.filter((b) => b[0] > x && b[1] < y + 5 && b[3] > y - 12).map((b) => b[0] - 6)) - x;
    const put = (id: string | null, words: string, x: number, y: number, room: number, colour: string, alpha: number): boolean => {
      const [line] = room >= 60 && words ? wrapAt(m, words, 12, 400, Math.floor(room), 1) : [];
      if (!line) return false;
      const b: Area = [x - 3, y - 12, x + widthAt(m, line, 12) + 3, y + 5];
      if (taken.some((t) => over(t, b)) || behind(b[0], b[1], b[3]) || !inSight(m, [(b[0] - m.tx) / kx, (b[1] - m.ty) / k, (b[2] - m.tx) / kx, (b[3] - m.ty) / k])) return false;
      taken.push(b);
      say(line, x, y, 12, 400, colour, room, alpha);
      if (id && far > 0.5) hit(id, (b[0] - m.tx) / kx, (b[1] - m.ty) / k, (b[2] - b[0]) / kx, (b[3] - b[1]) / k);
      return true;
    };
    // Its agents: a name, or how many they are, beside the uppermost dot.
    for (const c of m.chats) {
      const all = c.inside > 0.5 && c.vis > 0.3 ? c.agents.filter((a) => isLive(a) && a.app > 0.5 && !hidden(a)) : [];
      if (!all.length) continue;
      const { work, failed } = countOf(m, all);
      const words = all.length === 1 ? all[0]!.full : [work && `${plural(work, 'agent')} at work`, failed && (work ? `${failed} failed` : `${plural(failed, 'agent')} failed`)].filter(Boolean).join(', ');
      const own = all.filter((a) => a.sg > 0);
      const top = (own.length ? own : all).reduce((a, b) => (b.gy < a.gy ? b : a));
      const [x, y] = [Math.max(...(own.length ? own : all).filter((a) => (a.gy - top.gy) * k < 14).map((a) => X(a.gx))) + 9, Y(top.gy)];
      const crosses = ahead(c) > 0 && Math.abs(y - Y(c.y)) < 12; // the line to those it leads
      put(all.length === 1 ? all[0]!.id : null, words, x, (crosses ? Math.min(y, Y(c.y)) - 7 : y + 4), roomAt(x, crosses ? y - 7 : y + 4), work ? C.ink2 : C.failed, far * c.vis * lit(c.id));
    }
    // The last words of a talk: beside its line, or above it.
    for (const { t, way } of [...letters.lines].reverse()) {
      const last = lost.has(t.key) || (m.heard && isOnWay(m, t.key)) ? undefined : latest(t);
      if (!last || isBetween(m, t)) continue;
      const alpha = far * lit(t.key) * Math.min(t.a.vis, t.b.vis);
      const colour = t.now ? C.ink1 : C.ink2;
      const pieces1 = way.map((s) => [X(s[0]), Y(s[1]), X(s[6]), Y(s[7])] as const).sort((p, q) => Math.hypot(q[2] - q[0], q[3] - q[1]) - Math.hypot(p[2] - p[0], p[3] - p[1]));
      for (const [ax, ay, bx, by] of pieces1.slice(0, 3)) {
        const upright = Math.abs(ax - bx) < 2 && Math.abs(ay - by) >= 17;
        if (!upright && Math.abs(ay - by) > 2) continue;
        const [x, y] = upright ? [ax + 12, (ay + by) / 2 + 4] : [Math.min(ax, bx) + 12, ay - 6];
        if (put(t.key, clean(last.text), x, y, Math.min(upright ? 320 : Math.abs(bx - ax) - 28, roomAt(x, y)), colour, alpha)) break;
      }
    }
    // What he ordered goes first when the map gets smaller.
    const orders = far * orderIn;
    if (orders > 0.02)
      for (const c of m.chats) {
        const [part] = c.his && c.order && !c.group && !isOver(m, c) && !m.loud.has(c.id) && c.inside > 0.5 ? leadCurves(m, c).slice(-1) : [];
        if (!part || Math.abs(part[1] - part[7]) > 1) continue;
        const [x, y] = [X(part[0]) + 10, Y(part[7]) - 6];
        put(`you|${c.id}`, clean(c.order!.text), x, y, X(part[6]) - x - 10, C.ink2, orders * both(c.id, 'you') * c.vis);
      }
  }

  /* ---------- its agents ---------- */

  function mark(a: Agent): void {
    if (hidden(a)) return;
    const alpha = smooth(0.02, 0.2, a.app) * lit(a.id) * (isLive(a) ? 1 : a.chat.open) * a.chat.inside;
    if (isLive(a)) {
      if (a.st === 'failed' && a.chat.open > 0.5) {
        // A cross: who does not see red sees it too.
        dot(a.gx, a.gy, 6.5 * k, C.ground, alpha);
        g.globalAlpha = alpha;
        g.strokeStyle = C.failed;
        g.lineWidth = Math.max(1, 2 * k);
        g.beginPath();
        for (const d of [1, -1]) {
          g.moveTo(X(a.gx - 3.8), Y(a.gy - 3.8 * d));
          g.lineTo(X(a.gx + 3.8), Y(a.gy + 3.8 * d));
        }
        g.stroke();
        return;
      }
      const apart = (a.chat.open > 0.5 ? (a.chat.dots ?? 14) : 9) * k; // of two dots, in px
      const least = lerp(1.6, clamp(apart * 0.5, 1.6, 3), far);
      const r = lerp(3.4, calm(m, a.chat) ? Math.min(4.2, (a.chat.dots ?? 14) * 0.41) : 4.2, a.chat.open);
      dot(a.gx, a.gy, (r + lerp(1, 2, a.chat.open)) * k, C.ground, alpha);
      dot(a.gx, a.gy, Math.max(least, r * k), a.st === 'failed' ? C.failed : vendor(a.chat), alpha);
      if (isSilent(m, a)) dot(a.gx, a.gy, r * 0.55 * k, C.ground, alpha);
    } else if (a.st === 'done' && a.w! > 0.5) tick(a.gx, a.gy, 1, C.ink2, alpha);
    else dot(a.gx, a.gy, Math.max(1.3, 2.4 * k), C.ink3, alpha * 0.75);
  }
  // Which names stand when there is no room for all: what failed, who is silent, then in order.
  const rank = (a: Agent) => (a.st === 'failed' ? 0 : isSilent(m, a) ? 1 : isLive(a) ? 2 : 3);
  const taken = new Map<Agent[], number[]>(); // the heights where names stand, for each part of a wing
  // Folded: the dots, and how many they are.
  function folded(c: Chat): void {
    const alpha = c.vis * c.inside * near * (1 - c.open);
    const list = foldedWords(m, c);
    list.forEach((s, i) => {
      const colour = s.endsWith('failed') ? C.failed : s.endsWith('finished') ? C.ink3 : C.ink2;
      const lines = ahead(c) ? c.foldH + 20 : 5 - (list.length - 1) * 9;
      const [x, y] = [c.x + H + (ahead(c) ? 34 : c.foldW + 14), c.y + lines + i * 18 * Z];
      if (alpha > 0.5) clear(x, y - 12, width(m, s, small), 16); // a talk between others may come by
      text(s, x, y, small, 400, colour, 'left', alpha * lit(c.id));
    });
  }
  function wings(c: Chat): void {
    if (c.open < 0.98) folded(c);
    if (c.open < 0.02) return c.agents.forEach(mark);
    if (calm(m, c)) return dots(c);
    for (const sd of WINGS) {
      const pitch = sd === 'L' ? c.pL : c.pR;
      if (!pitch) continue;
      const seen = smooth(9.5, 11.5, pitch * k) * near * smooth(0.6, 1, c.open);
      const tight = pitch * k < 16.6;
      for (const hf of HALVES) {
        const on: number[] = [];
        const live = c[hf][sd].filter((a) => a.w! > 0.5 && a.app > 0.5);
        taken.set(c[hf][sd], on);
        if (!tight) on.push(...live.map((a) => a.y));
        else {
          for (const a of [...live].sort((a, b) => rank(a) - rank(b) || live.indexOf(a) - live.indexOf(b))) {
            const ok = on.every((y) => Math.abs(y - a.y) >= 16.6 / k);
            if (ok) on.push(a.y);
            a.nm ??= ok ? 1 : 0;
            if (Math.abs(a.nm - Number(ok)) > 0.01) m.moving = true;
            a.nm = lerp(a.nm, Number(ok), speed(8));
          }
        }
        for (const a of c[hf][sd]) {
          mark(a);
          if (!hidden(a)) wordsOf(c, a, sd, seen * (tight ? (a.nm ?? 1) : 1));
        }
      }
    }
    if (near > 0.02 && c.open > 0.98) {
      if (c.big && !c.few) bundles(c); // of all others who finished stands in the list, or in the count on the card
      if (c.groups.length) heads(c);
    }
  }
  // The words under him: where they stand, and where they end.
  const older = plural(m.older.length, 'older chat');
  const olderAt = { y: m.him.y + one(m, 'him-r') + OLDER, right: m.him.x + width(m, older, small) / 2 };
  function wordsOf(c: Chat, a: Agent, sd: 'L' | 'R', seen: number): void {
    const { sg } = a;
    const live = isLive(a);
    const x = a.x + sg * 14;
    const align = sg > 0 ? 'left' : 'right';
    const alpha = smooth(0.7, 1, a.app) * lit(a.id) * smooth(0.45, 0.9, a.w!) * seen * c.inside;
    hit(a.id, sg > 0 ? a.x - 8 : a.x - 312, a.y - Math.max(3.5, a.hp! / 2), 320, Math.max(7, a.hp!));
    if (alpha < 0.02) return;
    const quiet = isSilent(m, a);
    let [fact, more, colour] = ['', '', C.ink3];
    if (quiet) [fact, more, colour] = [`Silent for ${lasted(m.now - a.last!)}`, why(a), C.ink2];
    else if (a.st === 'work') more = !c.big || c.brief[sd] || k > 1.35 ? doing(a) : '';
    else if (a.st === 'done') fact = c.big || a.end === null ? '' : when(m, a.end);
    else [fact, colour] = [`${a.st === 'failed' ? 'Failed' : 'Stopped'}${a.end === null ? '' : ` ${when(m, a.end)}`}`, a.st === 'failed' ? C.failed : C.ink3];
    const u = live ? a.u! : 0;
    const weight = quiet ? 600 : 400;
    const lines = wrap(m, a.name, words, weight, a.nw, a.nl ?? 1);
    const apart = Math.abs(a.y - c.y);
    const span = c.ext[sd] - a.rx - 26 + (sg < 0 ? (apart > 80 ? 120 : apart > 40 ? 60 : 0) : 0);
    // Left of a wing the words under him may stand: what is said beside a name ends before them, whole or not at all.
    const roomAt = (y: number) => (sg < 0 && m.older.length && !slid && Math.abs(y - olderAt.y) < 17 ? Math.min(span, x - olderAt.right - 12) : span);
    const y = a.y - (lines.length - 1) * 8.5 + lerp(5, -3.5, u);
    const y2 = y + (lines.length - 1) * 17 * Z;
    unit(y - 11 * Z, y2 + (u > 0.4 ? 17 * Z : 0), x);
    if (!whole || lines.some((l) => sides && beside(X(x) - (sg < 0 ? width(m, l, words, weight) * k : 0), width(m, l, words, weight) * k))) return unit();
    lines.forEach((l, i) => text(l, x, y + i * 17 * Z, words, weight, !live ? C.ink3 : quiet || a.st === 'failed' || !c.big || isOn(a.id) ? C.ink : C.ink1, align, alpha));
    unit();
    const all = fact && more ? `${fact}${quiet ? '. ' : ' '}${more}` : fact || more;
    if (!all) return;
    const under = roomAt(y2 + 17 * Z);
    const brief = quiet ? lasted(m.now - a.last!) : '';
    const below = under === span ? wrap(m, all, small, 400, Math.max(180, under), 1)[0] : [all, brief].find((s) => width(m, s, small) <= under);
    if (u > 0.4) text(below, x, y2 + 17 * Z, small, 400, colour, align, alpha * smooth(0.4, 1, u));
    if (u >= 0.5) return;
    const w = width(m, lines.at(-1) ?? '', words, weight);
    const room = roomAt(y2);
    const left = room - w - 12;
    const wf = fact ? width(m, fact, small) : 0;
    const before = room < span;
    let s = width(m, all, small) <= left ? all : before ? '' : more && left >= 150 + wf ? (wrap(m, all, small, 400, left, 1)[0] ?? '') : fact && wf <= left + 64 ? fact : '';
    const x2 = x + sg * (w * (k < 0.97 ? 1.03 : 1) + 12 / Math.min(1, k));
    const fits = (t: string) => {
      const e = X(x2 + sg * width(m, t, small));
      return !m.auto || (e > 14 && e < rightOf(m) - 14);
    };
    if (quiet && u < 0.1 && (!s || !fits(s))) s = brief;
    if (before && width(m, s, small) > left) return;
    if (s && fits(s)) text(s, x2, y2, small, 400, colour, align, alpha * smooth(0.5, 0, u));
  }
  // Marks that lie close together: how many, in words.
  function bundles(c: Chat): void {
    const id = `done:${c.id}`;
    for (const sd of WINGS)
      for (const hf of HALVES) {
        const names = taken.get(c[hf][sd]) ?? [];
        let run: Agent[] = [];
        const end = () => {
          const [n, first, last] = [run.length, run[0], run.at(-1)];
          if (n > 2 && first && last) {
            const d = run.filter((q) => q.st === 'done').length;
            const s = [d && `${d} finished`, n > d && `${n - d} stopped`].filter(Boolean).join(', ');
            const { sg } = first;
            const x = sg > 0 ? Math.max(...run.map((q) => q.x)) : Math.min(...run.map((q) => q.x));
            const y = (first.y + last.y) / 2 + 4.5;
            const clear = names.every((n) => Math.abs(n + 5 - y) * k >= 16);
            if (clear) text(s, x + sg * 13, y, small, 400, isOn(id) ? C.ink : C.ink3, sg > 0 ? 'left' : 'right', near * lit(...run.map((q) => q.id)) * Math.min(...run.map((q) => 1 - q.w!)));
            hit(id, sg > 0 ? x + 6 : x - 126, y - 14, 120, 20);
          }
          run = [];
        };
        for (const a of c[hf][sd]) {
          if (a.app < 0.9 || a.hp! < 2) continue;
          const gone = !isLive(a) && a.w! < 0.5;
          if (!gone || a.head || (run[0] && run[0].indent !== a.indent)) end();
          if (gone) run.push(a);
        }
        end();
      }
  }
  // What a team is for, above the first one who stands there, and how far it is.
  function heads(c: Chat): void {
    const over = (a: Agent) => a.y - (a.app * a.hp!) / 2;
    // As much as there is room for, what matters first.
    const counts = (l: readonly Agent[], room: number) => {
      const n = countOf(m, l);
      const all = [n.work && `${n.work} at work`, n.failed && `${n.failed} failed`, n.done && c.big && !c.few && `${n.done} finished`, n.stopped && `${n.stopped} stopped`].filter(Boolean);
      while (all.length > 1 && width(m, all.join(', '), small) > room) all.pop();
      return all.join(', ');
    };
    const own = [...c.up.L, ...c.dn.L];
    const stands = (a: Agent) => a.app > 0.05 && !a.indent;
    const top = c.up.L.filter(stands).at(-1) ?? c.dn.L.find(stands);
    if (top) {
      const [x, y, s] = [top.x - 14, over(top) - 18, counts(own, 400)];
      const alpha = near * lit(...own.map((a) => a.id));
      const w = width(m, s, small);
      text(s, x, y, small, 400, C.ink3, 'right', alpha);
      text('Single agents', x - w - (k < 1 ? 16 : 12), y, words, 600, C.ink, 'right', alpha);
      c.headW = w + 16 + width(m, 'Single agents', words, 600);
    }
    for (const q of c.groups) {
      const l = q.list.filter((a) => a.app > 0.05);
      const a = q.up ? (l.filter((x) => x.half === 'up').at(-1) ?? (ahead(c) ? undefined : l[0])) : l[0]; // words stand on the line to those it leads
      if (!a) continue;
      const [x, y] = [a.x + 14, over(a) - (q.up ? 18 : 26)];
      const alpha = near * lit(...l.map((x) => x.id)) * Math.max(...l.map((x) => x.app));
      text(q.name, x, y, words, 600, C.ink, 'left', alpha);
      const x1 = x + width(m, q.name, words, 600) + 12;
      const room = (ahead(c) ? Math.min(...c.kids.map((o) => o.x), ...c.jobs.map((t) => t.x)) - H - wide(m, 'fork') : c.x + c.ext.R + 60) - x1 - 14;
      text(counts(l, room), x1, y, small, 400, C.ink3, 'left', alpha);
    }
  }

  // With many agents: dots, the words of those with news, and what each team is for.
  function dots(c: Chat): void {
    const q = reading(m) * Z;
    const P = c.dots!;
    const shows = near * smooth(0.6, 1, c.open) * c.inside;
    // Words that never grow into giant letters.
    const sized = (size: number) => Math.max(least, Math.min(grown(m, size) * k, size * 1.12));
    const note = (s: string, x: number, y: number, size: number, weight: number, colour: string, align: Align, alpha: number, over = 18) => {
      if (alpha <= 0.01 || !s || !shown(Y(y), sized(size)) || isUnder(X(x), Y(y) - sized(size))) return;
      g.globalAlpha = Math.min(1, alpha);
      g.font = font(sized(size), weight);
      g.fillStyle = colour;
      g.textAlign = align;
      if (behind(X(x) - (align === 'left' ? 0 : m.measure(s, g.font)), Y(y) - size - over, Y(y))) return; // a title goes with its count
      g.fillText(s, px(X(x)), px(Y(y)));
    };
    for (const a of c.agents) {
      if (hidden(a)) continue;
      mark(a);
      hit(a.id, a.gx - (a.sg > 0 ? 14 : 26), a.gy - P / 2, 40, P);
    }
    for (const a of c.agents) {
      const { note: w, sg } = a;
      if (!w || (a.na ?? 0) <= 0.02 || hidden(a)) continue;
      const alpha = a.na! * shows * lit(a.id);
      const align = sg > 0 ? 'left' : 'right';
      const [top, low] = [a.ny! - w.h / 2 - (w.still ? 2 * q : 0), a.ny! + w.h / 2];
      const x = c.x + sg * (c.bow.L - bend(m, c, a.spot?.half === 'up' ? Math.min(0, low) : Math.max(0, top)) + 26);
      const y = c.y + top + 14 * q;
      const long = sg > 0 && !sides ? 0 : Math.max(...w.lines.map((t) => widthAt(m, t, sized(w.still ? 13 : words), w.weight)), ...w.under.map((t) => widthAt(m, t, sized(small))));
      const left = X(x) - (sg > 0 ? 0 : long);
      if (behind(left, Y(c.y + top), Y(c.y + low)) || beside(left, long) || (loose && !stands(m, Y(c.y + top), Y(c.y + low - 3 * q)))) continue;
      // Its line runs on to its words.
      const [x0, x1, ym] = [a.gx + sg * 6.5, x - sg * 5, y - 4.6 * q];
      if (Math.abs(ym - a.gy) > 2.5 && alpha > 0.02) {
        g.globalAlpha = alpha * 0.45;
        g.strokeStyle = C.ink3;
        g.lineWidth = Math.min(k, 1.12);
        stroke([[x0, a.gy, lerp(x0, x1, 0.6), a.gy, lerp(x0, x1, 0.4), ym, x1, ym]]);
      }
      w.lines.forEach((t, i) => note(t, x, y + i * 19 * q, w.still ? 13 : words, w.weight, C[w.colour], align, alpha, 0));
      w.under.forEach((t, i) => note(t, x, y + ((w.lines.length - 1) * 19 + 17 * (i + 1)) * q, small, 400, C[w.underColour], align, alpha, 0));
      if (shows > 0.5) hit(a.id, sg > 0 ? x - 10 : x - 330 * q, c.y + top - 3, 340 * q, w.h + 6);
    }
    for (const p of c.parts) {
      if (p.goesOn || (p.there ?? 0) * c.titles! < 0.02) continue;
      const [up, sg] = [p.half === 'up', p.side === 'L' ? -1 : 1];
      const alpha = near * smooth(0.6, 1, c.open) * c.inside * p.there! * c.titles! * lit(...p.squad.list.map((a) => a.id));
      const align = sg > 0 ? 'left' : 'right';
      const lh = Math.max(20 * q, 16 / k);
      const y = c.y + (up ? -(p.head + 34 * Z) : p.head + 22 * Z);
      const x = c.x + sg * (c.bow.L - bend(m, c, up ? p.head : p.head + 30) + lerp(16, 26, c.flat ?? 0));
      const n = countOf(m, p.squad.list, p.squad.past);
      // Not "18 of 24": the engine forgets those that ended long ago, so nobody knows how many there were.
      const how = [n.work && `${n.work} at work`, n.failed && `${n.failed} failed`, n.done && !c.few && `${n.done} finished`, n.stopped && `${n.stopped} stopped`].filter(Boolean);
      // Nor over the line that goes down from him.
      const free = sg < 0 && !c.parent && m.roots.length > 1 ? x - m.him.x - one(m, 'him-r') - (m.roots.length > 3 ? 58 : wide(m, 'fork') + 14) : Infinity;
      while (how.length > 1 && width(m, how.join(', '), words) > Math.min(free, wide(m, 'note-w') + 10)) how.pop(); // the card has all of them
      unit(y - 16 * q, y + (up ? 20 * q : lh), x);
      note(p.squad.key, x, y - (up ? lh - 20 * q : 0), one(m, 'type-team'), 600, C.ink, align, alpha);
      note(how.join(', '), x, y + (up ? 20 * q : lh), words, 400, C.ink2, align, alpha);
      unit();
    }
  }

  /* ---------- what one points at says more, on the spot, and nothing moves for it ---------- */

  // The words of a talk that have no place beside its line, or not all of them.
  function tipOf(head: string, says: string, foot: string, [x0, y0]: readonly [number, number]): void {
    const rows = [
      ...wrapAt(m, head, 14, 500, 340, 2).map((s) => [s, 14, 500, 19, C.ink] as const),
      ...wrapAt(m, says, 14, 400, 340, 5).map((s) => [s, 14, 400, 20, C.ink2] as const),
      [foot, 13, 400, 18, C.ink3] as const,
    ];
    const w = Math.max(...rows.map(([s, size, weight]) => widthAt(m, s, size, weight))) + 28;
    const h = rows.reduce((n, r) => n + r[3], 22);
    const [sx, sy] = [X(x0), Y(y0)];
    const free = rightOf(m); // the side lies over the rest
    const whole = (x: number, y: number) => {
      const left = clamp(x, 8, Math.max(8, free - w - 8));
      const least = highest(m, left);
      return [left, clamp(y, least, Math.max(least, low(m) - h - 60))] as const;
    };
    // The buttons of a card lie over all that is drawn here, so no place on such a card: at the other side, else above or below it.
    const under = ([x, y]: readonly [number, number]) => m.chats.find((c) => (c.folded ? c.askF : c.askH) && x < X(c.x + half(m)) && x + w > X(c.x - half(m)) && y < Y(c.y + c.h! / 2) && y + h > Y(c.y - c.h! / 2));
    const [right, left] = [whole(sx + 14, sy - h / 2), whole(sx - 14 - w, sy - h / 2)];
    const first = sx + 14 + w > free - 8 ? left : right;
    const c = under(first);
    const spots = c ? [first, left, whole(sx + 14, Y(c.y - c.h! / 2) - 14 - h), whole(sx + 14, Y(c.y + c.h! / 2) + 14)] : [first];
    const [x, y] = spots.find((s) => !under(s)) ?? first;
    tipCard(x, y, w, h);
    let yy = y + 10;
    for (const [s, size, weight, high, colour] of rows) {
      g.font = font(size, weight);
      g.fillStyle = colour;
      g.fillText(s, Math.round(x + 14), Math.round((yy += high) - 5));
    }
  }
  function tipCard(x: number, y: number, w: number, h: number): void {
    g.globalAlpha = 1;
    g.fillStyle = C.card;
    g.beginPath();
    g.roundRect(x, y, w, h, 10);
    lift(true, 1);
    g.fill();
    lift(false);
    g.strokeStyle = C.edge;
    g.lineWidth = 1;
    g.stroke();
    g.textAlign = 'left';
  }
  function tip(): void {
    const talk = m.hov ? letters.tips.get(m.hov) : undefined;
    if (talk && !dragged && !said.some(({ block: b }) => b.of === m.hov && b.newest && b.whole && reads(b))) {
      const { t, last, at } = talk;
      return tipOf(`${short(last.from)} to ${short(last.to)}`, last.text, `${plural(t.count, 'message')}, ${t.owed ? since(m, t, last) : `the last at ${when(m, last.at)}`}`, at);
    }
    const order = m.hov ? letters.orders.get(m.hov) : undefined;
    const orderSpot = orderAt.get(m.hov ?? '');
    const his = order && orderOf(m, order.c);
    if (his && orderSpot && !dragged) return tipOf(`You to ${short(order.c)}`, his.text, when(m, his.at), orderSpot);
    const job = dragged ? undefined : trackAt(m, m.hov);
    if (job?.now && job.inside > 0.5) {
      const [name, says, branch] = [nameOf(job), doesOf(job), job.now.branch ?? ''];
      const st = wordOf(m, job);
      // Only when something of it is cut on the map.
      const cut = near < 0.5 || width(m, name, 16, 600) > 2 * H - 20 - width(m, st, small, 600) || width(m, says, words) > 2 * H - 6 || width(m, branch, small) > 2 * H - 22 - width(m, job.now.pull?.text ?? '', small);
      if (cut) return tipOf(name, says, [st, branch].filter(Boolean).join(' · '), [job.x + H, job.y]);
    }
    const a = m.hov ? m.byId.get(m.hov) : undefined;
    // From afar a card does not say all of it.
    if (a?.is === 'chat' && near < 0.5 && !dragged && a.inside > 0.5) return tipOf(titles.get(a.id) ?? a.name, sentenceOf(m, a).s, a.t.st.text, [a.x + H, a.y]);
    if (a?.is !== 'agent' || a.app < 0.5 || dragged || hidden(a)) return;
    const result = a.now.result ? clean(a.now.result) : '';
    const over = `${{ done: 'Finished', failed: 'Failed', stopped: 'Stopped', work: '' }[a.st]}${a.end === null ? '' : ` ${when(m, a.end)}`}`;
    const s = a.st !== 'work' ? `${over}${result ? `. ${result}` : ''}` : isSilent(m, a) ? `Silent for ${lasted(m.now - a.last!)}${why(a) ? `. ${why(a)}` : ''}` : doing(a) || a.now.step || `At work for ${lasted(m.now - a.born)}`;
    const name = wrapAt(m, a.full, 14, 500, 340, 3);
    const lines = wrapAt(m, s, 13, 400, 340, 3);
    const w = Math.max(...name.map((t) => widthAt(m, t, 14, 500)), ...lines.map((t) => widthAt(m, t, 13))) + 28;
    const h = name.length * 19 + lines.length * 18 + 20;
    const ox = X(a.gx) + a.sg * 14 * k - a.sg * 14;
    const [x, y] = [clamp(a.sg > 0 ? ox : ox - w, 8, Math.max(8, rightOf(m) - w - 12)), clamp(Y(a.gy) - 24, 8, Math.max(8, low(m) - h - 60))];
    tipCard(x, y, w, h);
    let yy = y + 10;
    g.fillStyle = C.ink;
    g.font = font(14, 500);
    for (const t of name) g.fillText(t, Math.round(x + 14), Math.round((yy += 19) - 5));
    g.fillStyle = isSilent(m, a) ? C.ink : C.ink2;
    g.font = font(13);
    for (const t of lines) g.fillText(t, Math.round(x + 14), Math.round((yy += 18) - 3));
  }

  g.setTransform(sharp, 0, 0, sharp, 0, 0);
  g.globalAlpha = 1;
  g.fillStyle = C.ground;
  g.fillRect(0, 0, m.VW, m.VH);
  g.textBaseline = 'alphabetic';
  g.lineCap = 'round';
  const letters = lettering(m);
  const said = shownNow(m, letters.blocks);
  const his = m.hisX === m.restX || rests(m) ? [] : m.roots.filter((c) => c.his && !m.loud.has(c.id)).map((c) => lineOf(c.id, leadCurves(m, c)));
  // Talks that have no line of their own: who of the two is led by the other one.
  const leds = new Map(letters.lines.flatMap(({ t, lead, hot }) => (lead && !t.now && !hot ? [[t.key, t.a === lead ? t.b : t.a] as const] : [])));
  const there = new Map<string, Box>();
  if (near > 0) for (const { block } of said) {
    const b = boxNow(block);
    if (b) there.set(block.id, b);
  }
  // What he can not read he can not press; the line itself he can.
  const reads = ({ id, after }: Shown['block']): boolean => near >= 0.5 && there.has(id) && (!after || there.has(after));
  const read = new Set(said.filter(({ block }) => reads(block)).map(({ block }) => block.of));
  const lost = new Set(letters.lines.filter(({ t }) => Math.max(t.a.inside, t.b.inside) < 0.5 || (leds.has(t.key) && isThere(leds.get(t.key)!, leadCurves(m, leds.get(t.key)!)) < 0.5)).map(({ t }) => t.key));
  const orderAt = new Map<string, readonly [number, number]>();
  for (const [id, { c, own }] of letters.orders) {
    const spot = c.inside >= 0.5 && isThere(c, leadCurves(m, c)) >= 0.5 ? seenOn(own, inWindow) : null;
    if (spot) orderAt.set(id, spot);
    else lost.add(id);
  }
  // From afar a line is still so wide to the pointer that he can point at it.
  const thin = far > 0.5 ? [Math.max(0, 7 / kx - 12), Math.max(0, 7 / k - 12)] as const : null;
  const widened = (h: (typeof m.hits)[number]): (typeof m.hits)[number] => (thin && m.talks.has(h[0]) ? [h[0], h[1] - thin[0], h[2] - thin[1], h[3] + 2 * thin[0], h[4] + 2 * thin[1]] : h);
  const layer = (hand: boolean): void => {
    onTop = hand;
    const of = <T,>(all: readonly T[], ids: (o: T) => (string | undefined)[]): readonly T[] => (m.hand.size ? all.filter((o) => ids(o).every((id) => id !== undefined && m.hand.has(id)) === hand) : all);
    const chats = of(m.chats, (c) => [c.id]);
    if (!hand) for (const f of m.frames) frameOf(f);
    if (!hand) for (const { at, x: [l, r] } of stuck) occupied.push([l, 0, r, at.end]);
    if (!hand) leads(); // a line never runs over a card, also not one between two that he holds
    for (const a of of(m.agents, (a) => [a.chat.id])) agentLine(a);
    if (!hand) for (const l of letters.lines) if (!m.heard || !isOnWay(m, l.t.key)) talkLine(l);
    if (!hand && m.heard) heardWays();
    if (!hand) for (const h of [...letters.rooms.filter(([id]) => read.has(id)), ...letters.hits, ...letters.levels.filter(([id]) => !read.has(id))]) (lost.has(h[0]) ? m.gone : m.hits).push(widened(h));
    for (const w of of(said, ({ block }) => block.who.map((c) => c.id))) letter(w);
    for (const f of of(m.far, (f) => [f.here.id])) beyond(f);
    if (!hand) trips();
    names(of(m.bunches, (b) => [BUNCH + b.id]));
    for (const t of of(m.jobs, (t) => [t.lead.id])) track(t);
    for (const c of chats) {
      gone = c.inside < 0.5;
      card(c);
    }
    for (const c of chats) {
      gone = c.inside < 0.5;
      cameOut(c);
      if (c.asked) asked(c);
      wings(c);
    }
    gone = false;
    if (!hand && m.frames.length) wordsBeside();
    if (!hand && far > 0.01) wordsBetween();
    if (!hand) stuck.forEach(stuckHead);
    if (!hand && (m.chats.length || m.older.length)) him();
  };
  layer(false);
  if (m.hand.size) layer(true);
  onTop = false;
  tip();
  g.globalAlpha = 1;
}
