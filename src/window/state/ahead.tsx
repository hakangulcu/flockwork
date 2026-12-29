// A page whose file is loaded when he comes to it first, or ahead of that (ahead()). Loading the file alone is not enough: React waits
// also for a lazy page whose file is there, and then keeps what stands in its place for 0.3 s, on Home an empty ground. So a page
// that is there is drawn itself.
import { lazy, useState, type ComponentType } from 'react';

export type Ahead<P extends object> = ComponentType<P> & { ahead(): void };

export function loadedAhead<P extends object>(load: () => Promise<ComponentType<P>>): Ahead<P> {
  let there: ComponentType<P> | null = null;
  const get = async () => (there ??= await load());
  const Later = lazy(async () => ({ default: await get() })) as unknown as ComponentType<P>;
  function Page(props: P) {
    const [Now] = useState(() => there ?? Later); // for as long as it stands: another one would begin anew
    return <Now {...props} />;
  }
  return Object.assign(Page, { ahead: () => void get().catch(() => {}) }); // that failed: it is loaded again when he comes
}
