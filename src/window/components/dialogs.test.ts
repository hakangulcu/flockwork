import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { DemoEngine } from '../demo/engine';
import { Model } from '../model';
import { ChatAbout } from './chat';
import { NewTaskDialog } from './dialogs';

afterEach(() => vi.unstubAllGlobals());

it('a chat whose effort was never set shows Default, not the first effort of the list', () => {
  const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
  const model = new Model(app, {});
  const c = app.chats.find((x) => model.modelInfo(x)?.efforts.length)!;
  const effort = (value: typeof c.effort) =>
    /<option[^>]* selected=""[^>]*>([^<]*)</.exec(renderToStaticMarkup(createElement(ChatAbout, { model, c: { ...c, effort: value }, run: async () => null, onMerge() {} })).split('Effort')[1]!)?.[1];
  expect([effort(null), effort('low')]).toEqual(['Default', 'low']);
});

it('New task keeps the branch picked in a project over a reload, and never offers it in another project', () => {
  const demo = new DemoEngine(0);
  const app = (demo as unknown as { app: ConstructorParameters<typeof Model>[0] }).app;
  const model = new Model(app, {});
  const [one, two] = app.projects;
  const saved = new Map([[`newtask:base:${one!.id}`, '"release/2.4"']]);
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => saved.get(k) ?? null });
  const shown = (projectId: string) =>
    /class="combo"[^>]*>([^<]*)</.exec(
      renderToStaticMarkup(createElement(NewTaskDialog, { model, projectId, run: () => new Promise(() => {}), onClose() {}, onCreated() {} })),
    )?.[1];
  expect(shown(one!.id)).toBe('release/2.4');
  expect(shown(two!.id)).toBe(two!.baseBranch);
});
