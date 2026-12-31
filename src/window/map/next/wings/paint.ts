// Draws the map as it stands now (layout.ts), as one looks at it (camera.ts). Sizes are given for the map; no word gets smaller
// on the screen than --m-type-least. Colour says who it is; yellow only: waits for him; red only: failed.
import { signOf } from '../../../calm/parts';
import { farKey } from './beyond';
import type { Pen } from './changes';
import { OLDER_OF, countOf as countIn, isShown, isleOf, sizeOf, titleOf, withKids, type Isle } from './free';
import { isOn as isWithIt, isThereToPress, onIsle, smallHigh, type Related } from './focus';
import { foundPlace } from '../../../model';
import { usedAccount } from '../../../../shared/protocol';
import { LOOK } from '../../../both/words';
import { BUNCH, OLDER, howMany, isPair, type Bunch } from '../hands/places';
import { bend, reading } from './calm';
import { closed, closes, ends, farOut, highest, isCut, isLoose, isSeen, low, rests, rightOf, seat, stands } from './edge';
import { HALVES, WINGS, ahead, calm, clamp, countOf, isLive, isSilent, lerp, mix, one, smooth, talkOf, viewOf, wide, type Agent, type Chat, type Colour, type Far, type Model, type Msg, type Detail, type Step, type Talk } from './model';
import { agentCurve, at, forkX, half, jobCurves, lastBend, leadCurves, ownFrom, part, smallWay, tripCurves, type Curve } from './paths';
import { farWay, isOnWay, isWay, orderOf, waysOf } from './heard';
import { isBeside, lineOf, meets, over, seenOn, type Box } from './beside';
import { heldOf, piecesOf, question, sentenceOf, type Stands } from './pieces';
import { MORE, ROW, shownOf } from './questions';
import { headed, inSight, isHidden, lettering, ownPart, shownNow, thick, type Shown, type TalkLine } from './lettering';
import { roofOf } from './rows';
import { shortName } from '../../../components/icons';
import { CLOSE, GAP, LINE, BESIDE, DETAILS, apart as pitchAt, below as gapAt, hasName, ladderOf, lettersAt, nameAt, signAt, type Named } from './steps';
import { clean, cut as cutAt, farAt, font, grown, linesAt, width, widthAt, wrap, wrapAt } from './text';
import { foldedWords, RING } from './layout';
import { atWorkIn, branchOf, doesIn, doesOf, groundOf, nameOf, trackAt, wayOf, wordOf, type Track, type Way } from './tracks';
import { NOT_HEARD } from '../../../told';
import { calls, doing, lasted, latest, overWords, questionState, plural, short, since, TOLD, when, why } from './world';

const HELD = { done: 'over', open: 'still', failed: 'failed' } as const; // the signs of a task that rests (Model.signs)
const ORDERS = 0.44; // how small the map still shows what he ordered: that goes first
const MENDS = 0.83; // of the size at which all can be read: from there the names of jobs are written as near
export type Palette = Record<Colour, string> & { dark: boolean };
type Align = 'left' | 'right' | 'center';
const signs = new Map<string, Path2D>();

export function paint(m: Model, g: Pen, C: Palette, sharp: number, dragged: boolean): void {
  const { k } = m;
  const X = (x: number) => x * k + m.tx;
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
  const lit = (...ids: string[]) => (!onTop && m.joined && !ids.some((i) => m.joined!.has(i) || calls(m.byId.get(i))) ? one(m, 'dim-heard') : 1);
  const isles = !!m.isles;
  const seenOf = (c: Chat) => (isles ? c.vis : 1); // who hangs on a card goes with it when another task is on
  const hangs = (c: Chat) => (!isles ? 1 : c.parent ? c.parent.vis : (isleOf(m, c)?.seen ?? 1)); // and a line with what it comes from
  const inHand = (a: string, b: string) => m.hand.has(a) && m.hand.has(b);
  const both = (a: string, b: string) => (inHand(a, b) ? 1 : Math.min(lit(a), lit(b)));
  const open = trackAt(m, m.sel)?.id; // the line of the job that is open at the side
  const isOn = (id: string) => id === m.hov || id === m.sel || id === open;
  const speed = (rate: number) => (m.alive ? 1 - Math.exp(-m.dt * rate) : 1);
  // Words come and go in time once he crosses the size, not over a part of the zoom: wherever he stops they can be read, or are not there.
  const toward = (was: number, on: boolean): number => {
    const to = was + (Number(on) - was) * speed(16);
    if (was !== Number(on)) m.moving = m.turns = true; // also in the frame in which it ends: what goes by it is drawn once more
    return Math.abs(to - Number(on)) < 0.03 ? Number(on) : to;
  };
  m.turns = false;
  // A detail that comes from that size on, and goes at one that is a little smaller, so that nothing flickers there.
  const comes = (of: Record<string, Step>, id: string, size: number, gap = GAP): number => {
    const s = (of[id] ??= { on: k >= size, a: Number(k >= size) });
    s.on = k >= (m.alive && s.on ? size / gap : size);
    return (s.a = toward(s.a, s.on));
  };
  const readable = farAt(m);
  const near = (m.near = comes(m.steps, 'near', readable, CLOSE)); // 0: so far away that its letters can not be read
  const far = 1 - smooth(0.3, 0.62, near); // 1: then the same cards say less, in letters that keep their size
  const pieces = far > 0.01 ? piecesOf(m) : [];
  const held = heldOf(m, pieces);
  const titles = new Map(pieces.map((p) => [p.first.id, p.name])); // the first card of a piece has its name, those it leads their role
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
  const unit = (y0?: number, y1 = 0) => void (whole = y0 === undefined || !loose || stands(m, Y(y0), Y(y1), onCard));
  // y: of the window. x0, x1: at the sides only where the app shows it so; by hand he sees that a word goes on.
  const shown = (y: number, z: number) => whole && (!loose || stands(m, y - z * 0.75, y, onCard));
  const beside = (x0: number, long: number) => sides && (x0 < 4 || x0 + long > rightOf(m) - 4);

  /* ---------- tools ---------- */

  // The sentence at the top left has its own ground. Words that would be half behind it are left out; cards go under it.
  let onCard: Chat | null = null;
  const behind = (x0: number, y0: number, y1: number) => !onCard && x0 < m.top.right + 12 && y0 < m.top.bottom + 6 && y1 > 0;
  // px of the window: letters stay as large as one can read them, however small the map is
  const drawn = (size: number): number => Math.max(least, grown(m, size) * k);
  // How much of the map a word takes: a little farther out than its letters can be read it is drawn larger than the map.
  const spanOf = (s: string, size: number, weight = 400): number => (k < readable ? widthAt(m, s, drawn(size), weight) / k : width(m, s, size, weight));
  // Says whether it stands there.
  function text(s: string | undefined, x: number, y: number, size: number, weight: number, colour: string, align: Align, alpha: number): boolean {
    if (alpha <= 0.01 || !s) return false;
    const z = drawn(size);
    if (!shown(Y(y), z)) return false;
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
  const drawnLines: Curve[] = []; // of this picture, as long as words can stand beside them from afar
  function trace(l: readonly Curve[]): void {
    if (far > 0.01) drawnLines.push(...l);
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
    g.fillRect(X(x - 4), Y(y), (w + 8) * k, h * k);
  }
  function box(x: number, y: number, w: number, h: number, r: number): void {
    g.beginPath();
    g.roundRect(X(x), Y(y), w * k, h * k, r * k);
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
    let p = signs.get(d);
    if (!p) signs.set(d, (p = new Path2D(d)));
    if (line) g.stroke(p);
    else g.fill(p);
    g.restore();
  }

  // Words from afar, in letters that keep their size. x, y: px of the window.
  function put(s: string, x: number, y: number, size: number, weight: number, colour: string, alpha: number, align: Align = 'left'): void {
    if (alpha < 0.02 || !s || (loose && !stands(m, y - size, y, onCard))) return;
    g.globalAlpha = Math.min(1, alpha);
    g.font = font(size, weight);
    g.fillStyle = colour;
    g.textAlign = align;
    g.fillText(s, px(x), px(y));
  }
  // Who works: a dot in the colour of its model, in a soft ring. It is the sign of every page (calm/work.css), but on the map it does not breathe.
  function light(x: number, y: number, colour: string, alpha: number, q = 1): void {
    g.fillStyle = colour;
    for (const [r, a] of [[7.5, 0.28], [4, 1]] as const) {
      g.globalAlpha = alpha * a;
      g.beginPath();
      g.arc(x, y, r * q, 0, 7);
      g.fill();
    }
  }

  /* ---------- 1. who leads whom: calm and lasting ---------- */

  // Somebody of it works or asks, or somebody it leads.
  const goesOn = (c: Chat): boolean => !m.offline && (c.works || c.asks !== null || atWorkIn(m, c) || c.agents.some((a) => a.st === 'work') || c.kids.some(goesOn));
  // The task to which the card that he holds would go, when that is another one than its own.
  const goesTo = ((): Isle | null => {
    const c = m.isles && m.held ? m.byId.get(m.held.id) : undefined;
    return (c?.is === 'chat' && m.isles!.all.find((t) => t.id === m.held!.into && t !== isleOf(m, c) && !m.held!.over)) || null;
  })();
  function leads(): void {
    // One stroke for all that share a trunk, so that it is not darker than its branches.
    const sets = new Map<string, { alpha: number; ways: Curve[][]; colour?: string; on?: boolean }>();
    const own: { alpha: number; way: Curve[]; failed: boolean }[] = []; // to one that failed, or whose account is used up: behind the fork
    for (const c of m.chats) {
      if (m.held?.id === c.id && (goesTo || m.held.over)) continue;
      if ((!c.parent && !c.his) || m.loud.has(c.id) || (m.heard && isWay(m, c))) continue; // a talk now is the line itself
      const from = c.parent?.id ?? 'you';
      const way = leadCurves(m, c);
      const alpha = c.vis * hangs(c) * both(c.id, from) * isThere(c, way);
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
    g.globalAlpha = Math.min(1, hot ? 1 : quiet ? ink[1]! : live ? lerp(1, 1.4, far) * (dots ? lerp(ink[0]! * 0.8, 0.9, (a.na ?? 0) * a.chat.open) : ink[0]!) : (dots ? 0.4 : ink[2]!) * a.w! * a.chat.open) * lit(a.id) * a.chat.inside * seenOf(a.chat);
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
    const e = way.at(-1)!;
    const all = headed(way, w, k);
    const less = Math.min(1, (Math.hypot(e[6] - way[0]![0], e[7] - way[0]![1]) * 0.6) / all.long, lerp(1, 10 / (all.long * k), far)); // from afar no head is longer than 10 px, nor than its line
    const { line, ux, uy, long, high } = { ...all, long: all.long * less, high: all.high * less };
    g.lineCap = 'butt';
    stroke(line);
    g.lineCap = 'round';
    g.setLineDash([]); // the head is whole
    const [x, y] = [e[6] - ux * 1.5, e[7] - uy * 1.5];
    g.beginPath();
    g.moveTo(X(x), Y(y));
    g.lineTo(X(x - ux * long - uy * high), Y(y - uy * long + ux * high));
    g.lineTo(X(x - ux * long + uy * high), Y(y - uy * long - ux * high));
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
      const from = you!.x + R + 10 / k;
      if (of === 'you' && to !== undefined && who[0] === you!.on && from > b[0]) {
        b = [from, b[1], from + b[2] - b[0], b[3]];
        if (b[2] > to) return null;
      } else if (over(b, [-Infinity, you!.y - R, you!.x + R, you!.y + R], 4 / k)) return null;
    }
    // His lines came nearer to words that had their place before he moved the map.
    if (his.some((l) => meets(l, b, 4))) return null;
    return inSight(m, b) && hasLine(block) ? b : null;
  }
  function letter({ block: { id, of, who, right, rows, after }, a }: Shown): void {
    const b = there.get(id);
    if (!b || (after && !there.has(after))) return;
    const [c, d] = who;
    const alpha = near * a * (d ? lit(of) * Math.min(c.vis, d.vis) : c.vis * hangs(c) * both(c.id, 'you'));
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
    if (far > 0.01 && hasName(m, f.h)) {
      const size = lettersAt(m, k, words);
      put(cutAt(m, `${f.name}, ${f.project}`, size, 400, room * k), X(L), Y(y) + Math.min(47 * Z * k, f.h * k - 4), size, 400, C.ink2, alpha * far);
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
      if (ends.every((c) => c.inside < 0.5) || ends.some((c) => !isWithIt(m, c))) continue; // nor is its line there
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
    // From afar they stand clear of the line that goes down beside him.
    const few = `${m.older.length} older`;
    const fewX = m.roots.length > 3 ? Math.min(X(x), X(forkX(m)) - 5 - widthAt(m, few, 12) / 2) : X(x);
    if (m.older.length) hit('older', (lerp(fewX, X(x), near) - m.tx) / k - wide / 2 / k, lerp(Y(y) + Math.max(r * k, 17) + 13, Y(olderAt.y) - 4 * k, near) / k - m.ty / k - high / 2 / k, wide / k, high / k);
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
    put(few, fewX, Y(y) + Math.max(r * k, 17) + 17, 12, 400, isOn('older') ? C.ink : C.ink3, far * lit('older'), 'center');
  }

  /* ---------- the free map: the name of a task, where else he stands ---------- */

  interface Title {
    t: Isle;
    lines: string[];
    size: number;
    small: number;
    right: number;
    base: number; // of its last line
    count: string;
    older: string; // the part of it that opens the older ones
    asks: string;
    at: Area;
  }
  let titlesNow: Title[] | null = null;
  const isleTitles = (): Title[] => (titlesNow ??= (m.isles?.all ?? []).filter((t) => isShown(t) && t.at && t.seen > 0.02 && m.naming?.id !== t.id).map((t): Title => {
    const { x, y } = t.him;
    const [size, low] = [sizeOf(k), Math.max(least, small * k)];
    const right = X(x + one(m, 'him-r')) - Math.max(5, 10 * k);
    // As wide as near; from afar it goes on over free ground at its left, up to the next thing there.
    const beside = (o: { x: number; y: number; vis: number }, up: number, dn: number) => o.vis > 0.3 && o.x < x && o.y - up < y + 44 / k && o.y + dn > y - 34 / k;
    const next = Math.max(...m.chats.filter((c) => beside(c, c.h! / 2, c.h! / 2)).map((c) => X(c.x + H)), ...m.jobs.filter((j) => beside(j, 30, 40)).map((j) => X(j.x + H)), -Infinity);
    const free = right - next - 12;
    const lines = wrapAt(m, titleOf(t), size, 600, Math.max(232 * k, Math.min(240, free), 64), 2);
    const long = Math.max(...lines.map((s) => widthAt(m, s, size, 600)));
    const all = countIn(m, t);
    const count = [all.text, t.roots.length ? plural(t.roots.flatMap(withKids).length, 'chat') : ''].find((s) => widthAt(m, s, low) <= Math.max(free, long)) ?? '';
    const asks = near < 0.5 ? all.asks : '';
    const base = Y(y) + size * 0.34;
    const w = Math.max(long, widthAt(m, count, low), widthAt(m, asks, low));
    return {
      t, lines, size, small: low, right, base, count, asks, older: all.older && count.endsWith(all.older) ? all.older : '',
      at: [right - w, base - size - (lines.length - 1) * Math.round(size * 1.22), right, base + (count ? low * 1.75 : 4) + (asks ? low * 1.35 : 0)],
    };
  }));
  function isleNames(isles: readonly Isle[]): void {
    const r = one(m, 'him-r');
    for (const { t, lines, size, small: low, right, base, count, older, asks, at: [x0, top, , foot] } of isleTitles()) {
      if (!isles.includes(t)) continue;
      const id = BUNCH + t.id;
      const into = goesTo === t;
      const seen = t.seen * (m.heard ? lit(id, ...t.roots.map((c) => c.id)) : 1);
      g.globalAlpha = t.seen;
      g.fillStyle = C.ground;
      g.fillRect(x0 - 4, top - 2, right - x0 + 8, foot - top + 5);
      lines.forEach((s, i) => put(s, right, base - (lines.length - 1 - i) * Math.round(size * 1.22), size, t.other ? 400 : 600, t.other && !into ? C.ink2 : C.ink, seen, 'right'));
      if (isOn(id) || into) {
        const w = widthAt(m, lines.at(-1)!, size, t.other ? 400 : 600);
        g.fillRect(px(right - w), px(base) + 3, w, 1);
      }
      put(count, right, base + low * 1.6, low, 400, C.ink3, seen, 'right');
      if (asks) put(asks, right, base + low * (count ? 2.95 : 1.6), low, 400, C.waits, seen, 'right');
      const up = Math.min(top, base - 24); // the hand by which it is moved, however small the map is
      hit(id, (x0 - 8 - m.tx) / k, (up - 2 - m.ty) / k, (right - x0 + 14) / k, (foot + 4 - up) / k);
      if (older) {
        const [oldId, w] = [OLDER_OF + t.id, widthAt(m, older, low)];
        if (isOn(oldId)) put(older, right, base + low * 1.6, low, 400, C.ink, seen, 'right');
        hit(oldId, (right - w - 4 - m.tx) / k, (base + 4 - m.ty) / k, (w + 10) / k, (low * 1.6) / k);
      }
      if (t.roots.length || t.older.length || t.other || into) continue;
      const { x, y } = t.him;
      g.globalAlpha = 0.3 * seen;
      g.strokeStyle = C.ink;
      g.lineWidth = Math.max(1, one(m, 'line-lead') * k);
      g.setLineDash([4, 5]);
      stroke([[x + r, y, x + r + 20, y, x + r + 60, y, x + r + 80, y]]);
      g.setLineDash([]);
    }
  }
  // With one task alone: a chat of another one that talked with it. At its own place its card is as ever, with the name of its task over it;
  // else a small one stands for it, with their last words. A press on the name goes to that task.
  function related(q: Related): void {
    const [c, here] = [m.byId.get(q.id), m.byId.get(q.here)];
    const t = c?.is === 'chat' ? isleOf(m, c) : undefined;
    if (c?.is !== 'chat' || here?.is !== 'chat' || !t || q.a < 0.02) return;
    const size = Math.max(least, small * k);
    const name = BUNCH + t.id;
    if (q.own) {
      const [x, y, said] = [X(c.x + H) - 2, Y(c.y - c.h! / 2) - Math.max(7, 9 * k), cutAt(m, titleOf(t), size, 400, 2 * H * k)];
      const w = widthAt(m, said, size);
      put(said, x, y, size, 400, isOn(name) ? C.ink : C.ink3, q.a * c.vis, 'right');
      if (isOn(name)) g.fillRect(px(x - w), px(y) + 2, w, 1);
      if (!q.off) hit(name, (x - w - 4 - m.tx) / k, (y - size - 2 - m.ty) / k, (w + 8) / k, (size + 8) / k);
      return;
    }
    const [x, y, high, w] = [here.x + q.dx, here.y + q.dy, smallHigh(m), 2 * H - (q.direct ? 40 : 0)];
    const talk = talkOf(m, c, here);
    const last = talk && latest(talk);
    const alpha = q.a * here.vis;
    const way = smallWay(m, here, q, high);
    arrow(last?.from === c ? [...way].reverse().map((s): Curve => [s[6], s[7], s[4], s[5], s[2], s[3], s[0], s[1]]) : way, C.ink, alpha * inkLead, one(m, 'line-talk', 1), true);
    const [L, top] = [x - H, y - high / 2];
    box(L, top, w, high, one(m, 'card-r'));
    g.globalAlpha = alpha;
    g.fillStyle = C.ground;
    g.fill();
    g.strokeStyle = isOn(c.id) ? vendor(c) : C.edge;
    g.lineWidth = 1;
    g.stroke();
    const [pad, room] = [L + 18, w - 36];
    const less = Math.min(1, (small * k) / least); // small letters do not get smaller than that, so they need more room
    if (near > 0.5) {
      const time = last ? when(m, last.at) : '';
      const its = wrap(m, titleOf(t), small, 400, (room - 30) * less - width(m, time, small), 1)[0]!;
      sign(c, pad + 5.5, top + 20 * Z, 5.5, alpha);
      text(its, pad + 19, top + 24.5 * Z, small, 400, isOn(name) ? C.ink : C.ink3, 'left', alpha);
      if (isOn(name)) g.fillRect(X(pad + 19), px(Y(top + 24.5 * Z)) + 2, width(m, its, small) * k, 1);
      text(time, L + w - 18, top + 24.5 * Z, small, 400, C.ink3, 'right', alpha);
      text(wrap(m, c.name, words, 500, room, 1)[0], pad, top + 48 * Z, words, 500, C.ink1, 'left', alpha);
      text(wrap(m, last?.text ?? '', small, 400, room * less, 1)[0], pad, top + 70 * Z, small, 400, C.ink2, 'left', alpha);
    } else {
      const line = Y(top) + high * k * 0.38;
      put(cutAt(m, titleOf(t), size, 400, room * k), X(pad), line, size, 400, C.ink3, alpha);
      put(cutAt(m, c.name, size, 500, room * k), X(pad), line + size * 1.3, size, 500, C.ink1, alpha);
    }
    if (!q.off && q.a > 0.5) m.hits.push([c.id, L, top, w, high], [name, L, top, w, 32 * Z]);
  }
  // Where the card that he holds would belong.
  function wayTo(t: Isle): void {
    const c = m.byId.get(m.held!.id) as Chat;
    const [x0, y0, x1] = [t.him.x + one(m, 'him-r'), t.him.y, c.x - H];
    const mid = Math.max(40, Math.abs(x1 - x0) / 2);
    g.globalAlpha = 0.7;
    g.strokeStyle = C.ink;
    g.lineWidth = Math.max(1, 1.6 * k);
    g.setLineDash([5, 5]);
    stroke([[x0, y0, x0 + mid, y0, x1 - mid, c.y, x1, c.y]]);
    g.setLineDash([]);
    g.globalAlpha = 1;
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
      const next = Math.min(b.frame.x + Math.max(w, 260 / k), ...others.filter((c) => c.x - H > x + H && c.y - c.h! / 2 < top && c.y + c.h! / 2 > top - 31 / k).map((c) => c.x - H - 10 / k));
      const pair = isPair(b.id) && near > 0.5; // what the two do is never cut off by the question
      const s = wrapAt(m, b.name, size, 600, Math.floor((near < 0.5 ? next - x : 2 * H) * k - (pair ? 14 + widthAt(m, howMany(m, b), Math.max(least, grown(m, small) * k)) : 0)), 1)[0]!;
      const [sx, sy] = [X(x), Y(top) - Math.max(5, 14 * k)];
      const long = widthAt(m, s, size, 600);
      if (!shown(sy, size) || beside(sx, long)) continue;
      const few = Math.max(least, grown(m, small) * k);
      const count = howMany(m, b);
      const ends = long + 12 + widthAt(m, count, few);
      const both = near > 0.5 && !!count && (pair || s === b.name) && ends <= 2 * H * k + 1;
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
      hit(id, x - 8 / k, top - high / k, (all + 16) / k, high / k);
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
    else if (!opens) shape(is === 'asks' || is === 'failed' ? is : 'over', X(x1) - lerp(7 * k, 8, far), Y(y), lerp(r, clamp(4.4 + (k - 0.25) * 6, 4.4, 5.6), far), alpha * (is === 'asks' || is === 'failed' ? 1 : 0.9));
    // Its agents: the first one does the job, the others in the order in which they came.
    const all = t.now?.agents ?? [];
    const beads = all.length > MANY ? all.slice(0, MANY - 1) : all;
    const alpha1 = alpha * (1 - far);
    if (far > 0.01) fewWords(t, is, alpha * far);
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
        g.fillRect(X(x - 3), Y(y - 8 * Z), (width(m, s, small) + 6) * k, 16 * Z * k);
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
    text(wrap(m, nameOf(t), 16, 600, room - spanOf(st, small, 600) - 14, 1)[0], L, y - 14 * Z, 16, 600, C.ink, 'left', a);
    text(wrap(m, says, words, 400, room, 1)[0], L, y + 27 * Z, words, 400, opens || calls ? C.ink : C.ink2, 'left', a);
    const [pull, branch] = [t.now.pull?.text ?? '', branchOf(t)];
    text(pull, x1, y + 48 * Z, small, 400, t.now.job.pull?.state === 'open' ? C.ink1 : C.ink3, 'right', a);
    const left = room - 16 * Z - (pull ? width(m, pull, small) + 16 : 0);
    if (text(wrap(m, branch, small, 400, left, 1)[0], L + 16 * Z, y + 48 * Z, small, 400, C.ink3, 'left', a)) branchSign(X(L + 3), Y(y + 43.5 * Z), 1.05 * Z * k, C.ink3, a);
  }
  // From afar all of its agents are one sign at the beginning of its line, and what stands there near comes bit by bit. Its name stands at the
  // beginning above the line at every size, and goes on beyond the end of a short one where nothing stands.
  type Area = readonly [x0: number, y0: number, x1: number, y1: number]; // px of the window
  const labels: Area[] = [];
  let named: (typeof m.hits)[number][] = []; // where the names of jobs stand: larger than the line there, so they are pressed for themselves
  let cards: Area[] | null = null;
  const cardsNow = (): Area[] => (cards ??= m.chats.filter((c) => c.vis > 0.3).map((c): Area => [X(c.x - H), Y(c.y - c.h! / 2), X(c.x + H), Y(c.y + c.h! / 2)]));
  function fewWords(t: Track, is: Way, alpha: number): void {
    const [x0, x1, y, high] = [X(t.x - H), X(t.x + H), Y(t.y), Z * k];
    const [works, calls] = [is === 'works', is === 'asks' || is === 'failed'];
    const colour = works ? vendor(t.lead) : is === 'failed' ? C.failed : is === 'asks' ? C.waits : C.ink3;
    if (works) light(x0 + 5, y, colour, alpha);
    else dot(t.x - H + 5 / k, t.y, 3.4, colour, alpha);
    if (loose && !stands(m, y - 20, y + 8)) return;
    const near1 = k >= readable * MENDS;
    const [weight, size] = [near1 && t.now ? 600 : works || calls ? 600 : 400, lettersAt(m, k, t.now ? 16 : words)];
    const left = x0 + Math.max(6 * k, 15 - 9 * smooth(readable * 0.75, readable, k));
    const base = y - Math.max(7.5, (t.now ? 14 : 12) * high);
    const name = nameOf(t);
    const long = widthAt(m, name, size, weight);
    // No word stands on a card, on the line above it or on the name of another one.
    const [top, step] = [base - size * 0.72, (t.now ? 116 : 92) * high];
    const at = [...cardsNow(), ...isleTitles().map((q): Area => [q.at[0] - 6, q.at[1], q.at[2], q.at[3]])].filter((b) => b[1] < base + 5 && b[3] > top - 3 && b[2] > left - 6);
    if (step < size * 0.72 + 12 || at.some((b) => b[0] < left + 24)) return;
    const end = Math.min(rightOf(m) - 12, ...at.map((b) => b[0] - 6));
    // Its state in words where its whole name has room beside it.
    const st = wordOf(m, t);
    const stSize = lettersAt(m, k, small);
    const stLong = widthAt(m, st, stSize, calls ? 600 : 400);
    const stated = st ? comes(t.steps, 'state', Math.min(readable, (GAP * k * (left - x0 + long + 14 + stLong)) / (x1 - x0))) : 0;
    const shown = cutAt(m, name, size, weight, t.steps.state?.on ? x1 - stLong - 14 - left : end - left);
    put(shown, left, base, size, weight, weight === 600 ? C.ink : C.ink2, alpha);
    const wide = widthAt(m, shown, size, weight) + 6;
    labels.push([left - 3, top - 2, left - 3 + wide, base + 4]);
    if (t.inside >= 0.5) named.push([t.id, (left - 3 - m.tx) / k, (top - 2 - m.ty) / k, wide / k, (base + 6 - top) / k]);
    put(st, x1, base - high, stSize, calls ? 600 : 400, calls ? colour : C.ink3, alpha * stated, 'right');
    const does = comes(t.steps, 'does', Math.max(readable * 0.56, (size * 1.5 + LINE + 12) / ((t.now ? 116 : 92) * Z)));
    const under = y + Math.max(15, (t.now ? 27 : 25) * high);
    const [doesSize, says] = [lettersAt(m, k, t.now ? words : small), doesOf(t)];
    if (says) put(cutAt(m, says, doesSize, 400, x1 - left), left, under, doesSize, 400, near1 && (works || calls) ? C.ink : C.ink2, alpha * does);
    if (does) labels.push([left - 3, under - 11, x1, under + 4]);
    const branch = branchOf(t);
    const rest = comes(t.steps, 'branch', readable * 0.93);
    if (rest < 0.02 || !t.now) return;
    const pull = t.now.pull?.text ?? '';
    const last = y + 48 * high;
    put(pull, x1, last, stSize, 400, t.now.job.pull?.state === 'open' ? C.ink1 : C.ink3, alpha * rest, 'right');
    const free = x1 - left - 16 * high - (pull ? widthAt(m, pull, stSize) + 14 : 0);
    if (!branch || free < 40) return;
    put(cutAt(m, branch, stSize, 400, free), left + 16 * high, last, stSize, 400, C.ink3, alpha * rest);
    branchSign(left + 3 * k, y + 43.5 * high, 1.05 * high, C.ink3, alpha * rest);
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
    const r = one(m, 'card-r');
    // From afar who is idle steps back.
    const [works, needs] = [!m.offline && (c.works || c.agents.some((a) => a.st === 'work')), asks || t.st.k === 'failed'];
    if ((m.heard || far > 0) && alpha > 0.05) {
      // Who stepped back is still a card: no line shows through it.
      g.globalAlpha = c.vis * c.inside;
      g.fillStyle = C.ground;
      box(cx, cy, cx1 - cx, cy1 - cy, r);
      g.fill();
    }
    g.globalAlpha = alpha * (works || needs ? 1 : lerp(1, 0.55, far));
    g.fillStyle = C.card;
    box(cx, cy, cx1 - cx, cy1 - cy, r);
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
      const out = 4 / k;
      g.strokeStyle = vendor(c);
      g.lineWidth = 1.6;
      box(cx - out, cy - out, cx1 - cx + 2 * out, cy1 - cy + 2 * out, r + out);
      g.stroke();
    }
    g.globalAlpha = alpha;
    if (gone) hit(c.id, x, y, 2 * H, h);
    else hit(c.id, cx, cy, cx1 - cx, cy1 - cy);
    // The words of one that stepped back stay as strong as they are today in such a case: 4.5:1.
    const strong = m.heard && lit(c.id) < 1 ? (alpha * one(m, 'dim')) / one(m, 'dim-heard') : alpha;
    const pad = one(m, 'card-pad');
    const [L, R] = [x + pad, x + 2 * H - pad];
    /* ---------- how much of it stands there at this size (steps.ts) ---------- */
    const open = !asks && !!question(m, c); // it ended with a question to him
    const [strength, name] = [works || needs ? 600 : open ? 500 : 400, c.builds || titles.get(c.id) || (c.now.taskId ? c.role : c.name)];
    const brief = briefly(c, works, needs);
    const word = m.heard?.words.get(c.id);
    const sentence = () => (word ? { s: word.short, is: 'works' as const } : sentenceOf(m, c));
    const isNear = k > readable * CLOSE && !!c.ladder && DETAILS.every((id) => c.steps[id]!.a === 1); // nothing of it can come or go here
    const ladder = isNear ? c.ladder! : ladderOf(m, c, name, strength, brief, () => !!sentence().s);
    const step = (id: Detail) => (isNear ? 1 : comes(c.steps, id, ladder[id], ladder.gaps[id] ?? GAP));
    const [stateA, rowA, accountA, nameA, footA, allA] = [step('state'), step('row'), step('account'), step('name'), step('foot'), step('all')];
    const a = allA * strong;
    const lined = isNear ? [] : ladder.says.map((at, i) => comes(c.steps, `says${i}`, at));
    const afar: Named | null = rowA < 1 || nameA < 1 || allA < 1 ? nameAt(m, h, k, name, strength) : null; // null: all of it stands as near
    // The sign of how it stands is at its corner at every size, and grows with the words beside it once the map draws those larger.
    const loud = t.st.k === 'limit' || t.st.k === 'silent'; // it stands still, but nothing failed
    const [glows, Q] = [works && !needs && !open && !loud, Math.max(1, drawn(small) / 12)];
    const [left, right, top, mark] = [X(L), X(R), Y(y) + (afar?.y ?? 0), Y(y) + signAt(h, k) - 4.5 * (Q - 1)];
    c.wordy = hasName(m, h, m.alive && c.wordy ? k * GAP : k);
    if (!c.wordy) {
      // So small that no word has room: only who needs him or works says so.
      if (works || needs || open) stateSign(right - 5, mark, c, glows, strong, Q);
      return;
    }

    const said = t.say.join(' ');
    if (c.words !== said) {
      c.words = said;
      c.fresh = m.alive ? 0 : 1;
    }
    if (c.fresh < 1) {
      const isSeen = a > 0.01 && X(cx) < m.VW && X(cx1) > 0 && Y(cy) < m.VH && Y(cy1) > 0; // from afar they are not drawn at all
      c.fresh = isSeen ? Math.min(1, c.fresh + m.dt * 3) : 1;
      if (isSeen) m.moving = true;
    }
    let yy = y + 33;
    g.save();
    box(cx, cy, cx1 - cx, cy1 - cy, r);
    g.clip();
    /* ---------- its first row: whose it is, and how it stands ---------- */
    const stateColour = asks ? C.waits : t.st.k === 'failed' ? C.failed : loud ? C.ink : works ? C.ink : C.ink3;
    if (!loose || stands(m, mark - 5 * Q, mark + 5 * Q, c)) stateSign(right - 5 * Q, mark, c, glows, strong, Q);
    const W = R - (16 * Q) / k; // the words beside it end here
    put(brief, right - 16 * Q, mark + 4.5 * Q, lettersAt(m, k, small), works || needs || loud ? 600 : 400, stateColour, strong * stateA * (1 - rowA), 'right');
    const isTight = drawn(small) > grown(m, small) * k; // its letters are larger than the map draws them
    unit(yy - 11, yy);
    const begins = L + Math.max(20, 15 / k);
    if (whole) sign(c, L + Math.max(6.5, 5 / k), yy - Math.max(4.5, isTight ? 4.2 / k : 0), Math.max(6.5, 5 / k), strong * accountA);
    // Where it runs when that is outside the app, unless that stands in place of an account nobody knows, and for whom it works.
    const by = c.parent ? short(c.parent, c) : c.by;
    // A long time does not lie on the account; the card says it below.
    const long = (s: string, w: number) => widthAt(m, s, drawn(small), w) / k;
    const most = (s: string, w: number) => Math.max(width(m, s, small, w), long(s, w));
    const cut = (s: string, w: number, room: number) => (long(s, w) <= room ? s : room > 0 ? wrapAt(m, s, drawn(small), w, Math.floor(room * k), 1)[0]! : '');
    const room = W - begins;
    const full = room - 8 - long(c.account, 500); // beside its account
    const wl = word ? long(word.short, 600) + 16 : 0;
    const st = word ? (long(t.st.text, 600) + wl <= full - 4 ? t.st.text : asks || t.st.k === 'failed' || t.st.k === 'limit' || t.st.k === 'silent' ? (t.st.short ?? t.st.text) : '') : most(t.st.text, 600) <= full ? t.st.text : isTight && most(t.st.short ?? t.st.text, 600) > full ? brief : wrap(m, t.st.short ?? t.st.text, small, 600, full, 1)[0]!;
    // What it heard and that it needs him stand whole as long as they can; its account gives way, its sign says whose model it is.
    const heardOf = word && cut(word.short, 600, room - (st ? long(st, 600) + 16 : 0));
    const isRow = c.steps.row!.on;
    const beyond = !isRow ? long(brief, 600) + 6 / k : heardOf === undefined ? 0 : long(heardOf, 600) + (st ? long(st, 600) + 16 : 0) + 12;
    const account = !beyond ? c.account : ([c.account, ...(isRow ? [shortName({ id: '', name: c.account })] : [])].find((s) => long(s, 500) <= room - beyond) ?? '');
    text(account, begins, yy, small, 500, vendor(c), 'left', strong * accountA);
    const x1 = begins + 8 + long(account, 500);
    const place = usedAccount(c.now) && (c.now.found || c.now.openElsewhere) ? `in ${foundPlace(c.now)}` : '';
    const beside = [place && by ? `${place}, for ${by}` : '', place, by ? `for ${by}` : ''].find((s) => s && most(s, 400) <= W - wl - most(st, 600) - 16 - x1);
    const rowed = strong * rowA;
    text(beside, x1, yy, small, 400, C.ink2, 'left', rowed);
    text(st, W, yy, small, asks || t.st.k === 'failed' || loud ? 600 : 400, asks ? C.waits : t.st.k === 'failed' ? C.failed : loud ? C.ink : C.ink3, 'right', rowed);
    if (word) {
      const weight = asks || t.st.k === 'failed' || loud ? 600 : 400;
      const x2 = st ? W - long(st, weight) - 8 : W;
      if (st) text('·', x2, yy, small, 400, C.ink3, 'center', rowed);
      text(heardOf, st ? x2 - 8 : W, yy, small, word.strong ? 600 : 400, word.strong ? C.ink : C.ink2, 'right', rowed);
    }
    /* ---------- its name: at every size in the same place ---------- */
    afar?.lines.forEach((s, i) => put(s, left, top + i * afar.step, afar.size, strength, works || needs || open ? C.ink : C.ink2, strong * (1 - nameA)));
    yy += 6;
    unit(yy + 10 * Z, yy + t.name.length * 24 * Z);
    const titled = one(m, 'type-name');
    const isFull = drawn(titled) <= grown(m, titled) * k; // else its letters are larger than the map draws them, so less has room
    for (const s of isFull ? t.name : linesAt(m, t.name.join(' '), drawn(titled), 600, Math.floor(right - left), t.name.length)) text(s, L, (yy += 24 * Z), titled, 600, C.ink, 'left', strong * nameA);
    unit();
    /* ---------- what it says: in one sentence from afar, then all of it ---------- */
    if (afar && allA < 0.99) {
      const { s, is } = sentence();
      const size = lettersAt(m, k, words);
      // Below its name, and it goes down with that when all of it needs another line.
      const from = Y(y) + lerp(afar.y + (afar.lines.length - 1) * afar.step, (39 + t.name.length * 24 * Z) * k, nameA) + gapAt(m, k);
      const colour = is === 'failed' ? C.failed : asks || word?.strong ? C.ink : works || needs || open || word ? C.ink1 : C.ink3;
      const count = ladder.says.filter((_, i) => c.steps[`says${i}`]!.on || lined[i]! > 0.02).length;
      const lines = s && count ? linesAt(m, s, size, 400, Math.floor(right - left), count) : [];
      lines.forEach((l, i) => put(l, left, from + i * pitchAt(m, k), size, 400, colour, (strong - a) * lined[i]! * (word ? 1 - rowA : 1)));
    }
    for (const s of c.shut?.about ?? t.about) text(s, L, (yy += (c.builds ? 23 : 20) * Z), words, c.builds ? 500 : 400, c.builds ? C.ink : C.ink2, 'left', a);
    yy = y + 47 + (t.name.length * 24 + t.about.length * (c.builds ? 23 : 20)) * Z;
    c.askY = yy + t.say.length * 21 * Z + 14 - c.y;
    const say = c.shut?.say ?? c.begins ?? t.say;
    unit(yy + 7 * Z, yy + say.length * 21 * Z);
    if (t.told) notHeard(c, say, L, R, yy, a * c.fresh);
    else for (const s of say) text(s, L, (yy += 21 * Z), words, c.shut?.weight ?? (asks && !c.folded ? 500 : 400), c.shut && t.st.k === 'failed' ? C.failed : t.st.k === 'rests' ? C.ink2 : C.ink, 'left', a * c.fresh);
    unit();
    if (c.shut) return g.restore(); // nothing hangs below its last line
    text(t.end, L, y + h - 20, small, 400, C.ink3, 'left', strong * footA);
    let fx = L;
    for (const f of t.foot) {
      const weight = f.is === 'work' ? 600 : 400;
      const [id, fy, w] = [`done:${c.id}`, y + h - 20 - (t.end ? 24 * Z : 0), isTight ? most(f.text, weight) : width(m, f.text, small, weight)];
      text(f.text, fx, fy, small, weight, f.is === 'work' ? vendor(c) : f.is === 'failed' ? C.failed : f.opens && isOn(id) ? C.ink : C.ink3, 'left', strong * footA);
      if (f.opens && footA > 0.5) hit(id, fx - 8, fy - 19, w + 16, 27 * Z);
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
    if (alpha > 0.5) hit(id, x0 - 6, y + 3 * Z, x1 - x0 + 12, say.length * 21 * Z + 4);
  }
  // How it stands, in the fewest words.
  function briefly(c: Chat, works: boolean, loud: boolean): string {
    const { st } = c.t;
    if (loud) return st.short ?? st.text;
    return works && st.k !== 'silent' && st.k !== 'limit' ? 'At work' : st.text.startsWith('Waits') ? 'Waits' : (st.short ?? st.text).replace('Finished ', '');
  }

  /* ---------- the signs from afar ---------- */

  // How a chat stands, as on every page. at: it works, and nothing of it needs him. q: so many times as large as the smallest one.
  function stateSign(x: number, y: number, c: Chat, at: boolean, alpha: number, q: number): void {
    const { st } = c.t;
    if (c.asks !== null || st.k === 'failed') return shape(c.asks !== null ? 'asks' : 'failed', x, y, 5.6 * q, alpha);
    if (question(m, c)) return put('?', x, y + 5 * q, 14 * q, 600, C.waits, alpha, 'center');
    if (at) return light(x, y, vendor(c), alpha, q);
    if (st.k === 'limit' || st.k === 'silent') return shape('still', x, y, 6 * q, alpha);
    if (st.k !== 'rests' || m.offline) return;
    if (st.text.startsWith('Finished')) return shape(HELD[held.get(c) ?? 'done'], x, y, (held.get(c) === 'open' ? 6 : 5) * q, alpha, true); // the circle is drawn smaller than it is told
    if (!st.text.startsWith('Waits')) return shape('rests', x, y, 5 * q, alpha);
    g.globalAlpha = alpha;
    g.fillStyle = C.ink3;
    for (const d of [-1, 1]) g.fillRect(x + (d * 2.4 - 1) * q, y - 3.5 * q, 2 * q, 7 * q);
  }
  // x, y, r: px of the window. quiet: in the grey of the tick, whichever it is. bar: at the end of the line of a job that ended without a report, never the tick.
  function shape(is: Exclude<Stands, 'works' | 'ended'> | 'bar', x: number, y: number, r: number, alpha: number, quiet = false): void {
    const way = (all: readonly (readonly [number, number])[]) => all.forEach(([dx, dy], i) => (i ? g.lineTo(x + dx * r, y + dy * r) : g.moveTo(x + dx * r, y + dy * r)));
    g.globalAlpha = alpha;
    g.fillStyle = g.strokeStyle = quiet ? (near > 0.5 ? C.ink2 : C.ink3) : is === 'asks' ? C.waits : is === 'failed' ? C.failed : is === 'still' ? C.ink : is === 'bar' ? C.ink2 : near > 0.5 ? C.ink2 : C.ink3;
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
      const room = Math.min(2 * H - 100, R - L - 14 - Math.max(0, ...all.map((s) => spanOf(when(m, s.at), small)))); // the time beside them may have its day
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
      unit(y - 12 * Z, y + ((lines.length - 1) * 20 + 17) * Z);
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
      unit(y - 12 * Z, y + 19 * Z);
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

  const ROOM = 100; // px: a line with less than that has no word on it
  /* ---------- from afar: the words between the cards, one line each, where nothing else stands ---------- */

  function wordsBetween(): void {
    const taken: Area[] = [...cardsNow().map(([x0, y0, x1, y1]): Area => [x0 - 4, y0 - 3, x1 + 4, y1 + 3]), ...labels, ...isleTitles().map((q): Area => [q.at[0] - 8, q.at[1], q.at[2] + 4, q.at[3]]), ...m.jobs.map((t): Area => [X(t.x - H) - 4, Y(t.y) - 8, X(t.x + H) + 4, Y(t.y) + 8])];
    const right = rightOf(m) - 12;
    // Up to the next thing at that height.
    const roomAt = (x: number, y: number) => Math.min(right, ...taken.filter((b) => b[0] > x && b[1] < y + 5 && b[3] > y - 12).map((b) => b[0] - 6)) - x;
    // whole: not cut. Says whether it stands there.
    const lay = (key: string, id: string | null, words: string, x: number, y: number, room: number, colour: string, alpha: number, whole = false): boolean => {
      const step = m.steps[key];
      const least = step?.on ? 60 : 65;
      const line = words && (whole ? widthAt(m, words, 12) + (step?.on ? 0 : 5) <= room : room >= least) ? cutAt(m, words, 12, 400, room) : '';
      const b: Area = [x - 3, y - 12, x + widthAt(m, line, 12) + 3, y + 5];
      const on = !!line && !taken.some((t) => over(t, b)) && !behind(b[0], b[1], b[3]) && inSight(m, [(b[0] - m.tx) / k, (b[1] - m.ty) / k, (b[2] - m.tx) / k, (b[3] - m.ty) / k]);
      if (!on) {
        delete m.steps[key];
        return false;
      }
      const s = (m.steps[key] ??= { on, a: m.alive ? 0 : 1 });
      s.a = toward(s.a, true);
      taken.push(b);
      put(line, x, y, 12, 400, colour, alpha * s.a);
      if (id && far > 0.5) hit(id, (b[0] - m.tx) / k, (b[1] - m.ty) / k, (b[2] - b[0]) / k, (b[3] - b[1]) / k);
      return true;
    };
    // The lines of this picture by height, each in every strip of the window through which it goes. at: where it lies, px of the window.
    const STRIP = 48; // px
    let strips: { s: Curve; at: Area }[][] | null = null;
    const linesAt = (y: number): readonly { s: Curve; at: Area }[] => {
      if (!strips) {
        strips = [];
        for (const s of drawnLines) {
          const at: Area = [X(Math.min(s[0], s[2], s[4], s[6])), Y(Math.min(s[1], s[3], s[5], s[7])), X(Math.max(s[0], s[2], s[4], s[6])), Y(Math.max(s[1], s[3], s[5], s[7]))];
          if (at[2] < 0 || at[0] > right) continue;
          for (let n = Math.max(0, Math.floor((at[1] - 5) / STRIP)); n <= Math.min(m.VH, at[3] + 12) / STRIP; n++) (strips[n] ??= []).push({ s, at });
        }
      }
      return strips[Math.floor(y / STRIP)] ?? [];
    };
    // From where to where a line runs behind words at that height, in px of the window. null: it does not come there.
    const behindWords = (s: Curve, y: number): readonly [number, number] | null => {
      const [top, low] = [y - 12, y + 5];
      let [lo, hi, x0, y0] = [Infinity, -Infinity, X(s[0]), Y(s[1])];
      for (let i = 1; i <= 24; i++) {
        const [u, v] = [i / 24, 1 - i / 24];
        const [a, b, c, d] = [v * v * v, 3 * v * v * u, 3 * v * u * u, u * u * u];
        const [x1, y1] = [X(a * s[0] + b * s[2] + c * s[4] + d * s[6]), Y(a * s[1] + b * s[3] + c * s[5] + d * s[7])];
        if (Math.max(y0, y1) >= top && Math.min(y0, y1) <= low)
          for (const edge of [top, low]) {
            const x = y1 === y0 ? (edge === top ? x0 : x1) : lerp(x0, x1, clamp((edge - y0) / (y1 - y0)));
            [lo, hi] = [Math.min(lo, x), Math.max(hi, x)];
          }
        [x0, y0] = [x1, y1];
      }
      return hi < lo ? null : [lo, hi];
    };
    // Where words begin so that no line runs through them, and how much room they have there, up to the next line or the end. Where a line
    // leaves less room than they need they begin behind it, but at most so many px (off) farther: else they would stand at something else.
    const between = (x: number, y: number, end: number, off = Infinity, need = 60): [x: number, room: number] => {
      const most = x + off;
      const all: (readonly [number, number])[] = [];
      for (const { s, at } of linesAt(y)) {
        if (at[2] <= x - 6 || at[0] >= end || at[1] > y + 5 || at[3] < y - 12) continue;
        // One that lies flat or stands upright is there from its one end to the other.
        const own = at[3] - at[1] < 1 || at[2] - at[0] < 1 ? ([at[0], at[2]] as const) : behindWords(s, y);
        if (own) all.push(own);
      }
      for (const [lo, hi] of all.sort((p, q) => p[0] - q[0])) {
        if (hi <= x - 6 || lo >= end) continue;
        if (lo - 6 - x >= need) return [x, Math.min(lo - 6 - x, roomAt(x, y))];
        x = hi + 12;
        if (x > most) return [x, 0];
      }
      return [x, Math.min(end - x, roomAt(x, y))];
    };
    // Its agents: a name, or how many they are, beside the uppermost dot.
    for (const c of m.chats) {
      const all = c.inside > 0.5 && c.vis > 0.3 ? c.agents.filter((a) => isLive(a) && a.app > 0.5 && !hidden(a)) : [];
      if (!all.length) continue;
      const { work, failed } = countOf(m, all);
      const counts = [work && `${plural(work, 'agent')} at work`, failed && (work ? `${failed} failed` : `${plural(failed, 'agent')} failed`)].filter(Boolean).join(', ');
      const own = all.filter((a) => a.sg > 0);
      const top = (own.length ? own : all).reduce((a, b) => (b.gy < a.gy ? b : a));
      const [x0, y] = [Math.max(...(own.length ? own : all).filter((a) => (a.gy - top.gy) * k < 14).map((a) => X(a.gx))) + 9, Y(top.gy)];
      const crosses = ahead(c) > 0 && Math.abs(y - Y(c.y)) < 12; // the line to those it leads
      const [ty, colour, alpha] = [crosses ? Math.min(y, Y(c.y)) - 7 : y + 4, work ? C.ink2 : C.failed, far * c.vis * lit(c.id)];
      // Above that line they end where it turns to the first of those.
      const turns = crosses ? [...c.kids.map((o) => leadCurves(m, o)), ...c.jobs.map((t) => jobCurves(m, t))].flatMap((way) => way.filter((p) => p[7] < p[1] - 1).map((p) => X(p[0]))) : [];
      const few = plural(all.length, 'agent');
      const [x, room] = between(x0, ty, Math.min(right, ...turns), 80, all.length > 1 ? widthAt(m, few, 12) : undefined);
      if (all.length === 1) lay(`of ${c.id}`, all[0]!.id, all[0]!.full, x, ty, room, colour, alpha);
      else lay(`of ${c.id}`, null, counts, x, ty, room, colour, alpha, true) || lay(`all ${c.id}`, null, few, x, ty, room, colour, alpha, true);
    }
    // The last words of a talk: beside its line where that is farthest out, or above it.
    for (const { t, way } of [...letters.lines].reverse()) {
      const last = lost.has(t.key) || (m.heard && isOnWay(m, t.key)) ? undefined : latest(t);
      if (!last) continue;
      const alpha = far * lit(t.key) * Math.min(t.a.vis, t.b.vis);
      const colour = t.now ? C.ink1 : C.ink2;
      const pieces1 = way.map((s) => [X(s[0]), Y(s[1]), X(s[6]), Y(s[7]), s] as const).sort((p, q) => Math.hypot(q[2] - q[0], q[3] - q[1]) - Math.hypot(p[2] - p[0], p[3] - p[1]));
      for (const [ax, ay, bx, by, s] of pieces1.slice(0, 3)) {
        const upright = Math.abs(ax - bx) < 2 && Math.abs(ay - by) >= 17;
        if (!upright && Math.abs(ay - by) > 2) continue;
        const y = upright ? (ay + by) / 2 + 4 : ay - 6;
        const from = (upright ? (behindWords(s, y)?.[1] ?? ax) : Math.min(ax, bx)) + 12;
        const [x, room] = between(from, y, upright ? from + 320 : Math.max(ax, bx) - 16, upright ? 0 : Infinity);
        if (lay(`talk ${t.key}`, t.key, clean(last.text), x, y, room, colour, alpha)) break;
      }
    }
    // What he ordered goes first when the map gets smaller.
    const [his] = m.chats.flatMap((c) => (c.his && c.order ? leadCurves(m, c).slice(-1) : []));
    const orders = his && far > 0 ? far * comes(m.steps, 'orders', Math.max(ORDERS, ROOM / Math.max(1, his[6] - his[0]))) : 0;
    if (orders > 0.02)
      for (const c of m.chats) {
        const [part] = c.his && c.order && !m.loud.has(c.id) && c.inside > 0.5 ? leadCurves(m, c).slice(-1) : [];
        if (!part || Math.abs(part[1] - part[7]) > 1) continue;
        const y = Y(part[7]) - 6;
        const [x, room] = between(X(part[0]) + 10, y, X(part[6]) - 10);
        lay(`you ${c.id}`, `you|${c.id}`, clean(c.order!.text), x, y, room, C.ink2, orders * both(c.id, 'you') * c.vis * hangs(c));
      }
  }

  /* ---------- its agents ---------- */

  function mark(a: Agent): void {
    if (hidden(a)) return;
    const alpha = smooth(0.02, 0.2, a.app) * lit(a.id) * (isLive(a) ? 1 : a.chat.open) * a.chat.inside * seenOf(a.chat);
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
    const alpha = smooth(0.7, 1, a.app) * lit(a.id) * smooth(0.45, 0.9, a.w!) * seen * c.inside * seenOf(c);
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
    const roomAt = (y: number) => (sg < 0 && !m.isles && m.older.length && !slid && Math.abs(y - olderAt.y) < 17 ? Math.min(span, x - olderAt.right - 12) : span);
    const y = a.y - (lines.length - 1) * 8.5 + lerp(5, -3.5, u);
    const y2 = y + (lines.length - 1) * 17 * Z;
    unit(y - 11 * Z, y2 + (u > 0.4 ? 17 * Z : 0));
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
            if (clear) text(s, x + sg * 13, y, small, 400, isOn(id) ? C.ink : C.ink3, sg > 0 ? 'left' : 'right', near * seenOf(c) * lit(...run.map((q) => q.id)) * Math.min(...run.map((q) => 1 - q.w!)));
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
      const alpha = near * seenOf(c) * lit(...own.map((a) => a.id));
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
      const alpha = near * seenOf(c) * lit(...l.map((x) => x.id)) * Math.max(...l.map((x) => x.app));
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
    const shows = near * smooth(0.6, 1, c.open) * c.inside * seenOf(c);
    // Words that never grow into giant letters.
    const sized = (size: number) => Math.max(least, Math.min(grown(m, size) * k, size * 1.12));
    const note = (s: string, x: number, y: number, size: number, weight: number, colour: string, align: Align, alpha: number, over = 18) => {
      if (alpha <= 0.01 || !s || !shown(Y(y), sized(size))) return;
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
      const alpha = near * smooth(0.6, 1, c.open) * c.inside * seenOf(c) * p.there! * c.titles! * lit(...p.squad.list.map((a) => a.id));
      const align = sg > 0 ? 'left' : 'right';
      const lh = Math.max(20 * q, 16 / k);
      const y = c.y + (up ? -(p.head + 34 * Z) : p.head + 22 * Z);
      const x = c.x + sg * (c.bow.L - bend(m, c, up ? p.head : p.head + 30) + lerp(16, 26, c.flat ?? 0));
      const n = countOf(m, p.squad.list, p.squad.past);
      // Not "18 of 24": the engine forgets those that ended long ago, so nobody knows how many there were.
      const how = [n.work && `${n.work} at work`, n.failed && `${n.failed} failed`, n.done && !c.few && `${n.done} finished`, n.stopped && `${n.stopped} stopped`].filter(Boolean);
      // Nor over the line that goes down from him.
      const free = sg < 0 && !c.parent && !m.isles && m.roots.length > 1 ? x - m.him.x - one(m, 'him-r') - (m.roots.length > 3 ? 58 : wide(m, 'fork') + 14) : Infinity;
      while (how.length > 1 && width(m, how.join(', '), words) > Math.min(free, wide(m, 'note-w') + 10)) how.pop(); // the card has all of them
      unit(y - 16 * q, y + (up ? 20 * q : lh));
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
    if (a?.is === 'chat' && (a.steps.all?.a ?? 0) < 0.5 && !dragged && a.inside > 0.5) return tipOf(titles.get(a.id) ?? a.name, sentenceOf(m, a).s, a.t.st.text, [a.x + H, a.y]);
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
  g.lineJoin = 'round';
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
  const thin = far > 0.5 ? Math.max(0, 7 / k - 12) : 0;
  const widened = (h: (typeof m.hits)[number]): (typeof m.hits)[number] => (thin && m.talks.has(h[0]) ? [h[0], h[1] - thin, h[2] - thin, h[3] + 2 * thin, h[4] + 2 * thin] : h);
  const layer = (hand: boolean): void => {
    onTop = hand;
    const of = <T,>(all: readonly T[], ids: (o: T) => (string | undefined)[]): readonly T[] => (m.hand.size ? all.filter((o) => ids(o).every((id) => id !== undefined && m.hand.has(id)) === hand) : all);
    const chats = of(m.chats, (c) => [c.id]);
    if (!hand) leads(); // a line never runs over a card, also not one between two that he holds
    for (const a of of(m.agents, (a) => [a.chat.id])) agentLine(a);
    if (!hand) for (const l of letters.lines) if (!m.heard || !isOnWay(m, l.t.key)) talkLine(l);
    if (!hand && m.heard) heardWays();
    if (!hand) for (const h of [...letters.rooms.filter(([id]) => read.has(id)), ...letters.hits, ...letters.levels.filter(([id]) => !read.has(id))]) (lost.has(h[0]) ? m.gone : m.hits).push(widened(h));
    for (const w of of(said, ({ block }) => block.who.map((c) => c.id))) letter(w);
    for (const f of of(m.far, (f) => [f.here.id])) beyond(f);
    if (!hand) trips();
    names(of(m.bunches, (b) => [BUNCH + b.id]));
    if (hand && goesTo) wayTo(goesTo);
    if (m.isles) isleNames(of(m.isles.all, (t) => [BUNCH + t.id]));
    named = [];
    for (const t of of(m.jobs, (t) => [t.lead.id])) track(t);
    m.hits.push(...named); // over the line of every job, and under the cards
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
    if (!hand && far > 0.01) wordsBetween();
    if (!hand && (m.chats.length || m.older.length) && !m.isles) him();
  };
  layer(false);
  if (onIsle(m)) [m.hits, m.gone] = [m.hits, m.gone].map((all) => all.filter(([id]) => isThereToPress(m, id))) as [Model['hits'], Model['hits']];
  for (const q of m.related) related(q);
  if (m.hand.size) layer(true);
  onTop = false;
  tip();
  g.globalAlpha = 1;
}
