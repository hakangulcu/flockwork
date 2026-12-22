// What the test did, kept apart from everything the app says: the chats, agents, messages and steps that must be on the map.
//
// Marks in the texts say what is what. "M-12 ask" at the start of a line is message 12 itself; the app quotes a message only
// in the middle of a line. "answers M-12" is the answer to it. "c017 #34" is step 34 of chat c017, "c017.a3 #2" one of its
// third agent.
const LETTER = /^M-(\d+) (?:ask|tell|user|run)\b/gm;
const ANSWER = /^answers ((?:M-\d+ ?)+)/gm;
const NAMED = /\bM-(\d+) (?:ask|tell)\b/g;
const BAD_NEWS = /failed|lost when|not delivered|cancelled|No reply|did not|crashed|stopped/i;

export class Played {
  chats = new Map(); // name -> what the test knows of it
  agents = new Map(); // name -> { chat, name, parent, at, end: 'done' | 'cut' | null, endAt }
  messages = new Map(); // id -> { id, from, to, kind, at, reads: [{ at, chat, turn }], answers: [...], named, refused, left }
  steps = new Map(); // source -> when each step began, by its number
  counts = new Map(); // chat -> how many agents it had, each time that changed: { at, working, done }; done null: its turn was cut
  tickets = new Map(); // "<asker> <ticket>" -> message id
  events = []; // the trouble: { at, what }
  glued = null; // the line that nobody can read, as the test cut the end off its file (truth.mjs, gluedLine)

  message(from, to, kind, text) {
    const id = this.messages.size + 1;
    this.messages.set(id, { id, from, to, kind, at: Date.now(), reads: [], answers: [], named: null, refused: null, left: 0 });
    return { id, text: `M-${id} ${kind} to ${to}: ${text}` };
  }
  step(source) {
    if (!this.steps.has(source)) this.steps.set(source, []);
    const at = this.steps.get(source);
    at.push(Date.now());
    return `${source} #${at.length}`;
  }
  count(chat, name = chat.name) {
    if (!this.counts.has(name)) this.counts.set(name, []);
    this.counts.get(name).push({ at: Date.now(), working: chat?.working ?? 0, done: chat && [...chat.done] });
  }
  event(what) {
    this.events.push({ at: Date.now(), what });
  }

  // A chat's model reads this text. Returns the messages in it that are for the chat.
  read(chat, text) {
    const mine = [];
    let end = 0;
    for (const { 0: mark, 1: n, index } of text.matchAll(LETTER)) {
      const m = this.messages.get(Number(n));
      const again = text.slice(end, index).includes('You may have read this message already');
      end = index + mark.length;
      if (!m) continue;
      if (again) m.left++; // the app says so itself, after it was killed
      m.reads.push({ at: Date.now(), chat: chat.name, turn: chat.turn });
      if (m.to === chat.name) mine.push(m);
    }
    for (const [, list] of text.matchAll(ANSWER))
      for (const [, n] of list.matchAll(/M-(\d+)/g)) {
        const m = this.messages.get(Number(n));
        // One reply answers all that its turn read: each sender finds its own in it.
        if (m?.from === chat.name) m.answers.push({ at: Date.now(), turn: chat.turn });
      }
    for (const line of text.split('\n')) {
      if (!BAD_NEWS.test(line)) continue;
      for (const [, n] of line.replace(LETTER, '').matchAll(NAMED)) this.name(chat, Number(n), line);
      const ticket = /ticket ([\w-]+), failed\]/.exec(line)?.[1];
      if (ticket) this.name(chat, this.tickets.get(`${chat.name} ${ticket}`), line);
    }
    return mine;
  }
  name(chat, id, line) {
    const m = this.messages.get(id);
    if (m?.from === chat.name) m.named ??= line.slice(0, 200);
  }
}

// The same numbers for the same seed.
export function random(seed) {
  let a = [...String(seed)].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), 2166136261);
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, between: (x, y) => x + next() * (y - x), int: (x, y) => Math.floor(x + next() * (y - x + 1)), pick: (list) => list[Math.floor(next() * list.length)], chance: (p) => next() < p };
}
