import { describe, expect, it, vi } from 'vitest';
import type { Chat } from '../../shared/protocol';
import { ALLOW_HOLD_MS, mayAllow, standing, type Place, type Stood } from '../allowGuard';
import { makeDemo } from '../demo/data';
import { stateOf } from '../map/scene';
import { Model, taskRun, troubleOf } from '../model';
import { buildPaletteItems, filterPalette, resolvePaletteSelection, stepPaletteSelection } from '../palette';
import { handoverRulesForNewAccount, handoverRulesMissing, rulesEqual, withAccountInHandover } from '../rulesHelper';
import { heldAgain, matchShortcut } from '../shortcuts';
import { sideRoom } from '../side/useSide';
import { chatsText, chatsTitle, taskSummary } from '../taskFold';
import { needsDetail } from '../triage';
import { initialState, reduce } from './reducer';
import { growth, growWithWindow, wideNow, zoomFor } from './grow';
import { foldByHand, prune, quietNow, slimAreas } from './folds';
import { parseLook } from './look';
import { LOG_HEIGHT, SIDE, clampSize, dragBegins, dragEnds, heldByDrag, listWidthOf, logLimits, pageWidth, sideLimits, sideWidthOf } from './sizes';
import { tabOf } from './tab';
import { inOrder, moved, projectForNew } from './tabs';

describe('panel sizes', () => {
  it('a chosen size shows as far as the window has room, and a broken one as the usual size', () => {
    expect(clampSize(500, LOG_HEIGHT, logLimits(800))).toBe(500);
    for (const body of [380, 500, 800]) {
      const shown = clampSize(5000, LOG_HEIGHT, logLimits(body));
      expect(shown).toBeGreaterThan(100);
      expect(body - shown, `map in a body of ${body}`).toBeGreaterThanOrEqual(150);
    }
    expect(clampSize(1, LOG_HEIGHT, logLimits(800))).toBeGreaterThan(60); // its header and a message stay readable
    for (const broken of [null, 'wide', Number.NaN, {}]) expect(clampSize(broken, LOG_HEIGHT, logLimits(800))).toBe(LOG_HEIGHT);
  });

  it('the side panel leaves a strip of the map at every window width, also with a size from a bigger window', () => {
    for (const width of [480, 640, 860, 861, 900, 999, 1000, 1440]) {
      const tree = width > 860 ? 256 : 0; // hidden below that
      expect(width - tree - clampSize(5000, 0, sideLimits(width, true)), `map left at ${width}`).toBeGreaterThanOrEqual(120);
    }
    expect(clampSize(5000, 0, sideLimits(320))).toBe(320); // only the panel's own minimum wins over the map
    expect(clampSize(10, 0, sideLimits(1440))).toBe(350);
  });

  it('the page begins beside the open list where the side fits there too; below that the list lies over it, and it begins beside the strip, or at the edge where there is none', () => {
    expect([860, 861, 1119, 1120].map((w) => [pageWidth(w, false, true), pageWidth(w, true, true)])).toEqual([[860, 860], [813, 813], [1071, 1071], [1072, 840]]);
    expect([861, 1119, 1120].map((w) => [pageWidth(w, false, false), pageWidth(w, true, false)])).toEqual([[861, 861], [1119, 1119], [1120, 840]]);
    // However wide he made the list, the side keeps its usual width beside it.
    for (const w of [1120, 1200, 1440, 2102]) expect(sideRoom(pageWidth(w, true, true, listWidthOf(5000, w))).max, `beside the list in ${w}`).toBeGreaterThanOrEqual(SIDE);
  });

  it('what opens at the right leaves the larger part of the window to the page, gets no narrower than 480, and in a small window stays as it was', () => {
    const width = (page: number, chosen: unknown = null) => clampSize(chosen, SIDE, sideRoom(page));
    expect([1440, 1160, 812, 500].map((page) => width(page))).toEqual([520, 520, 520, 500]);
    expect([width(1160, 300), width(1160, 5000)]).toEqual([480, 840]);
  });

  it('the letters of a terminal have the usual size, also for who never chose one while that was 13, and else the one that he chose', () => {
    const kept = { font: 'Menlo', theme: 'light' };
    expect([null, { ...kept, size: 13 }, { ...kept, size: 15 }, { ...kept, size: 13, usual: 12 }].map((x) => parseLook(x).size)).toEqual([12, 12, 15, 13]);
  });

  it('the side panel takes a third of the window until the user drags it, never less than 350 px nor more than 640', () => {
    expect([1024, 1440, 2745, 4693].map((w) => clampSize(null, sideWidthOf(w), sideLimits(w)))).toEqual([350, 480, 640, 640]);
    expect(clampSize(900, sideWidthOf(1440), sideLimits(1440))).toBe(900);
  });

  it('a CLI hears of the new width once the drag has ended, not at each step of it', () => {
    let told = 0;
    const tell = () => void (heldByDrag(tell) || told++);
    dragBegins();
    for (let i = 0; i < 5; i++) tell();
    expect(told).toBe(0);
    dragEnds();
    tell();
    expect(told).toBe(2);
  });

  it('the tab chosen last holds for the next chat that has it; agents that come later turn nothing', () => {
    const [none, some] = [{ id: 'a' }, { id: 'a', agents: [{} as never] }];
    expect([tabOf('happened', none, null), tabOf('agents', some, null), tabOf('agents', none, null), tabOf('agents', some, 'a'), tabOf('agents', some, 'b')]).toEqual(['happened', 'agents', 'terminal', 'terminal', 'agents']);
  });

  it('the text grows with the window and leaves the zoom of the user alone', () => {
    expect([1440, 2745, 4693].map((w) => Math.round(14 * growth(w)))).toEqual([14, 16, 19]);
    const start = zoomFor(null, 1, 1440);
    const large = zoomFor(start, start.is, 4693);
    expect(large.own).toBe(1);
    const more = zoomFor(large, large.is * 1.2, 4693); // ⌘+
    expect(more.own).toBeCloseTo(1.2);
    expect(zoomFor(more, more.is, 1440).is).toBeCloseTo(1.2); // a smaller window: only the user's part is left
    expect(zoomFor(more, 1, 4693)).toEqual(large); // ⌘0
    expect(zoomFor(more, 1, 4693, true)).toEqual(more); // right after a load the page can say 1 for a moment: that is not ⌘0
  });

  it('a window that gets wide at once has its zoom at once, while the browser still tells the old outer width', () => {
    expect([wideNow(2400, 1, 320), wideNow(3600, 1, 320), wideNow(280, 16 / 14, 2400)].map((w) => growth(w))).toEqual([16 / 14, 19 / 14, 1]);
    expect(wideNow(2100, 16 / 14, 2400)).toBe(2400); // and nothing flickers at the limit, where the inner one is rounded
    expect(wideNow(1750, 16 / 14, 2000)).toBe(2000);
    expect(wideNow(1751, 16 / 14, 2000)).toBe(2000);
  });

  it('the page is marked while the window is wide enough to zoom it, and not for a zoom of the user', () => {
    let resized = () => {};
    let zoom = 1.2; // ⌘+
    const marks = new Set<string>();
    vi.stubGlobal('document', { documentElement: { toggleAttribute: (name: string, on: boolean) => void (on ? marks.add(name) : marks.delete(name)) } });
    vi.stubGlobal('addEventListener', (_: string, f: () => void) => (resized = f));
    const wide = (width: number) => (vi.stubGlobal('outerWidth', width), vi.stubGlobal('innerWidth', width / zoom));
    vi.useFakeTimers();
    try {
      wide(1999);
      growWithWindow({ zoom: () => zoom, setZoom: (to) => (zoom = to) });
      const at = (width: number) => (wide(width), resized(), marks.has('data-grown'));
      expect([marks.has('data-grown'), at(2000), at(1999)]).toEqual([false, true, false]);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('the projects stand as the user dragged them, a new one last, and those of others behind the own', () => {
    const ids = (order: string[]) => inOrder([{ id: 'a' }, { id: 'x', found: true }, { id: 'b' }, { id: 'c' }, { id: 'y', found: true }], order).map((p) => p.id);
    expect(ids([])).toEqual(['a', 'b', 'c', 'x', 'y']);
    expect(ids(['y', 'gone', 'c', 'a'])).toEqual(['c', 'a', 'b', 'y', 'x']);
    expect([moved(['a', 'b', 'c'], 'a', 1), moved(['a', 'b', 'c'], 'c', 0)]).toEqual([['b', 'a', 'c'], ['c', 'a', 'b']]);
  });

  it('an area that went quiet folds, but one the user opened stays open and one they folded stays folded, until it is gone', () => {
    const none = { folded: [], opened: [] };
    expect([...slimAreas(none, new Set(['quiet']))]).toEqual(['quiet']);
    const opened = foldByHand(none, ['quiet'], false);
    expect(slimAreas(opened, new Set(['quiet'])).size).toBe(0);
    const folded = foldByHand(opened, ['quiet', 'busy'], true);
    expect([...slimAreas(folded, new Set())]).toEqual(['quiet', 'busy']);
    expect(prune(folded, (k) => k === 'busy')).toEqual({ folded: ['busy'], opened: [] });
    expect(prune(folded, () => true)).toBe(folded);
  });

  it('no area folds under the pointer, nor one the user is in; what is folded there stays so', () => {
    const [was, next] = [new Set(['a', 'b']), new Set(['b', 'c', 'd'])];
    const keys = (over: boolean, looks: boolean, inUse: string[] = []) => [...quietNow(was, next, { over, looks, inUse })];
    expect(keys(false, false)).toEqual(['b', 'c', 'd']);
    expect(keys(false, false, ['b', 'c'])).toEqual(['b', 'd']);
    expect(keys(true, true)).toEqual(['a', 'b']); // nothing changes while the pointer moves
    expect(keys(true, false)).toEqual(['b']);
  });

  it('a key that is held presses a button once and shuts one thing, but still writes lines and still reaches a CLI', () => {
    const on = (...inside: string[]) => ({ closest: (sel: string) => (inside.some((x) => sel.split(', ').includes(x)) ? {} : null) }) as unknown as EventTarget;
    const held = (key: string, target: EventTarget, repeat = true) => heldAgain({ key, repeat, target });
    expect([held('Enter', on('button')), held('Escape', on('button')), held('Escape', on('textarea'))]).toEqual([true, true, true]);
    expect([held('Enter', on('button'), false), held('Enter', on('textarea')), held('Escape', on('.xterm')), held('ArrowDown', on('button'))]).toEqual([false, false, false, false]);
  });

  it('matches window shortcuts, from a text field only those that lead elsewhere, and none from xterm screens and dialogs', () => {
    const key = (key: string, extra: Partial<Parameters<typeof matchShortcut>[0]> = {}) => ({
      key,
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      target: null,
      ...extra,
    });
    expect(matchShortcut(key('1'), false)).toEqual({ kind: 'tab', index: 0 });
    expect(matchShortcut(key('9'), false)).toEqual({ kind: 'tab', index: 8 });
    expect(matchShortcut(key('j'), false)).toEqual({ kind: 'needs' });
    expect(matchShortcut(key('k'), false)).toEqual({ kind: 'palette' });
    expect(matchShortcut(key('f'), false)).toEqual({ kind: 'find' });
    expect(matchShortcut(key('n'), false)).toEqual({ kind: 'new_chat' });
    expect(matchShortcut(key(','), false)).toEqual({ kind: 'settings' });
    expect(matchShortcut(key('0'), false)).toEqual({ kind: 'zoom', dir: 'fit' });
    // With Shift or Option the key writes another sign, on each keyboard another one.
    expect(matchShortcut(key('=', { shiftKey: true, code: 'Digit0' }), false)).toEqual({ kind: 'fit', way: 'width' });
    expect(matchShortcut(key('º', { altKey: true, code: 'Digit0' }), false)).toEqual({ kind: 'fit', way: 'open' });
    expect(matchShortcut(key('='), false)).toEqual({ kind: 'zoom', dir: 'in' });
    expect(matchShortcut(key('+', { shiftKey: true }), false)).toEqual({ kind: 'zoom', dir: 'in' });
    expect(matchShortcut(key('-'), false)).toEqual({ kind: 'zoom', dir: 'out' });
    // macOS Option+[ / Option+] produce typographic quotes in e.key, matched via e.code.
    expect(matchShortcut(key('“', { altKey: true, code: 'BracketLeft' }), false)).toEqual({ kind: 'fold_all', fold: true });
    expect(matchShortcut(key('‘', { altKey: true, code: 'BracketRight' }), false)).toEqual({ kind: 'fold_all', fold: false });
    // Never fires when a dialog is open or focus is in an input, textarea, xterm screen, or dialog.
    expect(matchShortcut(key('n'), true)).toBeNull();
    const targetMatching = (hit: string) => ({ closest: (sel: string) => (sel.includes(hit) ? {} : null) }) as unknown as EventTarget;
    expect(matchShortcut(key('f', { target: targetMatching('textarea') }), false)).toBeNull();
    expect(matchShortcut(key('j', { target: targetMatching('.screen') }), false)).toBeNull();
    expect(matchShortcut(key('1', { target: targetMatching('.xterm') }), false)).toBeNull();
    expect(matchShortcut(key('k', { target: targetMatching('.screen') }), false)).toBeNull();
    // In a field of the app he goes on with the keys that lead elsewhere; the others belong to the field.
    const inField = (k: string, extra = {}) => matchShortcut(key(k, { target: targetMatching('textarea'), ...extra }), false)?.kind;
    expect(['k', 'j', 'n', ',', '1', '9'].map((k) => inField(k))).toEqual(['palette', 'needs', 'new_chat', 'settings', 'tab', 'tab']);
    expect(['z', 'f', '0', '=', '-'].map((k) => inField(k))).toEqual(Array(5).fill(undefined));
    expect(inField('k', { isComposing: true })).toBeUndefined();
    expect(matchShortcut(key('k'), true)).toBeNull();
    expect(matchShortcut(key('n', { target: targetMatching('dialog') }), false)).toBeNull();
  });

  it('palette finds projects, tasks, chats across all projects and actions in ranked order, with no approval actions', () => {
    const now = Date.parse('2026-12-17T12:00:00Z');
    const state = makeDemo(now).events.reduce(reduce, initialState);
    const model = new Model(state.app!, state.transcripts, new Set(), now);
    const items = buildPaletteItems({
      model,
      projects: model.projects.toReversed(),
      view: 'p-web',
      shut: false,
      hasFolded: false,
      hasUnfolded: true,
      needingCount: 5,
    });
    expect(items.filter((x) => x.kind === 'project').map((x) => x.shortcut)).toEqual(['⌘2', ...model.projects.map((_, i) => `⌘${i + 3}`)]);
    expect(items.find((x) => x.shortcut === '⌘3')!.label).toBe(model.projects.at(-1)!.name); // as the tabs stand
    // Safety: no palette item ever approves a permission; selecting a permission-waiting chat only opens it.
    expect(items.every((x) => !x.label.toLowerCase().startsWith('allow'))).toBe(true);
    const coder = items.find((x) => x.id === 'chat:c-tcode');
    expect(coder?.action).toEqual({ type: 'chat', chatId: 'c-tcode' });

    // Empty query puts chats needing you first.
    const empty = filterPalette(items, '');
    expect(empty[0]?.kind).toBe('chat');
    expect(empty[0]?.needs).toBe(true);

    // Cross-project search finds chats/tasks/projects outside the active view, ranking prefix matches first.
    const found = filterPalette(items, 'doc');
    expect(found[0]).toMatchObject({ kind: 'chat', label: 'Docs lead' });
    expect(found.some((x) => x.id === 'proj:p-docs')).toBe(true);

    // Turkish names, however the letters are typed or stored.
    const chats = ['İzmir gezisi', 'IŞIK raporu', 'Çalışma'.normalize('NFD')].map((label) => ({ ...found[0]!, id: label, label, sub: '', keywords: '' }));
    expect(['izmir', 'ışık', 'çalışma'].map((typed) => filterPalette(chats, typed).map((x) => x.id))).toEqual(chats.map((x) => [x.id]));

    // Exact label match beats substring match and actions are findable.
    expect(filterPalette(items, 'settings')[0]).toMatchObject({ kind: 'action', label: 'Settings' });
    expect(filterPalette(items, 'rules')[0]).toMatchObject({ kind: 'action', label: 'Settings' }); // by its old names too
    expect(filterPalette(items, 'setup')[0]).toMatchObject({ kind: 'action', label: 'Settings' });

    // Selection is tracked by item id: stays on the same item when rows arrive/leave above it, falls back to first if gone.
    const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    const picked = stepPaletteSelection(list, null, 1);
    expect(picked).toBe('b');
    expect(resolvePaletteSelection([{ id: 'new' }, ...list], picked)).toBe(2);
    expect(resolvePaletteSelection([{ id: 'b' }, { id: 'c' }], picked)).toBe(0);
    expect(resolvePaletteSelection([{ id: 'a' }, { id: 'c' }], picked)).toBe(0);
    expect(resolvePaletteSelection([], picked)).toBe(-1);
  });

  it('Allow guard rejects newly shown/shifted requests, double clicks, held keys, and rapid follow-up approvals', () => {
    const t0 = 10_000;
    // Too soon after appearing at its place.
    expect(mayAllow({ shownAt: t0, lastAllowAt: 0 }, { detail: 1 }, t0 + ALLOW_HOLD_MS - 1)).toBe(false);
    // Allowed once it has been visible at that place long enough.
    expect(mayAllow({ shownAt: t0, lastAllowAt: 0 }, { detail: 1 }, t0 + ALLOW_HOLD_MS)).toBe(true);
    // Second click of a double click never allows, even after the hold time.
    expect(mayAllow({ shownAt: t0, lastAllowAt: 0 }, { detail: 2 }, t0 + 5_000)).toBe(false);
    // Held/repeated Enter or Space never allows.
    expect(mayAllow({ shownAt: t0, lastAllowAt: 0 }, { detail: 0, repeat: true }, t0 + 5_000)).toBe(false);
    // Another request right after an earlier approval must also wait before accepting a press.
    const approvedAt = t0 + 2_000;
    expect(mayAllow({ shownAt: t0, lastAllowAt: approvedAt }, { detail: 1 }, approvedAt + ALLOW_HOLD_MS - 1)).toBe(false);
    expect(mayAllow({ shownAt: t0, lastAllowAt: approvedAt }, { detail: 1 }, approvedAt + ALLOW_HOLD_MS)).toBe(true);
  });

  it('takes a press only where the button stood for the short moment, whoever moved it, and also when it was not to be seen meanwhile', () => {
    const at = (y: number): Place => [300, y, 360, y + 24];
    // It is looked at again and again, here every 100 ms, and at the press, 60 ms after the last of these.
    const press = (places: readonly (Place | null)[], key = 'allow') => {
      let stood: Stood | null = null;
      places.slice(0, -1).forEach((p, i) => (stood = standing(stood, 'allow', p, 100 * i)));
      const now = 100 * (places.length - 2) + 60;
      stood = standing(stood, key, places.at(-1)!, now);
      return !!stood && mayAllow({ shownAt: stood.since, lastAllowAt: 0 }, { detail: 1 }, now);
    };
    const still = Array<Place>(15).fill(at(500));
    expect(press([...still, at(500)])).toBe(true);
    expect(press([...still, at(501)])).toBe(true); // half a pixel here and there is no move
    expect(press([...still, at(688)])).toBe(false); // since the last look
    expect(press([...still, at(688), at(688), at(688)])).toBe(false);
    expect(press([...still, ...Array<Place>(9).fill(at(688))])).toBe(true);
    expect(press([...still, ...still.map((_, i) => at(500 + i)), at(515)])).toBe(false); // slowly, a pixel at a time
    expect(press([...still, null, at(500), at(500)])).toBe(false); // the map was seen from far
    expect(press([...still, at(500)], 'the next request')).toBe(false);
  });

  it('counts a press only when it began on the same action, after the short moment', () => {
    const t0 = 10_000;
    const press = (key: string, beganAt: number) => mayAllow({ shownAt: t0, lastAllowAt: 0 }, { detail: 1, key: 'stop', began: { key, at: t0 + beganAt } }, t0 + 5_000);
    expect([press('stop', ALLOW_HOLD_MS), press('restart', ALLOW_HOLD_MS), press('stop', ALLOW_HOLD_MS - 1)]).toEqual([true, false, false]);
  });

  it('detects unsaved Rules edits and finds active limit-handover rules missing an account', () => {
    const now = Date.parse('2026-12-17T12:00:00Z');
    const state = makeDemo(now).events.reduce(reduce, initialState);
    const appRule = state.app!.rules.find((r) => r.scope.level === 'app')!;
    // Undefined vs null handover is not treated as an unsaved edit.
    expect(rulesEqual({ ...appRule, handover: undefined }, { ...appRule, handover: null })).toBe(true);
    expect(rulesEqual(appRule, { ...appRule, text: appRule.text + ' extra' })).toBe(false);

    // No handover rule on -> nothing flagged.
    const baseModel = new Model(state.app!, state.transcripts, new Set(), now);
    expect(handoverRulesMissing(baseModel, baseModel.account('acc-gemini'))).toEqual([]);
    expect(handoverRulesForNewAccount(baseModel, 'claude')).toEqual([]);

    // Active handover rule listing only acc-work flags acc-personal and new Claude accounts, and adds cleanly.
    const withHandover = {
      ...state.app!,
      rules: state.app!.rules.map((r) =>
        r.scope.level === 'app' ? { ...r, handover: { mode: 'most_weekly' as const, accounts: ['acc-work'] } } : r,
      ),
    };
    const m = new Model(withHandover, state.transcripts, new Set(), now);
    expect(handoverRulesMissing(m, m.account('acc-work'))).toEqual([]);
    const missing = handoverRulesMissing(m, m.account('acc-personal'));
    expect(missing).toHaveLength(1);
    expect(handoverRulesForNewAccount(m, 'claude')).toHaveLength(1);
    const updated = withAccountInHandover(missing[0]!, 'acc-personal');
    expect(updated.handover?.accounts).toEqual(['acc-work', 'acc-personal']);
  });

  it('what a chat needs has the request itself', () => {
    // Full command is exposed without truncation for permission requests.
    const now = Date.parse('2026-12-17T12:00:00Z');
    const state = makeDemo(now).events.reduce(reduce, initialState);
    const model = new Model(state.app!, state.transcripts, new Set(), now);
    const detail = needsDetail(model, model.chat('c-tcode')!);
    expect(detail.pending).not.toBeNull();
    expect(detail.pending!.requestId).toBe('perm-1');
  });

  it.each<[string, Partial<Chat>, boolean, string]>([
    ['starts', { state: 'starting' }, false, 'starting'],
    ['waits for another chat', { state: 'waiting_for_chat', waitingFor: 'c-tlead' }, false, 'blocked'],
    ['has work that nobody read', { state: 'finished_unread' }, false, 'unread'],
    ['is not known, without the engine', { state: 'working', quietSince: '2026-12-17T11:00:00Z', agents: [{ id: 'a', parentId: null, callId: 'a', name: 'a', kind: '', state: 'working', step: null, startedAt: '2026-12-17T11:00:00Z', endedAt: null }] }, true, 'offline'],
  ])('a folded task whose chat %s has the sign of that chat, as on the map, not the tick of done', (_, x, offline, sign) => {
    const now = Date.parse('2026-12-17T12:00:00Z');
    const { app } = makeDemo(now).events.reduce(reduce, initialState);
    const chat: Chat = { ...app!.chats.find((c) => c.id === 'c-tcode')!, step: null, agents: [], quietSince: null, ...x };
    const m = new Model({ ...app!, chats: [chat] }, {}, new Set(), now, {}, offline);
    expect([m.dot(m.chats[0]!), taskSummary(m, m.chats).dot, stateOf(m, { chats: m.chats, task: null }).is]).toEqual([sign, sign, sign]);
    expect(taskRun(m.chats)).toBe(['starting', 'blocked'].includes(sign) ? 'Stop' : 'Done');
  });

  it('folded task summary never hides waiting, crashed, or account-limit chats', () => {
    const now = Date.parse('2026-12-17T12:00:00Z');
    const state = makeDemo(now).events.reduce(reduce, initialState);
    const m = new Model(state.app!, state.transcripts, new Set(), now);
    // t-tokens has Coder (needs_permission) and Skeptic (account_limit): both show in alerts, waiting first.
    const tokens = taskSummary(m, m.chats.filter((c) => c.taskId === 't-tokens'));
    expect(tokens.dot).toBe('waiting');
    expect(tokens.border).toBe('waiting');
    expect(tokens.alerts.map((c) => c.id)).toEqual(['c-tcode', 'c-tskep']);
    // Even if only an account_limit chat or an already-seen crashed chat remains, bad border/dot and alert still show.
    const onlyLimit = taskSummary(m, [m.chat('c-tskep')!]);
    expect(onlyLimit.dot).toBe('limit');
    expect(onlyLimit.border).toBe('bad');
    expect(onlyLimit.alerts.map((c) => c.id)).toEqual(['c-tskep']);
    const seenCrash = new Model(state.app!, state.transcripts, new Set(), now, {}, false, [troubleOf(state.app!.chats.find((c) => c.id === 'c-dedit')!)!]);
    const onlyCrash = taskSummary(seenCrash, [seenCrash.chat('c-dedit')!]);
    expect(onlyCrash.dot).toBe('crashed');
    expect(onlyCrash.border).toBe('bad');
    expect(onlyCrash.alerts.map((c) => c.id)).toEqual(['c-dedit']);
    expect(chatsText(1)).toBe('1 chat');
    expect(chatsText(8)).toBe('8 chats');
    expect(chatsTitle(m.chats.filter((c) => c.taskId === 't-tokens'), 'in this task')).toBe('4 chats in this task, 1 working');
    expect(chatsTitle([], 'in this project')).toBe('0 chats in this project');
  });
});

it('a new chat goes to the project that shows, and from Home to the one in which he wrote last', () => {
  const projects = [{ id: 'shop' }, { id: 'atlas' }];
  const wrote = (projectId: string, userAt?: string) => ({ projectId, words: { seq: 1, userAt } });
  const chats = [wrote('atlas', '2026-12-22T14:00:00Z'), wrote('shop', '2026-12-22T12:00:00Z'), wrote('found', '2026-12-22T15:00:00Z'), wrote('shop')];
  expect(projectForNew(projects, chats, 'all', 'shop')).toBe('atlas'); // one that is not his own is not offered
  expect(projectForNew(projects, chats, 'shop', 'atlas')).toBe('shop');
  expect(projectForNew(projects, [], 'all', 'shop')).toBe('shop'); // the one that he opened last
  expect(projectForNew(projects, [], 'all', 'gone')).toBe('');
});
