import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { OTHER } from '../shared/arranged';
import type { Chat, Id, Message, RuleScope, TakenOver, TrailOf, TranscriptPart, WindowCommandBody } from '../shared/protocol';
import type { EngineState, OrchestratorBridge } from '../main/bridge';
import { ImportDialog, NewChatDialog, NewProjectDialog, RemoveProjectDialog } from './components/dialogs';
import { taken } from './allowGuard';
import { AllProjects } from './components/AllProjects';
import { StatusBar, Tree, runningCount } from './components/chrome';
import { ChatList, OnlyThose, accountOfNew, onlyThose } from './calm/list/ChatList';
import { Home, type HomeAct } from './components/Home';
import { Mended } from './components/Mended';
import { Bare, TopBar, tabsOf, type ListIs, type Page } from './components/TopBar';
import { ThemeSwitch } from './components/ThemeSwitch';
import { ChatView } from './components/ChatView';
import { type GoOn } from './components/Found';
import { Log, Waiting } from './components/messages';
import { MessagesLine, MessagesPanel } from './calm/messages/Messages';
import { Palette } from './components/Palette';
import { RecordDialog } from './components/Record';
import { SearchChats } from './components/SearchChats';
import { SidePanel, type Panel } from './components/SidePanel';
import { Splitter } from './components/Splitter';
import { TrailView } from './components/Trail';
import { OpenTrail } from './components/TrailButton';
import { Settings, placeName, type Section, type SettingsAt } from './components/Settings';
import { FirstSteps } from './calm/settings/FirstSteps';
import { EmptyProject } from './calm/settings/EmptyProject';
import { ACCOUNT_FIRST, beforeNewChat, isNew } from './calm/settings/first';
import { MapView } from './map/MapView';
import type { OverActs } from './map/next/over/state';
import type { TaskActs } from './map/taskItems';
import type { MapHandle } from './map/next/hands';
import { OpenSide } from './side/OpenSide';
import { projectOf, sameThing, type Thing } from './side/thing';
import { useSide } from './side/useSide';
import { literal } from './literal';
import { bothDoes, BothDoing } from './both/acts';
import { called, onlyOne, pairOf } from './both/words';
import { lineOf } from './heard';
import { HeardNow } from './state/heard';
import { Find } from './calm/find/Find';
import { Tips } from './calm/find/Tips';
import { asSettings } from './settingsName';
import { countOf } from './counts';
import { readyTasks, readyWords, verdictsOf } from './home';
import { loadedAhead } from './state/ahead';
import { beneath, whatShuts, type Spot } from './state/back';
import { useLookedAt } from './state/look-back';
import { useAllMerges } from './state/merges';
import { useForgets } from './home-new/visit';
import { InFront } from './state/looks';
import { preview } from './markdown';
import { askBefore, giveTrust, inTurn, passedOn, type Asked, type TrustAsk } from './trust';
import { TrustDialog } from './components/Trust';
import { Model, STILL_READING, awaitsAnswer, goesOnNow, isRunning, readNow, withoutProject } from './model';
import { wholeTask } from './trail';
import type { PaletteAction } from './palette';
import { shutMenus } from './escape';
import { focusBack as keysBack, keepFocus, keysInto, leavesField } from './focus';
import { heldAgain, matchShortcut, turnsSide, turnsWindow, type Shortcut } from './shortcuts';
import { SmallWait, SmallWindow } from './small/SmallWindow';
import { Behind, isSmall } from './small/now';
import { guardPresses, pressedAway, windowCame, type By } from './small/press';
import type { Row } from './small/rows';
import type { Connection, ConnectionStatus } from './state/client';
import { initialState, oldestInLine, reduce, sameScope, type ClientAction } from './state/reducer';
import { takeLive } from './state/live';
import { openedByHim } from './state/opened';
import { takeScreen } from './state/screens';
import { together } from './state/together';
import { commandOf, forgetLeaving, inHistory, keepLeaving, leaving, removeEach, stillThere, type Leaving, type LeavingChats } from './state/leaving';
import { chatsText } from './taskFold';
import { turns, type Turns } from './state/turns';
import { useSeen } from './state/seen';
import { useArrival } from './state/arrival';
import { forgetDrafts, ownWords, setDraft } from './state/drafts';
import { always, forget, useSession } from './state/session';
import { inOrder, keepLastProject, lastProject, projectForNew, useTabOrder } from './state/tabs';
import { useFolds } from './state/folds';
import { NightDialog } from './components/NightMode';
import { nightOn, waitsForReset } from './night';
import { useKept } from './projects/kept';
import { NEXT } from './state/pages';
import type { Sees } from './switches/SwitchesPage';
import { switchOf } from './switches/parts';
import { switchesOn } from './switches/on';
import { WaysTo, readyIn, type Ways } from './switches/ways';
import { tabOf, type Tab } from './state/tab';
import { LOG_HEIGHT, NARROW, NO_TREE, clampSize, isBeside, listLimits, listWidthOf, logLimits, logUsual, mapWidth, pageWidth, sideLimits, sideWidthOf, usePanelSize, useShown } from './state/sizes';
import { CARD_LINES, LoadLines, PANEL_LINES, type Loader } from './state/transcript';
import { RequestButton } from './components/AllowButton';
import { Actions, Button, Empty, MessageBar, bringDialogsBack, putDialogsAway } from './components/parts';

interface OpenTrail {
  of: TrailOf;
  here: string;
  at?: string; // the step that was chosen in it
  from?: OpenTrail; // the one that led to it: closing goes back there
}

interface Toast {
  id: number;
  text: string;
  way?: { label: string; to: Thing }; // where it leads
  undo?: () => void;
  pause?: () => void;
  resume?: () => void;
}
const TYPED = ['newchat:msg']; // outlives a closed New chat dialog; a started chat forgets it
const NextHome = loadedAhead(() => import('./home-new/HomeNew').then((m) => m.HomeNew));
const NextProjects = loadedAhead(() => import('./projects/ProjectsPage').then((m) => m.ProjectsPage));
const NextSwitches = lazy(() => import('./switches/SwitchesPage').then((m) => ({ default: m.SwitchesPage })));
const NextMap = lazy(() => import('./map/next/hands').then((m) => ({ default: m.MapNext })));
const LATELY = 12 * 3600_000;
const SETTLES_MS = 150; // the window has its size again, and the zoom that goes with it
const OTHER_MS = 700; // it got another size than it had
const NOT_MS = 2000; // it did not change
const TOAST_MS = 6000; // also how long Undo works

// lookedAt: when the demo's user last looked.
export function App({ conn, demo, bridge, lookedAt }: { conn: Connection; demo: string | null; bridge?: OrchestratorBridge; lookedAt?: string }) {
  const [client, give] = useReducer(reduce, initialState);
  const waits = useRef<Turns>(null); // events that nobody waits for: they come in together
  const dispatch = useCallback((a: ClientAction) => {
    waits.current?.now();
    give(a);
  }, []);
  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  // These survive a reload (the app reloads the page when the engine restarts on a new port), and with `always` a restart.
  const [page, setPage] = useSession<Page>('page', 'home', always);
  const [cameFrom, setCameFrom] = useSession<'home' | 'all' | null>('cameFrom', null, always); // what is on the map was opened there: Escape goes back
  const [view, setView] = useSession<string | null>('view', null, always);
  const [switchesFrom, setSwitchesFrom] = useSession<{ page: Page; view: string | null; cameFrom: 'home' | 'all' | null; whole?: boolean } | null>('switchesFrom', null, always); // where he was before that page
  const [sel, setSel] = useSession<string | null>('sel', null, always);
  const [panel, setPanel] = useSession<Panel>('panel', '', always);
  const [full, setFull] = useSession<boolean>('full', false, always); // the chat in the panel shows full size
  const [only, setOnly] = useState<Id | null>(null);
  const [needsOnly, setNeedsOnly] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [search, setSearch] = useState<string | null>(null); // in all chats, for this at first; null: it does not show
  const [logOpen, setLogOpen] = useShown(NEXT ? 'log:next' : 'log:open');
  const [logOnly, setLogOnly] = useState<{ ids: readonly Id[]; says: string } | null>(null); // the short questions whose messages alone show in it
  const [historyOf, setHistoryOf] = useState<Id | null>(null); // the project whose History he opened; null: of what shows
  const [treeOpen, setTreeOpen] = useShown(NEXT ? 'tree:next' : 'tree:open');
  const [foldEvent, setFoldEvent] = useState({ key: '', seq: 0, all: 0 }); // the last area folded or opened by hand; all: how often all were
  const [merges, onMerges] = useAllMerges(); // what git said while Home or a map showed
  const [zoomCmd, setZoomCmd] = useState<{ dir: 'in' | 'out' | 'fit' | 'undo'; seq: number } | null>(null);
  const nextMap = useRef<MapHandle>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const [finds, setFinds] = useState(0); // Cmd+F: once the tree shows, its filter takes the keys
  useEffect(() => {
    if (finds) filterRef.current?.select();
  }, [finds]);
  const [toast, setToast] = useState<Toast | null>(null);
  const [undos, setUndos] = useState<Toast[]>([]); // one per removal, newest first: each keeps its Undo for its whole time
  const removed = undos.find((t) => t.pause); // Cmd+Z brings it back, before what was moved on the map (which has its own steps)
  const [dialog, setDialog] = useSession<'' | 'new' | 'existing' | 'project' | 'first' | 'import' | 'remove' | 'night'>('dialog', '', (d) => d === 'new'); // with what he typed in it
  const [removing, setRemoving] = useSession<Id | null>('removing', null); // the project that 'remove' asks about
  const [recordOf, setRecordOf] = useState<Id | null>(null); // the project that a record is asked of
  const [engine, setEngine] = useState<EngineState | null>(null);
  const [lastRun, setLastRun] = useSession<string | null>('lastRun', null); // the last run ended without closing: until dismissed
  const [draftFor, setDraftFor] = useState<{ chatId: Id; text: string } | null>(null);
  const [fitKey, setFitKey] = useState(0);
  const [showKey, setShowKey] = useState(0);
  const [hidden, setHidden] = useState<ReadonlySet<Id>>(new Set()); // chats, projects and suggested tasks on their way out, until Undo is over
  const connected = useRef(false);
  const [olderBusy, setOlderBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const [width, setWidth] = useState(() => innerWidth); // of the whole window, also while it is small
  // Below 640 points it is the small window. The whole one stays behind it as it was drawn last, and nothing there gets another size.
  const [small, setSmall] = useState(() => isSmall(innerWidth, bridge?.zoom()));
  const behind = useRef<React.ReactNode>(null);
  const wholeSize = useRef<{ width: number; height: number } | undefined>(undefined);
  // It keeps that size from before the window changes until it is as wide again: the browser lays the page out once before it tells
  // of a new size, and he would lose the place where he reads.
  const [held, setHeld] = useState(false);
  const innerWas = useRef([0, 0]);
  const comes = useRef(false); // he asked for it, so it comes at the size that it had
  const [arrived, setArrived] = useState(!small); // the whole one is there, with what he came for: only then does he see what is open in it
  const keysWere = useRef<Element | null>(null); // what had the keys in the whole one, for when he comes back
  const [bodyHeight, setBodyHeight] = useState(() => innerHeight);
  const [logSize, setLogSize] = usePanelSize('log');
  const [sideSize, setSideSize] = usePanelSize('panel');
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const toastId = useRef(0);
  const loaded = useRef(new Map<Id, number>()); // how many lines of each chat were asked for since the engine's last snapshot
  const mid = useRef<React.ReactNode>(null);
  const broken = useRef(false); // the middle of the page could not be drawn
  // The chat open in the panel now: its notifications are not shown while the window has focus.
  const openChatRef = useRef<Id | null>(null);
  // Settings lie over Home or the map. path: the places that led to the one that shows, so Escape goes back through them.
  const [settings, setSettings] = useSession<{ at: SettingsAt; path: string[] } | null>('settings', null);
  const settingsGuard = useRef<((proceed: () => void, what: string) => boolean) | null>(null);
  const focusBack = useRef<HTMLElement | null>(null); // what had the keys before they opened
  // Going anywhere else ends them, once the user has said what happens to changes that are not saved.
  const leaveSettings = useCallback(
    (proceed: () => void, what: string) => {
      const go = () => {
        setSettings(null);
        proceed();
      };
      if (!settingsGuard.current?.(go, what)) go();
    },
    [setSettings],
  );
  // Suggested tasks whose worktree is being made: their Start buttons wait.
  const [startingTasks, setStartingTasks] = useState<ReadonlySet<Id>>(new Set());
  const strip = NEXT && page === 'map' && !!view && view !== 'all'; // only on the map of a project the list leaves its signs when it is folded
  const beside = NEXT && isBeside(width, treeOpen); // the page begins at the right of the list
  const [listSize, setListSize] = usePanelSize('list');
  const listWidth = listWidthOf(listSize, width);
  const room = NEXT ? pageWidth(width, treeOpen, strip, listWidth) : width;
  const side = useSide(client.app, hidden, page === 'home' ? 'home' : page === 'switches' ? `switches ${view}` : (view ?? 'all'), room, (t) => (page === 'switches' ? t.kind === 'task' && switchOf(t.id)?.focus() : page === 'map' && view !== 'all' && nextMap.current?.focus(t.kind === 'heard' ? { kind: 'chat', id: t.of.chatId } : t)), width);
  const openChat = NEXT ? (side.thing?.kind === 'chat' ? side.thing.id : null) : panel === 'chat' ? sel : null;
  // Who heard this? The answer lights the map of its project as long as it is on the way of the side there.
  const heard = useMemo(() => new HeardNow(conn), [conn]);
  const onMapNow = useSyncExternalStore(heard.subscribe, heard.getMap, heard.getMap);
  const litOn = useRef<string | null>(null); // the project where the question stands: on another page it waits
  const { lit } = side;
  useLayoutEffect(() => {
    if (lit) [litOn.current] = [view ?? 'all', heard.show(lit.of)];
    else if (page === 'map' && litOn.current === view) [litOn.current] = [null, heard.show(null)];
  }, [heard, lit, page, view]);
  useEffect(() => {
    if (client.app) heard.look(client.app);
  }, [heard, client.app]);
  useEffect(() => {
    if (status === 'open') heard.connected();
  }, [heard, status]);
  // Asked on another page: one Escape leads back there, to the chat at that line.
  const [askedOn, setAskedOn] = useSession<{ at: { page: Page; view: string | null; cameFrom: 'home' | 'all' | null; whole: boolean }; on: string } | null>('heard:from', null, always);
  const backTo = (side.off ? lit : side.shown?.kind === 'heard') && !side.far && askedOn?.on === view && page === 'map' ? askedOn.at : null;
  // A chat opens on the tab the user chose last, at first on its CLI's screen.
  const [chosenTab, setChosenTab] = useSession<Tab>('chat:tab', 'terminal');
  const [withoutAgents, setWithoutAgents] = useState<Id | null>(null);
  const [waitsFor, setWaitsFor] = useState<Id | null>(null); // goes on here once it is closed where it is open, while its panel is open
  const [taking, setTaking] = useState(false);
  // Whose agents show, whatever tab is chosen, and which of them; null: all.
  const [agentOf, setAgentOf] = useState<{ chatId: Id; agentId: Id | null } | null>(null);
  const looking = settings || small || !arrived || side.off ? null : openChat; // not while Settings lie over it or it is hidden, nor behind the small window
  openChatRef.current = looking;
  const shownChat = useRef(openChat); // also while Settings lie over it
  shownChat.current = openChat;
  // The trail of an order lies over all this. Going anywhere else ends it; Esc shows what was there.
  const here = [page, view, sel, panel, full].join(' ');
  const [trail, setTrail] = useState<OpenTrail | null>(null);
  const [place, setPlace] = useState<{ chatId: Id; seq: number; back: () => void } | null>(null); // a chat opened from it
  const trailOf = trail?.here === here ? trail.of : null;
  const treeOfAgents = useRef<{ shut: () => void; here: string } | null>(null); // unfolded on the map, and nothing opened since
  const closeTrail = () => setTrail((t) => t?.from ?? null);
  const latest = useRef<Model | null>(null);
  const openTrail = useCallback((of: TrailOf, at?: string) => leaveSettings(() => setTrail({ of: latest.current ? wholeTask(latest.current, of) : of, here, at }), 'open what happened'), [here, leaveSettings]);
  useEffect(() => setTrail((t) => (t?.here === here ? t : null)), [here]);
  const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden');
  const marking = useRef(new Set<Id>()); // mark_read sent, not yet reported back

  useEffect(() => {
    if (demo === null) void bridge?.lastRun().then((text) => text && setLastRun(text));
  }, [bridge, demo, setLastRun]);

  const say = useCallback((text: string, way?: Toast['way']) => {
    clearTimeout(toastTimer.current);
    setToast({ id: ++toastId.current, text: asSettings(text), way });
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  }, []);

  const [trusting, setTrusting] = useState<Asked | null>(null); // a command waits for his trust in its project
  const trusts = useMemo(() => inTurn(setTrusting), []);

  // Every command goes through here: errors show as a toast, a success text if given.
  const run = useCallback(
    async (body: WindowCommandBody, done?: string | false): Promise<unknown> => {
      const ask = latest.current && askBefore(latest.current, body);
      const c = body.type === 'answer_question' ? latest.current?.chat(body.chatId) : undefined;
      const questions = body.type === 'answer_question' && c && latest.current!.infoOf(c).asks.find((q) => q.requestId === body.requestId)?.questions;
      try {
        if (ask) {
          if (!(await trusts(ask))) throw new Error(`Nothing was done: ${ask.name} is not trusted.`);
          await conn.send({ type: 'trust_project', projectId: ask.projectId, on: true });
        }
        const data = await conn.send(body);
        if (questions) forgetDrafts(ownWords(c!.id, questions));
        if (done) say(done);
        return data;
      } catch (e) {
        if (done !== false) say(e instanceof Error ? e.message : String(e));
        throw e;
      }
    },
    [conn, say, trusts],
  );

  const askTrust = (ask: TrustAsk) => void giveTrust(ask, trusts, run).catch(() => {}); // run said why not

  useEffect(() => {
    const all = (waits.current = turns(give));
    const news = together((events) => {
      for (const e of events) {
        const lost = takeLive(e);
        if (lost) void conn.send({ type: 'get_live', chatId: lost }).catch(() => {}); // not connected: the next snapshot brings it
        if (e.type === 'reply') all.now(); // who waits for it goes on with what the engine said before it
        if (e.type === 'live' || e.type === 'reply' || e.type === 'notify') continue;
        if (e.type === 'snapshot') loaded.current.clear();
        all.take(e, shownChat.current);
        if (e.type === 'account_removed') setOnly((cur) => (cur === e.accountId ? null : cur));
      }
    });
    const off = conn.subscribe((e) => {
      takeScreen(e);
      if (e.type === 'screen' || e.type === 'auth_screen' || e.type === 'auth_url') return;
      news.got(e);
      if (e.type === 'account_auth_done') say(e.message);
      if (e.type === 'notify' && (!document.hasFocus() || openChatRef.current !== e.chatId)) {
        bridge?.notify({ chatId: e.chatId, title: e.title, body: preview(asSettings(e.body)) });
      }
    });
    const offStatus = conn.onStatus((s) => {
      connected.current = s === 'open';
      setStatus(s);
    });
    const offEngine = bridge?.onEngineState(setEngine);
    return () => {
      off();
      news.stop();
      all.stop();
      offStatus();
      offEngine?.();
    };
  }, [conn, bridge, say]);
  useEffect(() => {
    if (status === 'open') setEngine((e) => (e?.state === 'stopping' ? e : null));
  }, [status]);

  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30_000);
    let was: boolean | null = null;
    const r = () => {
      const is = isSmall(innerWidth, bridge?.zoom());
      const set = () => (setSmall(is), is || setWidth(innerWidth));
      if (is && was === false) {
        shutMenus();
        keysWere.current = document.activeElement;
        putDialogsAway();
      }
      if (was && !is && !comes.current) setHeld(false); // he drags its edge
      if (was === null || is === was) set();
      else flushSync(set); // in the first picture of the new size
      was = is;
    };
    addEventListener('resize', r);
    r(); // it may have changed since the first draw
    return () => {
      clearInterval(t);
      removeEventListener('resize', r);
    };
  }, [bridge]);

  const wholeBox = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const ro = new ResizeObserver(() => el.inert || el.dataset.held || (wholeSize.current = { width: el.offsetWidth, height: el.offsetHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The room between the top bar and the status bar: what the Messages panel shares with the map.
  const bodyRef = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const ro = new ResizeObserver(() => setBodyHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // A project or a suggested task on its way out is not there any more for anything below.
  const app = useMemo(() => {
    const all = client.app && client.app.projects.filter((p) => hidden.has(p.id)).reduce((a, p) => withoutProject(a, p.id), client.app);
    const left = all && all.tasks.some((t) => hidden.has(t.id)) ? { ...all, tasks: all.tasks.filter((t) => !hidden.has(t.id)) } : all;
    return left && hidden.size ? passedOn(left, hidden) : left;
  }, [client.app, hidden]);
  // The map paints from the state itself: a removed chat goes at once, as everywhere.
  const mapApp = useMemo(() => (app && hidden.size ? { ...app, chats: app.chats.filter((c) => !hidden.has(c.id)) } : app), [app, hidden]);
  // Not connected: the last state stays on screen, but no chat is shown as working or waiting.
  const offline = demo === null && status !== 'open';
  // He is back at the window: what GitHub says of the jobs of agents may be old. The engine asks at most once a minute.
  const hasJobs = !!app?.projects.some((p) => p.jobs?.length);
  useEffect(() => {
    if (!hasJobs) return;
    const look = () => void conn.send({ type: 'look_at_jobs' }).catch(() => {});
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, [conn, hasJobs]);
  const seen = useSeen(client.app && !offline ? client.app.chats : null, looking);
  const model = useMemo(
    () => (app ? new Model(app, client.transcripts, hidden, Date.now(), client.answered, offline, seen, client.past) : null),
    // tick refreshes times and warm or cold
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [app, client.transcripts, client.past, client.answered, hidden, tick, offline, seen],
  );
  latest.current = model;
  const isIn = !!model;
  useEffect(() => {
    if (NEXT && isIn) [NextHome, NextProjects].forEach((page) => page.ahead()); // he goes there next, and must not see an empty page
  }, [isIn]);
  useForgets(model);
  const stateNow = useRef(client.app); // as the engine said it last, with what is on its way out
  stateNow.current = client.app;
  // Not connected, the small window still says who needed him and who was at work.
  const before = useMemo(
    () => (small && offline && app ? new Model(app, client.transcripts, hidden, Date.now(), client.answered, false, seen, client.past) : model),
    [small, offline, app, client.transcripts, client.past, client.answered, hidden, seen, model],
  );
  // Home is about all projects. The map is a project's; for all of them there is a page of its own.
  const shown = page === 'home' ? 'all' : (view ?? 'all');
  const [order, setOrder] = useTabOrder();
  const everyProject = useMemo(() => inOrder(model?.projects ?? [], order), [model, order]);
  const [keptProjects, keepProject] = useKept();
  const projects = useMemo(() => (NEXT ? everyProject.filter((p) => !keptProjects.hidden.includes(p.id)) : everyProject), [everyProject, keptProjects]);
  // The tabs do not know the projects that he hid on All projects: those keep their places.
  const orderTabs = (ids: Id[]) => {
    const next = [...ids];
    setOrder(everyProject.map((p) => (ids.includes(p.id) ? next.shift()! : p.id)));
  };
  const { folded, fold, over } = useFolds(model, demo === null ? client.app : null, sel);
  const mapShows = page !== 'switches' && shown !== 'all' && !settings && !(full && panel === 'chat');
  useEffect(() => {
    if (!mapShows) over(false); // a map that goes away under the pointer does not say that it left
  }, [mapShows, over]);
  const own = model?.ownProjects ?? [];
  useEffect(() => {
    if (own.some((p) => p.id === shown)) keepLastProject(shown);
  }, [shown, own.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const reading = useRef<Id | null>(null);
  const lines = useMemo<Loader>(() => {
    const read: Loader['read'] = (chatId, of) => conn.send({ type: 'get_transcript_part', chatId, of }) as Promise<TranscriptPart>;
    return {
      reading,
      read,
      load: (chatId, of, only) =>
        read(chatId, of).then((part) => {
          if (only && !only()) return;
          dispatch({ type: 'transcript_part', chatId, part, newest: 'before' in of && of.before === null, only: !!only });
        }),
    };
  }, [conn]);
  // Its newest lines. After a reconnect they join what the window had.
  const loadTranscript = useCallback(
    (chatId: Id, limit = PANEL_LINES) => {
      const had = loaded.current.get(chatId) ?? 0;
      if (had >= limit) return;
      loaded.current.set(chatId, limit);
      lines.load(chatId, { before: null, limit }).catch(() => loaded.current.get(chatId) === limit && loaded.current.delete(chatId));
    },
    [lines],
  );

  // A chat panel restored after a reload needs its transcript.
  useEffect(() => {
    if (status === 'open' && openChat && app?.chats.some((c) => c.id === openChat)) loadTranscript(openChat);
  }, [status, openChat, app, loadTranscript]);

  // The cards of chats that need you show the request, so load those transcripts.
  useEffect(() => {
    if (status !== 'open' || !app) return;
    // Crashed and unread chats too: their cards say what happened (the crash, a turn the quit cut off).
    for (const c of app.chats) {
      if (awaitsAnswer(c) || c.state === 'crashed' || c.state === 'finished_unread') loadTranscript(c.id, CARD_LINES);
    }
  }, [app, status, loadTranscript]);
  // A card of the new map says what its chat said last.
  useEffect(() => {
    if (!NEXT || status !== 'open' || !app || shown === 'all') return;
    for (const c of app.chats) {
      if (c.projectId === shown && !c.closedAt && (isRunning(c) || (c.lastTurnAt && Date.now() - Date.parse(c.lastTurnAt) < LATELY))) loadTranscript(c.id, CARD_LINES);
    }
  }, [app, status, shown, loadTranscript]);
  // Every chat tells the window what it does, for days: of those that nobody looks at only the newest lines stay.
  useEffect(() => {
    const open = [openChat, reading.current];
    for (const [id, limit] of loaded.current) if (!open.includes(id)) loaded.current.set(id, Math.min(limit, CARD_LINES)); // the rest is read again when it opens
    dispatch({ type: 'shorten', open });
  }, [tick]); // eslint-disable-line react-hooks/exhaustive-deps

  // A chat that finishes while you look at it is read.
  useEffect(() => {
    const v = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', v);
    return () => document.removeEventListener('visibilitychange', v);
  }, []);
  useEffect(() => {
    if (!app || offline) return;
    for (const id of marking.current) if (!readNow(app.chats, id, true).length) marking.current.delete(id);
    for (const id of readNow(app.chats, looking, visible)) {
      if (marking.current.has(id)) continue;
      marking.current.add(id);
      void conn.send({ type: 'mark_read', chatId: id }).catch(() => marking.current.delete(id));
    }
  }, [app, looking, visible, offline, conn]);

  // A chat held as starting that has not started working shows as the engine has it after a moment.
  useEffect(() => {
    const ids = Object.keys(client.held);
    if (!ids.length) return;
    const t = setTimeout(() => ids.forEach((chatId) => dispatch({ type: 'start_settled', chatId })), 4000);
    return () => clearTimeout(t);
  }, [client.held]);

  const running = client.app && !offline ? runningCount(client.app.chats) : 0; // what a quit stops, so hidden ones too
  useEffect(() => bridge?.setRunningCount(demo ? 0 : running), [bridge, running, demo]);

  // Night mode keeps the Mac awake as long as a chat works, or may work without a sign of it, or waits for a reset that comes within hours.
  const awake = !!model && !demo && nightOn(model) && (model.chats.some((c) => model.live(c) && model.atWork(c)) || waitsForReset(model) || model.chats.some((c) => c.state === 'starting' && !c.asksTrust && model.live(c)));
  useEffect(() => bridge?.setAwake(awake), [bridge, awake]);
  const turnNight = (on: boolean) => void run({ type: 'set_night_mode', on }).catch(() => {}); // run said why not
  const night = () => (model && nightOn(model) ? turnNight(false) : setDialog('night'));

  const since = useLookedAt(model?.now ?? Date.now(), lookedAt, small); // here, not in Home: the user looks at the map too
  const counts = model && countOf(model);
  const needing: Extract<Thing, { kind: 'chat' | 'task' }>[] = counts ? [...counts.waits.map(({ id }) => ({ kind: 'chat' as const, id })), ...counts.tasks.map(({ id }) => ({ kind: 'task' as const, id })), ...counts.ended.map(({ id }) => ({ kind: 'chat' as const, id }))] : [];
  // Who only ended with a question counts in the badge, but the Dock does not jump for him.
  const asked = demo || !counts ? 0 : counts.ended.length;
  const needs = demo ? '' : model && !offline ? needing.slice(0, needing.length - asked).map((x) => x.id).join(' ') : null; // null: not known, so the Dock keeps its badge
  useEffect(() => {
    if (needs !== null) bridge?.setNeedsYou(needs ? needs.split(' ') : [], asked);
  }, [bridge, needs, asked]);

  // All projects, until the user chooses one, and again when that one is gone.
  useEffect(() => {
    if (app && (view === null || (view !== 'all' && !app.projects.some((p) => p.id === view)))) setView('all');
  }, [app, view, setView]);

  const lost = !!app && !app.readsOpenChats && ((panel === 'chat' && !app.chats.some((c) => c.id === sel)) || (panel === 'task' && !app.tasks.some((t) => 't:' + t.id === sel && t.status !== 'dismissed')));
  useArrival(client.app, { page, view, cameFrom, whole: side.whole }, {
    opens: (NEXT && !!side.thing) || (panel !== '' && !(panel === 'chat' && !app?.chats.some((c) => c.id === sel)) && !lost),
    gone: (NEXT && side.gone && !side.off) || lost, // hidden, it is no place where he was
    onHome: () => {
      side.clear('home');
      setPage('home');
      setCameFrom(null);
      setSel(null);
      setPanel('');
      setFull(false);
    },
    onBack: (at) => {
      setPage(at.page);
      setView(at.view);
      setCameFrom(at.cameFrom);
      side.onWhole(at.whole);
    },
  });

  const toMap = useCallback(() => {
    setCameFrom(page === 'home' ? 'home' : view === 'all' ? 'all' : null);
    setPage('map');
  }, [page, view, setPage, setCameFrom]);

  // At the right, whatever page shows. What else was there goes; after: what shows again once it is shut.
  const openSide = side.open;
  const openThing = useCallback(
    (t: Thing, after?: () => void) =>
      leaveSettings(() => {
        setSel(null);
        setPanel('');
        setTrail(null);
        openSide(t, after);
      }, 'open that'),
    [leaveSettings, openSide, setSel, setPanel],
  );
  useEffect(() => {
    if (NEXT && panel) side.onShut(); // a task or History opened in its place
  }, [panel]); // eslint-disable-line react-hooks/exhaustive-deps

  // Two answers to one question, both built (both/).
  const kept = useRef(new Set<Id>()); // he pressed Keep there: a message of its own says what became of the two
  const waysOpen = useRef<(projectId: Id, see?: Sees | null) => void>(() => {});
  const [sees, setSees] = useState<Sees | null>(null); // the one of two that he goes to see running
  const both = useMemo(() => bothDoes({ model: () => latest.current, run, say, see: (projectId, id, other) => waysOpen.current(projectId, { id, other }), kept: kept.current }), [run, say]);
  // One of the two went by another way while he looked at both, or at the one that is left: he hears why Keep is not there any more.
  const wasTwo = useRef<{ id: Id; name: string }[]>([]);
  const shownThing = side.shown;
  useEffect(() => {
    if (!model) return;
    const at = shownThing?.kind === 'pair' || shownThing?.kind === 'task' ? model.task(shownThing.id) : undefined;
    const was = wasTwo.current;
    wasTwo.current = pairOf(model, at)?.map((t) => ({ id: t.id, name: called(t.pair.here) })) ?? [];
    if (!at || at.pair || at.status !== 'open' || at.merged || kept.current.has(at.id) || !was.some((x) => x.id === at.id)) return;
    const gone = was.find((x) => x.id !== at.id)!;
    say(onlyOne(gone.name, model.task(gone.id)));
  }, [shownThing, model, say]);

  const open = useCallback(
    (id: Id) => {
      const c = app?.chats.find((x) => x.id === id);
      if (!c) return;
      if (NEXT) return openThing({ kind: 'chat', id });
      leaveSettings(() => {
        openedByHim(id);
        if (!(page === 'map' && panel === 'chat' && sel === id)) toMap(); // the same one full size: the way back stays
        if (c.projectId !== view) {
          setView(c.projectId);
          setFitKey((k) => k + 1);
        }
        setAgentOf(null);
        setPlace(null);
        setSel(id);
        setShowKey((k) => k + 1);
        setPanel('chat');
        loadTranscript(id);
        if (c.unread) void conn.send({ type: 'mark_read', chatId: id }).catch(() => {});
      }, `open ${c.name}`);
    },
    [app, view, page, panel, sel, conn, loadTranscript, leaveSettings, toMap, openThing],
  );

  const openRef = useRef(open);
  openRef.current = open;

  /* the small window and the whole one */
  const next = useRef<(() => void) | null>(null); // what is done once the whole one is there
  // Brings the whole window, and then does that. by: the press on something that is not there any more then.
  const toWhole = (then?: () => void, by?: By) => {
    if (!small || !bridge) return then?.();
    next.current = then ?? null;
    if (by) pressedAway(by);
    comes.current = true;
    bridge.setSmall(false);
  };
  const toSmall = (by?: By) => {
    if (by) pressedAway(by);
    if (small || !bridge) return;
    comes.current = false;
    innerWas.current = [innerWidth, innerHeight];
    flushSync(() => setHeld(true));
    bridge.setSmall(true);
  };
  useEffect(() => {
    if (small || !held) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      clearTimeout(t);
      const [width, height] = innerWas.current;
      t = setTimeout(() => ((comes.current = false), setHeld(false)), !comes.current ? NOT_MS : innerWidth === width && innerHeight === height ? SETTLES_MS : OTHER_MS);
    };
    look();
    addEventListener('resize', look);
    return () => {
      clearTimeout(t);
      removeEventListener('resize', look);
    };
  }, [small, held]);
  const wholeRef = useRef(toWhole);
  wholeRef.current = toWhole;
  useEffect(() => bridge?.onOpenChat((id) => wholeRef.current(() => openRef.current(id))), [bridge]);
  useEffect(guardPresses, []);
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute('data-small', small);
    windowCame();
    if (small) return setArrived(false);
    bringDialogsBack();
    const then = next.current;
    next.current = null;
    if (then) then();
    else keysBack(keysWere.current);
    keysWere.current = null;
    setArrived(true); // drawn anew before anything counts as looked at
  }, [small]);
  // The side out of sight, and back as it was. What lies over it (Settings, a trail) goes first: he wants to see it.
  const opensAtRight = !!side.thing || panel === 'history';
  const inSight = opensAtRight && !side.off && !settings && !trailOf;
  const sideIs = !NEXT ? undefined : inSight ? 'shown' : opensAtRight ? 'hidden' : side.lost ? 'lost' : 'none';
  const listIs: ListIs | undefined =
    !NEXT && page !== 'map' ? undefined : settings ? 'settings' : trailOf ? 'trail' : width <= NO_TREE ? 'narrow' : NEXT && side.covers >= room ? 'covered' : treeOpen ? 'shown' : 'hidden';
  const turnSide = () => (inSight ? side.onHide() : opensAtRight && leaveSettings(() => (setTrail(null), side.onShow()), 'show what is open'));
  const sideTurns = useRef(turnSide);
  sideTurns.current = turnSide;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!NEXT || !turnsSide(e) || document.documentElement.hasAttribute('data-small')) return;
      e.preventDefault();
      e.stopPropagation(); // also from the CLI whose screen has the keys
      if (!e.repeat && !document.querySelector('dialog[open]')) sideTurns.current();
    };
    addEventListener('keydown', key, true);
    return () => removeEventListener('keydown', key, true);
  }, []);
  const turn = useRef(() => {});
  turn.current = () => (small ? toWhole() : toSmall());
  useEffect(() => {
    if (!bridge) return;
    const key = (e: KeyboardEvent) => {
      if (!turnsWindow(e)) return;
      e.preventDefault();
      e.stopPropagation(); // also from the CLI whose screen has the keys
      if (!e.repeat) turn.current();
    };
    addEventListener('keydown', key, true);
    return () => removeEventListener('keydown', key, true);
  }, [bridge]);
  const onSmallRow = (r: Pick<Row, 'thing' | 'opens'>, by: By) => {
    const thing: Thing = !NEXT && r.thing.kind === 'agent' ? { kind: 'chat', id: r.thing.chatId } : r.thing;
    toWhole(() => {
      opening.current = { thing, marks: r.opens };
      if (thing.kind === 'task') openTask(thing.id);
      else if (NEXT) openThing(thing);
      else if (thing.kind === 'chat') open(thing.id);
    }, by);
  };
  // Read is only what he has in front of him: once it is open, not with the press.
  const opening = useRef<{ thing: Thing; marks: Id[] } | null>(null);
  useEffect(() => {
    const o = opening.current;
    if (small) opening.current = null;
    if (!o || small || settings || !sameThing(NEXT ? side.shown : sel ? (sel.startsWith('t:') ? { kind: 'task', id: sel.slice(2) } : { kind: 'chat', id: sel }) : null, o.thing)) return;
    opening.current = null;
    for (const chatId of o.marks) if (!marking.current.has(chatId)) void conn.send({ type: 'mark_read', chatId }).catch(() => {});
  });
  // After a dialog, the new chat arrives with the next state update: open it then.
  const openSoon = (id: Id) => setTimeout(() => openRef.current(id), 50);

  // "Continue here" on a found chat: it goes on in the app and opens on its screen.
  const takeOver = (chatId: Id, copy = false) => {
    if (taking) return;
    setWaitsFor(null);
    setTaking(true);
    run({ type: 'take_over_chat', chatId, ...(copy ? { copy } : {}) })
      .then((r) => {
        const { said } = r as TakenOver;
        if (said) say(said);
        setChosenTab('terminal');
        openSoon(chatId);
      })
      .catch(() => {})
      .finally(() => setTaking(false));
  };
  // Tried once: takeOver() ends the wait first.
  const nowHere = waitsFor && !offline ? goesOnNow(waitsFor === openChat ? model?.chat(waitsFor) : undefined) : false;
  useEffect(() => {
    if (nowHere) takeOver(waitsFor!);
    else if (nowHere === null) setWaitsFor(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nowHere, waitsFor]);
  const goOn: GoOn = { waits: !!waitsFor && waitsFor === openChat, busy: taking, onWait: (on) => setWaitsFor(on ? openChat : null), onContinue: takeOver };

  // opens: the side shows the task then. On the map he looks already at where its chats will come.
  const startSuggested = (id: Id, opens = true) => {
    if (startingTasks.has(id)) return;
    setStartingTasks((x) => new Set([...x, id]));
    void run({ type: 'start_suggested_task', taskId: id }, `${model?.task(id)?.name ?? 'The branch'} started`)
      .then(() => {
        if (NEXT) return opens ? openThing({ kind: 'task', id }) : undefined;
        leaveSettings(() => {
          toMap();
          setSel('t:' + id);
          setPanel('task');
        }, 'open the task');
      })
      .catch(() => {})
      .finally(() => setStartingTasks((x) => new Set([...x].filter((t) => t !== id))));
  };
  // Home, all projects, or one of them: the tabs. The one that shows stays as it is, without what lies over it.
  const go = (to: string) => {
    leaveSettings(
      () => {
        setTrail(null);
        setFull(false);
        if (to === (page === 'home' ? 'home' : page === 'switches' ? '' : view)) return;
        leavesField(); // a name that he writes on the map is kept as he leaves it, and it goes with the page
        setCameFrom(null);
        setPage(to === 'home' ? 'home' : 'map');
        if (to !== 'home') setView(to);
        setSel(null);
        setPanel('');
        setFitKey((k) => k + 1);
      },
      to === 'home' ? 'go home' : 'switch views',
    );
  };
  const goTask = (projectId: Id, taskId: Id) => {
    if (NEXT) return openThing({ kind: 'task', id: taskId });
    leaveSettings(() => {
      toMap();
      setView(projectId);
      setFitKey((k) => k + 1);
      setSel('t:' + taskId);
      setPanel('task');
    }, 'open the task');
  };
  // From Home to a project's map: Escape comes back.
  const goMap = (projectId: Id) => {
    leaveSettings(() => {
      toMap();
      setView(projectId);
      setSel(null);
      setPanel('');
      setFitKey((k) => k + 1);
    }, 'switch views');
  };
  // Lit on the map of its project, and open beside it.
  const toItsMap = (t: Thing) => {
    const to = model && projectOf(model, t);
    if (!to) return openThing(t);
    leaveSettings(() => {
      setTrail(null);
      setSel(null);
      setPanel('');
      if (!(page === 'map' && view === to)) toMap();
      setView(to);
      side.carry(t, to);
    }, 'show that on the map');
  };
  const goSide = (t: Thing) => {
    const to = t.kind === 'heard' && model ? projectOf(model, t) : undefined;
    const here = !to || (page === 'map' && view === to);
    if (t.kind === 'heard') setAskedOn(here ? null : { at: { page, view, cameFrom, whole: side.whole }, on: to });
    if (here || t.kind !== 'heard') return side.onGo(t);
    side.pin(t);
    toItsMap(t);
  };
  const sideBack = () => {
    if (!backTo) return side.onBack();
    side.clear(view!);
    if (!side.off) openedByHim(lit!.of.chatId);
    setAskedOn(null);
    setPage(backTo.page);
    setView(backTo.view);
    setCameFrom(backTo.cameFrom);
    side.onWhole(backTo.whole);
  };
  // A chat of the answer opens where it has the words, or got the message by which they may have come.
  const openLit = (t: Thing) => {
    const h = lit && t.kind === 'chat' && t.seq === undefined ? onMapNow?.chats.get(t.id) : undefined;
    openThing(h ? { kind: 'chat', id: h.chatId, ...lineOf(h) } : t);
  };
  const openTask = (taskId: Id) => {
    if (NEXT) return openThing({ kind: 'task', id: taskId });
    leaveSettings(() => {
      toMap();
      const projectId = model?.task(taskId)?.projectId;
      if (projectId && projectId !== view) setView(projectId);
      setSel('t:' + taskId);
      setPanel('task');
    }, 'open the task');
  };
  // A task, or the chats outside tasks: one line on the map and in the tree, or all of it.
  const toggleFold = (key: string, all = false) => {
    const task = model?.task(key);
    const keys = all && task ? model!.openTasks(task.projectId).map((t) => t.id) : [key];
    setFoldEvent((e) => ({ key, seq: e.seq + 1, all: e.all + (keys.length > 1 ? 1 : 0) }));
    fold(keys, !folded.has(key));
  };
  const foldAllInView = (on: boolean) => {
    if (!model || shown === 'all') return;
    const openIds = model.openTasks(shown).map((t) => t.id);
    if (!openIds.some((id) => folded.has(id) !== on)) return;
    setFoldEvent((e) => ({ key: '', seq: e.seq + 1, all: e.all + 1 }));
    fold(openIds, on);
  };
  // The page of Switches, and back to where he came from.
  const openSwitches = (projectId: Id, see: Sees | null = null) =>
    leaveSettings(() => {
      setSees(see);
      setTrail(null);
      setSel(null);
      setPanel('');
      setFull(false);
      if (page !== 'switches') setSwitchesFrom({ page, view, cameFrom, ...(see && side.whole ? { whole: true } : {}) });
      if (!see || page !== 'switches') side.clear(`switches ${projectId}`); // else he looks at the two beside it
      setPage('switches');
      setView(projectId);
    }, 'open Switches');
  const leaveSwitches = () => {
    const to = switchesFrom ?? { page: 'map', view, cameFrom: null };
    setPage(to.page);
    setView(to.view);
    setCameFrom(to.cameFrom);
    if ('whole' in to && to.whole) side.onWhole(true);
  };
  const showsSwitches = page === 'switches' && !!model && switchesOn(model, view);
  useEffect(() => {
    if (model && page === 'switches' && !switchesOn(model, view)) setPage('map'); // they were switched off, or the project is gone
  }, [model, page, view, setPage]);
  waysOpen.current = openSwitches;
  const ways = useMemo<Ways | null>(() => model && { model, ready: readyIn(model, merges), at: page === 'switches' ? view : null, open: (id) => waysOpen.current(id) }, [model, merges, page, view]);
  // The task beside the page, with the keys in the field of its Send back, once that is there.
  const sendBack = (id: Id) => {
    openThing({ kind: 'task', id });
    let left = 30;
    const stop = () => (left = 0);
    addEventListener('keydown', stop, true);
    addEventListener('pointerdown', stop, true);
    const look = () => {
      const field = document.querySelector<HTMLElement>('.t-foot .t-back textarea');
      if (left > 0 && field) field.focus();
      if (field || left-- <= 0) return removeEventListener('keydown', stop, true), removeEventListener('pointerdown', stop, true);
      setTimeout(look, 100);
    };
    setTimeout(look, 50);
  };
  // The New chat dialog, with what is already known filled in; without a project, first the one that makes one. While no account can
  // run a chat it goes to what helps: the first steps on Home, or the accounts.
  const openNew = (known: { project?: Id; where?: string; coder?: boolean; account?: Id; group?: { projectId: Id; id: Id } } = {}) => {
    // On the account whose chats alone the list shows, or the new one would not be in it.
    const account = NEXT ? accountOfNew(only, listIs, strip) : null;
    // With one task alone on the map before him, it starts in that one.
    const on = NEXT && page === 'map' && view !== 'all' && !fullChat && !settings && !trailOf && (known.project ?? view) === view ? nextMap.current?.on() : null;
    const fields = { ...(account && { account }), ...(on && on !== OTHER && { group: { projectId: view, id: on } }), ...known };
    const step = model ? beforeNewChat(model) : 'chat';
    if (step === 'install' || step === 'signin') {
      if (NEXT && isNew(model!)) go('home');
      else openSetup();
      return say(ACCOUNT_FIRST[step]);
    }
    forgetDrafts('newchat:', TYPED);
    for (const [k, v] of Object.entries(fields)) setDraft(`newchat:${k}`, v);
    setDialog(step === 'project' ? 'first' : 'new');
  };
  const openNewChat = () => openNew();
  const openNewBranch = () => openNew({ where: '+', coder: true });
  // A task is a name on the map of a project: of the one before him, else of the one in which he worked last.
  const [naming, setNaming] = useState<Id | null>(null);
  const openNewTask = () => {
    if (!NEXT) return openNewBranch();
    const to = page === 'map' && view && view !== 'all' ? view : model && (projectForNew(model.ownProjects, model.chats, page === 'home' ? 'all' : (view ?? 'all'), lastProject()) || model.ownProjects[0]?.id);
    if (!to) return setDialog('project');
    leaveSettings(() => {
      setTrail(null);
      setFull(false);
      if (!(page === 'map' && view === to)) toMap();
      setView(to);
      setNaming(to);
    }, 'make a task');
  };
  const newChatIn = (taskId: Id) => openNew({ where: 't:' + taskId });
  const nextNeeding = () => {
    const at = NEXT ? side.shown : sel ? { kind: 'chat' as const, id: sel } : null;
    const next = needing[(needing.findIndex((t) => sameThing(t, at)) + 1) % needing.length];
    if (!next) return;
    if (next.kind === 'chat') open(next.id);
    else openThing(next);
    if (!sameThing(next, at)) leavesField();
  };
  // "/new" and "/resume" in a chat: the dialogs, for the place and the account of that chat.
  const onApp = (what: 'new' | 'resume', c: Chat) => {
    if (c.projectId !== view) go(c.projectId);
    if (what === 'resume') return setDialog('existing');
    openNew({ ...(c.taskId ? { where: `t:${c.taskId}` } : {}), account: c.accountId });
  };
  const zoomNext = (dir: 'in' | 'out' | 'fit') => (dir === 'fit' ? nextMap.current?.fit() : nextMap.current?.zoom(dir === 'in' ? 1.25 : 0.8));
  const shutAll = () => {
    leaveSettings(() => {
      setSel(null);
      setPanel('');
    }, 'close Settings');
  };
  // The chat or task that a message or History was opened over: closing them with Escape shows it again.
  const [under, setUnder] = useState<Spot | null>(null);
  const spot = useRef<Spot>({ sel, panel, full });
  useEffect(() => {
    const was = spot.current;
    const now = (spot.current = { sel, panel, full });
    setUnder((u) => beneath(u, was, now));
  }, [sel, panel, full]);
  const shutOver = () => {
    const back = under && (under.panel === 'chat' ? model?.chat(under.sel) : model?.task(under.sel?.slice(2))) ? under : null;
    if (!back) return shutAll();
    leaveSettings(() => {
      setSel(back.sel);
      setPanel(back.panel);
      setFull(back.full);
    }, 'close Settings');
  };
  // A message from the log or its line on the map: the exchange it belongs to opens in the side panel. Again closes it.
  const exchange = panel === 'message' && sel?.startsWith('m#') ? model?.exchange(sel.slice(2)) : undefined;
  const pickMessage = (id: Id) => {
    const e = model?.exchange(id);
    const m = e?.ask ?? e?.answer;
    if (NEXT && m) return void (m.from !== 'user' && m.from !== 'app' && m.to !== 'user' ? openThing({ kind: 'talk', a: m.from, b: m.to }) : openThing({ kind: 'chat', id: m.to }));
    if (!e || e.id === exchange?.id) return shutOver();
    leaveSettings(() => {
      setSel('m#' + e.id);
      setPanel('message');
    }, 'open that message');
  };
  const openAgent = (chatId: Id, agentId: Id | null) => {
    if (NEXT) return openThing(agentId ? { kind: 'agent', chatId, agentId } : { kind: 'team', chatId, name: 'All its agents', agentIds: model?.chat(chatId)?.agents?.map((a) => a.id) ?? [] });
    leaveSettings(() => {
      open(chatId);
      setAgentOf({ chatId, agentId });
    }, 'open that agent');
  };
  // The list goes with the chat's next message: then the chat itself shows again.
  const hasAgents = !!model?.chat(openChat)?.agents?.length;
  const agentShows = hasAgents && agentOf?.chatId === openChat;
  useEffect(() => {
    if (agentOf && app && !agentShows) setAgentOf(null);
    if (chosenTab === 'agents' && app && openChat && !hasAgents) setWithoutAgents(openChat);
    else if (withoutAgents && withoutAgents !== openChat) setWithoutAgents(null);
  }, [agentOf, app, agentShows, chosenTab, openChat, hasAgents, withoutAgents]);
  const tabs = {
    tab: agentShows ? 'agents' : tabOf(chosenTab, model?.chat(openChat), withoutAgents),
    onTab: (t: Tab) => {
      setAgentOf(null);
      setWithoutAgents(null);
      setPlace(null);
      if (t === 'terminal' && openChat) openedByHim(openChat);
      setChosenTab(t);
    },
    agentId: agentShows ? agentOf!.agentId : null,
    onAgent: (agentId: Id | null) => openChat && setAgentOf({ chatId: openChat, agentId }),
  } as const;
  const openFull = (id: Id) => {
    if (NEXT) return void (openThing({ kind: 'chat', id }), side.onWhole(true));
    leaveSettings(() => {
      open(id);
      setFull(true);
    }, 'open that chat');
  };
  // A chat full size at a line. `then`: what else shows again after Back.
  const openAt = (id: Id, seq: number, then: () => void) => {
    if (NEXT) return openThing({ kind: 'chat', id, seq }, then);
    openFull(id);
    setPlace({
      chatId: id,
      seq,
      back: () => {
        setPage(page);
        setCameFrom(cameFrom);
        setView(view);
        setSel(sel);
        setPanel(panel);
        setFull(full);
        setPlace(null);
        then();
      },
    });
  };
  const openFromTrail = (id: Id, seq: number, at: string) => openAt(id, seq, () => setTrail({ ...trail!, at }));
  // A closed chat that is off the map shows as the order that the line belongs to.
  const openFound = (id: Id, seq: number, typed: string) => (model?.chat(id) ? openAt(id, seq, () => setSearch(typed)) : openTrail({ chatId: id, seq }));
  // The full view shows while a chat is in the panel; anything else in the panel ends it.
  const fullChat = full && panel === 'chat' ? model?.chat(sel) : undefined;
  const placed = place && place.chatId === fullChat?.id ? place : null;
  // The map or the page, with the list of messages, without what lies over them.
  const uncover = (then: () => void, what: string) =>
    leaveSettings(() => {
      setTrail(null);
      setPlace(null);
      setFull(false);
      then();
    }, what);
  const logShows = logOpen && !fullChat && !settings && !trailOf;
  const showLog = (on: boolean) => {
    setLogOnly(null);
    if (on) uncover(() => setLogOpen(true), 'show the messages');
    else setLogOpen(false);
  };
  const leaveFull = () => (placed ? placed.back() : setFull(false));
  useEffect(() => {
    if (full && app && !(panel === 'chat' && app.chats.some((c) => c.id === sel))) setFull(false);
  }, [full, app, panel, sel]);
  useEffect(() => {
    const once = (e: KeyboardEvent) => {
      if (!heldAgain(e)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    addEventListener('keydown', once, true); // before everything else that takes keys
    return () => removeEventListener('keydown', once, true);
  }, []);
  useEffect(keepFocus, []);
  const does = useRef<(hit: Shortcut, e: KeyboardEvent) => void>(() => {});
  useLayoutEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (small || dialog || paletteOpen || document.querySelector('dialog[open]')) return;
        const tree = treeOfAgents.current?.here === here ? treeOfAgents.current : null;
        const shuts = whatShuts({ settings: !!settings, trail: !!trailOf, tree: !!tree, panel: side.off ? '' : panel, sel, full: !!fullChat, fromHome: page === 'map' && !!cameFrom });
        if (shuts === 'settings') backInSettings();
        else if (shuts === 'trail') closeTrail();
        else if (NEXT && (side.shown || (side.off && lit && page === 'map'))) {
          e.preventDefault();
          sideBack();
        }
        else if (NEXT && treeOpen && !beside) setTreeOpen(false); // it lies over the page
        else if (shuts === 'tree') tree!.shut();
        else if (shuts === 'over') shutOver();
        else if (shuts === 'full') {
          e.preventDefault(); // or this key shuts the search that shows again
          leaveFull(); // back to the map, the same chat still selected, to the trail or to the search
        }
        else if (showsSwitches) leaveSwitches();
        else if (NEXT && page === 'map' && nextMap.current?.back()) e.preventDefault(); // from one task alone to all of the map
        else if (shuts === 'home') go(cameFrom!); // Home, or all projects
        else if (shuts === 'place') shutAll();
        return;
      }
      if (!model) return;
      const hit = matchShortcut(e, !small && (!!dialog || paletteOpen || !!document.querySelector('dialog[open]')));
      if (!hit) return;
      if (!small) return does.current(hit, e);
      if (['zoom', 'undo', 'fold_all'].includes(hit.kind)) return; // of what is not in sight
      e.preventDefault();
      toWhole(() => does.current(hit, e));
    };
    does.current = (hit, e) => {
      if (!model) return;
      switch (hit.kind) {
        case 'tab': {
          const to = ['home', 'all', ...projects.map((p) => p.id)][hit.index];
          if (!to) return;
          e.preventDefault();
          go(to);
          return;
        }
        case 'palette': {
          e.preventDefault();
          setPaletteOpen(true);
          return;
        }
        case 'needs': {
          e.preventDefault();
          nextNeeding();
          return;
        }
        case 'find': {
          if (width <= NO_TREE || settings || (!NEXT && page === 'home')) return;
          e.preventDefault();
          setTreeOpen(true);
          setFinds((n) => n + 1);
          return;
        }
        case 'new_chat': {
          e.preventDefault();
          openNewChat();
          return;
        }
        case 'settings': {
          e.preventDefault();
          if (settings?.at.place !== '') openSettings();
          return;
        }
        case 'fit': {
          if (!NEXT || !mapShows) return;
          e.preventDefault();
          return nextMap.current?.fit(hit.way);
        }
        case 'zoom':
        case 'undo': {
          if (hit.kind === 'undo' && removed) {
            e.preventDefault();
            return removed.undo?.();
          }
          if (!mapShows) return;
          e.preventDefault();
          if (NEXT && hit.kind === 'undo') return nextMap.current?.undo();
          if (NEXT) return zoomNext(hit.kind === 'zoom' ? hit.dir : 'fit');
          setZoomCmd((z) => ({ dir: hit.kind === 'undo' ? 'undo' : hit.dir, seq: (z?.seq ?? 0) + 1 }));
          return;
        }
        case 'fold_all': {
          if (NEXT || !mapShows || !model.openTasks(shown).length) return;
          e.preventDefault();
          foldAllInView(hit.fold);
          return;
        }
      }
    };
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  });

  const openSettings = (place = '', section?: Section, line?: string) => {
    const go = () => {
      if (!settings) {
        const el = document.activeElement as HTMLElement | null;
        focusBack.current = el?.closest('.ui-drop')?.querySelector('button') ?? el; // a menu goes away: its button has the keys afterwards
      }
      setSettings((s) => ({ at: { place, section, line }, path: s && place && s.at.place !== place ? [...s.path, s.at.place] : place && s ? s.path : [] }));
    };
    const same = settings?.at.place === place;
    if (same || !settings || !model || !settingsGuard.current?.(go, `open ${placeName(model, place) ?? 'that'}`)) go();
  };
  const openSetup = () => openSettings('', 'accounts');
  // Where the user came from in Settings, or out of them.
  const backInSettings = () => {
    const to = settings?.path.at(-1);
    const go = () => {
      if (to !== undefined) return setSettings({ at: { place: to }, path: settings!.path.slice(0, -1) });
      setSettings(null);
      setTimeout(() => focusBack.current?.isConnected && keysInto(focusBack.current));
    };
    if (!settingsGuard.current?.(go, to === undefined ? 'close Settings' : 'go back')) go();
  };
  // What decides for this chat what happens at a limit: its task, its project, or the whole app.
  const openLimits = (chatId: Id) => {
    const c = model?.chat(chatId);
    const decides = (scope: RuleScope) => !!model?.app.rules.some((r) => r.handover && sameScope(r.scope, scope));
    if (c?.taskId && decides({ level: 'task', taskId: c.taskId })) openSettings('t:' + c.taskId, 'limits');
    else openSettings(c && decides({ level: 'project', projectId: c.projectId }) ? 'p:' + c.projectId : '', 'limits');
  };

  // Something is done already, and Undo takes it back. When that is refused, it stays to be tried again.
  const sayUndoable = (text: string, undo: () => Promise<boolean>) => {
    const id = ++toastId.current;
    const close = () => setUndos((all) => all.filter((t) => t.id !== id));
    let timer: ReturnType<typeof setTimeout> | null = setTimeout(close, TOAST_MS);
    const press = async () => {
      if (!timer) return; // the first press is still on its way
      clearTimeout(timer);
      timer = null;
      if (await undo()) close();
      else timer = setTimeout(close, TOAST_MS);
    };
    setUndos((all) => [{ id, text, undo: () => void press() }, ...all]);
    return close;
  };

  // Hides chats, a project or a suggested task at once and sends its command when the undo time is over, so Undo has nothing to
  // restore. If the command fails, it shows again (and run() says why). Hovering or focusing the toast pauses the timer.
  const hideThen = (ids: readonly Id[], text: string, commit: () => Promise<unknown>, undone: () => void) => {
    const show = () =>
      setHidden((h) => {
        const n = new Set(h);
        for (const id of ids) n.delete(id);
        return n;
      });
    setHidden((h) => new Set([...h, ...ids]));
    const toastOf = ++toastId.current;
    const close = () => setUndos((all) => all.filter((t) => t.id !== toastOf));
    let remaining = TOAST_MS;
    let started = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let done = false;
    const fire = () => {
      if (done) return;
      done = true;
      timer = null;
      close();
      void commit().catch(() => {}).finally(show);
    };
    const start = () => {
      if (done || timer) return;
      started = Date.now();
      timer = setTimeout(fire, remaining);
    };
    const pause = () => {
      if (done || !timer) return;
      clearTimeout(timer);
      timer = null;
      remaining = Math.max(1000, remaining - (Date.now() - started));
    };
    const undo = () => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      timer = null;
      close();
      show();
      undone();
    };
    start();
    setUndos((all) => [{ id: toastOf, text, undo, pause, resume: start }, ...all]);
  };

  // The same for what must also happen when the window goes before Undo is over: the next one sends it then.
  const underway = useRef(new Set<Id>());
  const leave = (l: Leaving, text: string, undone: () => void) => {
    underway.current.add(l.id);
    if (demo === null) keepLeaving(l);
    const over = () => {
      underway.current.delete(l.id);
      forgetLeaving(l.id);
    };
    hideThen(
      l.type === 'remove_chats' ? l.ids : [l.id],
      text,
      () =>
        (l.type === 'remove_chats' ? removeSeveral(l) : run(commandOf(l))).then(over, (e: unknown) => {
          if (connected.current) over(); // the engine refused it
          else underway.current.delete(l.id); // it never heard of it
          throw e;
        }),
      () => {
        over();
        undone();
      },
    );
  };
  // One line for all that failed, and not one for each.
  const removeSeveral = (l: LeavingChats) =>
    removeEach(l, () => stateNow.current!, (chatId) => run({ type: 'remove_chat', chatId }, false), () => !connected.current).then(
      (refused) => refused && say(`${refused} of ${chatsText(l.ids.length)} could not be removed.`),
      (e: unknown) => {
        say(e instanceof Error ? e.message : String(e));
        throw e;
      },
    );
  const leaveSeveral = (l: LeavingChats) => leave(l, `${chatsText(l.ids.length)} removed from History. ${l.ids.length === 1 ? 'Its session stays' : 'Their sessions stay'} on this Mac.`, () => {});
  const removeAll = (ids: Id[]) => leaveSeveral({ type: 'remove_chats', id: `chats:${ids[0]}`, ids });
  const there = !!client.app;
  useEffect(() => {
    if (demo !== null || status !== 'open' || !client.app) return;
    for (const l of leaving()) {
      if (underway.current.has(l.id)) continue;
      if (l.type === 'remove_chats') {
        const ids = l.ids.filter((id) => inHistory(client.app!, id));
        if (ids.length) leaveSeveral({ ...l, ids });
        else forgetLeaving(l.id);
      } else if (stillThere(client.app, l)) leave(l, `${l.name} ${l.type === 'dismiss_task' ? 'dismissed' : 'removed'}`, () => {});
      else forgetLeaving(l.id);
    }
  }, [status, there, demo]); // eslint-disable-line react-hooks/exhaustive-deps

  const dismiss = (taskId: Id) => {
    const t = model?.task(taskId);
    if (!t) return;
    const open = !NEXT && panel === 'task' && sel === 't:' + taskId; // the side leaves out what is hidden, and has it again on Undo
    if (open) shutAll();
    leave({ type: 'dismiss_task', id: taskId, name: t.name }, `${t.name} dismissed`, () => {
      if (!open) return;
      setSel('t:' + taskId);
      setPanel('task');
    });
  };

  const remove = (chatId: Id) => {
    const c = model?.named(chatId); // also one of the history that left the map
    if (!c) return;
    const was = openChat === chatId && !side.off ? { full } : null; // its panel or full view closes with it, and comes back on Undo
    if (was || sel === chatId) shutAll();
    leave(
      { type: 'remove_chat', id: chatId, name: c.name },
      c.found ? `${c.name} removed. It will not come back by itself.` : isRunning(c) || c.shell ? `${c.name} removed; it stops in a moment` : `${c.name} removed`,
      () => {
        if (!was) return;
        if (NEXT) return open(chatId);
        setSel(chatId);
        setPanel('chat');
        setFull(was.full);
      },
    );
  };

  const removeProject = (projectId: Id) => {
    const p = model?.project(projectId);
    if (!p) return;
    const stops = model!.chats.filter((c) => c.projectId === projectId && isRunning(c)).length;
    const shown = view === projectId;
    if (shown) {
      setView('all');
      setSel(null);
      setPanel('');
    }
    leave(
      { type: 'remove_project', id: projectId, name: p.name },
      p.found ? `${p.name} removed. It and its chats will not come back by themselves.` : stops ? `${p.name} removed; its chats stop in a moment` : `${p.name} removed`,
      () => shown && setView(projectId),
    );
  };
  // Asks first only when something is going on in it.
  const askRemoveProject = (projectId: Id) => {
    const busy = model?.chats.some((c) => c.projectId === projectId && (isRunning(c) || c.shell)) || model?.openTasks(projectId).length;
    if (busy) {
      setRemoving(projectId);
      setDialog('remove');
    } else removeProject(projectId);
  };

  // "Use an open chat instead": the new chat is hidden at once and stopped when the undo time is over.
  // Nothing is sent for the user: the master's panel opens with a drafted message they can edit and send.
  const merge = (chatId: Id, toId: Id) => {
    const c = model?.chat(chatId);
    const to = model?.chat(toId);
    const boss = model?.chat(c?.parentId);
    if (!c || !to || !boss) return;
    setSel(toId);
    hideThen(
      [chatId],
      `${c.name} stops in a moment, then you can tell ${boss.name} to use ${to.name}`,
      () =>
        run({ type: 'stop_chat', chatId: c.id }).then(() => {
          setDraftFor({ chatId: boss.id, text: `Use ${to.name} for ${c.name} instead of a new chat.` });
          openRef.current(boss.id);
        }),
      () => {
        setSel(chatId);
        setPanel('chat');
      },
    );
  };

  const answer = (chatId: Id, requestId: string, allow: boolean) =>
    run({ type: 'answer_permission', chatId, requestId, allow }).then(() => dispatch({ type: 'permission_answered', chatId, requestId }));

  const older = async () => {
    if (!app || olderBusy) return;
    setOlderBusy(true);
    await conn
      .send({ type: 'get_messages', beforeId: oldestInLine(client), limit: 50 })
      .then(
        (data) => dispatch({ type: 'older_messages', messages: Array.isArray(data) ? (data as Message[]) : [] }),
        (e: unknown) => say(e instanceof Error ? e.message : String(e)),
      )
      .finally(() => setOlderBusy(false));
  };

  const stoppingCover = engine?.state === 'stopping' && (
    <div className="cover" role="alertdialog" aria-label={engine.restart ? 'Restarting' : 'Quitting'}>
      <div>
        <h2>
          Stopping {engine.chats} {engine.chats === 1 ? 'chat' : 'chats'}…
        </h2>
        <p>
          The app {engine.restart ? 'restarts' : 'quits'} once the engine has stopped them. They can be continued when{' '}
          {engine.restart ? 'it is back' : 'you open the app again'}.
        </p>
      </div>
    </div>
  );
  const engineNote =
    engine?.state === 'restarting'
      ? `The engine stopped. Starting it again (attempt ${engine.attempt} of ${engine.of})…`
      : engine?.state === 'failed'
        ? engine.reason
        : '';

  if (!model || view === null) {
    if (small && !(engine?.state === 'failed' && bridge))
      return (
        <>
          <SmallWait bridge={bridge} onWhole={(by) => toWhole(undefined, by)}>
            {engineNote || (status === 'open' ? 'Reading the state…' : 'Connecting to the engine…')}
          </SmallWait>
          {stoppingCover}
        </>
      );
    if (engine?.state === 'failed' && bridge) return <EngineDown reason={engine.reason} bridge={bridge} />;
    return (
      <>
        <Bare />
        <div className="body">
          <Empty>{engineNote || (status === 'open' ? 'Reading the state…' : 'Connecting to the engine…')}</Empty>
        </div>
        {stoppingCover}
      </>
    );
  }

  const around = (is: React.ReactNode, front?: React.ReactNode) => (
    <>
      <Behind value={small}>
        <div className="whole" inert={small} data-held={held || undefined} style={small || held ? wholeSize.current : undefined} ref={wholeBox}>
          <InFront value={small || settings || trailOf || fullChat ? null : page === 'home' ? 'home' : page === 'switches' ? 'switches' : shown}>{is}</InFront>
        </div>
      </Behind>
      {front}
      {NEXT && <Tips />}
    </>
  );
  // The same element as before: React draws nothing of it again.
  if (small)
    return around(
      behind.current,
      <>
        <SmallWindow
          model={model}
          before={before!}
          conn={conn}
          since={since}
          projects={everyProject.map((p) => p.id)}
          note={engineNote}
          bridge={bridge}
          onRow={onSmallRow}
          onWhole={(by) => toWhole(undefined, by)}
          onFoot={(to, by) => toWhole(() => (to === 'night' ? setDialog('night') : openSetup()), by)}
        />
        {stoppingCover}
      </>,
    );

  const offbar = offline && (
    <MessageBar
      className="offbar"
      tone={!NEXT ? 'needs' : engine?.state === 'failed' ? 'stuck' : undefined}
      actions={
        engine?.state === 'failed' && bridge ? (
          <>
            <Button small onClick={() => bridge.retryEngine()}>
              Try again
            </Button>
            <Button small onClick={() => bridge.useDemo()}>
              Use demo data
            </Button>
          </>
        ) : undefined
      }
    >
      {engineNote || 'Not connected to the engine. Reconnecting…'} Chat states are not known until it is back.
    </MessageBar>
  );
  const toastBox = (toast || undos.length > 0) && (
    <div className="toasts" onClick={(e) => e.stopPropagation()}>
      {toast && (
        <div key={toast.id} className="toast" role="status">
          <span>{toast.text}</span>
          {toast.way && (
            <RequestButton small requestKey={`way:${toast.id}`} onPress={() => (setToast(null), openThing(toast.way!.to))}>
              {toast.way.label}
            </RequestButton>
          )}
        </div>
      )}
      <div className="undos">
        {undos.map((t) => (
          <div key={t.id} className="toast" role="status" onMouseEnter={t.pause} onMouseLeave={t.resume} onFocus={t.pause} onBlur={t.resume}>
            <span>{t.text}</span>
            {NEXT && !t.pause ? (
              // It can come up where a button of a card is, and go from there: a press meant for that one does nothing here, nor the other way round.
              <RequestButton small requestKey={`undo:${t.id}`} onPress={t.undo!}>
                Undo
                {t === undos[0] && <kbd>⌘Z</kbd>}
              </RequestButton>
            ) : (
              <Button small aria-keyshortcuts={t === removed ? 'Meta+Z' : undefined} onClick={t.undo}>
                Undo{t === removed && <kbd>⌘Z</kbd>}
              </Button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
  const panelOpen = panel !== '' && (panel !== 'chat' || !!model.chat(sel)) && (panel !== 'message' || !!exchange);
  const logRoom = logLimits(bodyHeight);
  const logModel = logOnly ? onlyThose(model, logOnly.ids) : model;
  const logHeight = clampSize(logSize, NEXT ? logUsual(innerHeight) : LOG_HEIGHT, logRoom);
  const sideRoom = NEXT ? sideLimits(room) : sideLimits(width, treeOpen);
  const sideWidth = clampSize(sideSize, sideWidthOf(width), sideRoom);
  const onMap = NEXT && side.thing && projectOf(model, side.thing);
  const overlay = NEXT && side.shown ? side.covers : panelOpen && width <= NARROW ? sideWidth : 0;

  // Nothing of a project is on the map (its chats may be in done tasks): the map says what to do next.
  const noChats = view !== 'all' && !model.chats.some((c) => c.projectId === view && model.live(c));
  const emptyProject =
    noChats &&
    !model.tasks.some((t) => t.projectId === view && (t.status === 'open' || t.status === 'suggested'));
  // No account can run a chat: say so before the user tries.
  const noAccount = model.offline || model.usableAccounts.length
    ? null
    : model.accounts.length
      ? 'No account can run a chat yet: Settings says what to install or sign in to.'
      : 'Chats need Claude Code (claude) or the Antigravity CLI (agy), installed and signed in. Settings says how.';
  const openHistory = (of: Id | null = null) => {
    leaveSettings(() => {
      setHistoryOf(of);
      side.onShow();
      setSel(null);
      setPanel('history');
    }, 'open History');
  };
  const runPalette = (a: PaletteAction) => {
    switch (a.type) {
      case 'chat':
        open(a.chatId);
        return;
      case 'task':
        goTask(a.projectId, a.taskId);
        return;
      case 'both':
        openThing({ kind: 'pair', id: a.first, other: a.other });
        return;
      case 'home':
        go('home');
        return;
      case 'project':
        go(a.view);
        return;
      case 'new_chat':
        openNewChat();
        return;
      case 'new_task':
        openNewTask();
        return;
      case 'new_branch':
        openNewBranch();
        return;
      case 'new_project':
        setDialog('project');
        return;
      case 'existing':
        setDialog('existing');
        return;
      case 'history':
        openHistory();
        return;
      case 'night':
        night();
        return;
      case 'small':
        toSmall();
        return;
      case 'search_chats':
        setSearch(a.text);
        return;
      case 'settings':
        openSettings(a.place, a.section, a.line);
        return;
      case 'project_settings':
        openSettings('p:' + shown);
        return;
      case 'switches':
        openSwitches(a.projectId);
        return;
      case 'next_needs':
        nextNeeding();
        return;
      case 'toggle_log':
        showLog(!logShows);
        return;
      case 'fold_all':
        uncover(() => foldAllInView(a.fold), 'show the map');
        return;
      case 'fit_map':
        uncover(() => NEXT ? zoomNext('fit') : setZoomCmd((z) => ({ dir: 'fit', seq: (z?.seq ?? 0) + 1 })), 'show the map');
        return;
    }
  };
  const trust = (ask: TrustAsk) => taken(run({ type: 'trust_project', projectId: ask.projectId, on: true }, ask.done)); // run said why not
  const onHome = (a: HomeAct) => {
    switch (a.do) {
      case 'chat':
        return open(a.chatId);
      case 'task':
        return goTask(a.projectId, a.taskId);
      case 'start_task':
        return startSuggested(a.taskId);
      case 'dismiss_task':
        return dismiss(a.taskId);
      case 'allow':
      case 'deny':
        return taken(answer(a.chatId, a.requestId, a.do === 'allow'));
      case 'answer':
        return taken(run({ type: 'answer_question', chatId: a.chatId, requestId: a.requestId, answers: a.answers }).then(() => dispatch({ type: 'permission_answered', chatId: a.chatId, requestId: a.requestId })));
      case 'trust':
        return trust(a.ask);
      case 'stop':
        return void run({ type: 'stop_chat', chatId: a.chatId }, `Stopped ${a.name}`).catch(() => {});
      case 'restart':
        return void run({ type: 'restart_chat', chatId: a.chatId }, `Restarting ${a.name}`).catch(() => {});
      case 'move':
        return void run({ type: 'move_chat_account', chatId: a.chatId, accountId: a.accountId }, `Moved ${a.name} to ${a.to}`).catch(() => {});
      case 'project':
        return void run({ type: 'create_project', name: a.project.name, repoPath: a.project.repoPath, baseBranch: a.project.baseBranch }, `Added ${a.project.name}`).catch(() => {});
      case 'new_chat':
        return openNewChat();
      case 'guide':
        return openSettings('share');
      case 'guide_off':
        return void run({ type: 'complete_setup', skipped: true }).catch(() => {});
      case 'setup':
        return openSetup();
      case 'night_off':
        return turnNight(false);
    }
  };
  const viewTasks = shown !== 'all' ? model.openTasks(shown) : [];
  const ready = new Map(merges.size ? readyTasks(model, merges).map((t) => [t.taskId, readyWords(t)]) : []);
  const verdicts = verdictsOf(model, merges);
  const hasFolded = !NEXT && viewTasks.some((t) => folded.has(t.id));
  const hasUnfolded = !NEXT && viewTasks.some((t) => !folded.has(t.id));
  // Home and All projects, before there is anything to show on them.
  const firstSteps = NEXT && isNew(model) && (
    <FirstSteps model={model} run={run} onPage={bridge && ((which) => void bridge.openPage(which).catch(() => say('The page did not open in your browser.')))} onAccount={(id) => openSettings('a:' + id)} onSettings={openSetup} onFolder={() => setDialog('first')}>
      {offbar}
      {toastBox}
    </FirstSteps>
  );
  // All projects, before there is one.
  const nothing = firstSteps || (
    <main className="map" aria-label="Live map">
      {offbar}
      <div className="over">
        <Empty>
          <p>{model.app.readsOpenChats ? `${STILL_READING}.` : model.app.showOpenChats ? 'No chat is open on this Mac: start one here, or in a terminal, and it shows here by itself.' : 'No chats yet: start one here.'}</p>
          {noAccount && <p>{noAccount}</p>}
          <Actions>
            {noAccount && (
              <Button kind="filled" onClick={openSetup}>
                Open Settings
              </Button>
            )}
            <Button kind={noAccount ? 'text' : 'filled'} title={noAccount ? undefined : 'First you choose the folder it works in'} onClick={openNewChat}>
              New chat
            </Button>
          </Actions>
        </Empty>
      </div>
      {toastBox}
    </main>
  );
  // What a chat's card on the map can have done.
  const chatActs: OverActs = {
    model,
    onOpenChat: open,
    onFullChat: openFull,
    onOpenAgent: openAgent,
    onAnswer: (chatId, requestId, allow) => taken(answer(chatId, requestId, allow)), // run said why
    onReply: (chatId, requestId, answers) => onHome({ do: 'answer', chatId, requestId, answers }),
    onTrust: trust,
    onStop: (id) => void run({ type: 'stop_chat', chatId: id }, `Stopped ${model.chat(id)?.name ?? 'the chat'}`),
    onRestart: (id) => void run({ type: 'restart_chat', chatId: id }, `Restarting ${model.chat(id)?.name ?? 'the chat'}`),
    onMove: (id, accountId) => void run({ type: 'move_chat_account', chatId: id, accountId }, `Moved ${model.chat(id)?.name ?? 'the chat'} to ${model.account(accountId).name}`),
    onSwitchModel: (id, modelId) => {
      const chat = model.chat(id);
      const label = chat ? (model.account(chat.accountId).models.find((m) => m.id === modelId)?.label ?? modelId) : modelId;
      void run({ type: 'set_model', chatId: id, model: modelId, resume: true }, `Switched ${chat?.name ?? 'the chat'} to ${label}`);
    },
    onRules: openLimits,
    onRemove: remove,
    onContinue: takeOver,
  };
  const taskActs: TaskActs = {
    onPickTask: openTask,
    onNewChatIn: newChatIn,
    onStopTask: (id) => void run({ type: 'stop_task', taskId: id }, `Stopped everyone in ${model.task(id)?.name ?? 'the branch'}`),
  };
  const overMap = (
    <>
      {offbar}
      {noChats && NEXT && !model.project(view)?.groups?.length && ( // else each task without a chat has its own words and New chat
        <EmptyProject before={model.tasks.some((t) => t.projectId === view && t.status === 'done')} noAccount={noAccount} onSettings={openSetup} onChat={openNewChat} onBranch={openNewBranch} />
      )}
      {emptyProject && !NEXT && (
        <div className="over pass">
          <Empty title={model.tasks.some((t) => t.projectId === view && t.status === 'done') ? 'Nothing open here' : 'Nothing here yet'}>
          <p>
            Open a chat to ask about this project: it reads the code and answers. To change code, start a task: it gets its own
            branch and worktree, and one chat in it writes the code.
          </p>
          {noAccount && <p>{noAccount}</p>}
          <Actions>
            {noAccount && (
              <Button kind="filled" onClick={openSetup}>
                Open Settings
              </Button>
            )}
            <Button kind={noAccount ? 'text' : 'filled'} onClick={openNewChat}>
              New chat
            </Button>
            <Button onClick={openNewBranch}>
              New task
            </Button>
          </Actions>
          </Empty>
        </div>
      )}
      {toastBox}
    </>
  );
  // Once seen, the map keeps its place and its zoom behind the other pages and a full-size chat. It is not drawn again there: it
  // stays the same element. One that could not be drawn does not stay there: it would take the other pages with it.
  if (page === 'switches') {
    if (broken.current) mid.current = null;
  } else if (broken.current && (shown === 'all' || fullChat || settings)) mid.current = null;
  else if (NEXT && shown !== 'all' && !fullChat && (mid.current || !settings))
    mid.current = (
      <main className="map" aria-label="Live map">
        <Suspense>
          <NextMap
            ref={nextMap}
            app={mapApp!}
            transcripts={client.transcripts}
            project={shown}
            counts={countOf(model, shown)}
            offline={offline}
            opened={page === 'map' ? side.shown : null}
            sideWidth={side.covers}
            heard={lit && onMapNow}
            litWithout={lit && side.off && page === 'map' ? { by: heard.now?.part ?? lit.of.text, onBack: sideBack, onShow: side.onShow } : null}
            onOpen={openLit}
            onBlank={() => (side.shown ? side.onShut() : panel && !side.off && shutAll())}
            onBeyond={(id) => toItsMap({ kind: 'chat', id })}
            onMessages={() => showLog(true)}
            acts={{ ...chatActs, ...taskActs }}
            offers={{ starting: startingTasks, onStart: (id) => startSuggested(id, false), onDismiss: dismiss }}
            run={run}
            onTrust={askTrust}
            conn={conn}
            since={since}
            shows={page === 'map'}
            names={page === 'map' && naming === shown}
            onNamed={() => setNaming(null)}
            onNewChat={(id) => (id ? openNew({ group: { projectId: shown, id } }) : openNewChat())}
            onNewBranch={openNewBranch}
            onMerges={onMerges}
            onUndoable={sayUndoable}
          />
        </Suspense>
        {overMap}
      </main>
    );
  else if (shown !== 'all' && !fullChat && (mid.current || !settings))
    mid.current = (
      <>
          <MapView
            view={view}
            room={mapWidth(width, treeOpen)}
            sel={sel}
            only={only}
            folded={folded}
            ready={ready}
            onTree={(shut) => (treeOfAgents.current = shut && { shut, here })}
            onOver={over}
            foldEvent={foldEvent}
            zoomCmd={zoomCmd}
            overlay={overlay}
            fitKey={fitKey}
            showKey={showKey}
            liveMessageId={client.liveMessageId}
            run={run}
            onUndoable={sayUndoable}
            list={treeOpen}
            onList={() => setTreeOpen(!treeOpen)}
            {...chatActs}
            onPickMsg={pickMessage}
            {...taskActs}
            onToggleFold={toggleFold}
            starting={startingTasks}
            onStartSuggested={startSuggested}
            onDismissSuggested={dismiss}
            onBlank={() => (sel || panel) && shutAll()}
            toast={overMap}
          />
      </>
    );

  behind.current = (
    <OpenTrail value={openTrail}>
    <BothDoing value={both}>
    <WaysTo value={ways}>
    <LoadLines value={lines}>
      <TopBar
        at={settings || trailOf ? null : page === 'home' ? 'home' : view}
        projects={tabsOf(model, projects, verdicts)}
        onGo={go}
        onOrder={orderTabs}
        onNew={openNewChat}
        onNewTask={openNewTask}
        onNewProject={() => setDialog('project')}
        onProjectSettings={(id) => openSettings('p:' + id)}
        onRecord={setRecordOf}
        onSwitches={openSwitches}
        switches={(id) => switchesOn(model, id)}
        onNewChatIn={(id) => openNew({ project: id })}
        onRemoveProject={askRemoveProject}
        onList={() => setTreeOpen(!treeOpen)}
        list={treeOpen}
        listIs={listIs}
        strip={strip}
        onImport={() => setDialog('existing')}
        onHistory={() => openHistory()}
        onPalette={() => setPaletteOpen(true)}
        night={nightOn(model)}
        onNight={night}
        onSettings={() => openSettings()}
        onSmall={bridge && ((e) => toSmall(e.detail ? 'pointer' : 'key'))}
        side={sideIs}
        onSide={turnSide}
      />
      <div className="body" ref={bodyRef} data-beside={beside || undefined} data-over={(strip && treeOpen && !beside) || undefined}>
        <Mended at={`${page} ${view} ${!!settings} ${!!trailOf} ${fullChat?.id}`} onBroken={(is) => (broken.current = is)} onAgain={() => lit && (side.onUnlit(), setAskedOn(null))}>
          {NEXT && (treeOpen || strip) && (
            <ChatList
              key={treeOpen ? 'list' : 'strip'}
              folded={!treeOpen}
              width={listWidth}
              onUnfold={(byKeys) => {
                setTreeOpen(true);
                if (byKeys) setFinds((n) => n + 1); // the button that he pressed is gone: the keys go to the first field
              }}
              model={model}
              view={shown}
              merges={merges}
              shown={side.shown}
              only={only}
              needsOnly={needsOnly}
              history={panel === 'history' ? (historyOf ?? shown) : null}
              filterRef={filterRef}
              onOpen={openThing}
              onFull={(t) => (openThing(t), side.onWhole(true))}
              onGo={go}
              onAsked={(k) => uncover(() => (setLogOnly({ ids: k.ids, says: k.name.replace(/[:,].*/, '') }), setLogOpen(true)), 'show the messages')}
              onOnly={setOnly}
              onNeedsOnly={setNeedsOnly}
              onHistory={(id) => (panel === 'history' && historyOf === id ? shutAll() : openHistory(id))}
            />
          )}
          {NEXT && treeOpen && width > NO_TREE && <Splitter edge="right" at={listWidth - 3} label="Width of the list of chats" size={listWidth} limits={listLimits(width)} onSize={setListSize} />}
          {!NEXT && page === 'map' && treeOpen && <Tree
            model={model}
            view={shown}
            sel={sel}
            only={only}
            needsOnly={needsOnly}
            folded={folded}
            filterRef={filterRef}
            onOpen={open}
            onFull={openFull}
            onGo={go}
            onGoTask={goTask}
            onTask={openTask}
            onToggleFold={toggleFold}
            onOnly={setOnly}
            onNeedsOnly={setNeedsOnly}
            history={panel === 'history'}
            onHistory={() => (panel === 'history' ? shutAll() : openHistory())}
          />}
          {fullChat && (
            <ChatView
              key={fullChat.id}
              model={model}
              c={fullChat}
              run={run}
              full
              onFull={leaveFull}
              onClose={leaveFull}
              place={placed?.seq}
              onOpenChat={open}
              onAnswered={(chatId, requestId) => dispatch({ type: 'permission_answered', chatId, requestId })}
              onMerge={merge}
              onRemove={remove}
              goOn={goOn}
              conn={conn}
              {...tabs}
              tab={placed ? 'chat' : tabs.tab}
              onApp={onApp}
              draft={draftFor && draftFor.chatId === fullChat.id ? draftFor.text : ''}
              onDrafted={() => setDraftFor(null)}
              onUnfoldTask={fullChat.taskId && folded.has(fullChat.taskId) && model.task(fullChat.taskId)?.status === 'open' ? () => toggleFold(fullChat.taskId!) : undefined}
              toast={
                <>
                  {offbar}
                  {toastBox}
                </>
              }
            />
          )}
          <div className="mid" hidden={!!fullChat}>
            {page === 'home' && firstSteps}
            {page === 'home' && NEXT && !firstSteps && (
              <Suspense>
                <NextHome
                  model={model}
                  conn={conn}
                  since={since}
                  noAccount={noAccount}
                  opened={side.shown}
                  covered={side.covers}
                  side={side.most}
                  onOpen={openThing}
                  onMap={goMap}
                  onAll={() => go('all')}
                  onAct={onHome}
                  onMerges={onMerges}
                  starting={startingTasks}
                >
                  {engineNote && offbar}
                  {toastBox}
                </NextHome>
              </Suspense>
            )}
            {page === 'home' && !NEXT && (
              <Home model={model} conn={conn} since={since} noAccount={noAccount} onAct={onHome} onMerges={onMerges}>
                {offbar}
                {toastBox}
              </Home>
            )}
            {page === 'map' && shown === 'all' && !model.projects.length && nothing}
            {NEXT && page === 'map' && shown === 'all' && model.projects.length > 0 && (
              <Suspense>
                <NextProjects
                  model={model}
                  conn={conn}
                  projects={everyProject}
                  merges={merges}
                  kept={keptProjects}
                  onKeep={keepProject}
                  opened={side.shown}
                  covered={side.covers}
                  side={side.most}
                  onOpen={openThing}
                  onMap={(id) => {
                    go(id);
                    setCameFrom('all');
                  }}
                  onOrder={setOrder}
                  onNewChat={(id) => openNew({ project: id })}
                  onNewProject={() => setDialog('project')}
                  acts={chatActs}
                >
                  {offbar}
                  {toastBox}
                </NextProjects>
              </Suspense>
            )}
            {!NEXT && page === 'map' && shown === 'all' && model.projects.length > 0 && (
              <AllProjects model={model} projects={projects} ready={ready} onOpenChat={open} onTask={goTask} onMap={go}>
                {offbar}
                {toastBox}
              </AllProjects>
            )}
            {showsSwitches && (
              <Suspense>
                <NextSwitches
                  key={shown}
                  model={model}
                  conn={conn}
                  run={run}
                  projectId={shown}
                  covered={side.covers}
                  sees={sees}
                  onSees={() => setSees(null)}
                  onOpen={(id) => openThing({ kind: 'task', id })}
                  onBack={sendBack}
                  onMap={() => go(shown)}
                  onSetting={() => openSettings('', 'projects')}
                  onPlace={demo !== null ? () => say('This is the demo: nothing runs here.') : bridge && ((what) => void bridge.openProduct(shown, what).catch(() => say(what === 'address' ? 'The page did not open in your browser.' : 'Its folder did not open in Finder.')))}
                >
                  {offbar}
                  {toastBox}
                </NextSwitches>
              </Suspense>
            )}
            {/* The map stays mounted under the full view and behind the other pages, so coming back finds it as it was. */}
            {mid.current && (
              <div className="mid" hidden={shown === 'all' || page === 'switches'}>
                {mid.current}
              </div>
            )}
            {logOpen && logOnly && <OnlyThose says={logOnly.says} onAll={() => setLogOnly(null)} />}
            {logOpen && NEXT && (
              <MessagesPanel model={logModel} view={shown} asked={logOnly} height={logHeight} limits={logRoom} onHeight={setLogSize} loadingOlder={olderBusy} onPick={pickMessage} onOlder={older} />
            )}
            {logOpen && !NEXT && <Log
              model={logModel}
              view={shown}
              picked={exchange?.id ?? null}
              height={logHeight}
              limits={logRoom}
              onHeight={setLogSize}
              loadingOlder={olderBusy}
              onPick={pickMessage}
              onToggle={() => showLog(false)}
              onOlder={older}
            />}
          </div>
          <SidePanel
            model={model}
            panel={fullChat ? '' : panel}
            off={side.off}
            sel={sel}
            view={(panel === 'history' && historyOf) || shown}
            width={sideWidth}
            limits={sideRoom}
            onWidth={setSideSize}
            run={run}
            draft={draftFor && draftFor.chatId === sel ? draftFor.text : ''}
            onDrafted={() => setDraftFor(null)}
            onClose={shutAll}
            onMerge={merge}
            onRemove={remove}
            onRemoveAll={removeAll}
            onUndo={removed?.undo}
            goOn={goOn}
            onImport={() => setDialog('existing')}
            conn={conn}
            {...tabs}
            onApp={onApp}
            onFull={openFull}
            onOpenChat={open}
            onAnswered={(chatId, requestId) => dispatch({ type: 'permission_answered', chatId, requestId })}
            folded={folded}
            onToggleFold={toggleFold}
            starting={startingTasks}
            onStartTask={startSuggested}
            onDismissTask={dismiss}
            onNewChatIn={newChatIn}
          />
          {NEXT && (
            <OpenSide
              {...side}
              thing={side.drawn}
              far={side.far ?? (backTo && { kind: 'chat', id: lit!.of.chatId })}
              onGo={goSide}
              onBack={sideBack}
              heard={{ now: heard, onPoint: (id) => nextMap.current?.point(id), isOlder: (id) => page === 'map' && !!nextMap.current?.model().older.some((c) => c.id === id), ready }}
              model={model}
              conn={conn}
              tasks={{
                starting: startingTasks,
                onStart: startSuggested,
                onDismiss: dismiss,
                onNewChat: newChatIn,
              }}
              run={run}
              goOn={goOn}
              project={shown}
              onMap={
                onMap && !(page === 'map' && view === onMap)
                  ? toItsMap
                  : undefined
              }
              draft={draftFor}
              onDrafted={() => setDraftFor(null)}
              onAnswered={(chatId, requestId) => dispatch({ type: 'permission_answered', chatId, requestId })}
              onMerge={merge}
              onRemove={remove}
              onApp={onApp}
              onOlder={older}
              onSort={() => {
                side.onShut();
                nextMap.current?.sort();
              }}
            />
          )}
          {trailOf && <TrailView key={JSON.stringify(trailOf)} model={model} conn={conn} run={run} of={trailOf} at={trail!.at} onBack={closeTrail} onHistory={() => openHistory()} onOpenChat={openFromTrail} onFrom={(of, at) => setTrail({ of, here, from: { ...trail!, at } })} onScope={(of) => setTrail({ ...trail!, of, at: undefined })} onReview={(t) => uncover(() => goTask(t.projectId, t.id), 'open the branch')} />}
          {settings && (
            <Settings
              model={model}
              run={run}
              at={settings.at}
              from={settings.path.at(-1) ?? null}
              guard={settingsGuard}
              onGo={openSettings}
              onBack={backInSettings}
              onNewProject={() => setDialog('project')}
              onRemoveProject={askRemoveProject}
              onTrust={askTrust}
            >
              {offbar}
              {toastBox}
            </Settings>
          )}
        </Mended>
      </div>
      <StatusBar hidden={!!settings} model={model} needs={needing.length} status={status} engineNote={engineNote} onNeeds={nextNeeding} onNight={() => setDialog('night')} onSetup={openSetup}>
        {NEXT ? (
          <MessagesLine model={model} view={shown} on={logShows} onLog={showLog}>
            {demo !== null && (
              <Button small title={`Recorded sample events, not your chats. ${demo}`} onClick={() => openSettings('share')}>
                Demo data
              </Button>
            )}
          </MessagesLine>
        ) : (
          <Waiting model={model} log={logShows} onOpenChat={open} onLog={showLog} />
        )}
      </StatusBar>
      {demo === null && lastRun && (
        <MessageBar className="at-end" onDismiss={() => setLastRun(null)}>
          {lastRun}
        </MessageBar>
      )}
      {!NEXT && demo !== null && (
        <MessageBar
          className="at-end proto"
          actions={
            <>
              <Button small type="button" onClick={() => openSettings('share')}>
                Set up accounts
              </Button>
              <ThemeSwitch />
            </>
          }
        >
          <b>Demo data.</b> Recorded sample events, not your chats. {demo}
        </MessageBar>
      )}
      {dialog === 'new' && own.length > 0 && (
        <NewChatDialog
          model={model}
          projectId={projectForNew(own, model.chats, shown, lastProject())}
          last={lastProject()}
          run={run}
          onClose={() => {
            setDialog('');
            forgetDrafts('newchat:', TYPED);
          }}
          onOpened={openSoon}
          onSay={say}
          onSetup={(place) => (place ? openSettings(place, 'permissions') : openSetup())}
        />
      )}
      {(dialog === 'project' || dialog === 'first' || dialog === 'import') && (
        <NewProjectDialog
          bridge={bridge}
          run={run}
          onClose={() => {
            setDialog('');
            forget('newproject:');
          }}
          onCreated={(id) => {
            setTimeout(() => {
              if (settings) return openSettings('p:' + id);
              go(id);
              if (dialog === 'first') setDialog('new');
              if (dialog === 'import') setDialog('existing');
            }, 50);
            say('Project added');
          }}
          onOpen={go}
        />
      )}
      {dialog === 'remove' && model.project(removing) && (
        <RemoveProjectDialog
          model={model}
          project={model.project(removing)!}
          onClose={() => setDialog('')}
          onRemove={() => {
            setDialog('');
            removeProject(removing!);
          }}
        />
      )}
      {trusting && <TrustDialog key={trusting.ask.key} ask={trusting.ask} onSaid={trusting.said} />}
      {dialog === 'night' && <NightDialog model={model} onTurn={turnNight} onOpenChat={open} onClose={() => setDialog('')} />}
      {recordOf && model.project(recordOf) && <RecordDialog of={{ projectId: recordOf }} name={model.project(recordOf)!.name} run={run} onClose={() => setRecordOf(null)} />}
      {stoppingCover}
      {NEXT && (paletteOpen || search !== null) && (
        <Find
          {...{ model, projects, verdicts, hasFolded, hasUnfolded, conn }}
          first={search}
          view={shown}
          shut={!logShows}
          needingCount={needing.length}
          canSmall={!!bridge}
          onDo={runPalette}
          onOpen={(t) => (openThing(t), leavesField())}
          onMap={toItsMap}
          onPlace={(id, seq, typed) => (seq === undefined ? openTrail({ chatId: id }) : openFound(id, seq, typed), leavesField())}
          onClose={() => {
            setPaletteOpen(false);
            setSearch(null);
          }}
        />
      )}
      {!NEXT && paletteOpen && (
        <Palette
          model={model}
          projects={projects}
          view={shown}
          shut={!logShows}
          hasFolded={hasFolded}
          hasUnfolded={hasUnfolded}
          needingCount={needing.length}
          canSmall={!!bridge}
          onPick={runPalette}
          onClose={() => setPaletteOpen(false)}
        />
      )}
      {!NEXT && search !== null && <SearchChats model={model} conn={conn} first={search} onOpen={openFound} onClose={() => setSearch(null)} />}
      {dialog === 'existing' && (
        <ImportDialog
          model={model}
          projectId={shown === 'all' ? null : shown}
          run={run}
          onClose={() => setDialog('')}
          onOpened={openSoon}
          onSay={say}
          onNewProject={() => setDialog('import')}
        />
      )}
    </LoadLines>
    </WaysTo>
    </BothDoing>
    </OpenTrail>
  );
  return around(behind.current);
}

// The engine did not start and the app stopped trying: say so, and let the user choose what next.
export function EngineDown({ reason, bridge }: { reason: string; bridge: OrchestratorBridge }) {
  return (
    <>
      <Bare />
      <div className="body">
        <Empty
          role="alert"
          title="The engine is not running"
          actions={
            <>
              <Button kind="filled" onClick={() => bridge.retryEngine()}>
                Try again
              </Button>
              <Button onClick={() => bridge.useDemo()}>
                Use demo data
              </Button>
            </>
          }
        >
          <p>{reason}</p>
          <p>Your chats are not shown because the engine could not be reached. Demo data shows recorded sample events, not your chats.</p>
        </Empty>
      </div>
    </>
  );
}
