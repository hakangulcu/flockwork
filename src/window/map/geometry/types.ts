// What the geometry of the map takes and gives. Plain data in px, no look: a design draws with it whatever it likes.
export type Pt = [x: number, y: number];
export interface Spot {
  x: number;
  y: number;
}
export interface Size {
  w: number;
  h: number;
}
export interface Rect extends Spot, Size {}

export type Flow = 'down' | 'right'; // where the led ones stand, seen from their leader

/* ---------- places ---------- */

export interface Body extends Size {
  id: string;
  at?: Spot; // the user's own place for it: always wins
}
export interface Lead {
  from: string; // the leader
  to: string;
}
export interface Talk {
  from: string;
  to: string;
  much?: number; // how much they talk, 1 when left out: who talks more stands nearer
  room?: number; // how wide their words are: so much is left between them where they stand side by side
}
export interface Ties {
  leads: readonly Lead[];
  talks: readonly Talk[];
}
export type Places = Record<string, Rect>;

export interface Ground {
  gap: number; // never less room between two bodies, except between two that the user put closer
  spare: number; // so much more room is left at first: a body can grow by it, and nothing else moves
  flow: Flow;
  aspect: number; // width to height that the whole should have
}

// For a movement one can follow; leaders come before those they lead.
export interface Move {
  id: string;
  from: Rect;
  to: Rect;
}

/* ---------- lines ---------- */

export interface Line {
  id: string;
  kind: 'leads' | 'talks';
  from: string; // the ids of two bodies
  to: string;
  words?: Size; // how large its words are
}
export interface Words extends Rect {
  whole: boolean; // false: there is only room for so little (`w`), and the words have to be made shorter
}
export interface Drawn {
  pts: Pt[]; // from the edge of `from` to the edge of `to`, each part straight across or straight down
  words: Words | null; // null: no room, or no words
}
// By the id of a line. A line is missing when there is no way: one of its ends is gone, or the two bodies lie on each other.
export type Drawing = Record<string, Drawn>;

export interface Pen {
  clear: number; // from a line to a body that it does not belong to; less only where bodies stand closer than twice that
  apart: number; // between two lines that run beside each other; less only where a way is too narrow for all of them
  flow: Flow;
  least: number; // the narrowest place for words that is of any use
  air: number; // around words
}
