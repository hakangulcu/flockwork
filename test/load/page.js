// Runs in the app's window: sees when a step or a number of agents stands on the map, how long the window stood still, and
// what the map shows. It reads only what a user can see: the cards of the project in front while they are near enough to be
// read, and nothing behind Home or seen from far. The test takes what it saw once a second (take), and works the window as a
// user does, with keys and clicks.
(() => {
  const STEP = /\b(c\d+(?:\.a\d+)?) #(\d+)/g;
  const now = () => performance.timeOrigin + performance.now();
  const tick = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));
  const fresh = () => ({ seen: [], shown: [], layers: [], pauses: [], frames: 0, longest: 0, cost: 0 });
  let out = fresh();
  const chatIn = (text) => /\bc\d{3}\b/.exec(text ?? '')?.[0] ?? null;

  /* ---------- what stands on the map ---------- */

  const world = () => document.querySelector('main.map .world');
  // near: the cards of one project; far: the same map with a card for each task; all: every project; null: no map to see.
  const layer = () => {
    const w = world();
    if (!w || w.closest('[hidden]')) return null;
    return w.classList.contains('all') ? 'all' : w.hasAttribute('data-far') ? 'far' : 'near';
  };
  const stateIn = (el) => ['working', 'done', 'failed'].find((s) => el.classList.contains(s));
  // "38 agents" and "1 failed, 3 done", as the map counts them, with a comma between or not.
  function countIn(text) {
    const all = parseInt(text);
    const failed = Number(/(\d+) failed/.exec(text)?.[1] ?? 0);
    const done = /agents?,? ?(all )?done$/.test(text) ? all : Number(/(\d+) done/.exec(text)?.[1] ?? 0);
    return { working: all - failed - done, done, failed };
  }
  const add = (a, b) => ({ working: a.working + b.working, done: a.done + b.done, failed: a.failed + b.failed });
  // The agents that stand as lines, each under the one that started it. inGroups: how many are only counted there.
  function linesIn(box) {
    const path = [];
    const got = { named: [], inGroups: 0, count: { working: 0, done: 0, failed: 0 } };
    for (const l of box.querySelectorAll('.al')) {
      const el = l.querySelector('.an');
      const depth = Number(l.style.getPropertyValue('--d'));
      if (el.hasAttribute('aria-expanded')) {
        const group = countIn(el.textContent);
        got.count = add(got.count, group);
        got.inGroups += group.working + group.done + group.failed;
        continue;
      }
      const name = el.title.split(':')[0];
      path.length = depth;
      path[depth] = name;
      const under = Number(/^(\d+) agents? under it/.exec(el.querySelector('span').textContent)?.[1] ?? 0);
      got.inGroups += under;
      got.count[stateIn(el)]++;
      got.named.push([name, stateIn(el), depth ? (path[depth - 1] ?? '?') : null]);
    }
    return got;
  }
  // What one area shows of its chats, by their names. as: how it shows the agents of a chat; null: it shows none.
  function readArea(area) {
    const cards = [...area.querySelectorAll(':scope>.chat')].map((el) => {
      const says = el.querySelector('.says').textContent;
      const working = Number(/^(\d+) agents? at work/.exec(says)?.[1] ?? 0);
      // Without room under it the card itself says how many work, and no more.
      return { el, name: chatIn(el.querySelector('strong').textContent), title: el.querySelector('strong').textContent, says, agents: { as: working ? 'card' : null, working, done: null, failed: null, named: [], inGroups: 0 } };
    });
    // Which chat they belong to is told by the place alone: right under its card.
    const px = (el, side) => parseFloat(el.style[side]);
    const above = (foot) => cards.find(({ el }) => Math.abs(px(el, 'top') + px(el, 'height') - px(foot, 'top')) < 1 && px(foot, 'left') >= px(el, 'left') - 1 && px(foot, 'left') < px(el, 'left') + px(el, 'width'));
    for (const foot of area.querySelectorAll(':scope>.foot')) {
      const card = above(foot);
      if (!card) continue;
      const cluster = foot.querySelector('.cluster');
      if (cluster) {
        const named = [...cluster.querySelectorAll('.ui-dots>button')].map((d) => [d.getAttribute('aria-label').split(':')[0], stateIn(d)]);
        card.agents = { as: 'cluster', ...countIn(cluster.querySelector('.an').textContent), named, inGroups: 0 };
      } else if (foot.querySelector('.al')) {
        const { count, ...lines } = linesIn(foot);
        card.agents = { as: 'lines', ...count, ...lines };
      } else card.agents = { as: 'count', ...countIn(foot.querySelector('.an').textContent), named: [], inGroups: 0 };
      card.steps = foot;
    }
    for (const tree of area.querySelectorAll(':scope>.agent-tree')) {
      const card = cards.find((c) => `Agents of ${c.title}` === tree.getAttribute('aria-label'));
      if (!card) continue;
      const { count: _, ...lines } = linesIn(tree);
      // The map shows them in one of the two places.
      card.agents = { as: 'tree', twice: !!card.steps, ...countIn(tree.querySelector('header span').textContent), ...lines };
      card.steps = tree;
    }
    return cards;
  }

  /* ---------- when it came there ---------- */

  const newest = new Map(); // of each chat and agent: the last step that was seen
  const stood = new Map(); // of each area: what it showed of each chat
  let was = null; // the layer
  const news = [];
  const look = (text) => {
    for (const [, source, n] of (text ?? '').matchAll(STEP)) {
      if (Number(n) <= (newest.get(source) ?? 0)) continue;
      newest.set(source, Number(n));
      news.push(['seen', [source, Number(n), 0]]);
    }
  };
  function read(areas) {
    const gone = new Set();
    const here = new Set();
    for (const area of areas) {
      const before = stood.get(area);
      const after = new Map();
      for (const c of area.isConnected ? readArea(area) : []) {
        look(c.says);
        for (const el of c.steps?.querySelectorAll('.an[title],.ui-dots>button') ?? []) look(el.title || el.getAttribute('aria-label'));
        if (!c.name) continue;
        const facts = JSON.stringify(c.agents);
        after.set(c.name, facts);
        here.add(c.name);
        if (before?.get(c.name) !== facts) news.push(['shown', [c.name, 0, c.agents]]);
      }
      for (const name of before?.keys() ?? []) if (!after.has(name)) gone.add(name);
      if (after.size) stood.set(area, after);
      else stood.delete(area);
    }
    for (const name of gone) if (!here.has(name)) news.push(['shown', [name, 0, null]]);
  }
  const areasOf = (records) => {
    const areas = new Set();
    for (const { target, addedNodes, removedNodes } of records) {
      const area = (target.nodeType === 1 ? target : target.parentElement)?.closest('.area');
      if (area) areas.add(area);
      for (const n of [...addedNodes, ...removedNodes]) if (n.nodeType === 1 && (n.matches('.area') || n.querySelector('.area'))) for (const a of n.matches('.area') ? [n] : n.querySelectorAll('.area')) areas.add(a);
    }
    return areas;
  };
  new MutationObserver((records) => {
    const from = performance.now();
    const is = layer();
    if (is !== was) {
      // What stands there from now on is new to the user, also when it changed long ago.
      was = is;
      out.layers.push({ at: now(), is });
      stood.clear();
      if (is === 'near') read(world().querySelectorAll('.near>.area'));
    } else if (is === 'near') read(areasOf(records));
    out.cost += performance.now() - from;
    if (!news.length) return;
    // It stands on the screen with the next frame.
    const batch = news.splice(0);
    for (const [list, x] of batch) (x[list === 'seen' ? 2 : 1] = now()), out[list].push(x);
    requestAnimationFrame(() => batch.forEach(([list, x]) => (x[list === 'seen' ? 2 : 1] = now())));
  }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['title', 'aria-label', 'class', 'style', 'hidden', 'data-far'] });

  /* ---------- how smooth it is ---------- */

  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) out.pauses.push({ kind: 'task', at: performance.timeOrigin + e.startTime, ms: Math.round(e.duration) });
  }).observe({ type: 'longtask', buffered: true });

  // Frames: the window is never hidden while this runs, so a gap is one that the user would see.
  let on = false;
  let last = 0;
  const frame = (t) => {
    if (!on) return;
    out.frames++;
    if (last) out.longest = Math.max(out.longest, Math.round(t - last));
    if (last && t - last > 50) out.pauses.push({ kind: 'frame', at: performance.timeOrigin + last, ms: Math.round(t - last) });
    last = t;
    requestAnimationFrame(frame);
  };
  const frames = (go) => {
    if (go === on) return;
    on = go;
    last = 0;
    if (go) requestAnimationFrame(frame);
  };
  frames(true);

  /* ---------- what a user does ---------- */

  const press = (key) => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key, metaKey: true, bubbles: true, cancelable: true }));
  const wheel = (o) => {
    const map = document.querySelector('main.map');
    if (!map) return;
    const b = map.getBoundingClientRect();
    map.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: b.left + b.width / 2, clientY: b.top + b.height / 2, ...o }));
  };
  const projects = () => document.querySelector('.tb button[title="Which project shows"]');
  // What stands in front, as the user sees it: { page, name, layer }, or null while the page is not there yet.
  const front = () => {
    const page = document.querySelector('.tb .ui-segments [aria-pressed=true]')?.textContent.startsWith('Home') ? 'home' : 'map';
    if (!projects()) return null;
    const seen = (is) => is && world().querySelector(is === 'near' ? '.near' : '.far')?.checkVisibility({ visibilityProperty: true, opacityProperty: false });
    return { page, name: projects().textContent, layer: seen(layer()) ? layer() : null };
  };
  // Turns to Home, to all projects or to one of them, by its number, near enough to read its cards. Says whether it stands there.
  const turn = async (to) => {
    for (let i = 0; i < 60; i++) {
      const at = front();
      if (to === 'home' ? at?.page === 'home' : at?.page === 'map' && at.name === (to === null ? 'All projects' : `Project ${to + 1}`) && at.layer === (to === null ? 'all' : 'near')) return true;
      if (to === 'home') press('1');
      else if (at?.page === 'home') press('2');
      else if (at && to === null && at.name !== 'All projects') {
        projects().click();
        await tick();
        [...document.querySelectorAll('.tb .ui-drop button')].find((b) => b.textContent === 'All projects')?.click();
      } else if (at && to !== null && at.name !== `Project ${to + 1}`) press(String(to + 3));
      else if (at?.layer === 'far') press('=');
      await tick(250); // the map moves there
    }
    return false;
  };
  const click = async (sel) => {
    const el = world()?.querySelector(sel);
    el?.click();
    if (el) await tick();
    return !!el;
  };

  window.load = {
    frames,
    take: () => {
      const got = out;
      out = fresh();
      return got;
    },
    turn,
    // Moves and zooms the map for this long, a wheel event for every frame, looks at all of it, and comes near again.
    move: async (ms, to) => {
      const from = performance.now();
      await new Promise((resolve) => {
        const step = () => {
          const t = performance.now() - from;
          if (t > ms) return resolve();
          if (Math.floor(t / 700) % 2) wheel({ deltaY: Math.sin(t / 150) * 12, ctrlKey: true });
          else wheel({ deltaX: Math.cos(t / 300) * 25, deltaY: Math.sin(t / 300) * 25 });
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
      press('0');
      await tick(500);
      return turn(to);
    },
    // All the agents of one chat, as a tree.
    unfold: () => click('.near .cluster>[aria-expanded=false]'),
    foldAll: async () => {
      for (let i = 0; i < 20 && (await click('.near .agent-tree>header .ui-button')); i++);
    },

    // Everything that the map has of the project in front. As the user would, it looks at all of it (Fit) and opens what is
    // folded; what the map said before of that is in `folded`.
    map: async (to) => {
      press('0');
      await tick(500);
      if (!(await turn(to))) return null;
      const folded = [];
      for (let slim; (slim = world().querySelector('.near .slim>button')); await tick()) {
        const said = Number(/^(\d+) chats? here/m.exec(slim.title)?.[1] ?? 0);
        if (folded.some((f) => f.area === slim.dataset.at)) break; // it does not open
        folded.push({ area: slim.dataset.at, said });
        slim.click();
      }
      for (const quiet of world().querySelectorAll('.near footer>.lnk.quiet')) {
        const said = parseInt(quiet.textContent); // else it says "Fewer"
        if (!said) continue;
        const area = quiet.closest('.area');
        folded.push({ area: area.dataset.area, said: said + area.querySelectorAll('.chat').length });
        quiet.click();
        await tick();
      }
      // The agents of each chat, all of them; then what is still folded in those trees.
      const shut = () => [...world().querySelectorAll('.near>.area')].flatMap(readArea).find((c) => ['cluster', 'count'].includes(c.agents.as))?.steps.querySelector('[aria-expanded=false]');
      for (let i = 0, el; i < 500 && (el = shut() ?? world().querySelector('.near .agent-tree .al [aria-expanded=false]')); i++) {
        el.click();
        await tick();
      }
      await tick(300);
      const names = new Map([...world().querySelectorAll('.near .chat [data-at]')].map((b) => [b.dataset.at, chatIn(b.querySelector('strong').textContent)]));
      return {
        folded,
        cards: [...world().querySelectorAll('.near>.area')].flatMap((area) =>
          readArea(area).map(({ el, name, title, says, agents }) => ({
            name: name ?? title,
            area: area.dataset.area,
            says,
            sign: el.querySelector('.ui-sign').className.replace('ui-sign ', ''),
            label: el.querySelector('[data-at]').getAttribute('aria-label'),
            seen: el.offsetWidth > 0 && el.offsetHeight > 0 && el.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
            agents,
          })),
        ),
        lines: [...world().querySelectorAll('.near .lines .boss')].map((p) => p.dataset.p.split(' ').map((id) => names.get(id) ?? id)),
      };
    },
    // The cards of all projects: each a task, or a chat of a small project, with a sign for every chat; and how many more
    // each project says that it has.
    far: () => ({
      cards: [...world().querySelectorAll('.far-card')].map((c) => ({ at: c.dataset.at, name: c.querySelector('strong').firstChild.data, signs: [...c.querySelectorAll('.ui-sign')].slice(1).map((s) => s.className.replace('ui-sign ', '')), says: c.querySelector('.says').textContent })),
      bands: [...world().querySelectorAll('.band')].map((b) => ({ name: b.getAttribute('aria-label'), more: parseInt([...b.querySelectorAll('.ui-button')].at(-1)?.textContent ?? '0') || 0 })),
    }),
  };
})();
