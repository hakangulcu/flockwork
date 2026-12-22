// The demo with other accounts, to look at Settings and at the first start (?accounts=). Every name is made up.
import type { Account, AccountLimits } from '../../shared/protocol';
import type { DemoData } from './data';

// no CLI on this Mac, nobody signed in, eight accounts in every state, one project in which nothing was done yet
export type AccountsDay = 'none' | 'out' | 'many' | 'new-project';

export function withAccounts(data: DemoData, which: AccountsDay): DemoData {
  const [first] = data.events;
  if (first?.type !== 'snapshot') return data;
  const later = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
  const { accounts, limits } = first.state;
  if (which === 'new-project') return { ...data, live: [], events: [{ ...first, state: { ...first.state, projects: first.state.projects.slice(0, 1), tasks: [], chats: [], removedChats: [], messages: [], messagesHidden: 0, pairs: [] } }] };
  const [work, , gemini] = accounts as [Account, Account, Account];
  const like = (a: Account, id: string, name: string, more: Partial<Account> = {}): Account => ({ ...a, id, name, configDir: `/Users/demo/.${a.provider}-${id}`, email: `${id}@demo.example`, ...more });
  const used = (accountId: string, week: number, hours: number, more: Partial<AccountLimits> = {}): AccountLimits => ({
    accountId,
    weekly: { usedPct: week, resetsAt: later(75) },
    fiveHour: { usedPct: hours, resetsAt: later(2.2) },
    updatedAt: later(-0.02),
    ...more,
  });
  const out = { signedIn: false, email: null, plan: null };
  const now: Record<Exclude<AccountsDay, 'new-project'>, { accounts: Account[]; limits: AccountLimits[] }> = {
    none: { accounts: [], limits: [] },
    out: { accounts: [{ ...work, ...out }, { ...gemini, ...out }], limits: [] },
    many: {
      accounts: [
        ...accounts,
        like(work, 'client', 'Müşteri işleri, İstanbul ve Şişli ofisi', { plan: 'Max plan' }),
        like(work, 'old', 'Claude Old', { loginExpiresAt: later(-3) }),
        like(gemini, 'home', 'Gemini Home', out),
        like(gemini, 'lab', 'Gemini Lab', { installed: false }),
        like(work, 'ollama', 'Ollama', { provider: 'local', plan: null, signedIn: null, local: { kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', defaultModel: 'qwen3.5:4b', contextWindow: 32_768, maxConcurrent: 1 }, localStatus: { reachable: true } as Account['localStatus'] }),
      ],
      limits: [...limits, used('client', 60, 12), used('old', 100, 30)],
    },
  };
  // The rules of a company stand above his own.
  const policy = which === 'many' ? { file: '/Library/Application Support/Orchestrator/policy.json', problem: null, weak: false, note: 'Ask it@acme.example.', lines: [{ words: 'Chats may push their branch', value: 'no' }, { words: 'Chats may use', value: 'accounts of acme.example' }] } : undefined;
  return { ...data, events: [{ ...first, state: { ...first.state, policy, ...now[which] } }, ...data.events.slice(1)] };
}
