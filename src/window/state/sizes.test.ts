import { describe, expect, it } from 'vitest';
import { ALLOW_HOLD_MS, mayAllow } from '../allowGuard';
import { makeDemo } from '../demo/data';
import { Model } from '../model';
import { buildPaletteItems, filterPalette, resolvePaletteSelection, stepPaletteSelection } from '../palette';
import { handoverRulesForNewAccount, handoverRulesMissing, rulesEqual, withAccountInHandover } from '../rulesHelper';
import { matchShortcut } from '../shortcuts';
import { chatsText, chatsTitle, taskSummary } from '../taskFold';
import { needsDetail, stableOrder } from '../triage';
import { initialState, reduce } from './reducer';
import { LOG_HEIGHT, SIDE_WIDTH, clampSize, logLimits, parseFolded, pruneFolded, sideLimits } from './sizes';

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
    for (const width of [480, 640, 860, 861, 900, 1080, 1081, 1440]) {
      const tree = width > 860 ? 246 : 0; // hidden below that
      expect(width - tree - clampSize(5000, SIDE_WIDTH, sideLimits(width)), `map left at ${width}`).toBeGreaterThanOrEqual(120);
    }
    expect(clampSize(5000, SIDE_WIDTH, sideLimits(320))).toBe(300); // only the panel's own minimum wins over the map
    expect(clampSize(10, SIDE_WIDTH, sideLimits(1440))).toBeGreaterThanOrEqual(280);
  });

  it('parses folded task ids safely and prunes finished, removed, suggested, or removed-project tasks', () => {
    expect(parseFolded(['t1', 't1', 42, '', null, 't2'])).toEqual(['t1', 't2']);
    expect(parseFolded('broken')).toEqual([]);
    const live = new Set(['t-open']);
    // t-done (finished), t-gone (removed), t-proj-gone (removed project), t-sugg (suggested) are all dropped.
    expect(pruneFolded(['t-open', 't-done', 't-gone', 't-proj-gone', 't-sugg'], live)).toEqual(['t-open']);
    const unchanged = ['t-open'];
    expect(pruneFolded(unchanged, live)).toBe(unchanged);
  });

  it('matches window shortcuts and ignores keys in text fields, xterm screens, and dialogs', () => {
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
    expect(matchShortcut(key('0'), false)).toEqual({ kind: 'zoom', dir: 'fit' });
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
    expect(matchShortcut(key('k', { target: targetMatching('textarea') }), false)).toBeNull();
    expect(matchShortcut(key('k'), true)).toBeNull();
    expect(matchShortcut(key('n', { target: targetMatching('dialog') }), false)).toBeNull();
  });

  it('palette finds projects, tasks, chats across all projects and actions in ranked order, with no approval actions', () => {
    const now = Date.parse('2026-12-17T12:00:00Z');
    const state = makeDemo(now).events.reduce(reduce, initialState);
    const model = new Model(state.app!, state.transcripts, new Set(), now);
    const items = buildPaletteItems({
      model,
      view: 'p-shop',
      shut: false,
      hasFolded: false,
      hasUnfolded: true,
      needingCount: 5,
    });
    // Safety: no palette item ever approves a permission; selecting a permission-waiting chat only opens it.
    expect(items.every((x) => !x.label.toLowerCase().startsWith('allow'))).toBe(true);
    const coder = items.find((x) => x.id === 'chat:c-code');
    expect(coder?.action).toEqual({ type: 'chat', chatId: 'c-code' });

    // Empty query puts chats needing you first.
    const empty = filterPalette(items, '');
    expect(empty[0]?.kind).toBe('chat');
    expect(empty[0]?.needs).toBe(true);

    // Cross-project search finds chats/tasks/projects outside the active view, ranking prefix matches first.
    const found = filterPalette(items, 'billing');
    expect(found[0]).toMatchObject({ kind: 'chat', label: 'Billing lead' });
    expect(found.some((x) => x.id === 'proj:p-billing')).toBe(true);

    // Exact label match beats substring match and actions are findable.
    const rules = filterPalette(items, 'rules');
    expect(rules[0]).toMatchObject({ kind: 'action', label: 'Rules' });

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

  it('triage queue keeps existing row order stable under the mouse as chats arrive and leave, and exposes full command text', () => {
    // Existing items stay in place; newly arrived items append to the end; resolved items drop cleanly.
    const o1 = stableOrder(['c1', 'c2', 'c3'], ['c3', 'c1', 'c4', 'c2']);
    expect(o1).toEqual(['c1', 'c2', 'c3', 'c4']);
    const o2 = stableOrder(o1, ['c4', 'c1', 'c5']);
    expect(o2).toEqual(['c1', 'c4', 'c5']);
    expect(stableOrder(o2, ['c1', 'c4', 'c5'])).toBe(o2);

    // Full command is exposed without truncation for permission requests.
    const now = Date.parse('2026-12-17T12:00:00Z');
    const state = makeDemo(now).events.reduce(reduce, initialState);
    const model = new Model(state.app!, state.transcripts, new Set(), now);
    const detail = needsDetail(model, model.chat('c-code')!);
    expect(detail.pending).not.toBeNull();
    expect(detail.pending!.requestId).toBe('perm-1');
  });

  it('folded task summary never hides waiting, crashed, or account-limit chats', () => {
    const now = Date.parse('2026-12-17T12:00:00Z');
    const state = makeDemo(now).events.reduce(reduce, initialState);
    const m = new Model(state.app!, state.transcripts, new Set(), now);
    // t-totals has Coder (needs_permission) and Reviewer (account_limit): both show in alerts, waiting first.
    const totals = taskSummary(m, m.chats.filter((c) => c.taskId === 't-totals'));
    expect(totals.dot).toBe('waiting');
    expect(totals.border).toBe('waiting');
    expect(totals.alerts.map((c) => c.id)).toEqual(['c-code', 'c-review']);
    // Even if only an account_limit chat or an already-seen crashed chat remains, bad border/dot and alert still show.
    const onlyLimit = taskSummary(m, [m.chat('c-review')!]);
    expect(onlyLimit.dot).toBe('limit');
    expect(onlyLimit.border).toBe('bad');
    expect(onlyLimit.alerts.map((c) => c.id)).toEqual(['c-review']);
    const seenCrash = new Model(state.app!, state.transcripts, new Set(), now, {}, false, ['c-deploy crashed']);
    const onlyCrash = taskSummary(seenCrash, [seenCrash.chat('c-deploy')!]);
    expect(onlyCrash.dot).toBe('crashed');
    expect(onlyCrash.border).toBe('bad');
    expect(onlyCrash.alerts.map((c) => c.id)).toEqual(['c-deploy']);
    expect(chatsText(1)).toBe('1 chat');
    expect(chatsText(8)).toBe('8 chats');
    expect(chatsTitle(m.chats.filter((c) => c.taskId === 't-totals'), 'in this task')).toBe('3 chats in this task, 1 working');
    expect(chatsTitle([], 'in this project')).toBe('0 chats in this project');
  });
});
