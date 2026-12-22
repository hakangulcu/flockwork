// Runs in the app's window: sees when a step stands on the map, how long the window stood still, and what the map shows.
// The test takes what it saw once a second (take), and works the map as a user does.
(() => {
  const STEP = /\b(c\d+(?:\.a\d+)?) #(\d+)/g;
  let seen = [];
  let pauses = [];
  const newest = new Map();
  const now = () => performance.timeOrigin + performance.now();
  const look = (text) => {
    if (!text) return;
    for (const [, source, n] of text.matchAll(STEP)) {
      if (Number(n) <= (newest.get(source) ?? 0)) continue;
      newest.set(source, Number(n));
      seen.push([source, Number(n), 0]);
      fresh = true;
    }
  };
  let fresh = false;
  const lookAt = (el) => {
    look(el.getAttribute?.('title'));
    look(el.getAttribute?.('aria-label'));
  };
  new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'characterData') look(r.target.data);
      else if (r.type === 'attributes') lookAt(r.target);
      else
        for (const n of r.addedNodes) {
          if (n.nodeType === 3) look(n.data);
          if (n.nodeType !== 1) continue;
          lookAt(n);
          for (const el of n.querySelectorAll('[title],[aria-label]')) lookAt(el);
          look(n.textContent);
        }
    }
    // It stands on the screen with the next frame.
    if (!fresh) return;
    fresh = false;
    const from = seen.findIndex((s) => !s[2]);
    const until = seen.length;
    const batch = seen.slice(from, until);
    for (const s of batch) s[2] = now();
    requestAnimationFrame(() => batch.forEach((s) => (s[2] = now())));
  }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['title', 'aria-label'] });

  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) pauses.push({ kind: 'task', at: performance.timeOrigin + e.startTime, ms: Math.round(e.duration) });
  }).observe({ type: 'longtask', buffered: true });

  // Frames: the window is never hidden while this runs, so a gap is one that the user would see.
  let on = false;
  let last = 0;
  const frame = (t) => {
    if (!on) return;
    if (last && t - last > 50) pauses.push({ kind: 'frame', at: performance.timeOrigin + last, ms: Math.round(t - last) });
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

  const wheel = (o) => {
    const map = document.querySelector('main.map');
    if (!map) return;
    const b = map.getBoundingClientRect();
    map.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: b.left + b.width / 2, clientY: b.top + b.height / 2, ...o }));
  };
  window.load = {
    frames,
    take: () => {
      const out = { seen, pauses };
      seen = [];
      pauses = [];
      return out;
    },
    // Cmd+1 is all projects, Cmd+2 the first one.
    view: (n) => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key: String(n + 1), metaKey: true, bubbles: true, cancelable: true })),
    // Which of them stands in front; -1 while the page is not there yet.
    front: () => [...document.querySelectorAll('.tabs [role=tab]')].findIndex((t) => t.getAttribute('aria-selected') === 'true'),
    fit: () => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '0', metaKey: true, bubbles: true, cancelable: true })),
    // Moves and zooms the map for this long, a wheel event for every frame.
    move: (ms) => {
      const from = performance.now();
      const step = () => {
        const t = performance.now() - from;
        if (t > ms) return window.load.fit();
        if (Math.floor(t / 700) % 2) wheel({ deltaY: Math.sin(t / 150) * 12, ctrlKey: true });
        else wheel({ deltaX: Math.cos(t / 300) * 25, deltaY: Math.sin(t / 300) * 25 });
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    },
    map: () =>
      [...document.querySelectorAll('.world .node')].map((n) => ({
        name: n.querySelector('strong')?.textContent ?? '',
        label: n.getAttribute('aria-label') ?? n.querySelector('[aria-label]')?.getAttribute('aria-label') ?? '',
        agents: [...n.querySelectorAll('.an, .sq')].map((a) => ({ name: (a.title || a.getAttribute('aria-label') || '').split(':')[0], state: ['working', 'done', 'failed'].find((s) => a.classList.contains(s)) })),
      })),
  };
})();
