// --fake: the whole run without a real CLI and without quota. A home of its own, a `claude` and an `agy` that are the fakes of
// the test suite, and a stand-in for the user who answers the trust questions in the window.
import fs from 'node:fs';
import path from 'node:path';
import type { EngineEvent } from '../../src/shared/protocol.js';
import { WindowLink, type TestApp } from './app.js';
import type { Order } from './plan.js';

const FIXTURES = path.resolve(import.meta.dirname, '../../src/engine/adapters/__fixtures__');

const LEFT_OUT = ['S5', 'N7']; // one starts no subagents, and one opens no chat

export interface FakeMac {
  home: string;
  accountsFile: string;
  bin: string;
  ordersFile: string; // what its CLIs do (fake-orders.mjs)
  setOrders(orders: Order[]): void;
}

// names: of the two Claude accounts. claude: more for the scenario of its `claude`.
export function makeFakeMac(dir: string, names = ['Claude One', 'Claude Two'], more: Record<string, unknown> = {}): FakeMac {
  const at = (...p: string[]) => path.join(dir, ...p);
  for (const d of ['bin', 'fake', '.claude', '.claude-second', '.gemini']) fs.mkdirSync(at(d), { recursive: true });
  const common = { orders: at('fake/orders.json'), record: at('fake/record.jsonl'), trust: true };
  const claude = {
    ...common,
    ...more,
    version: '2.1.354',
    authStatus: { loggedIn: true, authMethod: 'claude.ai', email: 'someone@example.com', subscriptionType: 'max' },
    init: { models: [{ value: 'haiku', displayName: 'Haiku', description: 'Haiku 5.5', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'] }] },
    usageStdout: JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Current session: 12% used\nCurrent week (all models): 30% used' }),
  };
  const agy = {
    ...common,
    useEnvHome: true,
    configOptions: Object.entries({ model: ['gemini-helium'], thought_level: ['low', 'high'], mode: ['default', 'auto', 'accept-edits', 'plan'] }).map(([id, all]) => ({ id, name: id, type: 'select', currentValue: all[0], options: all.map((value) => ({ value, name: value })) })),
    loginStatus: 'Signed in as someone@example.com (Google OAuth).',
    modelsOutput: 'gemini-helium-low\tGemini Helium (Low)\ngemini-helium-high\tGemini Helium (High)\n',
    usage: { status: 'SUCCESS', command: { data: { groups: [{ name: 'Gemini Models', buckets: [{ id: 'gemini-5h', remaining_fraction: 0.75 }, { id: 'gemini-weekly', remaining_fraction: 0.5 }] }] } } },
  };
  for (const [name, scenario, file] of [['claude', claude, 'fake-claude-screen.mjs'], ['agy', agy, 'fake-agy-screen.mjs']] as const) {
    fs.writeFileSync(at('fake', `${name}.json`), JSON.stringify(scenario));
    fs.writeFileSync(at('bin', name), `#!/bin/bash\nexec -a ${name} "${process.execPath}" --no-warnings "${path.join(FIXTURES, file)}" "${at('fake', `${name}.json`)}" "$@"\n`, { mode: 0o755 });
  }
  fs.writeFileSync(common.orders, '{}');
  const accountsFile = at('fake/accounts.json');
  fs.writeFileSync(accountsFile, JSON.stringify([{ name: names[0], provider: 'claude', configDir: null }, { name: names[1], provider: 'claude', configDir: at('.claude-second') }, { name: 'Gemini', provider: 'gemini', configDir: null }]));
  return {
    home: dir,
    accountsFile,
    bin: at('bin'),
    ordersFile: common.orders,
    // As a real model may, two leave out what they have to do, until they are told once more.
    setOrders: (orders) => fs.writeFileSync(common.orders, JSON.stringify(Object.fromEntries(orders.map(({ id, does, says }) => [id, { does: LEFT_OUT.includes(id) ? [] : does, says }])))),
  };
}

// The user, at a window of their own: trusts each project once.
export async function answerTrust(app: TestApp): Promise<() => void> {
  const link = new WindowLink(app);
  const asked = new Set<string>();
  link.on((e: EngineEvent) => {
    for (const c of e.type === 'chat' ? [e.chat] : e.type === 'snapshot' ? e.state.chats : []) {
      if (!c.asksTrust || asked.has(c.projectId)) continue;
      asked.add(c.projectId);
      void link.send({ type: 'trust_project', projectId: c.projectId, on: true });
    }
  });
  await link.connect();
  return () => link.close();
}
