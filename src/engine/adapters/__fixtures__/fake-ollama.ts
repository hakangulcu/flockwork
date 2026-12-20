// Tiny in-process fake Ollama / OpenAI-compatible server for tests (no sockets or ports).

export interface FakeOllamaState {
  online: boolean;
  tags: { name: string; size?: number }[];
  ps: { name: string; context_length?: number }[];
  v1Models?: { id: string; max_model_len?: number }[];
  requests: { method: string; url: string }[];
}

export function createFakeOllama(initial: Partial<FakeOllamaState> = {}) {
  const state: FakeOllamaState = {
    online: initial.online ?? true,
    tags: initial.tags ?? [
      { name: 'qwen3.5:4b', size: 2_800_000_000 },
      { name: 'lfm3:1.7b', size: 1_100_000_000 },
    ],
    ps: initial.ps ?? [{ name: 'qwen3.5:4b', context_length: 65_536 }],
    v1Models: initial.v1Models ?? [],
    requests: [],
  };

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? 'GET';
    state.requests.push({ method, url });
    if (!state.online) throw new TypeError('fetch failed: ECONNREFUSED');
    const parsed = new URL(url);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (parsed.pathname === '/api/tags') return json({ models: state.tags });
    if (parsed.pathname === '/api/ps') return json({ models: state.ps });
    if (parsed.pathname === '/v1/models') return json({ data: state.v1Models });
    return json({ error: 'not found' }, 404);
  };

  return { state, fetch: fetchImpl };
}
