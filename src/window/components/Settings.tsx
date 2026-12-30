// Settings: one page, a card for each kind, a line for each setting. An account, a project and a task have a page of their
// own behind their line. It lies over Home or the map, which stay as they are below it.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { LOOP_MESSAGES, RING_MESSAGES, UNHEARD_MOST, type Id, type Provider, type RuleScope, type UnheardSetting } from '../../shared/protocol';
import { AccountCards, Use } from '../calm/settings/AccountCards';
import { sentence } from '../calm/task/unheardLines';
import { Model, shortPath } from '../model';
import { useRuleDraft, type RuleDraft, type Unsaved } from '../ruleDraft';
import { NEXT } from '../state/pages';
import { useSession } from '../state/session';
import type { TrustAsk } from '../trust';
import { AccountLines, AccountLook, AccountNotes, AccountSignInRow, AccountStatus, AddAccountDialog, LocalModel, RemoveAccountDialog, SignOutDialog, useAccountDraft, type Add } from './accounts';
import type { Run } from './chat';
import { Choose, Switch } from './choose';
import { AskedFor, Line, Seldom } from './line';
import { LookLines } from './LookLines';
import { NoAccounts } from './NoAccounts';
import { OpenWithLines } from './OpenWithLines';
import { OrchLines } from './OrchRow';
import { FoundLines, ProjectLines, TrustLine, useProjectDraft } from './ProjectLines';
import { RecordDialog } from './Record';
import { AllowedAccounts, AllowedProviders, AskOutside, Instructions, LimitLines, MayPublish, StartsOn, Switches, UsedAgain, type RuleProps } from './RuleLines';
import { AccountSharingEditor, AddAccountButton, SetupGuide } from './SetupGuide';
import { PolicyLines } from './PolicyLines';
import { AccountIcon, Area, Button, IconButton, MessageBar } from './parts';
import './settings.css';
import '../calm/settings/settings.css';

export type Section = 'accounts' | 'limits' | 'permissions' | 'chats' | 'projects' | 'look';
// place: '' for the page itself, 'a:', 'p:' or 't:' with the id of an account, a project or a task, or 'share' (Set up accounts).
export interface SettingsAt {
  place: string;
  section?: Section;
  line?: string; // the one line that was asked for: its data-setting, or the card that is all about it
}
export type Guard = RefObject<((proceed: () => void, what: string) => boolean) | null>;

export interface SettingsProps {
  model: Model;
  run: Run;
  at: SettingsAt;
  from: string | null; // the place that led here, where Back goes
  guard: Guard; // holds whoever leaves while something is not saved
  onGo(place: string, section?: Section): void;
  onBack(): void;
  onNewProject(): void;
  onRemoveProject(projectId: Id): void;
  onTrust(ask: TrustAsk): void; // opens the question whether he trusts a project
  children?: ReactNode; // what lies over it: messages of the app
}

const NAMES: Record<Section, string> = { accounts: 'Accounts', limits: 'Limits', permissions: 'Permissions', chats: 'Chats', projects: 'Projects', look: 'Look' };

// What a place is called; null when it is not there (any more).
export function placeName(model: Model, place: string): string | null {
  const id = place.slice(2);
  if (!place) return 'Settings';
  if (place === 'share') return 'Set up accounts';
  if (place.startsWith('a:')) return model.accounts.find((a) => a.id === id)?.name ?? null;
  if (place.startsWith('p:')) return model.project(id)?.name ?? null;
  const t = model.task(id);
  return t?.status === 'open' ? t.name : null;
}

export function Settings(props: SettingsProps) {
  const { model, at, onGo } = props;
  const box = useRef<HTMLDivElement>(null);
  // What is below cannot be clicked, nor reached by keyboard, while this lies over it.
  useLayoutEffect(() => {
    const below = [...box.current!.parentElement!.children].filter((x): x is HTMLElement => x !== box.current);
    for (const x of below) x.inert = true;
    return () => {
      for (const x of below) x.inert = false;
      ledOn.clear();
    };
  }, []);
  const name = placeName(model, at.place);
  const place = name === null ? '' : at.place;
  useEffect(() => {
    if (name === null) onGo(''); // removed, or done, while it showed
  }, [name]); // eslint-disable-line react-hooks/exhaustive-deps
  const id = place.slice(2);
  return (
    <AskedFor value={at.line ?? null}>
      <div className="set-box" ref={box}>
        {place === 'share' ? (
          <Page {...props} place={place} cards={[{ id: 'share', name: 'Set up accounts', body: <SetupGuide model={model} run={props.run} onClose={() => props.onBack()} />, bare: true }]} />
        ) : place.startsWith('a:') ? (
          <AccountPlace key={place} {...props} id={id} />
        ) : place.startsWith('p:') ? (
          <ProjectPlace key={place} {...props} id={id} />
        ) : place.startsWith('t:') ? (
          <TaskPlace key={place} {...props} id={id} />
        ) : (
          <Main key="main" {...props} />
        )}
        {props.children}
      </div>
    </AskedFor>
  );
}

/* ---------- the frame: the names at the left, the cards at the right, and what is not saved ---------- */

interface CardOf {
  id: string;
  name: string;
  end?: ReactNode;
  parts?: readonly string[]; // what stands in this card in the new look and was one of its own: the way to it leads there
  body: ReactNode;
  bare?: boolean; // it draws its own card
}

function Page({ model, at, from, guard, onBack, onGo, place, lead, sub, cards, drafts = [], foot }: SettingsProps & {
  place: string;
  lead?: ReactNode;
  sub?: ReactNode;
  cards: readonly CardOf[];
  drafts?: readonly Unsaved[];
  foot?: ReactNode;
}) {
  const scroll = useRef<HTMLElement>(null);
  const nav = useRef<HTMLElement>(null);
  const jumping = useRef(false); // to a card that was chosen: what passes by on the way is not marked
  const [seen, setSeen] = useState<string>(at.section ?? cards[0]!.id);
  const [pending, setPending] = useState<{ proceed: () => void; what: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const save = useRef<HTMLButtonElement>(null);
  const [refused, setRefused] = useState(0); // how often a save was: the line that says why may be out of view
  useEffect(() => {
    if (refused) scroll.current?.querySelector('.st .err')?.scrollIntoView({ block: 'center' });
  }, [refused]);
  const dirty = drafts.some((d) => d.dirty);
  const now = useRef(dirty);
  now.current = dirty;
  useEffect(() => {
    if (!dirty) setPending(null);
    window.orchestrator?.setUnsaved(dirty); // a quit asks first
    return () => window.orchestrator?.setUnsaved(false);
  }, [dirty]);
  useEffect(() => {
    if (pending) save.current?.focus();
  }, [pending]);
  useEffect(() => {
    guard.current = (proceed, what) => {
      if (!now.current) return false;
      setPending({ proceed, what });
      return true;
    };
    return () => {
      guard.current = null;
    };
  }, [guard]);

  const jump = (id: string, how: ScrollBehavior) => {
    jumping.current = true;
    setTimeout(() => (jumping.current = false), 600);
    setSeen(id);
    scroll.current?.querySelector(`[data-card="${id}"],[data-part="${id}"]`)?.scrollIntoView({ block: 'start', behavior: how });
  };
  // Chosen with a key: the next Tab goes into the card, and not to the name below.
  const enter = (id: string) => {
    const head = scroll.current?.querySelector<HTMLElement>(`[data-card="${id}"] :is(h2,h3)`);
    if (!head) return;
    head.tabIndex = -1;
    head.focus({ preventScroll: true });
  };
  // Where the user came back to is where they left; else the card that was asked for.
  useLayoutEffect(() => {
    const to = ledOn.get(place);
    ledOn.delete(place);
    const back = to && scroll.current?.querySelector<HTMLElement>(`[data-goes="${CSS.escape(to)}"]`);
    if (back) {
      back.scrollIntoView({ block: 'center' });
      back.focus({ preventScroll: true });
      return;
    }
    if (at.section && at.section !== cards[0]!.id) jump(at.section, 'instant');
    (nav.current?.querySelector<HTMLElement>(`[data-to="${at.section}"]`) ?? nav.current?.querySelector<HTMLElement>('button'))?.focus({ preventScroll: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // The line that was asked for has the keys, so that it is marked, and the next Tab goes to what can be set in it. One that is not
  // there yet, as the app still asks for what it shows, is waited for in sight of its card.
  const toLine = (line: string): boolean => {
    const found = scroll.current?.querySelector<HTMLElement>(`[data-setting="${line}"],[data-card="${line}"]`);
    if (!found) return false;
    jump(found.closest<HTMLElement>('[data-card]')!.dataset.card!, 'instant');
    const el = found.matches('.st') ? found : (found.querySelector<HTMLElement>('.st') ?? found.querySelector<HTMLElement>('h2,h3') ?? found);
    el.scrollIntoView({ block: 'center' });
    el.tabIndex = -1;
    el.focus({ preventScroll: true });
    return true;
  };
  useEffect(() => {
    if (at.line && toLine(at.line)) return;
    if (at.section) jump(at.section, 'instant');
    if (!at.line) return;
    const waits = new MutationObserver(() => toLine(at.line!) && waits.disconnect());
    waits.observe(scroll.current!, { childList: true, subtree: true });
    const enough = setTimeout(() => waits.disconnect(), 2000);
    return () => (clearTimeout(enough), waits.disconnect());
  }, [at]); // eslint-disable-line react-hooks/exhaustive-deps
  const passed = () => {
    const el = scroll.current!;
    if (jumping.current) return;
    const all = [...el.querySelectorAll<HTMLElement>('[data-card]')];
    const top = el.getBoundingClientRect().top + 120;
    const end = el.scrollTop + el.clientHeight >= el.scrollHeight - 4;
    const here = end ? all.at(-1) : all.filter((x) => x.getBoundingClientRect().top <= top).at(-1);
    setSeen((here ?? all[0])!.dataset.card!);
  };

  const saveAll = async () => {
    setSaving(true);
    let ok = true;
    for (const d of drafts) if (d.dirty) ok = (await d.save()) && ok;
    setSaving(false);
    if (!ok) return setRefused((n) => n + 1);
    if (!pending) return;
    now.current = false;
    setPending(null);
    pending.proceed();
  };
  const discard = () => {
    for (const d of drafts) if (d.dirty) d.reset();
    now.current = false;
    setPending(null);
    pending?.proceed();
  };

  const title = placeName(model, place) ?? 'Settings';
  return (
    <main
      className="sets"
      ref={scroll}
      aria-label={place ? `Settings: ${title}` : 'Settings'}
      onScroll={passed}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !pending) return;
        e.stopPropagation(); // stay here
        setPending(null);
      }}
      onClickCapture={(e) => {
        const to = (e.target as Element).closest<HTMLElement>('[data-goes]')?.dataset.goes;
        if (to) ledOn.set(place, to);
      }}
    >
      <aside>
        {place && (
          <Button type="button" className="set-back" onClick={() => (from === null ? onGo('') : onBack())}>
            <BackIcon /> {(from !== null && placeName(model, from)) || 'Settings'}
          </Button>
        )}
        <h1>
          {lead}
          <span>{title}</span>
        </h1>
        {sub && <p className="note">{sub}</p>}
        <nav ref={nav} aria-label="Settings" hidden={cards.length < 2}>
          {cards.map((c) => (
            <button key={c.id} type="button" data-to={c.id} aria-current={seen === c.id || c.parts?.includes(seen) ? 'true' : undefined} onClick={(e) => {
              jump(c.id, 'smooth');
              if (!e.detail) enter(c.id);
            }}>
              {c.name}
            </button>
          ))}
        </nav>
      </aside>
      <div className="set-cards">
        {cards.map((c) =>
          c.bare ? (
            <div key={c.id} data-card={c.id}>
              {c.body}
            </div>
          ) : (
            <Area key={c.id} data-card={c.id} title={c.name} end={c.end}>
              {c.body}
            </Area>
          ),
        )}
        {foot}
        {dirty && (
          <div className="set-save">
            <MessageBar
              tone={pending ? 'needs' : undefined}
              actions={
                <>
                  {pending && (
                    <Button type="button" disabled={saving} onClick={() => (setPending(null), save.current?.focus())}>
                      Keep editing
                    </Button>
                  )}
                  <Button type="button" disabled={saving} onClick={discard}>
                    Discard
                  </Button>
                  <Button kind="filled" type="button" ref={save} disabled={saving} onClick={() => void saveAll()}>
                    {saving ? 'Saving…' : 'Save'}
                  </Button>
                </>
              }
            >
              <b>Not saved yet.</b> {pending ? `Save before you ${pending.what}?` : place ? `Your changes to ${title} count once you save them.` : 'Your changes count once you save them.'}
            </MessageBar>
          </div>
        )}
      </div>
    </main>
  );
}

const ledOn = new Map<string, string>(); // the line that led on from each page: back on it when the user returns

const BackIcon = () => (
  <svg className="ic" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M10 3.5 5.5 8l4.5 4.5" />
  </svg>
);

/* ---------- the page itself ---------- */

const APP: RuleScope = { level: 'app' };

// The one question that the app asks a model by itself. While it is off, how many a day does not matter.
function LooksForUnheard({ u, run }: { u: UnheardSetting; run: Run }) {
  const way = u.ways.find((w) => w.provider === 'claude') ?? u.ways[0];
  const set = (x: { on?: boolean; most?: UnheardSetting['most'] }) => void run({ type: 'set_unheard', ...x }).catch(() => {});
  return (
    <Line
      setting="set_unheard"
      words="When a branch is ready, look for what nobody told you"
      hint={u.fixed ? sentence(u.fixed) : (u.on ? `${way?.model ?? 'A model'} compares the agents' reports, the change and the commands with what you were told, once for each finished branch, and again after a new report, a new commit or new words to you. It uses some of your limits. ${u.today} of ${u.most} today. Work of agents that ends without a push has at most half of these.` : 'The app asks no model by itself.')}
      about={`It asks ${way ? `${way.model}, at ${way.effort} effort,` : 'a model'} on the account whose chat leads the branch, and only for branches that a Claude chat leads. At the list price of December 2026 the look at the change costs about $0.26 a branch, a small branch $0.02 to $0.04, and the reports about $0.04. It has no tools and changes nothing, and it never runs because of Night mode. What it finds in a report stands there exactly so. What it finds in the change it says in its own words, with a line that stands there exactly so. It can miss things: no line does not mean that all is told.`}
    >
      {!u.fixed && (
        <>
          {u.on && <Choose menu="Most of them in one day" value={u.most} options={UNHEARD_MOST.map((n) => ({ value: n, label: `at most ${n} a day` }))} onChoose={(most) => set({ most })} />}
          <Switch on={u.on} onSwitch={(on) => set({ on })} />
        </>
      )}
    </Line>
  );
}

function Main(props: SettingsProps) {
  const { model, run, onGo } = props;
  const rules = useRuleDraft(model, run, APP);
  const p: RuleProps = { model, rules, onGo };
  const [adding, setAdding] = useState<Add>('');
  const [scanning, setScanning] = useState(false);
  const { app } = model;
  const rescan = async () => {
    setScanning(true);
    try {
      await run({ type: 'rescan_accounts' }, 'Accounts checked again');
    } catch {
      // run() says why
    } finally {
      setScanning(false);
    }
  };
  const setup = app.setup;
  const cross = setup?.chatsCrossAccount !== false;
  const providers = ([['claude', 'Claude', 'Claude Code'], ['gemini', 'Gemini', 'Antigravity (agy)']] as [Provider, string, string][]).filter(([id]) => model.accounts.some((a) => a.provider === id));
  const several = model.accounts.filter((a) => a.provider !== 'local').length > 1;

  const accounts = (
    <>
      {model.accounts.length === 0 && <NoAccounts />}
      {NEXT ? <AccountCards model={model} run={run} onGo={onGo} /> : <AccountLines model={model} run={run} onGo={onGo} />}
      {app.apiKeySet && (
        <MessageBar tone="needs">
          <code>ANTHROPIC_API_KEY</code> is set where this app was started, so Claude chats may bill that key and not your plan. To use the plan, quit the app and start it without the key.
        </MessageBar>
      )}
      <p className="st-more">
        <Button type="button" data-goes="share" onClick={() => onGo('share')}>
          Set up accounts
        </Button>
        {setup && !setup.completedAt && several ? 'Choose what they share. Nothing changes before you apply it.' : 'Step by step: which there are, and what they share'}
        <Button type="button" className="at-end" title="Look for command line tools and accounts again, and check each one" disabled={scanning} onClick={() => void rescan()}>
          {scanning ? 'Checking…' : 'Rescan'}
        </Button>
      </p>
      {adding && <AddAccountDialog what={adding} model={model} run={run} onAdded={(id) => setTimeout(() => onGo(`a:${id}`), 50)} onClose={() => setAdding('')} />}
    </>
  );
  const permissions = (
    <>
      <PolicyLines policy={app.policy} />
      <AllowedAccounts {...p} />
      <MayPublish {...p} />
      <AskOutside {...p} />
      <Line setting="set_chats_cross_account" words="Chats may write to chats on another account" about={cross ? 'What a work chat writes can reach a personal account.' : 'Chats only see and message chats on the same account.'}>
        <Switch on={cross} onSwitch={(on) => void run({ type: 'set_chats_cross_account', on }).catch(() => {})} />
      </Line>
      <Line
        setting="set_loop_brake"
        words={`After ${LOOP_MESSAGES} messages between two chats, ask me if they go on`}
        about={app.night?.since ? 'Night mode is on: nobody is asked until you turn it off.' : app.loopBrake ? `They wait for your answer, and so do three or more chats after ${RING_MESSAGES}. A word from you to one of them starts the count again.` : 'Chats that go in circles do so until you stop them or the account hits its limit.'}
      >
        <Switch on={app.loopBrake} onSwitch={(on) => void run({ type: 'set_loop_brake', on }).catch(() => {})} />
      </Line>
      <Seldom name="permissions" what="Which providers chats may run on" lines={[{ key: 'providers', setting: 'allowedProviders', set: rules.d.allowedProviders !== null, line: <AllowedProviders {...p} /> }]} />
    </>
  );
  const chats = (
    <>
      <StartsOn {...p} />
      <UsedAgain {...p} />
      <Line
        setting="set_show_open_chats"
        words="Chats that are open in your terminals show here"
        about={app.showOpenChats ? 'Claude and Gemini chats in a terminal, and Claude Code chats in the Claude app. The app only reads them.' : 'Only the chats you open here or import show.'}
      >
        <Switch on={app.showOpenChats} onSwitch={(on) => void run({ type: 'set_show_open_chats', on }).catch(() => {})} />
      </Line>
      {app.unheard && <LooksForUnheard u={app.unheard} run={run} />}
      {app.watches !== undefined && (
        <Line
          setting="set_watches"
          words="While chats work, say what goes wrong in them"
          about="A command that fails again and again or runs for hours, a check that was taken away, an agent without a report. It asks no model, runs nothing and writes to no chat."
        >
          <Switch on={app.watches} onSwitch={(on) => void run({ type: 'set_watches', on }).catch(() => {})} />
        </Line>
      )}
      <OrchLines />
      <OpenWithLines model={model} run={run} />
      <InstructionsOf {...p} />
      <Seldom
        name="chats"
        what="How the chats run"
        lines={providers.map(([id, name, cli]) => ({
          key: id,
          setting: 'set_own_screen',
          set: !app.ownScreen[id],
          line: (
            <Line
              setting="set_own_screen"
              words={`${name} chats have`}
              about={`${
                app.ownScreen[id]
                  ? `Each chat runs ${cli} as your terminal does: open it and type there.`
                  : `${cli} runs without a screen, and the app draws what it does. Choose this if its own screen gives trouble.`
              } It counts for chats that start from now on.${app.ownScreen[id] && id === 'gemini' ? ' Chats in a branch run without a screen: agy would ask in each new worktree whether you trust it.' : ''}`}
            >
              <Choose
                menu={`Screen of ${name} chats`}
                value={app.ownScreen[id]}
                options={[
                  { value: true, label: 'Own screen', note: `${cli} itself` },
                  { value: false, label: 'No screen', note: 'drawn by the app' },
                ]}
                onChoose={(on) => void run({ type: 'set_own_screen', provider: id, on }).catch(() => {})}
              />
            </Line>
          ),
        }))}
      />
    </>
  );
  return (
    <Page
      {...props}
      place=""
      drafts={[rules]}
      cards={[
        {
          id: 'accounts',
          name: NAMES.accounts,
          end: (
            <AddAccountButton model={model} onAdd={setAdding} />
          ),
          parts: NEXT ? ['limits'] : [],
          body: NEXT ? (
            <>
              {accounts}
              <h3 data-part="limits">{NAMES.limits}</h3>
              <LimitLines {...p} />
            </>
          ) : (
            accounts
          ),
        },
        ...(NEXT ? [] : [{ id: 'limits', name: NAMES.limits, body: <LimitLines {...p} /> }]),
        { id: 'permissions', name: NAMES.permissions, body: permissions },
        { id: 'chats', name: NAMES.chats, body: chats },
        {
          id: 'projects',
          name: NAMES.projects,
          end: (
            <Button type="button" onClick={props.onNewProject}>
              Add project
            </Button>
          ),
          body: (
            <>
              <Switches {...p} run={run} />
              <Projects model={model} onGo={onGo} />
            </>
          ),
        },
        { id: 'look', name: NAMES.look, body: <LookLines /> },
      ]}
      foot={<Files file={app.accountsFile} run={run} />}
    />
  );
}

function InstructionsOf(p: RuleProps) {
  const [open, setOpen] = useState(false);
  const { d, saved } = p.rules;
  return <Instructions {...p} open={open || d.text !== saved.text} onOpen={setOpen} />;
}

const ownChoices = (model: Model, scope: RuleScope): boolean => {
  const r = model.app.rules.find((x) => JSON.stringify(x.scope) === JSON.stringify(scope));
  return !!r && !!(r.allowedAccounts || r.allowedProviders || r.defaults.accountId || r.defaults.model || r.defaults.effort || r.mayPublish != null || r.localFirst != null || r.askOutside != null || r.switches != null || r.maxChatAgeMinutes || r.handover || r.text.trim());
};

function Projects({ model, onGo }: { model: Model; onGo(place: string): void }) {
  const row = (id: Id, name: string, says: string) => (
    <div key={id} className="st-line st-prj">
      <b className="cut">{name}</b>
      <span className="cut">{says}</span>
      <Button type="button" aria-label={`Change ${name}`} data-goes={`p:${id}`} onClick={() => onGo(`p:${id}`)}>
        Change
      </Button>
    </div>
  );
  const found = model.projects.filter((p) => p.found);
  return (
    <>
      {model.ownProjects.map((p) => row(p.id, p.name, `New branches start from ${p.baseBranch}${ownChoices(model, { level: 'project', projectId: p.id }) ? ', has choices of its own' : ''}`))}
      {!model.projects.length && <p className="note">There is no project yet. A project is a repository on this Mac that chats work in.</p>}
      <Seldom name="projects" what={`${found.length} ${found.length === 1 ? 'folder' : 'folders'} where a chat is open now`} lines={found.map((p) => ({ key: p.id, set: false, line: row(p.id, p.name, 'Here while a chat is open in it') }))} />
    </>
  );
}

// Where things are, for who edits them by hand or looks for a fault.
function Files({ file, run }: { file: string | null; run: Run }) {
  const [open, setOpen] = useSession('settings:files', false);
  const [recording, setRecording] = useState(false);
  return (
    <div className="set-files">
      <p className="st-more">
        <Button type="button" onClick={() => setRecording(true)}>
          Write a record…
        </Button>
        Who gave which work to whom in all projects, and what came of it, as two files
      </p>
      {recording && <RecordDialog of={{ all: true }} name="everything" run={run} onClose={() => setRecording(false)} />}
      <p className="st-more">
        <Button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          Advanced
        </Button>
        Files and folders of the app
      </p>
      {open && (
        <div className="note">
          <p>
            The app finds Claude Code in <code>~/.claude</code> and in every <code>~/.claude-&lt;name&gt;</code> folder with a config, and the Antigravity CLI (<code>agy</code>) in{' '}
            <code>~/.gemini</code> and in every <code>~/.gemini-&lt;name&gt;</code> folder with a config.
          </p>
          <p>
            Accounts are listed in <code>{file ? shortPath(file) : 'accounts.json in the data folder'}</code>. To add one by hand, give it a name, <code>"provider": "claude"</code> or{' '}
            <code>"gemini"</code> and its <code>"configDir"</code>, then press Rescan. Your projects, chats and messages stay.
          </p>
          <p>
            The log, for finding a fault, is <code>{file ? shortPath(file).replace(/accounts\.json$/, 'logs/orchestrator.log') : 'logs/orchestrator.log in the data folder'}</code>.
          </p>
        </div>
      )}
    </div>
  );
}

/* ---------- one account ---------- */

function AccountPlace(props: SettingsProps & { id: Id }) {
  const { model, run, id } = props;
  const a = model.accounts.find((x) => x.id === id)!;
  const draft = useAccountDraft(a, run);
  const [asks, setAsks] = useState<'' | 'out' | 'remove'>('');
  const [more, setMore] = useState(false);
  const local = a.provider === 'local';
  return (
    <Page
      {...props}
      place={`a:${id}`}
      lead={<AccountIcon account={a} />}
      drafts={[draft]}
      cards={[
        {
          id: 'signin',
          name: local ? 'Now' : NEXT ? 'Limits and sign-in' : 'Sign-in',
          body: (
            <>
              {NEXT && <Use a={a} model={model} />}
              <AccountSignInRow a={a} model={model} run={run} onSignOut={() => setAsks('out')} />
              <AccountNotes a={a} model={model} run={run} />
              {(more || local) && <AccountStatus a={a} model={model} />}
              {!local && (
                <p className="st-more">
                  <Button type="button" aria-expanded={more} onClick={() => setMore(!more)}>
                    {more ? 'Less' : 'More'}
                  </Button>
                  {!more && 'Limits, models, version and folder'}
                </p>
              )}
            </>
          ),
        },
        ...(local && a.local ? [{ id: 'local', name: 'How it runs', body: <LocalModel a={a} draft={draft} /> }] : []),
        { id: 'sharing', name: 'What it shares', body: <AccountSharingEditor a={a} model={model} run={run} /> },
        { id: 'name', name: NEXT ? 'Name' : 'Name and look', body: <AccountLook draft={draft} /> },
      ]}
      foot={
        <div className="set-files">
          <p className="st-more">
            <Button type="button" className="danger-text" disabled={!!a.auth || model.offline} onClick={() => setAsks('remove')}>
              Remove account
            </Button>
            It leaves the app. Its folder and its sign-in stay.
          </p>
          {asks === 'out' && <SignOutDialog a={a} model={model} run={run} onClose={() => setAsks('')} />}
          {asks === 'remove' && <RemoveAccountDialog a={a} model={model} run={run} onClose={() => setAsks('')} />}
        </div>
      }
    />
  );
}

/* ---------- one project, one task ---------- */

const ruleCards = (p: RuleProps): CardOf[] => [
  { id: 'limits', name: NAMES.limits, body: <LimitLines {...p} /> },
  {
    id: 'permissions',
    name: NAMES.permissions,
    body: (
      <>
        <AllowedAccounts {...p} />
        <MayPublish {...p} />
        <AskOutside {...p} />
        <Seldom name="permissions" what="Which providers chats may run on" lines={[{ key: 'providers', set: p.rules.d.allowedProviders !== null, line: <AllowedProviders {...p} /> }]} />
      </>
    ),
  },
  {
    id: 'chats',
    name: NAMES.chats,
    body: (
      <>
        <StartsOn {...p} />
        <UsedAgain {...p} />
        <InstructionsOf {...p} />
      </>
    ),
  },
];

function ProjectPlace(props: SettingsProps & { id: Id }) {
  const { model, run, id, onGo } = props;
  const project = model.project(id)!;
  const draft = useProjectDraft(project, run);
  const rules: RuleDraft = useRuleDraft(model, run, { level: 'project', projectId: id });
  const p: RuleProps = { model, rules, onGo };
  const tasks = model.openTasks(id);
  return (
    <Page
      {...props}
      place={`p:${id}`}
      sub={shortPath(project.repoPath)}
      drafts={[draft, rules]}
      cards={[
        project.found
          ? { id: 'found', name: 'An open folder', body: <FoundLines p={project} run={run} onRemove={() => props.onRemoveProject(id)} /> }
          : { id: 'new', name: 'New branches', body: <ProjectLines p={project} draft={draft} run={run} /> },
        ...(project.found ? [] : [{ id: 'trust', name: 'Trust', body: <TrustLine p={project} model={model} run={run} onTrust={props.onTrust} /> }]),
        ...ruleCards(p),
        ...(project.found && !tasks.length
          ? []
          : [
              {
                id: 'tasks',
                name: 'Branches',
                body: (
                  <>
                    {!project.found && <Switches {...p} run={run} />}
                    {tasks.length > 0 && <Tasks model={model} projectId={id} onGo={onGo} />}
                  </>
                ),
              },
            ]),
      ]}
      foot={
        !project.found && (
          <div className="set-files">
            <p className="st-more">
              <Button type="button" className="danger-text" onClick={() => props.onRemoveProject(id)}>
                Remove project
              </Button>
              Takes it out of the app and stops its chats. Its folder, worktrees and branches stay; add it again to bring it all back.
            </p>
          </div>
        )
      }
    />
  );
}

function Tasks({ model, projectId, onGo }: { model: Model; projectId: Id; onGo(place: string): void }) {
  const list = model.openTasks(projectId).map((t) => ({ t, own: ownChoices(model, { level: 'task', taskId: t.id }) }));
  return (
    <Seldom
      name="tasks"
      what={`${list.length} open ${list.length === 1 ? 'branch follows' : 'branches follow'} what is set here`}
      lines={list.map(({ t, own }) => ({
        key: t.id,
        set: own || list.length <= 5,
        line: (
          <div className="st-line st-prj">
            <b className="cut">{t.name}</b>
            <span className="cut">{own ? 'Has choices of its own' : 'As this project'}</span>
            <Button type="button" aria-label={`Change ${t.name}`} data-goes={`t:${t.id}`} onClick={() => onGo(`t:${t.id}`)}>
              Change
            </Button>
          </div>
        ),
      }))}
    />
  );
}

function TaskPlace(props: SettingsProps & { id: Id }) {
  const { model, run, id, onGo } = props;
  const rules = useRuleDraft(model, run, { level: 'task', taskId: id });
  const project = model.project(model.task(id)!.projectId);
  return <Page {...props} place={`t:${id}`} sub={`A branch in ${project?.name ?? 'a project'}. What you set here counts for this branch only.`} drafts={[rules]} cards={ruleCards({ model, rules, onGo })} />;
}
