import { describe, expect, it } from 'vitest';
import type { AppState, Chat } from '../../../shared/protocol';
import { withBothDay } from '../../demo/both-day';
import { makeDemo } from '../../demo/data';
import { withSideDay } from '../../demo/side-day';
import { Model } from '../../model';
import { allOf, find, fit, fold, marksOf, wordsIn } from './found';
import { chatEntries } from './menu';

const first = withSideDay(makeDemo()).events[0]!;
const app: AppState = first.type === 'snapshot' ? first.state : (undefined as never);
const modelOf = (state: AppState) => new Model(state, {}, new Set(), Date.now());
const listOf = (model: Model) => allOf({ model, projects: model.projects, view: 'all', shut: true, hasFolded: false, hasUnfolded: false, needingCount: 0 });

describe('the search', () => {
  const all = listOf(modelOf(app));
  const top = (typed: string) => find(all, typed)[0]?.rows[0]?.name;

  it('finds without accents, capitals and the dots of the Turkish i, and marks the letters as they stand', () => {
    expect(fold('İÇERİK ışığı Şema')).toBe('icerik isigi sema');
    const name = 'Kargo SAYFASI ışıkları';
    expect(marksOf(name, wordsIn('sayfasi isik')).map(([a, b]) => name.slice(a, b))).toEqual(['SAYFASI', 'ışık']);
  });

  it('puts the best name first, also by the first letters of its words, and an agent by what its chat is called', () => {
    expect(top('coord')).toBe('Coordinator');
    expect(find(all, 'fl')[0]!.rows.map((x) => x.name)).toEqual(['Refund flow', 'Frontend lead']);
    expect(top('turkce')).toMatch(/^Look at Türkçe metinler/);
    expect(find(all, 'coordinator failed').map((g) => g.rows[0]!.is)).toEqual(['failed']);
    expect(find(all, 'nobody is called this')).toEqual([]);
  });

  it('has the one sign of each chat: who is silent or used up is no failure, and does not wait for him', () => {
    const is = (x: Partial<Chat>) => {
      const c = { ...app.chats.find((c) => c.name === 'Refund flow')!, id: 'x', name: 'Zebra', needs: undefined, openRequests: undefined, ...x } as Chat;
      const row = listOf(modelOf({ ...app, chats: [c] })).find((f) => f.name === 'Zebra')!;
      return [row.is, row.needs];
    };
    const quietSince = '2026-12-17T10:00:00Z';
    expect([is({ state: 'working', quietSince }), is({ state: 'account_limit' }), is({ state: 'crashed' }), is({ state: 'asked_you', quietSince })]).toEqual([['silent', false], ['silent', false], ['failed', true], ['waits', true]]);
  });

  it('finds a chat of his own terminal by that word', () => {
    expect(find(all, 'terminals').find((g) => g.is === 'chat')?.rows.map((x) => x.name)).toEqual(['Find the 214 missing returns']);
  });

  it('finds the two that build both answers side by side', () => {
    const day = withBothDay(makeDemo(), 'rest').events[0]!;
    const rows = find(listOf(modelOf(day.type === 'snapshot' ? day.state : (undefined as never))), 'side by side').flatMap((g) => g.rows);
    expect(rows.map((x) => [x.name, x.action])).toEqual([['Side by side: Cart from the header', { type: 'both', first: 'b-cart', other: 'b-cart2' }]]);
  });

  it('finds a setting by its name and by what people call it, and leads to its line', () => {
    const best = (typed: string) => find(all, typed).find((g) => g.is === 'do')?.rows[0]?.action;
    const { id, name } = app.projects.find((p) => !p.found)!;
    expect(best(`trust ${name}`)).toEqual({ type: 'settings', place: `p:${id}`, line: 'trust' });
    for (const typed of ['warnings', 'looks']) expect(best(typed)).toMatchObject({ type: 'settings', line: 'set_unheard', section: 'chats' });
    for (const section of ['limits', 'permissions', 'look', 'projects']) expect(best(section)).toEqual({ type: 'settings', section });
    expect(find(all, '').flatMap((g) => g.rows).some((x) => x.action?.type === 'settings' && x.action.line)).toBe(false); // too many to look through
  });

  it('opens what it found, and answers nothing', () => {
    const [asks] = find(all, 'release text')[0]!.rows;
    expect(asks).toMatchObject({ needs: true, thing: { kind: 'chat', id: 's-perm2' } });
    expect(asks!.action).toBeUndefined();
  });

  it('shows with nothing typed who waits for him first, and says how many more there are', () => {
    const groups = find(all, '');
    expect(groups.map((g) => g.is)).toEqual(['waits', 'work', 'lately', 'project', 'do']);
    expect(groups[0]!.rows.every((x) => x.needs)).toBe(true);
    const agents = find(all, 'look at').find((g) => g.is === 'agent')!;
    expect(agents.rows.length + agents.more).toBe(14);
    expect(find(all, 'look at', new Set(['agent'])).find((g) => g.is === 'agent')!.rows).toHaveLength(14);
  });

  it('needs each word somewhere', () => {
    expect(fit({ own: 'refund flow', rest: 'harbor claude work' }, ['refund', 'harbor'])).toBe(4);
    expect(fit({ own: 'refund flow', rest: 'harbor claude work' }, ['refund', 'atlas'])).toBeNull();
  });
});

it('the menu of a chat has eight entries at most, and removing it is the last', () => {
  const model = modelOf(app);
  for (const c of model.chats) {
    const entries = chatEntries(model, c, { opens: 4, unfold: true }).flat();
    expect(entries.length).toBeLessThanOrEqual(8);
    expect(entries.at(-1)!.key).toBe('remove');
  }
});
