// What a chat does in a turn, whatever CLI it is: steps of 1 to 5 seconds, agents under it, and what the test asked it to do
// (`todo`). A voice (claude.mjs, agy.mjs) says it in the way of its CLI.
import { Gone, sleep } from './clis.mjs';

const AGENT_STEP = [2_000, 8_000];

export class Chat {
  todo = []; // functions of the voice, for its next steps
  waiting = []; // prompts that came in the middle of the turn
  owed = []; // messages the reply of its turn answers
  asked = new Map(); // ticket -> the messages of a question that came in the middle of a turn
  leftTo = new Set(); // whose question it left in this turn: a tell to them would be the answer
  turn = 0;
  from = 0; // the first of them that the app counts as one with this: a message that came in a turn and ran after it
  busy = false;
  agentCount = 0;
  working = 0; // agents at work now
  done = []; // how many ended since each turn from `from` on began: the app may count from any of them
  cuts = []; // when a turn of it was cut, and which

  constructor(played, rnd, facts) {
    Object.assign(this, { played, rnd }, facts);
  }

  // One turn. Returns its reply.
  async take(voice, prompt, world, goesOn = false) {
    this.turn++;
    if (!goesOn) (this.from = this.turn), (this.done = []);
    this.done.push(0);
    this.played.count(this);
    this.busy = true;
    this.leftTo.clear();
    this.stopped = false; // a chat that the user wrote to after the stop may start it again
    const { rnd } = this;
    try {
      const mine = this.played.read(this, prompt);
      await this.consider(voice, prompt, mine);
      const long = !mine.length || mine.some((m) => m.kind === 'user');
      const end = Date.now() + (world.closing ? 0 : long ? rnd.between(15_000, 60_000) : rnd.between(2_000, 8_000));
      for (const m of mine) if (m.back && !world.closing) await this.askBack(voice, m);
      do {
        await this.step(voice);
        for (const p of this.waiting.splice(0)) await this.between(voice, p);
        const job = world.closing ? this.todo.splice(0) && null : this.todo.shift();
        if (job) await job(this, voice);
      } while (!world.closing && (Date.now() < end || this.todo.length));
      const last = world.lastTree?.get(this.name);
      if (last) await this.tree(voice, last, 2_000, world);
      world.lastTree?.delete(this.name);
      const reply = this.owed.length ? `answers ${[...new Set(this.owed.map((m) => `M-${m.id}`))].join(' ')}` : 'All done.';
      this.owed = [];
      return reply;
    } finally {
      this.busy = false;
    }
  }
  // Its process ended or its turn was stopped. owed: what a limit cut is answered by the turn that goes on with it.
  cut(keep = false) {
    this.cuts.push({ at: Date.now(), turn: this.turn });
    if (!keep) this.owed = [];
    this.waiting = [];
    this.working = 0;
    this.played.count(null, this.name);
    for (const a of this.played.agents.values()) if (a.chat === this.name && !a.end) Object.assign(a, { end: 'cut', endAt: Date.now() });
  }

  // A step: a command that runs for a while and prints a little, seldom much.
  async step(voice, by = null, ms = this.rnd.between(1_000, by ? AGENT_STEP[1] : 5_000)) {
    const mark = this.played.step(by?.name ?? this.name);
    const { rnd } = this;
    const size = rnd.chance(0.003) ? 1024 * 1024 : rnd.chance(0.03) ? 100 * 1024 : rnd.int(100, 2_000);
    await voice.command(`step ${mark}`, () => sleep(ms, voice.signal).then(() => 'a line of what it printed\n'.repeat(Math.ceil(size / 26))), by);
  }

  // A prompt that came in the middle of the turn.
  async between(voice, prompt) {
    await voice.queued(prompt);
    await this.consider(voice, prompt, this.played.read(this, prompt));
  }
  // The reply of the turn answers a prompt; but a question that came in the middle can be answered now, or left for a turn
  // of its own.
  async consider(voice, prompt, mine) {
    // More than one question can come at once, each with its own ticket.
    for (const [, chat, ticket] of prompt.matchAll(/do it now with tell\(chat: "(.*?)", ticket: "([\w-]+)"/g)) {
      const at = Math.max(0, mine.findIndex((m) => m.from === chat && m.kind === 'ask'));
      const its = mine.splice(at, 1);
      this.asked.set(ticket, its);
      if (this.rnd.chance(0.3)) its.forEach((m) => (m.left++, this.leftTo.add(m.from)));
      else await this.answer(voice, 'tell', { chat, ticket }, its);
    }
    this.owed.push(...mine);
  }
  async answer(voice, tool, to, mine) {
    const text = `answers ${mine.map((m) => `M-${m.id}`).join(' ')}`;
    await this.result(voice, await voice.tool(tool, { ...to, message: text, reason: 'It asked', summary: 'An answer' }));
  }
  // What a call returned can be an answer, or a question that has to be answered first.
  async result(voice, { text }) {
    const mine = this.played.read(this, text);
    const back = /Answer with ask\(chat: "(.*?)", message/.exec(text);
    const now = /do it now with tell\(chat: "(.*?)", ticket: "([\w-]+)"/.exec(text) ?? /tell\(chat: "(.*?)", ticket: "([\w-]+)", message: \.\.\.\) answers it/.exec(text);
    if (back) await this.answer(voice, 'ask', { chat: back[1] }, mine);
    else if (now) {
      // One that it has not read yet comes with its next step: no model answers what it does not know.
      const its = mine.length ? mine : (this.asked.get(now[2]) ?? []);
      if (its.length) await this.answer(voice, 'tell', { chat: now[1], ticket: now[2] }, its);
    }
  }

  // Asks or tells; more than one: all of them in one call.
  async send(voice, kind, targets, flags = {}) {
    if (kind === 'tell' && this.leftTo.has(targets[0])) return;
    const sent = targets.map((to) => ({ to, ...this.played.message(this.name, to, kind, 'please look at this part and say what you find') }));
    for (const s of sent) Object.assign(this.played.messages.get(s.id), flags);
    const asks = sent.map((s) => ({ chat: s.to, message: s.text, reason: 'It knows this part', summary: `Message ${s.id}` }));
    let got;
    try {
      got = asks.length > 1 ? await voice.tool('ask_many', { asks }) : await voice.tool(kind, asks[0]);
    } catch (err) {
      // Its turn was cut, perhaps before the call had left: the app cannot know of it.
      for (const s of sent) this.played.messages.get(s.id).cut = true;
      throw err;
    }
    const parts = asks.length > 1 ? got.text.split(/^(?=Your ask to ")/m) : [got.text];
    for (const [i, s] of sent.entries()) {
      const part = asks.length > 1 ? (parts.find((p) => p.startsWith(`Your ask to "${s.to}"`)) ?? got.text) : parts[i];
      const m = this.played.messages.get(s.id);
      const ticket = /has not answered yet\.[^]*?Ticket ([\w-]+):/.exec(part)?.[1];
      if (ticket) this.played.tickets.set(`${this.name} ${ticket}`, s.id);
      const failed = asks.length > 1 ? /^Your ask to ".*?" failed:/.test(part) : got.isError;
      if (failed || /^Not sent/.test(part)) m.refused = part.slice(0, 200);
      if (got.cut) m.cut = true;
    }
    await this.result(voice, got);
  }
  // The two wait for each other: the one it asks needs something from it first.
  askBack(voice, m) {
    return this.send(voice, 'ask', [m.from]);
  }

  // A chat outside the app that a command of this one runs, for one prompt.
  async command(voice, name, line) {
    const m = this.played.message(this.name, name, 'run', 'look at this part');
    const started = this.played.chats.get(name);
    started.startedAt = Date.now();
    try {
      this.played.read(this, await voice.command(line(m.text), async () => (await voice.cli.run(line(m.text))).output));
    } catch (err) {
      this.played.messages.get(m.id).cut = !started.session; // the turn was cut before the command began
      throw err;
    }
  }

  // `size` agents under this chat, up to three levels deep, which it waits for.
  async tree(voice, size, ms = 0, world = {}) {
    let left = size;
    const grow = async (parent, depth, room) => {
      const kids = [];
      while (left > 0 && kids.length < room) {
        left--;
        const agent = { chat: this.name, name: `${this.name}.a${++this.agentCount}`, parent: parent?.name ?? null, turn: this.turn, at: 0, end: null, endAt: null };
        kids.push(this.agent(voice, agent, parent, ms, world, depth < 3 ? () => grow(agent, depth + 1, this.rnd.int(0, 3)) : null));
      }
      return Promise.all(kids);
    };
    while (left > 0) await grow(null, 1, Math.min(12, Math.max(2, Math.ceil(left / 2))));
  }
  async agent(voice, agent, parent, ms, world, below) {
    await sleep(this.rnd.between(0, 1_000), voice.signal);
    const call = await voice.agentBegins(agent, parent);
    agent.at = Date.now();
    this.played.agents.set(agent.name, agent);
    this.working++;
    this.played.count(this);
    const end = Date.now() + (ms || this.rnd.between(10_000, 30_000));
    const kids = below?.();
    kids?.catch(() => {}); // when the turn is cut, this one says so
    do await this.step(voice, agent, ms ? 1_000 : undefined);
    while (Date.now() < end && !(world.closing && !ms));
    await kids;
    await voice.agentEnds(agent, parent, call);
    if (agent.end) return; // cut
    Object.assign(agent, { end: 'done', endAt: Date.now() });
    this.working--;
    this.done = this.done.map((n) => n + 1);
    this.played.count(this);
  }
}

export const cutOff = (err) => err instanceof Gone || err?.name === 'AbortError';
