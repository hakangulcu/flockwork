import { describe, expect, it } from 'vitest';
import type { Chat, ChatAgent } from '../../shared/protocol';
import { AGENTS_FOOT, FOLD_H, FOLD_W, W, chooseLayout, crosses, ends, fitTransform, pairs, placeMap, reveal, routeMap, type Board, type Box, type Layout, type MapChat, type MapInput, type MapMsg, type Pt } from './layout';
import { trayOf, type Tray } from './tray';

// The map area of a 1440 x 900 window with the tree on the left and the Messages log open.
const AREA = { width: 1194, height: 676 };

const chat = (id: string, parent: string | null = null, task: string | null = null): MapChat => ({ id, project: 'p', task, parent, foot: 0 });
const input = (chats: MapChat[], tasks: string[] = []): MapInput => ({
  view: 'p',
  projects: [{ id: 'p' }],
  tasks: tasks.map((id) => ({ id, project: 'p' })),
  chats,
  suggested: [],
});
let order = 0;
const msg = (a: string, b: string, lw = 160): MapMsg => ({
  id: `m${++order}`,
  a,
  b,
  order,
  lw,
});
const lay = (i: MapInput, msgs: MapMsg[] = []) => chooseLayout(i, pairs(i, msgs), AREA);

const inside = (r: { x: number; y: number; w: number; h: number }, p: Pt) => p[0] > r.x && p[0] < r.x + r.w && p[1] > r.y && p[1] < r.y + r.h;
const cuts = (p: Pt, q: Pt, r: Box) => Math.min(p[0], q[0]) < r.x + r.w && Math.max(p[0], q[0]) > r.x && Math.min(p[1], q[1]) < r.y + r.h && Math.max(p[1], q[1]) > r.y;
const onLine = (pts: Pt[], c: Pt) =>
  pts.slice(1).some((q, i) => {
    const p = pts[i]!;
    return c[0] >= Math.min(p[0], q[0]) - 1 && c[0] <= Math.max(p[0], q[0]) + 1 && c[1] >= Math.min(p[1], q[1]) - 1 && c[1] <= Math.max(p[1], q[1]) + 1;
  });

// What the map must never draw: overlapping cards, a line through a card it does not connect,
// a label off its own line or over a card, a task header or another label.
function expectClean(L: Layout, i: MapInput) {
  const boxes = Object.entries(L.pos);
  for (const [n, [ka, a]] of boxes.entries())
    for (const [kb, b] of boxes.slice(n + 1)) {
      const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h + (a.foot ?? 0) <= b.y || b.y + b.h + (b.foot ?? 0) <= a.y;
      expect(apart, `${ka} and ${kb} overlap`).toBe(true);
    }
  const crossed = (pts: Pt[], own: string[]) =>
    boxes.filter(([k, b]) => !own.includes(k) && pts.slice(1).some((q, n) => cuts(pts[n]!, q, { ...b, h: b.h + (b.foot ?? 0) }))).map(([k]) => k);
  const folded = new Set(i.folded ?? []);
  const endOf = (c: MapChat) => (c.task && folded.has(c.task) ? 'task:' + c.task : c.id);
  const byId = new Map(i.chats.map((c) => [c.id, c]));
  const seenBoss = new Set<string>();
  let n = 0;
  for (const c of i.chats) {
    const p = c.parent ? byId.get(c.parent) : undefined;
    if (!p) continue;
    const from = endOf(p);
    const to = endOf(c);
    if (from === to || seenBoss.has(`${from}>${to}`) || !L.pos[from] || !L.pos[to]) continue;
    seenBoss.add(`${from}>${to}`);
    const boss = L.boss[n++]!;
    expect(crossed(boss, [to, from]), `line ${from} to ${to}`).toEqual([]);
    const { x, y, w, h, foot = 0 } = L.pos[from]!;
    expect(crosses(boss, [{ x: x + 1, y: y + h, w: w - 2, h: foot - 1 }]), `line ${from} to ${to} over the agents of ${from}`).toBe(false);
  }
  expect(L.boss).toHaveLength(n);
  const labels: { k: string; x: number; y: number; w: number; h: number }[] = [];
  for (const r of L.rs) {
    expect(crossed(r.pts, [r.p.from, r.p.to]), `line ${r.p.k}`).toEqual([]);
    for (const k of [r.p.from, r.p.to])
      expect(
        r.pts.slice(1).some((q, n) =>
          cuts(r.pts[n]!, q, {
            x: L.pos[k]!.x + 1,
            y: L.pos[k]!.y + 1,
            w: L.pos[k]!.w - 2,
            h: L.pos[k]!.h + (L.pos[k]!.foot ?? 0) - 2,
          }),
        ),
        `line ${r.p.k} back through ${k}`,
      ).toBe(false);
    expect(onLine(r.pts, [r.px, r.py]), `label of ${r.p.k} sits on its line`).toBe(true);
    const box = {
      k: r.p.k,
      x: r.px - r.lw / 2,
      y: r.py - 10.5,
      w: r.lw,
      h: 21,
    };
    const heads = L.regs.filter((g) => !g.folded).map((g) => ({ ...g, h: 34 }));
    for (const [k, b] of [...boxes, ...heads.map((h) => [h.t, h] as const)])
      expect(
        cuts([box.x, box.y], [box.x + box.w, box.y + box.h], {
          ...b,
          h: b.h + ((b as Box).foot ?? 0),
        }),
        `label of ${r.p.k} over ${k}`,
      ).toBe(false);
    for (const o of labels) expect(cuts([box.x, box.y], [box.x + box.w, box.y + box.h], o), `labels ${r.p.k} and ${o.k}`).toBe(false);
    labels.push(box);
  }
  expect(byId.size).toBe(i.chats.length);
}

// A small, seeded random number source, so a failing map can be drawn again.
function rng(seed: number) {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

const agent = (id: string, parentId: string | null = null, state: ChatAgent['state'] = 'working'): ChatAgent => ({ id, parentId, callId: id, name: id, kind: '', state, step: null, startedAt: '', endedAt: null });
const withAgents = (agents: ChatAgent[], state: Chat['state'] = 'working') => ({ id: 'c', state, agents }) as Chat;
const many = (n: number, parentId: string | null = null, state?: ChatAgent['state']) => Array.from({ length: n }, (_, k) => agent(`${parentId ?? 'a'}.${k}`, parentId, state));

// A chat with 1 to 50 agents, each started by the chat or by one before it.
function randomChat(r: () => number): Chat {
  const agents: ChatAgent[] = [];
  const n = 1 + Math.floor(r() * (r() < 0.6 ? 6 : 50));
  for (let k = 0; k < n; k++) agents.push(agent(`s${k}`, k && r() < 0.6 ? `s${Math.floor(r() * k)}` : null, (['working', 'done', 'failed'] as const)[Math.floor(r() * 3)]));
  return withAgents(agents, r() < 0.7 ? 'working' : 'idle');
}

// A map like the ones people make: shared chats and tasks, masters with helpers, masters that staff a task,
// asks between peers, a loop of masters after a hand-over, a chat in another project, a suggested task.
function randomMap(seed: number, size?: number): { i: MapInput; msgs: MapMsg[] } {
  const r = rng(seed);
  const pick = <T>(l: T[]): T => l[Math.floor(r() * l.length)]!;
  const n = size ?? 2 + Math.floor(r() * 39);
  const tasks = Array.from({ length: size ? 3 + Math.floor(r() * 6) : Math.floor(r() * 4) }, (_, k) => `t${k}`);
  const chats: MapChat[] = [];
  for (let k = 0; k < n; k++) {
    const task = tasks.length && r() < 0.5 ? pick(tasks) : null;
    let parent: string | null = null;
    if (chats.length && r() < 0.65) {
      const same = chats.filter((c) => c.task === task);
      parent = (same.length && r() < 0.75 ? pick(same) : pick(chats)).id;
    }
    chats.push({
      id: `c${k}`,
      project: 'p',
      task,
      parent,
      foot: r() < 0.35 ? trayOf(randomChat(r))!.room : 0,
    });
  }
  if (n > 2 && r() < 0.2) {
    const a = pick(chats);
    const b = pick(chats.filter((c) => c !== a));
    a.parent = b.id;
    b.parent = a.id;
  }
  if (r() < 0.2)
    chats.push({
      id: 'q1',
      project: 'q',
      task: null,
      parent: null,
      foot: 0,
    });
  const msgs: MapMsg[] = [];
  for (let k = Math.floor(r() * 14); k > 0; k--) {
    const a = pick(chats);
    const x = r();
    const sibs = chats.filter((c) => c !== a && c.parent && c.parent === a.parent);
    const b = x < 0.35 && a.parent ? chats.find((c) => c.id === a.parent)! : x < 0.6 && sibs.length ? pick(sibs) : pick(chats.filter((c) => c !== a));
    msgs.push(msg(a.id, b.id, 60 + Math.floor(r() * 170)));
  }
  const i: MapInput = {
    view: 'p',
    projects: [{ id: 'p' }, { id: 'q' }],
    tasks: tasks.map((id) => ({ id, project: 'p' })),
    chats,
    suggested: r() < 0.15 ? [{ id: 's1', project: 'p' }] : [],
  };
  return { i, msgs };
}

const fit = (L: Layout) => Math.min(1, (AREA.width - 48) / L.w, (AREA.height - 76) / L.h);

describe('map layout', () => {
  it('draws one chat on its own', () => {
    const i = input([chat('a')]);
    const L = lay(i);
    expect(Object.keys(L.pos)).toEqual(['a']);
    expect(L.boss).toEqual([]);
    expect(fit(L)).toBe(1);
  });

  it("puts a master's chats side by side under it, not under each other", () => {
    const i = input([chat('m'), chat('work', 'm'), chat('personal', 'm')]);
    const L = lay(i, [msg('m', 'work'), msg('m', 'personal'), msg('personal', 'm')]);
    const { m, work, personal } = L.pos as Record<string, Box>;
    expect(work!.y).toBe(personal!.y);
    expect(work!.y).toBeGreaterThan(m!.y + m!.h);
    expect(m!.x + m!.w / 2).toBeCloseTo((work!.x + personal!.x + personal!.w) / 2);
    expectClean(L, i);
  });

  it('keeps chats that run their own helpers apart: every tree on its own, lone chats beside them', () => {
    const i = input([chat('a'), chat('a1', 'a'), chat('a2', 'a'), chat('b'), chat('b1', 'b'), chat('lone')]);
    const L = lay(i, [msg('a', 'a1'), msg('b1', 'b'), msg('a1', 'b1'), msg('lone', 'a2')]);
    const span = (ids: string[]) => {
      const bs = ids.map((id) => L.pos[id]!);
      return {
        x: Math.min(...bs.map((b) => b.x)),
        y: Math.min(...bs.map((b) => b.y)),
        w: 0,
        h: 0,
        x2: Math.max(...bs.map((b) => b.x + b.w)),
        y2: Math.max(...bs.map((b) => b.y + b.h)),
      };
    };
    const A = span(['a', 'a1', 'a2']);
    const B = span(['b', 'b1']);
    expect(A.x2 <= B.x || B.x2 <= A.x || A.y2 <= B.y || B.y2 <= A.y).toBe(true);
    expectClean(L, i);
  });

  it('fits a master with 8 helpers among 15 chats in the window, shared or in a task, with no line through another card', () => {
    const fits: number[] = [];
    for (const task of [null, 't']) {
      const helpers = Array.from({ length: 8 }, (_, n) => chat(`h${n}`, 'master', task));
      const others = ['x1', 'x2', 'x3', 'x4', 'x5', 'x6'].map((id) => chat(id, null, task));
      const i = input([chat('master', null, task), ...helpers, ...others], task ? [task] : []);
      const msgs = [
        ...helpers.flatMap((h) => [msg('master', h.id), msg(h.id, 'master')]),
        msg('x1', 'x2'),
        msg('x2', 'x3'),
        msg('x3', 'x1'),
        msg('h6', 'master'),
        msg('master', 'h7'),
        msg('x4', 'h1'),
      ];
      const L = lay(i, msgs);
      expect(Object.keys(L.pos)).toHaveLength(15);
      expect(fit(L), task ? 'in a task' : 'shared').toBeGreaterThanOrEqual(0.74);
      expect(fitTransform(L, AREA).scale).toBeCloseTo(fit(L));
      // The Fit button with the side panel over the map: all of it in the area left.
      const narrow = { width: AREA.width - 372, height: AREA.height };
      const f = fitTransform(L, narrow, true);
      expect(L.x0 * f.scale + f.tx).toBeGreaterThanOrEqual(0);
      expect((L.x0 + L.w) * f.scale + f.tx).toBeLessThanOrEqual(narrow.width);
      expectClean(L, i);
      fits.push(fit(L));
    }
    expect(fits[1]).toBeGreaterThan(fits[0]! - 0.05);
  });

  it('keeps the label of an ask between two helpers off their cards', () => {
    for (const lone of [false, true]) {
      const i = input([chat('m'), chat('a', 'm'), chat('b', 'm'), ...(lone ? [chat('z')] : [])]);
      const L = lay(i, [msg('m', 'a'), msg('m', 'b'), msg('a', 'b'), ...(lone ? [msg('b', 'z')] : [])]);
      expectClean(L, i);
    }
  });

  it('draws any realistic map without a line through another card or a label over a card', () => {
    const bad: string[] = [];
    for (let seed = 1; seed <= 500; seed++) {
      const { i, msgs } = randomMap(seed);
      try {
        expectClean(lay(i, msgs), i);
      } catch (e) {
        bad.push(`seed ${seed}: ${(e as Error).message.split('\n')[0]}`);
      }
    }
    expect(bad.slice(0, 8), `${bad.length} of 500 maps`).toEqual([]);
  }, 120_000);

  it('lays out 300 chats in 100 ms, and routes a new message in 16 ms', () => {
    const times: string[] = [];
    for (const n of [100, 200, 300]) {
      const { i, msgs } = randomMap(n * 7, n);
      // The best of some runs, in the processor's time: the limit is for the code, not for how busy the machine is.
      const spent = () => ((t) => (t.user + t.system) / 1_000)(process.cpuUsage());
      const best = (f: () => void) => Math.min(...Array.from({ length: 10 }, () => ((t) => (f(), spent() - t))(spent())));
      const full = best(() => lay(i, msgs));
      const board = placeMap(i, AREA);
      const more = [...msgs, msg(i.chats[3]!.id, i.chats[n - 2]!.id)];
      const ms = best(() => routeMap(i, board, pairs(i, more)));
      times.push(`${n} chats (${Object.keys(board.pos).length} cards, ${board.regs.length} tasks): layout ${full.toFixed(1)} ms, new message ${ms.toFixed(1)} ms`);
      if (n === 300) {
        expect(full, times.join('; ')).toBeLessThan(100);
        expect(ms, times.join('; ')).toBeLessThan(16);
      }
    }
    console.log(times.join('\n'));
  }, 60_000);

  it('lays out a three-level tree in a task and as shared chats', () => {
    for (const task of ['t', null]) {
      const i = input(
        [chat('lead', null, task), chat('ui', 'lead', task), chat('api', 'lead', task), chat('ui-tests', 'ui', task), chat('ui-copy', 'ui', task), chat('api-db', 'api', task)],
        task ? [task] : [],
      );
      const L = lay(i, [msg('lead', 'ui'), msg('ui', 'ui-tests'), msg('ui-copy', 'ui'), msg('api-db', 'lead'), msg('ui-tests', 'api-db'), msg('ui', 'api')]);
      const p = L.pos as Record<string, Box>;
      expect(p.lead!.y).toBeLessThan(p.ui!.y);
      expect(p.ui!.y).toBe(p.api!.y);
      expect(p.ui!.y).toBeLessThan(p['ui-tests']!.y);
      expect(p['ui-tests']!.y).toBe(p['ui-copy']!.y);
      // ui's chats sit under ui, api's under api
      const under = (k: string, b: string) => inside({ x: p[b]!.x - 200, y: 0, w: p[b]!.w + 400, h: 1e5 }, [p[k]!.x + p[k]!.w / 2, 1]);
      expect(under('ui-tests', 'ui') && under('ui-copy', 'ui') && under('api-db', 'api')).toBe(true);
      expect(p['ui-copy']!.x).toBeLessThan(p['api-db']!.x);
      if (task) expect(L.regs).toHaveLength(1);
      expectClean(L, i);
    }
  });
});

describe('a map laid out before', () => {
  const moved = (a: Board, b: Board) => Object.keys(a.pos).filter((k) => b.pos[k] && (a.pos[k]!.x !== b.pos[k]!.x || a.pos[k]!.y !== b.pos[k]!.y));
  const helpers = (n: number) => Array.from({ length: n }, (_, k) => chat(`h${k}`, 'lead'));
  const lone = (n: number) => Array.from({ length: n }, (_, k) => chat(`x${k}`));
  const before = input([chat('lead'), ...helpers(4), chat('boss'), chat('b1', 'boss'), ...lone(5)]);
  const board = placeMap(before, AREA);

  it('moves no card when agents come and go under a chat, and none when a new chat stands on its own', () => {
    const agents = { ...before, chats: before.chats.map((c, n) => ({ ...c, foot: n % 2 ? AGENTS_FOOT : 0 })) };
    expect(moved(board, placeMap(agents, AREA))).toEqual([]);
    expect(moved(board, placeMap(agents, AREA, board.kept))).toEqual([]);
    const more = { ...before, chats: [...before.chats, chat('new')] };
    const next = placeMap(more, AREA, board.kept);
    expect(next.pos.new).toBeDefined();
    expect(moved(board, next)).toEqual([]);
  });

  it('lets a chat with many agents only push down what is below it: no card changes its column, and all go back after', () => {
    const bad: string[] = [];
    for (let seed = 1; seed <= 200; seed++) {
      const { i } = randomMap(seed);
      const none = { ...i, chats: i.chats.map((c) => ({ ...c, foot: 0 })) };
      const calm = placeMap(none, AREA);
      const busy = placeMap(i, AREA, calm.kept);
      const wrong = Object.keys(calm.pos).filter((k) => busy.pos[k]!.x !== calm.pos[k]!.x || busy.pos[k]!.y < calm.pos[k]!.y);
      if (wrong.length || moved(calm, placeMap(none, AREA, busy.kept)).length) bad.push(`seed ${seed}: ${wrong.join(' ')}`);
    }
    expect(bad).toEqual([]);
  });

  it('gives a task its box before it has a chat, and the first chat moves nothing', () => {
    const task = { ...before, tasks: [{ id: 't', project: 'p' }] };
    const empty = placeMap(task, AREA, board.kept);
    expect(empty.regs.map((r) => r.t)).toEqual(['t']);
    expect(moved(board, empty)).toEqual([]);
    const first = placeMap({ ...task, chats: [...task.chats, chat('coder', null, 't')] }, AREA, empty.kept);
    expect(first.regs).toEqual(empty.regs);
    expect(moved(empty, first)).toEqual([]);
  });

  it('moves only what a new helper pushes away, and a removed chat that comes back finds its place again', () => {
    const helped = placeMap({ ...before, chats: [...before.chats, chat('b2', 'boss')] }, AREA, board.kept);
    expect(moved(board, helped).filter((k) => k.startsWith('h') || k === 'lead')).toEqual([]);
    const gone = placeMap({ ...before, chats: before.chats.filter((c) => c.id !== 'boss' && c.id !== 'b1') }, AREA, board.kept);
    expect(moved(board, gone).filter((k) => k.startsWith('h') || k === 'lead')).toEqual([]);
    expect(moved(board, placeMap(before, AREA, gone.kept))).toEqual([]);
  });

  it('stays in a smaller window until a new layout would show it clearly larger', () => {
    expect(moved(board, placeMap(before, { width: AREA.width * 0.9, height: AREA.height * 0.9 }, board.kept))).toEqual([]);
    const six = input(lone(6));
    const wide = placeMap(six, AREA);
    expect(moved(wide, placeMap(six, { width: 420, height: 1400 }, wide.kept))).not.toEqual([]);
  });

  it('draws as cleanly after chats came and went as on a first layout', () => {
    const bad: string[] = [];
    for (let seed = 1; seed <= 120; seed++) {
      const { i, msgs } = randomMap(seed);
      let kept: Board['kept'] | undefined;
      for (const n of [0.4, 0.6, 0.8, 0.5, 1]) {
        const ids = new Set(i.chats.slice(0, Math.max(1, Math.round(i.chats.length * n))).map((c) => c.id));
        const part = { ...i, chats: i.chats.filter((c) => ids.has(c.id)).map((c) => ({ ...c, parent: c.parent && ids.has(c.parent) ? c.parent : null })) };
        const b = placeMap(part, AREA, kept);
        kept = b.kept;
        try {
          expectClean(routeMap(part, b, pairs(part, msgs.filter((m) => ids.has(m.a) && ids.has(m.b)))), part);
        } catch (e) {
          bad.push(`seed ${seed}, ${n}: ${(e as Error).message.split('\n')[0]}`);
        }
      }
    }
    expect(bad).toEqual([]);
  }, 60_000);

  it('pans only as far as it takes to show a card beside the panel', () => {
    const v = { scale: 1, tx: 0, ty: 0 };
    const card = { x: 700, y: 300, w: 252, h: 106 };
    expect(reveal(v, card, AREA)).toEqual(v);
    expect(reveal(v, card, { width: 822, height: AREA.height })).toEqual({ scale: 1, tx: -146, ty: 0 });
    expect(reveal({ ...v, tx: -900 }, card, AREA)).toEqual({ scale: 1, tx: -684, ty: 0 });
  });

  it('keeps rows and unaffected cards in place when a task folds, and restores every card on unfold', () => {
    const base = input(
      [
        chat('lead1', null, 't1'),
        chat('c1a', 'lead1', 't1'),
        chat('c1b', 'lead1', 't1'),
        chat('lead2', null, 't2'),
        chat('c2a', 'lead2', 't2'),
        chat('c2b', 'lead2', 't2'),
        chat('shared'),
      ],
      ['t1', 't2'],
    );
    const open = placeMap(base, AREA);
    // Folding the last task moves nothing else on the map and keeps row order intact.
    const fold2 = placeMap({ ...base, folded: ['t2'] }, AREA, open.kept);
    expect(fold2.kept.rows).toEqual(open.kept.rows);
    expect(fold2.kept.grid).toBe(open.kept.grid);
    expect(fold2.pos['task:t2']).toMatchObject({ w: FOLD_W, h: FOLD_H, folded: true });
    expect(fold2.pos.lead2).toBeUndefined();
    expect(moved(open, fold2)).toEqual([]);
    // Folding t1 skips WORTH_IT reshuffling too, keeps every row/order, and unfolding brings every card back.
    const fold1 = placeMap({ ...base, folded: ['t1'] }, { width: 700, height: 900 }, open.kept);
    expect(fold1.kept.rows).toEqual(open.kept.rows);
    expect(fold1.kept.grid).toBe(open.kept.grid);
    const reopened = placeMap(base, AREA, fold1.kept);
    expect(reopened.kept.rows).toEqual(open.kept.rows);
    expect(moved(open, reopened)).toEqual([]);
  });

  it('routes lines of folded chats to the task box and hides internal ones', () => {
    const base: MapInput = {
      view: 'p',
      projects: [{ id: 'p' }, { id: 'q' }],
      tasks: [
        { id: 't1', project: 'p' },
        { id: 't2', project: 'p' },
      ],
      chats: [
        chat('boss'),
        chat('c1', 'boss', 't1'),
        chat('c2', 'boss', 't1'),
        chat('c3', 'c1', 't1'),
        chat('other', null, 't2'),
        { id: 'ext', project: 'q', task: null, parent: null, foot: 0 },
      ],
      suggested: [],
      folded: ['t1'],
    };
    const byId = new Map(base.chats.map((c) => [c.id, c]));
    const internal = msg('c1', 'c2');
    const toShared1 = msg('c1', 'boss');
    const toShared2 = msg('c2', 'boss');
    const toOther = msg('c3', 'other');
    const toExt = msg('c1', 'ext');
    expect(ends(base, internal, (id) => byId.get(id))).toBeNull();
    expect(ends(base, toShared1, (id) => byId.get(id))).toEqual(['task:t1', 'boss']);
    expect(ends(base, toOther, (id) => byId.get(id))).toEqual(['task:t1', 'other']);
    expect(ends(base, toExt, (id) => byId.get(id))).toEqual(['task:t1', 'port:q']);
    const ps = pairs(base, [internal, toShared1, toShared2, toOther, toExt], true);
    expect(ps).toHaveLength(3);
    const merged = ps.find((p) => p.k === 'boss|task:t1');
    expect(merged?.n).toBe(2);
    expect(merged?.m.id).toBe(toShared2.id);
    const L = chooseLayout(base, ps, AREA);
    // boss manages two chats inside t1: deduplicated to one boss line; internal c1 -> c3 hidden.
    expect(L.boss).toHaveLength(1);
    expectClean(L, base);
  });
});

const boxes = (t: Tray) => [...t.nodes, ...t.clusters, ...t.titles];

function expectCleanTray(t: Tray, c: Chat) {
  const bs = boxes(t);
  for (const [n, a] of bs.entries()) {
    expect(a.x >= 0 && a.x + a.w <= W && a.y >= 0 && a.y + a.h <= t.room, `${a.key} in its tray`).toBe(true);
    for (const b of bs.slice(n + 1)) expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${a.key} and ${b.key}`).toBe(true);
  }
  for (const l of t.lines) expect(crosses(l, bs)).toBe(false);
  // Every agent is somewhere, once.
  expect(t.nodes.reduce((s, x) => s + 1 + x.under, 0) + t.clusters.reduce((s, x) => s + x.agents.length, 0)).toBe(c.agents!.length);
}

describe('the agents under a card', () => {
  it('are nodes under the one that started them, three levels deep; what is deeper counts into its ancestor', () => {
    const t = trayOf(withAgents([agent('a'), agent('b'), agent('a1', 'a'), agent('a2', 'a1'), agent('a3', 'a2'), agent('a4', 'a3'), agent('a5', 'a4')]))!;
    expect(t.clusters).toEqual([]);
    expect(t.nodes.map((x) => [x.key, x.under])).toEqual([['a', 0], ['a1', 0], ['a2', 3], ['b', 0]]);
    const [a, a1, a2] = t.nodes;
    expect(a!.x < a1!.x && a1!.x < a2!.x && a!.y < a1!.y && a1!.y < a2!.y).toBe(true);
    // Two that started none stand beside each other.
    const two = trayOf(withAgents(many(2)))!.nodes;
    expect([two[0]!.y === two[1]!.y, two[0]!.x < two[1]!.x]).toEqual([true, true]);
  });

  it('are a cluster from seven under one parent on, with those they started, and nodes again once the user unfolds it', () => {
    expect(trayOf(withAgents(many(6)))!.clusters).toEqual([]);
    const c = withAgents([...many(7), agent('x', 'a.2', 'failed')]);
    const t = trayOf(c)!;
    expect([t.nodes.length, t.clusters.map((g) => g.agents.map((a) => a.id))]).toEqual([0, [c.agents!.map((a) => a.id)]]);
    const open = trayOf(c, [''])!;
    expect([open.nodes.length, open.clusters.length, open.titles.map((g) => g.agents.length)]).toEqual([8, 0, [8]]);
    // Unfolding fifty folds the groups below: one click opens one level.
    const deep = trayOf(withAgents([...many(8), ...many(6, 'a.1'), ...many(6, 'a.2'), ...many(30, 'a.3')]), [''])!;
    expect([deep.nodes.length, deep.clusters.map((g) => g.key)]).toEqual([8, ['a.1', 'a.2', 'a.3']]);
  });

  it('take a room that only grows while the turn runs, in few steps, and give way after it', () => {
    const all = Array.from({ length: 50 }, (_, k) => agent(`s${k}`, k > 5 ? `s${k % 6}` : null));
    let t: Tray | undefined;
    const rooms: number[] = [];
    for (let n = 1; n <= 50; n++) {
      const list = all.slice(0, n).map((a, k) => (k < n - 5 ? { ...a, state: 'done' as const } : a));
      t = trayOf(withAgents(list), undefined, t)!;
      rooms.push(t.room);
      expectCleanTray(t, withAgents(list));
    }
    expect(rooms).toEqual([...rooms].sort((a, b) => a - b));
    expect(rooms[0]).toBe(AGENTS_FOOT);
    expect(new Set(rooms).size).toBeLessThanOrEqual(3);
    const ended = all.map((a) => ({ ...a, state: 'done' as const }));
    // The chat's own turn is over, its agents go on: nothing moves yet.
    expect(trayOf(withAgents(all, 'idle'), undefined, t)!.room).toBe(t!.room);
    const rest = trayOf(withAgents(ended, 'idle'), undefined, t)!;
    expect(rest.room).toBe(AGENTS_FOOT);
    expectCleanTray(rest, withAgents(ended));
  });

  it('never overlap, leave their tray or are crossed by a line, whatever the tree', () => {
    let s = 7;
    const r = () => (s = (s * 48271) % 2147483647) / 2147483647;
    for (let k = 0; k < 500; k++) {
      const c = randomChat(r);
      const open = k % 3 ? undefined : ['', ...c.agents!.filter(() => r() < 0.3).map((a) => a.id)];
      expectCleanTray(trayOf(c, open)!, c);
    }
  });
});
