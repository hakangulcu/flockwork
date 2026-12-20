import { describe, expect, it } from 'vitest';
import { makeDemo } from '../demo/data';
import { Model } from '../model';
import { matchShortcut } from '../shortcuts';
import { chatsText, chatsTitle, taskSummary } from '../taskFold';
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
    expect(matchShortcut(key('n', { target: targetMatching('dialog') }), false)).toBeNull();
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
