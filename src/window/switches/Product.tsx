// The product that runs in the folder of Switches: how it starts, where it runs, and how that differs from what is on now.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { MixConfirm, MixRun, MixState, WindowCommandBody } from '../../shared/protocol';
import type { ProductPlace } from '../../main/bridge';
import { isRead } from '../allowGuard';
import { RequestButton } from '../components/AllowButton';
import { Button, IconButton, Menu, type MenuItem } from '../components/parts';
import { useCut } from '../components/useCut';
import { useRead } from '../components/WholeRequest';
import { literal } from '../literal';
import type { Connection } from '../state/client';
import { useDraft } from '../state/drafts';
import { Say } from './parts';
import { asOf, cut, inFiles, sinceOf } from './words';

export type Act = (body: WindowCommandBody) => Promise<MixState | null>; // null: it did not go, and he was told why

const UNKNOWN = 'The app cannot tell what this runs';
// A command that may name a script of package.json: the engine says what that is before it starts.
const maybeScript = (command: string) => /(^|[\s;&|(/])(npm|npx|pnpm|pnpx|yarn|bun|bunx)(\s|$)/.test(command);
// It opens only a page of this Mac (main/product.ts); any other address stands there as words.
export const opens = (address: string): boolean => /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(address);

export function Product({ mix, run, product, name, busy, act, conn, onAway, onPlace, setupCommand, now }: {
  mix: MixState;
  run: MixRun;
  product: string;
  name(id: string): string;
  busy: boolean;
  act: Act;
  conn: Connection;
  onAway(): void;
  onPlace?(what: ProductPlace): void; // missing: outside the app
  setupCommand: string; // of the project; '': it has none
  now: number;
}) {
  const [changing, setChanging] = useState(false);
  const [blind, setBlind] = useState(''); // the command that he gave and that the engine knows no script for
  const [out, setOut] = useState(false);
  const projectId = mix.projectId;
  const button = (label: string, onPress: () => void, off: boolean, of = '') => (
    <RequestButton key={label} requestKey={`mix:${projectId}:${label}:${of}`} disabled={off} onPress={onPress}>
      {label}
    </RequestButton>
  );
  const start = (label: string) => button(label, () => void act({ type: 'start_mix', projectId }), busy, `${run.command}:${mix.commit}`); // it runs what lies there now
  const stop = button('Stop', () => void act({ type: 'stop_mix', projectId }), false); // also while a start is on its way
  const items: MenuItem[] = [
    { label: 'Change how it starts…', disabled: !run.command, onPick: () => setChanging(true) },
    'line',
    { label: 'Open its folder in Finder', disabled: !mix.folder || !onPlace, onPick: () => onPlace?.('folder') },
    { label: 'Take the folder away…', disabled: !mix.folder, onPick: onAway },
    ...(mix.notes.length ? (['line', { label: 'Not all of the settings went', title: mix.notes.map(literal).join('\n'), disabled: true, onPick: () => {} }] as const) : []),
  ];
  const more = <More key="more" items={items} />;
  const output = (
    <button type="button" className="s-link" aria-expanded={out} onClick={() => setOut(!out)}>
      {out ? 'Hide output' : 'Output'}
    </button>
  );
  const command = <code>{literal(run.command ?? '')}</code>;
  const put = mix.changed.length > 0 && (
    <p className="mx-quiet mx-put">
      {inFiles(mix.changed)} {mix.changed.length === 1 ? 'was' : 'were'} changed where {product} runs.{' '}
      <RequestButton requestKey={`mix:put:${mix.changed.join('\n')}`} className="mx-inline" disabled={busy} title={`What was written in ${mix.changed.length === 1 ? 'it' : 'them'} here is lost${mix.changed.length > 1 ? `:\n${mix.changed.map(literal).join('\n')}` : ''}`} onPress={() => void act({ type: 'put_back_mix', projectId, files: mix.changed })}>
        {mix.changed.length === 1 ? 'Put it back' : 'Put them back'}
      </RequestButton>
    </p>
  );
  const setup = mix.setup;
  const setsUp = <Setup mix={mix} command={setupCommand} now={now} />;
  let body: ReactNode;
  if (!run.command || changing)
    body = <How setsUp={setsUp} hasSetup={!!setupCommand} run={run} product={product} projectId={projectId} busy={busy} act={act} onBlind={setBlind} onDone={() => setChanging(false)} onCancel={changing ? () => setChanging(false) : undefined} more={!changing && mix.folder ? more : null} />;
  else if (run.confirm)
    body = <Changed setsUp={setsUp} key={`${run.command}\n${run.confirm.runs}`} run={run} confirm={run.confirm} projectId={projectId} busy={busy} act={act} acts={<>{run.is === 'running' || run.is === 'waits' ? stop : null}{more}</>} />;
  else if (setup?.is === 'failed' && run.is !== 'running')
    body = (
      <>
        <Say bad name={`The setup failed, so ${product} was not started`} acts={<>{start('Try again')}{more}</>}>
          <p className="mx-quiet">
            <code>{literal(setup.command)}</code>, at {asOf(setup.at, now)}
          </p>
        </Say>
        <Last text={setup.text} />
      </>
    );
  else if (run.is === 'waits')
    body = (
      <Say name={`${product} starts in a moment`} acts={<>{stop}{more}</>}>
        {setup?.is === 'running' && (
          <p className="mx-quiet">
            <code>{literal(setup.command)}</code> runs first, since {asOf(setup.at, now)}
          </p>
        )}
      </Say>
    );
  else if (run.is === 'off')
    body = (
      <>
        <Say name={`${product} does not run`} acts={<>{start('Start')}{mix.doing === 'start' && stop}{more}</>}>
          <p className="mx-quiet">{command}</p>
          {blind === run.command && <p className="mx-quiet">{notShown(run.command)}</p>}
        </Say>
        {setsUp}
        {put}
      </>
    );
  else if (run.is === 'ended')
    body = (
      <>
        <Say bad={!!run.code} name={`${product} ended by itself${run.code ? `, with code ${run.code}` : ''}`} acts={<>{start('Start again')}{more}</>}>
          <p className="mx-quiet">
            {command}
            {run.at && <>, at {asOf(run.at, now)}</>}
            {run.last && <> · {output}</>}
          </p>
          {!run.code && run.why && <p className="mx-quiet">{literal(run.why)}</p>}
        </Say>
        {run.last && (out ? <Output conn={conn} projectId={projectId} /> : <Last text={run.last} />)}
        {setsUp}
        {put}
      </>
    );
  else {
    const since = sinceOf(run, mix, name);
    const other = run.behind && !run.since; // it was started with another command, and the app does not say which
    body = (
      <>
        <Say
          name={
            run.address ? (
              <>
                {product} runs at{' '}
                {opens(run.address) && onPlace ? (
                  <button type="button" className="mx-at" title="Opens in your browser" onClick={() => onPlace('address')}>
                    {literal(run.address.slice('http://'.length).replace(/\/$/, ''))}
                  </button>
                ) : (
                  literal(run.address)
                )}
              </>
            ) : (
              `${product} runs`
            )
          }
          acts={<>{start('Start again')}{stop}{more}</>}
        >
          <p className="mx-quiet mx-cmd" data-under={!!since || undefined}>
            {!other && command}
            {run.at && ` ${other ? 'Since' : 'since'} ${asOf(run.at, now)}`} ·{' '}
            {output}
          </p>
          {!run.address && <p className="mx-quiet">It has not named an address yet.</p>}
          {since && (
            <div className="mx-under">
              <p className="mx-since">{since}</p>
              <p className="mx-quiet">{run.since ? 'It may show the change already. Start again makes sure.' : <>Start again takes {command}.</>}</p>
              {other && blind === run.command && <p className="mx-quiet">{notShown(run.command)}</p>}
            </div>
          )}
        </Say>
        {put}
        {out && <Output conn={conn} projectId={projectId} />}
      </>
    );
  }
  return (
    <section className="mx-run" aria-label={product}>
      {body}
    </section>
  );
}

// Its block scrolls when it is long, and would cut a menu that hangs in it: this one lies over the window.
function More({ items }: { items: readonly MenuItem[] }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const was = useRef(false); // a press beside the menu shuts it, also one on its own button
  return (
    <>
      <IconButton
        type="button"
        icon="more"
        label="More"
        aria-haspopup="menu"
        aria-expanded={!!at}
        onPointerDown={() => void (was.current = !!at)}
        onClick={(e) => {
          const { left, top, bottom } = e.currentTarget.getBoundingClientRect();
          const high = 12 + items.length * 32;
          setAt(was.current ? null : { x: left, y: bottom + high > innerHeight ? top - high : bottom + 4 });
          was.current = false;
        }}
      />
      {at && <Menu label="More" at={at} items={items} onClose={() => setAt(null)} />}
    </>
  );
}

// The setup command of the project runs with a switch, so also before he said how the product starts, and before any Start.
function Setup({ mix: { setup, folder }, command, now }: { mix: MixState; command: string; now: number }) {
  if (setup?.is === 'running')
    return (
      <p className="mx-quiet">
        Your setup command <code>{literal(setup.command)}</code> runs, since {asOf(setup.at, now)}.
      </p>
    );
  if (setup?.is === 'failed')
    return (
      <>
        <p className="mx-since">
          <b data-bad="">The setup failed</b>, at {asOf(setup.at, now)}: <code>{literal(setup.command)}</code>. The next switch runs it again.
        </p>
        {setup.text && <Last text={setup.text} />}
      </>
    );
  if (!command || setup) return null;
  return (
    <p className="mx-quiet">
      Your setup command <code>{literal(command)}</code> runs with the {folder ? 'next' : 'first'} switch.
    </p>
  );
}

const notShown = (command: string) => (
  <>
    What <code>{literal(cut(command, 80))}</code> runs is not shown here.
  </>
);

/* ---------- how it starts ---------- */

// The command is his own word. What it stands for in package.json is whole in sight before he starts it.
function How({ setsUp, hasSetup, run, product, projectId, busy, act, onBlind, onDone, onCancel, more }: { setsUp: ReactNode; hasSetup: boolean; run: MixRun; product: string; projectId: string; busy: boolean; act: Act; onBlind(command: string): void; onDone(): void; onCancel?(): void; more: ReactNode }) {
  const { offer } = run;
  const [typed, setTyped] = useDraft<string | null>(`mix:${projectId}`, run.command); // there again when a key took him to another page
  const words = (typed ?? offer?.command ?? '').trim();
  const [field, hides] = useCut<HTMLTextAreaElement>(typed ?? offer?.command ?? '');
  const offered = offer && words === offer.command ? offer : null;
  const reading = useRead(offered ? { tool: 'switches', input: { command: offered.command, runs: offered.runs, unclear: offered.unclear } } : null);
  const may = !!words && !hides && (!offered || isRead(reading.read));
  const go = async () => {
    if (offered && !reading.look()) return;
    const saw = offered ? { runs: offered.runs, unclear: offered.unclear } : {};
    const set = await act({ type: 'set_mix_command', projectId, command: words, ...saw });
    if (!set) return;
    setTyped(null);
    onDone();
    if (set.run?.confirm) return; // the page shows it, and nothing runs before he confirmed that
    if (!offered) onBlind(words);
    // It looks like a script, and the app knows none: he sees that first.
    if (!offered && maybeScript(words)) return;
    await act({ type: 'start_mix', projectId, ...saw });
  };
  const sure = offered || !maybeScript(words);
  return (
    <>
      <div className="mx-say">
        <p className="mx-title">How does {product} start?</p>
        <p className="mx-quiet">It runs in a folder of its own, with what is on. {hasSetup ? 'It does not start before you press.' : 'Nothing runs before you press.'}</p>
      </div>
      {setsUp}
      <textarea
        ref={field}
        className="mx-field"
        rows={1}
        spellCheck={false}
        aria-label={`The command that starts ${product}`}
        placeholder="npm run dev"
        value={typed ?? offer?.command ?? ''}
        onChange={(e) => setTyped(e.target.value.replace(/[\r\n]+/g, ' '))}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.preventDefault(); // it is one line, and nothing starts by a key of its own
          if (e.key !== 'Escape') return;
          e.preventDefault();
          e.stopPropagation();
          e.currentTarget.blur();
        }}
      />
      <div className="mx-say mx-from">
        {offered ? (
          <div className="mx-reads mx-quiet" ref={reading.box} onScroll={reading.look} tabIndex={0} role="region" aria-label="What it stands for">
            {offered.runs && (
              <>
                In {literal(offered.file)} this stands for <code data-block={offered.runs.includes('\n') || undefined}>{literal(offered.runs)}</code>
                {offered.runs.includes('\n') ? ' ' : '. '}
              </>
            )}
            {offered.unclear && `${offered.runs ? 'It runs more, and the app cannot tell what' : UNKNOWN}. `}
            {offered.runs && 'When the file changes, this changes with it.'}
          </div>
        ) : (
          words && <p className="mx-quiet">{sure ? notShown(words) : 'What this stands for is shown before anything runs.'}</p>
        )}
      </div>
      <div className="mx-acts">
        {onCancel && <Button onClick={() => (setTyped(null), onCancel())}>Cancel</Button>}
        <RequestButton requestKey={`mix:command:${words}:${offered?.runs ?? ''}:${offered?.unclear ?? ''}:${reading.read?.turn ?? 0}`} disabled={!may || busy} title={words && !may ? 'Read it to its end first' : undefined} onPress={() => void go()}>
          {sure ? 'Start it like this' : 'Use this command'}
        </RequestButton>
        {more}
      </div>
    </>
  );
}

// package.json says something else for his command than he confirmed, or he has not seen it yet. All of it is read before it counts.
function Changed({ setsUp, run, confirm, projectId, busy, act, acts }: { setsUp: ReactNode; run: MixRun; confirm: MixConfirm; projectId: string; busy: boolean; act: Act; acts: ReactNode }) {
  const { runs, was, unclear, file } = confirm;
  const reading = useRead({ tool: 'switches', input: { command: run.command, runs, was, unclear } });
  const runsNow = run.is === 'running';
  return (
    <>
      <div className="mx-say">
        <p className="mx-title">{was ? <>{literal(run.command!)} would run something else now</> : <>This is what {literal(run.command!)} runs</>}</p>
        <p className="mx-quiet">
          In {literal(file)}, with what is on. {runsNow ? 'What runs is still the earlier one' : 'It has not started'}, and this does not start before you press.
        </p>
      </div>
      {setsUp}
      <div className="mx-two" ref={reading.box} onScroll={reading.look} tabIndex={0} role="region" aria-label="What it runs">
        <span>Now</span>
        <div>
          {runs && <code className="mx-now">{literal(runs)}</code>}
          {unclear ? <p>{runs ? 'It runs more, and the app cannot tell what' : UNKNOWN}</p> : !runs && <p>Nothing: {literal(file)} has no such script any more</p>}
        </div>
        {was && (
          <>
            <span>Before</span>
            <div>
              <code>{literal(was)}</code>
            </div>
          </>
        )}
      </div>
      <div className="mx-acts">
        <RequestButton requestKey={`mix:confirm:${run.command}:${runs}:${was}:${unclear}:${reading.read?.turn ?? 0}`} disabled={!isRead(reading.read) || busy} title={isRead(reading.read) ? undefined : 'Read it to its end first'} onPress={() => reading.look() && void act({ type: 'start_mix', projectId, runs, unclear })}>
          Start it like this
        </RequestButton>
        {acts}
      </div>
    </>
  );
}

/* ---------- what it wrote ---------- */

const Last = ({ text }: { text: string }) => (
  <pre className="mx-out" data-last="" tabIndex={0} aria-label="What it wrote at the end">
    {literal(text)}
  </pre>
);

const EVERY = 1000;
function Output({ conn, projectId }: { conn: Connection; projectId: string }) {
  const [text, setText] = useState<string | null>(null);
  const box = useRef<HTMLPreElement>(null);
  const atEnd = useRef(true); // it stays at the end unless he scrolled up
  useEffect(() => {
    let [gone, timer] = [false, undefined as ReturnType<typeof setTimeout> | undefined];
    const ask = async () => {
      if (document.visibilityState !== 'hidden') await conn.send({ type: 'get_mix_output', projectId }).then((r) => gone || setText((r as { text: string }).text), () => {}); // not connected, or it is gone: the last one stays
      if (!gone) timer = setTimeout(() => void ask(), EVERY);
    };
    void ask();
    return () => ((gone = true), clearTimeout(timer));
  }, [conn, projectId]);
  useLayoutEffect(() => {
    if (box.current && atEnd.current) box.current.scrollTop = box.current.scrollHeight;
  }, [text]);
  const onScroll = useCallback(() => {
    const el = box.current!;
    atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
  }, []);
  return (
    <pre className="mx-out" ref={box} onScroll={onScroll} tabIndex={0} aria-label="Output">
      {text === null ? '' : literal(text) || 'It has written nothing yet.'}
    </pre>
  );
}
