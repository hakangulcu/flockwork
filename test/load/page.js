// Runs in the app's window: sees when a step or a number of agents stands on the map, how long the window stood still, and
// what each page shows. The map is painted on a canvas, so there are two ways to read it, and neither needs a word in the app:
//   what is painted   each word as the map writes it (fillText), and on which card: what a user sees, in the frame he sees it
//   what is said      the names of the empty buttons over it (Reach.tsx), for the keyboard and a screen reader: all chats of the
//                     project, also those outside the window, but only as they were when the map last came to rest
// The first says how fast the map follows, the second whether all of it is right once all is done. The test takes what it saw
// once a second (take), and works the window as a user does, with keys, clicks (window.mjs) and the wheel.
(() => {
  const STEP = /\b(c\d+(?:\.a\d+)?) #(\d+)/g;
  const now = () => performance.timeOrigin + performance.now();
  const tick = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));
  const frameOver = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const fresh = () => ({ seen: [], shown: [], layers: [], pauses: [], pages: {}, said: { looks: 0, old: 0, longest: 0 }, cost: 0 });
  let out = fresh();
  const chatIn = (text) => /\bc\d{3}\b/.exec(text ?? '')?.[0] ?? null;

  /* ---------- what is painted ---------- */

  const canvasNow = () => document.querySelector('main.map .wings>canvas');
  // near: the map of a project; all, home: these pages; null: none of them to see.
  const layer = () => {
    if (document.querySelector('main.hn')) return 'home';
    if (document.querySelector('main.pj')) return 'all';
    const c = canvasNow();
    return c && !c.closest('[hidden]') ? 'near' : null;
  };

  // One picture: the words of each card in a list of its own, and all the others. A card begins with its box. In the size of
  // reading its words stand inside a clip, and what is painted after that is no longer on it.
  let picture = null; // the one that is being painted
  let last = null; // the one that stands there, and when it was painted last
  const { setTransform, roundRect, clip, save, restore, fillText } = CanvasRenderingContext2D.prototype;
  const wrap = (name, was, does) => {
    CanvasRenderingContext2D.prototype[name] = function (...args) {
      if (picture?.g === this) does(picture, args, this);
      return was.apply(this, args);
    };
  };
  CanvasRenderingContext2D.prototype.setTransform = function (...args) {
    // Each picture of the map begins so. When it paints twice at once, only the second one stands there.
    if (this.canvas.parentElement?.className === 'wings') {
      if (!picture) queueMicrotask(painted); // once the map has painted all of it
      picture = { g: this, canvas: this.canvas, key: '', boxes: [], loose: [], depth: 0, box: null };
    }
    return setTransform.apply(this, args);
  };
  wrap('roundRect', roundRect, (p, [x, y, w, h]) => p.boxes.push((p.box = { x, y, w, h, words: [], clip: null })));
  wrap('save', save, (p) => p.depth++);
  wrap('clip', clip, (p) => p.box && (p.box.clip = p.depth));
  wrap('restore', restore, (p) => {
    if (p.box?.clip === p.depth) p.box = null;
    p.depth--;
  });
  wrap('fillText', fillText, (p, [s, x, y], g) => {
    p.key += `${s}\n`;
    const { box } = p;
    // A card without a clip has no end: a word outside of it is none of its own.
    if (!box || x < box.x || x > box.x + box.w || y < box.y || y > box.y + box.h) return void p.loose.push({ s, x, y });
    const [, weight, size] = /^(?:(\d+) )?([\d.]+)px/.exec(g.font);
    box.words.push({ s, x, y, bold: weight === '600', size: Number(size) });
  });

  // The name is in the largest letters of its card; from far, and in the view of names, the card has only that and one word.
  const COUNT = /^(?:Leads \d+ chats? and |\d+ chats?, )?(\d+)(?: agents?)?(?: at work)?$/;
  function cardIn({ clip: near, words, ...box }) {
    const size = Math.max(...words.map((w) => w.size));
    const bold = words.filter((w) => w.bold && (near === null || w.size === size));
    const name = chatIn(bold.map((w) => w.s).join(' '));
    if (!name) return null;
    const says = words.map((w) => w.s).join(' ');
    const count = words.map((w) => (/agents?$|at work$/.test(w.s) ? COUNT.exec(w.s) : null)).find(Boolean);
    // It says nothing of them while its last line or the place beside it is out of sight, and by names while it says that it asks or failed.
    const { foot, top, width } = edges();
    const whole = near === null ? !/\b(asks you|failed|used up.*)$/.test(says) : box.y > top && box.y + box.h < foot && box.x >= 0 && box.x + box.w + BESIDE <= width;
    return { ...box, name, says, near: near !== null, counts: !!count, working: count ? Number(count[1]) : whole ? 0 : null };
  }
  const BESIDE = 130; // px: so far from its card stands the number, with its words
  let edgesNow = null;
  function edges() {
    if (edgesNow) return edgesNow;
    const map = last.canvas.parentElement;
    const free = map.dataset.free !== undefined;
    const side = document.querySelector('.c-side')?.getBoundingClientRect().left ?? Infinity;
    edgesNow = { width: Math.min(last.canvas.clientWidth, side - last.canvas.getBoundingClientRect().left), top: free ? parseFloat(map.style.getPropertyValue('--head-low')) + 22 : 0, foot: last.canvas.clientHeight - (free ? 92 : 0) };
    return edgesNow;
  }

  const newest = new Map(); // of each chat and agent: the last step that was seen
  const stood = new Map(); // of each chat: what the map showed of it; one that is out of sight is not there
  function painted() {
    const from = performance.now();
    const p = picture;
    picture = null;
    const same = last?.canvas === p.canvas && last.key === p.key;
    if (same) last.boxes = p.boxes; // it moved
    else last = p;
    last.at = now();
    edgesNow = null;
    if (was === 'near' && !same) read();
    out.cost += performance.now() - from;
  }
  // The number beside a card without a line for it: its agents as dots, and how many. It stands at the right of the card.
  function beside(cards, { s, x, y }) {
    const n = /^(\d+) at work$/.exec(s);
    if (!n) return;
    const [c] = cards.filter((c) => c.near && c.x + c.w < x && c.y < y && c.y + c.h > y).sort((a, b) => b.x - a.x);
    if (c) Object.assign(c, { counts: true, working: Number(n[1]) });
  }
  const cardsOf = (p) => {
    const near = p.boxes.some((b) => b.clip !== null);
    const cards = p.boxes.filter((b) => b.words.length && (!near || b.clip !== null)).flatMap((b) => cardIn(b) ?? []);
    if (near) for (const w of p.loose) beside(cards, w);
    return cards;
  };
  function read() {
    if (last?.canvas !== canvasNow()) return;
    const at = now();
    const cards = cardsOf(last);
    const facts = new Map(cards.map((c) => [c.name, { working: c.working, steps: [], named: [] }]));
    const all = [...cards.map((c) => c.says), ...last.loose.map((w) => w.s)];
    for (const [i, text] of all.entries()) {
      for (const [, source, n] of text.matchAll(STEP)) {
        facts.get(source.slice(0, 4))?.steps.push(source);
        if (Number(n) <= (newest.get(source) ?? 0)) continue;
        newest.set(source, Number(n));
        out.seen.push([source, Number(n), at]);
      }
      // An agent beside its chat has its name, and below or beside that what it does, or when it ended.
      const agent = /^c\d{3}\.a\d+$/.exec(text)?.[0];
      if (!agent) continue;
      const next = all[i + 1] ?? '';
      const state = next.includes(`${agent} #`) ? 'working' : /^\d\d:\d\d$/.test(next) ? 'done' : /^Failed/.test(next) ? 'failed' : null;
      const its = facts.get(agent.slice(0, 4));
      if (!its) continue;
      if (state) its.named.push([agent, state]);
      // Its agents stand beside it by name, and no number says how many they are.
      if (!cards.find((c) => c.name === agent.slice(0, 4)).counts) its.working = null;
    }
    // The same for the chat that is open at the side while they unfold, or while they stand outside the window.
    const open = cards.find((c) => c.name === chatIn(load.open()));
    if (open && !open.counts) facts.get(open.name).working = null;
    for (const [name, f] of facts) {
      const text = JSON.stringify(f);
      if (stood.get(name) !== text) out.shown.push([name, at, f]);
      stood.set(name, text);
    }
    for (const name of [...stood.keys()]) if (!facts.has(name)) stood.delete(name), out.shown.push([name, at, null]);
  }

  /* ---------- what is said ---------- */

  const buttons = () => [...document.querySelectorAll('main.map [data-reach]')].map((b) => ({ id: b.dataset.reach, name: b.getAttribute('aria-label') }));
  // Once a second: does the button of each card that is painted say the same number of agents? If not, since when.
  const since = new Map();
  function compare() {
    if (was !== 'near') return since.clear();
    const said = new Map(buttons().filter((b) => b.id !== 'you').map((b) => [chatIn(b.name), b.name]).reverse()); // a chat comes before its talks and agents
    for (const [name, text] of stood) {
      const { working } = JSON.parse(text);
      if (working === null) continue;
      out.said.looks++;
      if (Number(/\. (\d+) agents? at work/.exec(said.get(name))?.[1] ?? 0) === working) since.delete(name);
      else {
        if (!since.has(name)) since.set(name, now());
        out.said.old++;
        out.said.longest = Math.max(out.said.longest, Math.round(now() - since.get(name)));
      }
    }
  }

  let was = null; // the layer
  new MutationObserver(() => {
    const is = layer();
    if (is !== was) {
      was = is;
      out.layers.push({ at: now(), is });
      // What stands there from now on is new to the user, also when it changed long ago.
      stood.clear();
      since.clear();
      if (is === 'near') read();
    }
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] });

  /* ---------- how smooth it is ---------- */

  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) out.pauses.push({ kind: 'task', at: performance.timeOrigin + e.startTime, ms: Math.round(e.duration) });
  }).observe({ type: 'longtask', buffered: true });

  // Frames, for each page: the window is never hidden while this runs, so a gap is one that the user would see.
  let on = false;
  let before = 0;
  const frame = (t) => {
    if (!on) return;
    const page = (out.pages[was ?? 'none'] ??= { frames: 0, ms: 0 });
    page.frames++;
    if (before) page.ms += t - before;
    if (before && t - before > 50) out.pauses.push({ kind: 'frame', at: performance.timeOrigin + before, ms: Math.round(t - before) });
    before = t;
    requestAnimationFrame(frame);
  };
  const frames = (go) => {
    if (go === on) return;
    on = go;
    before = 0;
    if (go) requestAnimationFrame(frame);
  };
  frames(true);

  /* ---------- what a user does ---------- */

  const press = (key) => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key, metaKey: true, bubbles: true, cancelable: true }));
  const wheel = (o) => {
    const map = canvasNow();
    if (!map) return;
    const b = map.getBoundingClientRect();
    map.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: b.left + b.width / 2, clientY: b.top + b.height / 2, ...o }));
  };
  const LAYERS = { home: ['Home', 'home', 1], null: ['All projects', 'all', 2] };
  // Turns to Home, to all projects or to one of them, by its number. Says how many ms after the key it stands there, or false. A
  // page that has just loaded does not hear the first one.
  const turn = async (to) => {
    const [name, is, key] = LAYERS[to] ?? [`Project ${to + 1}`, 'near', to + 3];
    const from = performance.now();
    const there = () => {
      const tab = document.querySelector('.tb [role=tab][aria-selected=true]');
      return tab?.querySelector('span:not([class])').textContent === name && layer() === is && (is !== 'near' || last?.canvas === canvasNow());
    };
    for (let pressed = -Infinity; performance.now() - from < 15_000; await frameOver()) {
      if (there()) return Math.max(1, Math.round(performance.now() - Math.max(from, pressed)));
      if (performance.now() - pressed < 1_000) continue;
      pressed = performance.now();
      press(String(key));
    }
    return false;
  };
  const shut = () => document.querySelector('.c-side [aria-label=Close]')?.click();
  const during = async (ms, does) => {
    const from = performance.now();
    for (let t = 0; t < ms; t = performance.now() - from) does(t), await frameOver();
  };
  const goesOn = async (find) => {
    for (let i = 0, el; i < 500 && (el = find()); i++) el.click(), await tick();
  };
  // Does the map stand still, with its buttons where it is painted? They come with the first rest, and it paints nothing then.
  const rests = async () => {
    for (let i = 0; i < 100; i++, await tick(100)) if (last?.canvas === canvasNow() && now() - last.at > 400 && buttons().length) return true;
    return false;
  };

  window.load = {
    frames,
    take: () => {
      compare();
      const got = out;
      out = fresh();
      return got;
    },
    turn,
    // Moves and zooms the map for this long, a wheel event for every frame, and looks at all of it. The other pages scroll.
    move: async (ms) => {
      shut();
      const page = document.querySelector('main.pj, main.hn');
      if (page) await during(ms, (t) => (page.scrollTop += Math.floor(t / 1_000) % 2 ? -25 : 25));
      else {
        await during(ms, (t) => (Math.floor(t / 700) % 2 ? wheel({ deltaY: Math.sin(t / 150) * 12, ctrlKey: true }) : wheel({ deltaX: Math.cos(t / 300) * 25, deltaY: Math.sin(t / 300) * 25 })));
        press('0');
      }
      return true;
    },
    // Where to press to open the chat that has most agents, of those in sight: { x, y } in the window, or null.
    busiest: () => {
      if (was !== 'near' || last?.canvas !== canvasNow()) return null;
      const all = cardsOf(last).filter((c) => c.near && c.x > 0 && c.x + c.w < last.canvas.clientWidth);
      const [c] = all.sort((a, b) => (b.working ?? 0) - (a.working ?? 0));
      const map = last.canvas.getBoundingClientRect();
      return c ? { x: Math.round(map.left + c.x + c.w / 2), y: Math.round(map.top + c.y + 12) } : null;
    },
    open: () => document.querySelector('.c-side h2')?.textContent ?? null,
    shut,
    fit: () => (shut(), press('0')),

    // Everything that the map has of the project in front, once it rests: what its buttons say of him, of each chat and each
    // agent, and which chats are painted when the user looks at all of it (Fit), with how many it says are outside the window.
    map: async (to) => {
      if (!(await turn(to))) return null;
      shut();
      if (!(await rests())) return 'restless';
      const said = buttons();
      const of = (id) => said.find((b) => b.id === id)?.name;
      const chats = said.flatMap(({ id, name }) => {
        const m = /^(.*?), ((?:Finished|Stopped|Restarted|New|At work|Starting|Asks|Failed|Used up|Silent|Waits)[^.]*)(?:\. (.*))?$/s.exec(name);
        if (!m || /\||^(done|beyond):/.test(id)) return [];
        const more = m[3] ?? '';
        return [{ id, name: chatIn(m[1]) ?? m[1], state: m[2], leads: Number(/^leads (\d+) chats?/.exec(more)?.[1] ?? 0), says: more, done: Number(/^(\d+) finished/.exec(of(`done:${id}`))?.[1] ?? 0) }];
      });
      const agents = said.flatMap(({ name }) => {
        const m = /^(c\d{3}\.a\d+), agent of (.*): (.*)$/s.exec(name);
        return m ? [[m[1], chatIn(m[2]), m[3]]] : [];
      });
      press('0');
      await tick(1_500);
      if (!(await rests())) return 'restless';
      const outside = [...document.querySelectorAll('.wings-edge')].reduce((n, b) => n + parseInt(b.textContent), 0);
      // Also a chat of another project that talks with one of these has a card here, and counts outside the window.
      const guests = new Set(said.filter((b) => b.id.startsWith('beyond:')).map((b) => b.name)).size;
      const got = { chats, agents, his: [...(of('you') ?? '').matchAll(/\bc\d{3}\b/g)].map(([name]) => name), older: parseInt(of('older') ?? '0'), painted: cardsOf(last).map((c) => c.name), outside, guests };
      press('0');
      return got;
    },
    // What All projects has, once all of it is unfolded: a card for each chat that goes on, a row for each at rest.
    far: async () => {
      await goesOn(() => [...document.querySelectorAll('.pj-folded .pj-acts button')].find((b) => b.textContent === 'Unfold'));
      await goesOn(() => document.querySelector('.pj-col :is(.pj-more, .pj-count)[aria-expanded=false]') ?? [...document.querySelectorAll('.pj-rests .pj-more:not([aria-expanded])')][0]);
      await tick(300);
      const name = (el) => chatIn(el.textContent) ?? el.textContent;
      return [...document.querySelectorAll('.pj-col')].map((p) => ({
        name: p.getAttribute('aria-label'),
        works: /at work/.test(p.querySelector('.pj-head p')?.textContent ?? ''),
        cards: [...p.querySelectorAll('.pj-card')].map((c) => ({ name: name(c.querySelector('.c-name')), works: /at work/.test(c.querySelector('.pj-small b')?.textContent ?? '') })),
        rests: [...p.querySelectorAll('.pj-rest-name')].map(name),
      }));
    },
    // The names of the pieces under At work.
    home: () => {
      const list = [...(document.querySelector('main.hn')?.querySelectorAll('.hn-work h2') ?? [])].find((h) => h.textContent === 'At work')?.nextElementSibling;
      return document.querySelector('main.hn') && [...(list?.querySelectorAll('.cw-name') ?? [])].map((x) => x.textContent);
    },
  };
})();
