// The lines of a chat for a view that shows them, and the place where some are missing: it loads them once it comes near what
// can be seen.
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Chat, Id, PartOf, TranscriptEvent, TranscriptPart } from '../../shared/protocol';
import type { Model } from '../model';
import { agentAnswers, type Row } from '../rows';
import { LoadLines, PANEL_LINES, merge, readAgain, withSince } from '../state/transcript';
import { Button } from './parts';

const NONE: TranscriptEvent[] = [];
const SOON_MS = 60; // a place that only passes by is not where somebody stays
const AGAIN_MS = 1_000; // after a load that failed, as while the connection is down
const LET_GO = 2_000; // lines of the chat that shows: at its end the older ones go

// Does it, and again until it works, as long as what it depends on stays the same. Says whether it failed the last time.
function useUntilDone(go: (() => Promise<void>) | null, after: number, deps: readonly unknown[]): boolean {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
    if (!go) return;
    let gone = false;
    const run = () =>
      go().catch(() => {
        if (gone) return;
        setFailed(true);
        timer = setTimeout(run, AGAIN_MS);
      });
    let timer = setTimeout(run, after);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return failed;
}

// from: a line to show first. place: that line, or the chat's beginning, once it is here. end: whether the view is at the end.
export function useLines(model: Model, c: Chat, from?: number) {
  const { load, reading } = useContext(LoadLines);
  const events = model.transcripts[c.id];
  const lead = model.past[c.id]?.lead ?? NONE;
  const [times, setTimes] = useState(0); // how often the user went to the beginning
  const want = times ? 1 : from;
  const has = want !== undefined && !!events?.some((e) => e.seq === want);
  const met = useRef<number | undefined>(undefined);
  if (has) met.current = want;
  const place = has ? want : undefined; // not any more once the view let go of it
  const here = want === undefined || met.current === want;
  const any = !!events;
  useUntilDone(any && !here ? () => load(c.id, { at: want }) : null, 0, [load, c.id, any, want, here, times]);
  useEffect(() => {
    reading.current = c.id;
    return () => void (reading.current = null);
  }, [reading, c.id]);
  const end = useRef(true);
  const keep = useRef({ most: LET_GO, fills: 0, busy: false }); // fills: how often the view asked for more since they went
  const held = events?.length ?? 0;
  useEffect(() => {
    const k = keep.current;
    if (held <= k.most || !end.current || k.busy) return;
    // It needs that many to be full, as when a long turn is folded to one line: they would come back at once.
    Object.assign(k, { most: k.fills > 3 ? 2 * held : LET_GO, fills: 0, busy: true });
    void load(c.id, { before: null, limit: PANEL_LINES }, () => end.current)
      .catch(() => {})
      .finally(() => (k.busy = false));
  }, [load, c.id, held]);
  const begin = useCallback(() => {
    met.current = undefined;
    setTimes((n) => n + 1);
  }, []);
  const fill = useCallback((of: PartOf) => (keep.current.fills++, load(c.id, of)), [load, c.id]);
  return { events, lead, place, times, end, begin, fill };
}

// What these agents gave back at their end, by the call that started each: from the lines held, and asked for once if it is older.
export function useAnswers(model: Model, c: Chat, callIds: readonly string[]): Map<string, string> {
  const events = model.transcripts[c.id] ?? NONE;
  const held = useMemo(() => agentAnswers(events), [events]);
  const ends = useEnds(model, c, callIds.filter((id) => !held.has(id)));
  return useMemo(() => new Map([...agentAnswers(ends), ...held]), [ends, held]);
}

// How these agents ended, and these lines of the chat, with those that are held.
export function useEnds(model: Model, c: Chat, ends: readonly string[], numbers: readonly number[] = []): TranscriptEvent[] {
  const { read } = useContext(LoadLines);
  const [got, setGot] = useState<TranscriptEvent[]>([]);
  const chatId = c.id;
  const events = model.transcripts[chatId] ?? NONE;
  const here = useMemo(() => events.filter((e) => numbers.includes(e.seq)), [events, numbers.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  const lines = numbers.filter((n) => !here.some((e) => e.seq === n));
  const asked = useRef(new Set<string | number>());
  const wanted = JSON.stringify([ends, lines]);
  useEffect(() => {
    const want = new Set<string | number>([...ends, ...lines]);
    for (const x of asked.current) if (!want.has(x)) asked.current.delete(x); // it works again
    const fresh = { ends: ends.filter((x) => !asked.current.has(x)), lines: lines.filter((x) => !asked.current.has(x)) };
    const all = [...fresh.ends, ...fresh.lines];
    if (!all.length) return;
    for (const x of all) asked.current.add(x);
    read(chatId, fresh).then(
      ({ events }) => setGot((g) => merge(g, events)),
      () => all.forEach((x) => asked.current.delete(x)),
    );
  }, [read, chatId, wanted]); // eslint-disable-line react-hooks/exhaustive-deps
  return useMemo(() => merge(here, got), [here, got]);
}

// What one agent of a chat did, from its start, also when the chat's own lines do not go back that far. null: not here yet.
export function useAgentLines(model: Model, c: Chat, callId: string) {
  const { read } = useContext(LoadLines);
  const [got, setGot] = useState<TranscriptPart | null>(null);
  const held = model.transcripts[c.id] ?? NONE;
  const events = useMemo(() => got && withSince(got, held), [got, held]);
  const missing = !events;
  useUntilDone(missing ? () => read(c.id, { agent: callId }).then((part) => setGot((g) => readAgain(g, part))) : null, 0, [read, c.id, callId, missing, got?.through]);
  const last = useRef(events);
  if (events) last.current = events; // while it is read again
  const before = got?.more ? got.events[0]?.seq : undefined;
  const fill = useCallback(
    () => read(c.id, { agent: callId, before }).then((part) => setGot((g) => g && { ...g, more: part.more, lead: merge(g.lead, part.lead), events: merge(part.events, g.events) })),
    [read, c.id, callId, before],
  );
  return { events: last.current, before, fill };
}

export function Gap({ gap, fill, onBegin }: { gap: Extract<Row, { kind: 'gap' }>; fill(of: PartOf): Promise<void>; onBegin?(): void }) {
  const box = useRef<HTMLDivElement>(null);
  const { before, after } = gap;
  const load = () => {
    const view = box.current?.closest('.scroll')?.getBoundingClientRect();
    if (!view) return Promise.resolve();
    // Who reads down to it goes on with the lines behind the last one, who reads up with those in front of the next.
    const down = after > 0 && box.current!.getBoundingClientRect().top > view.top + view.height / 2;
    return fill(down ? { after } : { before });
  };
  const failed = useUntilDone(load, SOON_MS, [fill, before, after]);
  return (
    <div ref={box} className="note">
      {failed ? 'These lines could not be loaded yet. Trying again… ' : after ? 'Loading more lines… ' : 'Loading earlier lines… '}
      {!after && onBegin && (
        <Button small title="The first lines of this chat" onClick={onBegin}>
          Go to the beginning
        </Button>
      )}
    </div>
  );
}
