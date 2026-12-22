import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { DemoEngine } from '../demo/engine';
import { Model } from '../model';
import { Meter } from './Meter';
import { ChatAbout, Composer } from './chat';
import { ImportDialog, NewTaskDialog, initialImportScope } from './dialogs';

afterEach(() => vi.unstubAllGlobals());

it('a chat whose effort was never set shows Default, not the first effort of the list', () => {
  const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
  const model = new Model(app, {});
  const c = app.chats.find((x) => model.modelInfo(x)?.efforts.length)!;
  const effort = (value: typeof c.effort) =>
    /<option[^>]* selected=""[^>]*>([^<]*)</.exec(renderToStaticMarkup(createElement(ChatAbout, { model, c: { ...c, effort: value }, run: async () => null, onMerge() {} })).split('Effort')[1]!)?.[1];
  expect([effort(null), effort('low')]).toEqual(['Default', 'low']);
});

it('shows how many tokens a chat holds, without a bar, while nobody knows how large its context is', () => {
  const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
  const model = new Model(app, {});
  const c = { ...app.chats[0]!, found: 'terminal' as const, contextTokens: 306_221, contextWindow: null };
  const meter = (contextWindow: number | null) => renderToStaticMarkup(createElement(Meter, { model, c: { ...c, contextWindow }, jobs: 0 }));
  expect(meter(null)).toMatch(/>306k<\/span>/);
  expect(meter(null)).not.toMatch(/<u>|\?/);
  expect(meter(1_000_000)).toMatch(/<u>.*31%/);
  expect(renderToStaticMarkup(createElement(Composer, { model, c } as unknown as Parameters<typeof Composer>[0]))).toContain('306k in context');
});

it('New task keeps the branch picked in a project over a reload, and never offers it in another project', () => {
  const demo = new DemoEngine(0);
  const app = (demo as unknown as { app: ConstructorParameters<typeof Model>[0] }).app;
  const model = new Model(app, {});
  const [one, two] = app.projects;
  const saved = new Map([['newtask:base', JSON.stringify({ [one!.id]: 'release/2.4' })]]);
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => saved.get(k) ?? null });
  const shown = (projectId: string) =>
    /from the branch.*?class="cut">([^<]*)</.exec(
      renderToStaticMarkup(createElement(NewTaskDialog, { model, projectId, run: () => new Promise(() => {}), onClose() {}, onCreated() {} })),
    )?.[1];
  expect(shown(one!.id)).toBe('release/2.4');
  expect(shown(two!.id)).toBe(two!.baseBranch);
});

it('Import shows project toggle and account pills, and DemoEngine imports multiple chats isolating failures', async () => {
  const demo = new DemoEngine(0);
  const app = (demo as unknown as { app: ConstructorParameters<typeof Model>[0] }).app;
  const model = new Model(app, {});
  const project = app.projects[0]!;
  const html = renderToStaticMarkup(createElement(ImportDialog, { model, projectId: project.id, run: () => new Promise(() => {}), onClose() {}, onOpened() {} }));
  expect(html).toContain('Which chats should come in?');
  expect(html).toContain('This project');
  expect(html).toContain('All folders');
  expect(html).toContain('All accounts');

  const all = (await demo.send({ type: 'list_existing_chats' })) as { accountId: string; sessionId: string; projectId: string | null }[];
  expect(new Set(all.map((e) => e.accountId)).size).toBeGreaterThan(1);
  expect(all.some((e) => e.projectId === project.id)).toBe(true);

  const res = (await demo.send({
    type: 'import_chats',
    projectId: project.id,
    taskId: null,
    items: [
      { accountId: 'acc-personal', sessionId: 'ex-3' },
      { accountId: 'acc-work', sessionId: 'does-not-exist' },
      { accountId: 'acc-work', sessionId: 'ex-2', forkOpen: true },
      { accountId: 'acc-gemini', sessionId: 'ex-5' },
    ],
  })) as { imported: { id: string; openElsewhere: boolean }[]; failed: { sessionId: string }[] };
  expect(res.imported).toHaveLength(3);
  expect(res.imported[1]!.openElsewhere).toBe(false);
  expect(res.failed.map((f) => f.sessionId)).toEqual(['does-not-exist']);
});

it('Import opens on All folders when the current project has no outside chats and others exist', () => {
  expect(initialImportScope('p1', [{ projectId: 'p2' }, { projectId: null }])).toBe('all');
  expect(initialImportScope('p1', [{ projectId: 'p1' }, { projectId: 'p2' }])).toBe('project');
  expect(initialImportScope('p1', [])).toBe('project');
  expect(initialImportScope(null, [{ projectId: 'p2' }])).toBe('all');
});
