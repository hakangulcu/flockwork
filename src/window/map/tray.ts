// The agents under a card: each a node under the one that started it, and seven or more under one parent a cluster of
// squares. Pure: takes a chat, returns boxes and lines in the card's own space (0,0 is its bottom left corner).
//
// They stand in a tray that hangs under the card. Its room has a few fixed heights and only grows while the chat's turn
// runs, so that agents come and go without moving other chats or lines. The smallest room lies in the gap the layout
// leaves under every card. What does not fit folds into clusters, the deepest level first.
import type { Chat, ChatAgent, Id } from '../../shared/protocol';
import { workingAgents } from '../agents';
import { AGENTS_FOOT, W, type Pt } from './layout';

export interface TrayBox {
  key: Id; // the agent, or for a cluster and a title: the group (the agent that started it; '' for the chat)
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface AgentNode extends TrayBox {
  a: ChatAgent;
  under: number; // agents below the deepest level that is drawn
}
export interface AgentGroup extends TrayBox {
  agents: ChatAgent[]; // with those they started, in the order they started
  cols: number; // squares in a row
}
export interface Tray {
  of: Chat;
  open: readonly Id[];
  runs: boolean;
  room: number; // what the layout keeps free under the card
  pitch: number; // from one square to the next
  nodes: AgentNode[];
  clusters: AgentGroup[];
  titles: AgentGroup[]; // over a group the user unfolded
  lines: Pt[][];
}

export const CLUSTER = 7;
const LEVELS = 3;
const ROOMS = [AGENTS_FOOT, 126, 206]; // one, three and five rows
const ROW = 80; // and by two rows more, only for what the user unfolded
const NODE = 32;
const GAP = 8;
const TITLE = 20;
const RIGHT = W - 6;
const NONE: readonly Id[] = [];
const left = (level: number) => 6 + 10 * level;

interface Kid {
  a: ChatAgent;
  kids: Kid[];
  size: number; // it and everything under it
}

function tree(agents: readonly ChatAgent[]): Kid[] {
  const byId = new Map(agents.map((a): [Id, Kid] => [a.id, { a, kids: [], size: 1 }]));
  const roots: Kid[] = [];
  for (const k of byId.values()) (byId.get(k.a.parentId ?? '')?.kids ?? roots).push(k);
  const sum = (k: Kid): number => (k.size = k.kids.reduce((n, x) => n + sum(x), 1));
  roots.forEach(sum);
  return roots;
}

const ids = (group: Kid[]): Id[] => group.flatMap((k) => [k.a.id, ...ids(k.kids)]);

type Drawn = Pick<Tray, 'pitch' | 'nodes' | 'clusters' | 'titles' | 'lines'> & { h: number };

// Groups from level `fold` on are clusters, but for those the user unfolded and those that take one row anyway.
function draw(roots: Kid[], agents: readonly ChatAgent[], open: readonly Id[], fold: number, pitch: number): Drawn {
  const out: Drawn = { pitch, nodes: [], clusters: [], titles: [], lines: [], h: 0 };
  const put = (group: Kid[], key: Id, level: number, from: number): number => {
    const x = left(level);
    const w = RIGHT - x;
    const trunk = x - 6;
    let y = from;
    let last = from;
    // The next row: a line from the trunk into the top of each box in it.
    const row = (h: number, ...xs: number[]) => {
      const top = y + GAP;
      last = top - GAP / 2;
      for (const bx of xs) out.lines.push([[trunk, last], [bx + 11, last], [bx + 11, top]]);
      y = top + h;
      return top;
    };
    const all = () => {
      const has = new Set(ids(group));
      return agents.filter((a) => has.has(a.id));
    };
    const folds = group.length > 2 || group.some((k) => k.kids.length);
    if (folds && !open.includes(key) && (group.length >= CLUSTER || level >= fold)) {
      const list = all();
      const cols = Math.floor((w - 12) / pitch);
      const h = TITLE + Math.ceil(list.length / cols) * pitch + 4;
      out.clusters.push({ key, x, y: row(h, x), w, h, agents: list, cols });
    } else {
      if (folds && open.includes(key)) out.titles.push({ key, x, y: row(TITLE, x), w, h: TITLE, agents: all(), cols: 0 });
      const half = (w - 6) / 2;
      for (let i = 0; i < group.length; i++) {
        const k = group[i]!;
        const under = level === LEVELS ? k.size - 1 : 0;
        const next = group[i + 1];
        const pair = !k.kids.length && !!next && !next.kids.length; // two that started none stand beside each other
        const top = row(NODE, x);
        out.nodes.push({ key: k.a.id, a: k.a, under, x, y: top, w: pair ? half : w, h: NODE });
        if (pair) {
          const x2 = x + half + 6;
          out.lines.push([[trunk, last], [x2 + 11, last], [x2 + 11, top]]);
          out.nodes.push({ key: next.a.id, a: next.a, under: 0, x: x2, y: top, w: half, h: NODE });
          i++;
        }
        if (k.kids.length && level < LEVELS) y = put(k.kids, k.a.id, level + 1, y);
      }
    }
    out.lines.push([[trunk, from], [trunk, last]]);
    return y;
  };
  out.h = put(roots, '', 1, 0) + 2;
  return out;
}

const roomFor = (h: number): number => ROOMS.find((r) => h <= r) ?? ROOMS.at(-1)! + ROW * Math.ceil((h - ROOMS.at(-1)!) / ROW);

const IN_TURN: Chat['state'][] = ['starting', 'working', 'needs_permission', 'asked_you', 'waiting_for_chat'];

// `open`: the groups of this chat the user unfolded. `was`: its tray before.
export function trayOf(c: Chat, open: readonly Id[] = NONE, was?: Tray): Tray | null {
  if (!c.agents?.length) return null;
  if (was?.of === c && was.open === open) return was;
  const runs = IN_TURN.includes(c.state) || workingAgents(c).length > 0;
  // At rest the agents step back into the smallest room, as smaller squares.
  const [most, pitch] = runs ? [ROOMS.at(-1)!, 13] : [ROOMS[0]!, 8];
  const roots = tree(c.agents);
  const at = (fold: number, p: number) => draw(roots, c.agents!, open, fold, p);
  const fold = [LEVELS + 1, 3, 2].find((f) => at(f, pitch).h <= most) ?? 1;
  const base = at(fold, pitch);
  const room = Math.max(roomFor(base.h), was?.runs && runs && was.open === open ? was.room : 0);
  const { h: _, ...drawn } = [16, 13].filter((p) => p > pitch).map((p) => at(fold, p)).find((d) => d.h <= room) ?? base;
  return { of: c, open, runs, room, ...drawn };
}

export const countsOf = (agents: readonly ChatAgent[]) => {
  const n = { working: 0, done: 0, failed: 0 };
  for (const a of agents) n[a.state]++;
  return n;
};
