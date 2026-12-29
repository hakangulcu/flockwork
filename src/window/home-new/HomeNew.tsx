// The new Home: him at the left, on lines from him his chats of all projects, and at the right what came out. Who waits for him
// first stands open in the middle, with the whole question and its buttons. A press opens a thing at the right (App shows it)
// and the page keeps its places. brought.ts works out what there is; here it is placed and drawn.
import { Fragment, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { Said, Sign, Time, Who, lasted } from '../calm/parts';
import { RequestButton } from '../components/AllowButton';
import { Trust } from '../components/Trust';
import { QuestionCard } from '../components/chat';
import { USED_UP } from '../accountWords';
import type { HomeAct } from '../components/Home';
import { AllowRead, WholeRequest, fits, useRead } from '../components/WholeRequest';
import { isTold } from '../../shared/request';
import { SILENT } from '../../shared/says';
import { cutTo } from '../../shared/text';
import { mergeAsks, readyWords, share, type Merges } from '../home';
import type { Id, Project } from '../../shared/protocol';
import { answersTo, type Model } from '../model';
import { sameThing, type Thing } from '../side/thing';
import type { Connection } from '../state/client';
import { useMerges } from '../state/merges';
import { MostReady } from '../switches/ways';
import { useDraft } from '../state/drafts';
import { OPENED, onLookOpened, openedLooks, openedOnHome, openTerminal } from '../state/opened';
import { write } from '../state/sizes';
import { CARD_LINES, LoadLines } from '../state/transcript';
import { type Answer, answered, answersHere, around, type Asking, type Beside, besides, fitting, holds, homeNow, type HomeNow, type Look, type LookedAt, inOneLine, inTurn, letByNight, type Offer, type Out, type Piece, piecesOf, restarts, sinceOf, shownOf, started, takesMiddle, type Waiting, whenOf } from './brought';
import { type Ended, EndedList } from './Ended';
import { NOTICED, type Noticed, openedAs } from './noticed';
import { TOLD, ToldList, type ToldRow, toldRows, useStill } from './ToldList';
import { LET_GO_ON } from '../night';
import { BothDoing, type BothDoes } from '../both/acts';
import { MAKING } from '../both/words';
import './home-new.css';

export interface HomeNewProps {
  model: Model;
  conn: Connection;
  since: string; // when he last looked
  noAccount: string | null; // why no account can run a chat
  opened: Thing | null; // what is open at the right: it stays lit
  covered: number; // the width that this takes of the page
  side: number; // the width that it has as he left it, also while nothing is open
  onOpen(thing: Thing): void;
  onMap(projectId: string): void;
  onAll(): void;
  onAct(a: HomeAct): void | Promise<boolean>; // of an answer: whether the engine took it
  onMerges(known: Merges): void;
  starting?: ReadonlySet<Id>; // suggested tasks that he started, until the engine answers
  children?: ReactNode; // what lies over it: messages of the app
}

/* ---------- where he was ---------- */

// The places as they were made when he came in: from then on nobody moves.
interface Places {
  of: string; // the size of the window, and since when he is here
  all: string; // who was there
  keys: string[]; // of the cards, from above
  main: string; // the card that he reads first
  wide: boolean; // it is larger than the others
  dense: boolean;
  beside: boolean; // his order stands on the line, not in the card: it was the only one, and what comes later does not change that
  top: number; // of the first card
  up?: number; // how far the page went up, so that a card that asks stood still
  down?: number; // the same where all stands in one column: free above the first card
  right: number | null; // of what stands beside them; null: not measured yet
}
// The lines of what came out: the keys as they stand, and the first one that he knew when he came.
type Rows = { keys: string[]; cut: string | null };
interface Place {
  at: number;
  since: string;
  places: Places | null;
  rows: Rows | null;
  open: string | null;
  scroll: number;
  item: string;
}
// What he left by a press, for a map or a chat in full size: back to the same places when he returns soon.
let left: Place | null = null;
const SOON = 5 * 60_000;

const MOST_OPENED = 400;
function useOpened(): [ReadonlySet<string>, (key: string) => void] {
  const [keys, setKeys] = useState(openedOnHome);
  const add = useCallback(
    (key: string) =>
      setKeys((was) => {
        if (was.includes(key)) return was;
        const next = [...was, key].slice(-MOST_OPENED);
        write(OPENED, next);
        return next;
      }),
    [],
  );
  return [useMemo(() => new Set(keys), [keys]), add];
}

/* ---------- how wide things may be ---------- */

const DISC = 56;
const NARROW = 620; // below this everything stands one under the other, without him
const BESIDE = 900; // below this what came out stands under the cards
const FOOT = 40; // free under the last card
const ON_LINE = 150; // a line longer than this has room for his order
interface Room {
  width: number; // free of what is open at the right, or will be
  stands: 'all' | 'cards' | null; // what keeps its place when something opens there: all, he and his cards, or nothing
  narrow: boolean;
  under: boolean;
  edge: number; // at least so much free at the left
  card: number;
  main: number;
  line: number; // from him to the cards
  gap: number;
  side: number; // what came out
  later: number; // of that, with the gap: what the thing that opens lies over
}
// side: the page is laid out for what is free beside that from the start, so nothing moves under his hand when something opens.
function roomOf(size: number, side: number, covered: number): Room {
  const width = size - side;
  if (width < NARROW) return follows(size - covered);
  if (width < 1048) {
    // Not enough for the list too: what opens lies over it, and it stands under the cards.
    const under = covered > 0;
    const main = Math.min(500, width - 148);
    const line = Math.min(100, width - 104 - main);
    const list = Math.min(520, size - 160 - line - main);
    return { width, stands: 'cards', narrow: false, under, edge: 24, card: Math.min(360, main), main, line, gap: under ? 0 : 56, side: under ? main : list, later: 56 + list };
  }
  const room = { width, stands: 'all', narrow: false, under: false, later: 0 } as const;
  if (width < 1300) {
    const line = Math.min(100, width - 1004);
    return { ...room, edge: 24, card: 360, main: 500, line, gap: 40, side: Math.min(520, width - 644 - line) };
  }
  let more = width - 1300;
  const take = (most: number) => {
    const n = Math.min(more, most);
    more -= n;
    return n;
  };
  const [list, line, gap] = [380 + take(140), 160 + take(90), 48 + take(48)];
  return { ...room, edge: 32, card: 400, main: 600, line, gap, side: list + take(100) };
}
// No room to stand still, or nothing to press yet: it is laid out anew in what is left.
function follows(width: number): Room {
  const [narrow, under] = [width < NARROW, width < BESIDE];
  const room = { width, stands: null, narrow, under, later: 0 };
  if (width < 1150) {
    const main = under ? Math.min(500, width - 24 - DISC - 44 - 24) : 400;
    return { ...room, edge: 24, card: Math.min(main, under ? 360 : 330), main, line: 44, gap: under ? 0 : 40, side: under ? main : width - 24 - DISC - 44 - main - 40 - 24 };
  }
  const wide = width >= 1900;
  const [card, main, line, gap] = wide ? [400, 600, 250, 96] : width >= 1400 ? [360, 500, 170, 56] : [330, 440, 100, 56];
  return { ...room, edge: wide ? 60 : 36, card, main, line, gap, side: Math.min(wide ? 620 : 520, width - (line + main + gap + 150)) };
}

/* ---------- the page ---------- */

export function HomeNew({ model, conn, since, noAccount, opened, covered, side, onOpen, onMap, onAll, onAct, onMerges, starting, children }: HomeNewProps) {
  const merges = useMerges(conn, useMemo(() => mergeAsks(model), [model]), !model.offline, since);
  useEffect(() => void (merges.size && onMerges(merges)), [merges, onMerges]);
  const [seen, markOpened] = useOpened();
  const before = useMemo(() => seen, [since]); // eslint-disable-line react-hooks/exhaustive-deps -- what he had opened when he came: a noticed line that he opens now stays until he leaves
  const [came] = useState(() => (left && left.since === since && Date.now() - left.at < SOON ? left : null));

  const scroller = useRef<HTMLElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 1440, h: 800 });
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const look = () => setSize((was) => (was.w === el.clientWidth && was.h === el.clientHeight ? was : { w: el.clientWidth, h: el.clientHeight }));
    look();
    const ro = new ResizeObserver(look);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const [places, setPlaces] = useState<Places | null>(came?.places ?? null);
  const [open, setOpen] = useState<string | null>(came?.open ?? null);
  const [tight, setTight] = useState(''); // in a window of this size who waits has room only in less high cards
  const [answers, setAnswers] = useState<Readonly<Record<string, Answer>>>({}); // the last one of each piece
  const [looked, setLooked] = useState<LookedAt>(new Map());
  const touched = useRef(false);
  const was = useRef<HomeNow | null>(null);
  const home = useMemo(() => (was.current = share(was.current as HomeNow, homeNow(model, piecesOf(model, merges, seen, new Set([...(places?.keys ?? []), ...looked.keys()])), since, before))), [model, merges, seen, since, before, places, looked]);

  const openedOnes = useSyncExternalStore(onLookOpened, openedLooks, openedLooks);
  const openLook = opened?.kind === 'told' ? opened.look : null;
  const toldWas = useRef<ToldRow[]>([]);
  const toldNow = useMemo(() => (toldWas.current = share(toldWas.current, toldRows(model, openedOnes, openLook))), [model, openedOnes, openLook]);
  const [onList, setOnList] = useState(false); // he points at what stands beside the cards: nothing there moves for one that comes or goes
  const told = useStill(toldNow, onList);

  /* the places */
  const turn = inTurn(home.pieces, open).slice(0, MOST);
  const of = `${since} ${size.w} ${size.h}`;
  const byKey = new Map(home.pieces.map((p) => [p.key, p]));
  const empty = !model.chats.length && !home.pieces.length;
  const room = empty ? follows(size.w - covered) : roomOf(size.w, side, covered);
  const placed = room.narrow ? (keys: string[]) => keys : around<string>;
  // At its start the app still reads which chats there are: until he does something here, the places follow.
  const settles = !came && !touched.current && performance.now() < SETTLED;
  const all = turn.map((p) => p.key).join(' ');
  const made = places && places.of === of && !(settles && places.all !== all) && (places.keys.some((key) => byKey.has(key)) || !turn.length) ? places : null;
  const first = (turn[0]?.waits.find((w) => w.key === open) ?? turn[0]?.waits[0])?.key ?? null;
  const wanted = made ? open : first; // open while they are measured
  // The places are made anew in the same window, and the first one asks and is in sight: it stands still all the same.
  const stands = useRef<{ places: Places; all: Stands[] } | null>(null);
  const stays = !made && !room.narrow && places?.of === of && stands.current?.all.find((c) => c.key === turn[0]?.key && isSeen(c, scroller.current!));
  const dense = made ? made.dense : stays ? places!.dense : tight === of || turn.filter((p) => p.is === 'waits').length > 4 || (size.h < 860 && turn.length > 3);
  // With his order on the line, whoever comes stands below: a line to a card above would go through the words.
  const onLine = made ? made.beside : stays ? places!.beside : null; // null: as many cards as there are now say it
  const cards = (made ? made.keys : placed(turn.map((p) => p.key))).flatMap((key) => byKey.get(key) ?? []);
  const main = made?.main ?? turn[0]?.key ?? '';
  const wide = made?.wide ?? (turn[0]?.is === 'waits' || turn.length < 3);
  const isWide = (p: Piece) => (p.key === main && wide) || p.waits.some((w) => w.key === wanted);
  const gap = dense ? 14 : room.width >= 1900 ? 26 : 18;
  useLayoutEffect(() => {
    if (made || !box.current) return;
    const el = box.current;
    const heights = turn.map((p) => el.querySelector<HTMLElement>(`[data-item="${CSS.escape(p.key)}"]`)?.offsetHeight ?? 0);
    const least = leastOf(el);
    const below = stays && onLine; // the first one stays the uppermost
    const fit = room.narrow ? turn : fitting(turn, heights, gap, size.h - (below ? stays.y - scroller.current!.scrollTop : least) - FOOT);
    if (!dense && !stays && fit.length < turn.length && turn[fit.length]!.is === 'waits') return setTight(of);
    const keys = below ? fit.map((p) => p.key) : placed(fit.map((p) => p.key));
    const tall = (key: string) => heights[turn.findIndex((p) => p.key === key)]! + gap;
    const sum = keys.reduce((n, key) => n + tall(key), -gap);
    const above = keys.slice(0, Math.max(0, keys.indexOf(fit[0]?.key ?? ''))).reduce((sum, key) => sum + tall(key), 0);
    const middle = Math.round(size.h * 0.49 - (heights[0] ?? 0) / 2 - above);
    const at = stays ? holds(places!, stays.y - above, least, scroller.current!.scrollTop) : { top: Math.max(least, Math.min(middle, size.h - FOOT - sum)) };
    setPlaces({ of, all, keys, main: fit[0]?.key ?? '', wide, dense, beside: onLine ?? (keys.length === 1 && room.line > ON_LINE), ...at, right: null });
    setOpen(first);
  });
  useLayoutEffect(() => {
    if (!places || places.right !== null || !box.current) return;
    const el = box.current;
    const card = el.querySelector<HTMLElement>(`[data-item="${CSS.escape(places.main)}"]`);
    const tall = el.querySelector<HTMLElement>('.hn-right')?.offsetHeight ?? 0;
    const least = leastOf(el);
    const at = card ? card.offsetTop + 12 : Math.round(size.h * 0.49) - 46; // on one line with the first words of the card
    setPlaces({ ...places, right: Math.max(least, Math.min(at - (places.up ?? 0), size.h - tall - FOOT)) });
  });

  // While a card that asks is in sight, what goes on elsewhere does not move it: a card above it that says more or less, comes or
  // goes, moves those above it and not the one with his buttons.
  const wentUp = useRef(came?.places?.up ?? 0);
  useLayoutEffect(() => {
    const by = (places?.up ?? 0) - wentUp.current;
    if (!by || !scroller.current) return;
    wentUp.current += by;
    scroller.current.scrollTop += by;
  });
  const noAnchor = () => {
    const el = scroller.current;
    if (el) el.style.overflowAnchor = stands.current?.all.some((c) => isSeen(c, el)) ? 'none' : ''; // else the browser moves the page for it too
  };
  useLayoutEffect(() => {
    if (!made || !box.current || !scroller.current) return;
    const el = scroller.current;
    const now = asking(box.current);
    const was = stands.current;
    if (was?.places === made) {
      const held = now.map((c) => ({ c, y: was.all.find((x) => x.key === c.key && isSeen(x, el))?.y })).find((x) => x.y !== undefined);
      const by = held ? held.c.y - held.y! : 0;
      if (Math.abs(by) > 0.1 && room.narrow) {
        const { top: down, up } = holds({ top: made.down ?? 0, up: made.up }, (made.down ?? 0) - by, 0, el.scrollTop);
        return setPlaces({ ...made, down, up });
      }
      if (Math.abs(by) > 0.1) return setPlaces({ ...made, ...holds(made, made.top - by, leastOf(box.current), el.scrollTop) });
    }
    stands.current = { places: made, all: now };
    noAnchor();
    // Nobody asks any more: the head comes back into sight.
    if (made.up && !now.length && !points.current && el.scrollTop >= made.up) setPlaces({ ...made, up: 0 });
  });

  // The card that he pressed stays under his hand, also when one above it gets smaller; and all of it shows, with its buttons.
  const held = useRef<{ key: string; y: number } | null>(null);
  const shows = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!places || !box.current) return;
    const cardOf = (key: string) => box.current!.querySelector<HTMLElement>(`[data-item="${CSS.escape(key)}"]`);
    const was = held.current;
    held.current = null;
    if (was) {
      const least = leastOf(box.current);
      const top = Math.max(least, places.top + was.y - (cardOf(was.key)?.offsetTop ?? was.y));
      if (top !== places.top) return setPlaces({ ...places, top }); // then it is shown
    }
    if (shows.current) cardOf(shows.current)?.scrollIntoView({ block: 'nearest' });
    shows.current = null;
  });

  const toGroup = (name: string) => {
    const head = box.current?.querySelector<HTMLElement>(`[data-group="${name}"]`);
    const rows = head?.nextElementSibling;
    rows?.lastElementChild?.scrollIntoView({ block: 'nearest' });
    head?.scrollIntoView({ block: 'nearest' });
    rows?.querySelector<HTMLElement>('.hn-open')?.focus({ preventScroll: true });
  };

  const { load } = useContext(LoadLines);
  const there = home.pieces.flatMap((p) => p.waits.flatMap((w) => (w.card && w.where && !w.choices.length ? [w.card.id] : []))).join(' ');
  useEffect(() => {
    for (const id of there.split(' ').filter(Boolean)) if (!model.linesOf(id).length) load(id, { before: null, limit: CARD_LINES }).catch(() => {});
  }, [there, load]); // eslint-disable-line react-hooks/exhaustive-deps

  /* away and back */
  const lines = useRef<{ since: string; rows: Rows | null }>({ since, rows: came?.rows ?? null });
  // Read here and written by the list: React can call this once more without drawing the list again.
  const kept = lines.current.since === since && !settles ? lines.current.rows : null;
  const keep = useCallback((rows: Rows) => void (lines.current = { since, rows: share(lines.current.rows, rows) }), [since]);
  const leave = () => {
    touched.current = true;
    const item = document.activeElement?.closest<HTMLElement>('[data-item]')?.dataset.item ?? '';
    left = { at: Date.now(), since, places, rows: lines.current.rows, open, scroll: scroller.current?.scrollTop ?? 0, item };
  };
  useLayoutEffect(() => {
    if (!came || !scroller.current) return;
    scroller.current.scrollTop = came.scroll;
    if (came.item) scroller.current.querySelector<HTMLElement>(`[data-item="${CSS.escape(came.item)}"] .hn-open`)?.focus({ preventScroll: true });
  }, [came]);

  const goBoth = useContext(BothDoing);
  const minute = Math.floor(model.now / 30_000) * 30_000;
  const now: Does = {
    now: minute,
    opened,
    looks: (p, row) => setLooked((all) => new Map(all).set(p.key, { lastAt: p.lastAt, asked: new Set(home.pieces.flatMap((x) => x.waits.map((w) => w.key))), row: row ?? all.get(p.key)?.row ?? null })),
    open: (thing) => {
      leave();
      onOpen(thing);
    },
    result: (x) => {
      markOpened(x.key);
      if (x.thing.kind === 'chat' || x.thing.kind === 'pair') for (const chatId of x.marks) void conn.send({ type: 'mark_read', chatId }).catch(() => {});
      leave();
      onOpen(x.thing);
    },
    noticed: (x) => {
      markOpened(openedAs(x));
      leave();
      onOpen(x.thing);
    },
    map: (id) => {
      leave();
      onMap(id);
    },
    all: onAll,
    act: (a) => {
      if (a.do === 'task') leave();
      onAct(a);
    },
    // The words of it stand there once it arrived. When it did not, App says why and the request stands as it was.
    answer: async (p, said, a) => {
      const ok = (await onAct(a)) !== false;
      if (ok) setAnswers((x) => ({ ...x, [p.key]: { text: said, at: Date.now() } }));
      return ok;
    },
    both: async (p, ...x) => {
      const ok = await goBoth.go(...x);
      if (ok) setAnswers((all) => ({ ...all, [p.key]: { text: '', at: Date.now(), both: true } }));
      return ok;
    },
    restart: (p, a) => {
      setAnswers((x) => ({ ...x, [p.key]: { text: '', at: Date.now(), restart: true } }));
      onAct(a);
    },
    seen: (x) => void conn.send({ type: 'close_need', chatId: x.chatId, needId: x.id }).catch(() => {}),
    // Where it stands, if it has a card; else the places are made anew around it.
    wide: (p, w) => {
      setOpen(w.key);
      shows.current = p.key;
      if (!made?.keys.length) return setPlaces(null);
      // One from the right takes the place of the one that he read, which goes there; the others keep theirs.
      if (!made.keys.includes(p.key)) return setPlaces({ ...made, keys: made.keys.map((key) => (key === made.main ? p.key : key)), main: p.key });
      const card = box.current?.querySelector<HTMLElement>(`[data-item="${CSS.escape(p.key)}"]`);
      if (card) held.current = { key: p.key, y: card.offsetTop };
      setPlaces({ ...made, main: p.key });
    },
  };

  // While he points at the cards, or the keyboard is in them, nothing there changes by itself: it happens when he leaves them.
  const points = useRef(false);
  const [, look] = useState(0);
  const leaves = () => look((n) => n + 1);
  useEffect(() => {
    const at = (on: boolean) => {
      const was = points.current;
      points.current = on;
      if (was && !on) leaves();
    };
    // Of the whole window: a card that goes from under the pointer does not say that he left it.
    const move = (e: MouseEvent) => at(!!box.current && onCards(box.current, e));
    const out = () => at(false);
    document.addEventListener('mousemove', move);
    document.documentElement.addEventListener('mouseleave', out);
    return () => {
      document.removeEventListener('mousemove', move);
      document.documentElement.removeEventListener('mouseleave', out);
    };
  }, []);
  const offers = useRef<ReadonlyMap<string, string | null>>(new Map()); // the suggested tasks, each with the piece of its chat
  useLayoutEffect(() => {
    const was = offers.current;
    offers.current = new Map(home.pieces.flatMap((p) => p.waits.flatMap((w) => (w.offer ? [[p.key, w.offer.from] as const] : []))));
    const gone = places?.keys.find((key) => was.has(key) && !offers.current.has(key) && model.task(key.slice(2))?.status === 'open');
    if (gone) return setPlaces({ ...places!, ...started(places!, gone, was.get(gone)!) }); // he pressed Start
    if (!made?.keys.length || points.current || box.current?.querySelector('.hn-chats :focus-visible')) return;
    const next = takesMiddle(home.pieces, made, open, looked);
    if (!next) return;
    const card = box.current?.querySelector<HTMLElement>(`[data-item="${CSS.escape(made.main)}"]`);
    if (card) held.current = { key: next.p.key, y: card.offsetTop };
    shows.current = next.p.key;
    setOpen(next.w.key);
    setPlaces({ ...made, keys: next.keys, main: next.p.key });
  });

  // The page is worked out again with each piece of news; a card is drawn again only when its own words change, or an age does.
  const latest = useRef(now);
  latest.current = now;
  const does = useMemo<Does>(() => {
    const to = latest;
    return {
      now: minute,
      opened,
      looks: (p, row) => to.current.looks(p, row),
      open: (t) => to.current.open(t),
      result: (x) => to.current.result(x),
      noticed: (x) => to.current.noticed(x),
      map: (id) => to.current.map(id),
      all: () => to.current.all(),
      act: (a) => to.current.act(a),
      answer: (p, said, a) => to.current.answer(p, said, a),
      both: (p, x, inSight) => to.current.both(p, x, inSight),
      restart: (p, a) => to.current.restart(p, a),
      wide: (p, w) => to.current.wide(p, w),
      seen: (x) => to.current.seen(x),
    };
  }, [minute, opened]);

  const chooses = !noAccount && !!model.app.setup && !model.app.setup.completedAt; // he has not said yet what his accounts share
  const cardKeys = cards.map((p) => p.key).join('\n');
  const beside = useMemo(() => besides(home.pieces, cardKeys ? cardKeys.split('\n') : [], wanted, minute, looked), [home.pieces, cardKeys, wanted, minute, looked, since]); // eslint-disable-line react-hooks/exhaustive-deps
  const any = cards.length > 0 || empty;
  const column = !cards.length || cards.some(isWide) ? room.main : room.card;
  const list = any ? room.side : room.main + (room.stands === 'cards' || room.under ? 0 : 40);
  const inSight = DISC + (any ? room.line + column + (empty || room.under || room.stands === 'cards' ? 0 : room.gap + list) : room.stands ? room.line * 0.55 + list : room.line + room.side);
  const middle = (n: number) => (n - inSight) * 0.47; // as far to the middle as that allows
  const x = Math.max(room.edge, Math.round(room.stands ? Math.min(middle(size.w - (any ? room.later : 0)), room.width - 24 - inSight) : middle(room.width)));
  const mainCard = cards.find((p) => p.key === main);
  const restartsNow = (p: Piece) => {
    const w = shownOf(p, wanted);
    return !!w && restarts(w, answers[p.key], model.now);
  };
  const drawn = useLines(box, x + DISC, cards.map((p) => `${p.key} ${p.waits.some((w) => w.key === wanted)}`).join(' '), Math.round(size.h * 0.49));
  useBack(scroller, covered > 0, room.stands !== 'all');
  const alone = (onLine ?? cards.length === 1) && cards[0]?.key === main && room.line > ON_LINE ? mainCard?.order : null;

  return (
    <div className="hn-box">
      <main className="hn c-page" aria-label="Home" ref={scroller} onKeyDown={(e) => ((touched.current = true), arrows(e))} onPointerDown={() => (touched.current = true)} onWheel={() => (touched.current = true)} onScroll={noAnchor}>
        <div className="hn-in" data-narrow={room.narrow || undefined} data-under={room.under || undefined} data-dense={dense || undefined} ref={box} style={room.narrow ? { width: room.width } : { paddingLeft: x + DISC + room.line }}>
          <svg className="hn-lines" aria-hidden="true">
            {drawn.lines.map((l) => (
              <path key={l.key} d={l.d} data-is={l.is} data-first={l.first || undefined} />
            ))}
          </svg>
          <header className="hn-head" style={{ maxWidth: room.width - 64 }}>
            <h1 data-asks={home.asks || undefined}>{empty && !model.app.readsOpenChats ? 'Nobody works for you yet' : home.title}</h1>
            {empty ? <p>What should be done first?</p> : home.lines.map((l, i) => <p key={l}>{l}{!i && <Quiet beside={beside} to={toGroup} />}{!i && <MostReady />}</p>)}
            {home.night && (
              <p>
                {home.night}{' '}
                <button className="c-link" onClick={() => onAct({ do: 'night_off' })}>
                  Turn it off
                </button>
              </p>
            )}
            {noAccount && !empty && (
              <p>
                {noAccount}{' '}
                <button className="c-link" onClick={() => onAct({ do: 'setup' })}>
                  Open Settings
                </button>
              </p>
            )}
            {home.folders && !empty && <Found home={home} does={does} />}
          </header>
          <i className="hn-you" aria-hidden="true" style={{ left: x, top: drawn.you }}>
            You
          </i>
          {alone && !empty && (
            <button className="hn-order" title={alone.text} style={{ left: x + DISC + 16, width: room.line - 40, top: drawn.you }} onClick={() => does.open({ kind: 'chat', id: alone.chatId })}>
              <span>You, {whenOf(alone.at, model.now)}</span>
              <Said lines={3}>{alone.text}</Said>
            </button>
          )}
          {any && (
            <section className="hn-chats" aria-label="Your chats" onBlur={leaves} style={{ width: room.narrow ? undefined : column, gap, paddingTop: made?.top ?? 120, marginTop: room.narrow ? made?.down : undefined }}>
              {empty ? (
                <First noAccount={noAccount} chooses={chooses} projects={model.ownProjects} does={does} />
              ) : (
                cards.map((p) => <Card key={p.key} p={p} open={wanted} first={p.key === main} order={!alone && p.key === main} width={room.narrow ? undefined : isWide(p) ? room.main : room.card} said={answered(p, answers[p.key]) ?? letByNight(model, p)} restarting={restartsNow(p)} starting={!!starting?.has(p.taskId ?? '')} does={does} />)
              )}
            </section>
          )}
          {(!empty || told.length > 0) && (
            <section className="hn-right" aria-label="Results" onMouseMove={() => setOnList(true)} onMouseLeave={() => setOnList(false)} style={room.narrow ? undefined : { width: list, marginLeft: any ? room.gap : -room.line * 0.45, marginTop: any && room.under ? 36 : (made?.right ?? 120) + (places?.up ?? 0) }}>
              <Right beside={beside} ended={home.ended} told={told} noticed={home.noticed} was={kept} keep={keep} most={Math.floor((size.h - 250) / 70) - beside.also.length - home.ended.length - Math.min(home.noticed.length, NOTICED) - beside.work.length - beside.limit.length - beside.silent.length} any={any} does={does} />
              {chooses && (
                <p className="hn-setup" data-item="setup">
                  <SetUp does={does} />
                </p>
              )}
            </section>
          )}
        </div>
        {!!places?.up && <div aria-hidden="true" style={{ height: places.up }} />}
      </main>
      {children}
    </div>
  );
}

// Who has stopped and asks nothing can stand below the lower edge: the head says how many, and leads there.
const Quiet = ({ beside, to }: { beside: Beside; to(group: string): void }) =>
  ([[USED_UP, beside.limit.length], [SILENT, beside.silent.length]] as const).map(([name, n]) => n > 0 && (
    <Fragment key={name}>
      {' · '}
      <button className="c-link" onClick={() => to(name)}>
        {n} {name.toLowerCase()}
      </button>
    </Fragment>
  ));

const SETTLED = 8000; // ms after the window opened
const MOST = 12; // cards that are tried

// Between two of them is on them too, above the first and below the last is not.
function onCards(box: HTMLElement, { target, clientY: y }: MouseEvent): boolean {
  const cards = box.querySelectorAll('.hn-chats .hn-card');
  if (!cards.length || !(target as Element | null)?.closest?.('.hn-chats')) return false;
  return y >= cards[0]!.getBoundingClientRect().top && y <= cards[cards.length - 1]!.getBoundingClientRect().bottom;
}

// The highest place for a card: below the head.
function leastOf(box: HTMLElement): number {
  const head = box.querySelector<HTMLElement>('.hn-head');
  return (head ? head.offsetTop + head.offsetHeight : 0) + 28;
}

// The cards that ask, each with its place in the page: first the one he points at, then the open one.
interface Stands {
  key: string;
  y: number;
  h: number;
}
function asking(box: HTMLElement): Stands[] {
  const from = box.getBoundingClientRect().top;
  const first = (x: HTMLElement) => (x.matches(':hover') ? 0 : x.dataset.open ? 1 : 2);
  return [...box.querySelectorAll<HTMLElement>('.hn-chats :is([data-line=waits],[data-open])')].sort((a, b) => first(a) - first(b)).map((x) => ({ key: x.dataset.item!, y: x.getBoundingClientRect().top - from, h: x.offsetHeight }));
}
const isSeen = ({ y, h }: Stands, page: HTMLElement): boolean => y + h > page.scrollTop && y < page.scrollTop + page.clientHeight;

interface Does {
  now: number;
  opened: Thing | null;
  looks(p: Piece, row?: Look['row']): void;
  open(thing: Thing): void;
  result(x: Out): void;
  noticed(x: Noticed): void;
  map(projectId: string): void;
  all(): void;
  act(a: HomeAct): void;
  answer(p: Piece, said: string, a: HomeAct): Promise<boolean>;
  both(p: Piece, ...x: Parameters<BothDoes['go']>): Promise<boolean>;
  restart(p: Piece, a: HomeAct): void;
  wide(p: Piece, w: Waiting): void;
  seen(x: Ended): void;
}

// The arrow keys go through the things, from one to the next.
function arrows(e: React.KeyboardEvent<HTMLElement>) {
  const by = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
  const at = e.target as HTMLElement;
  if (!by || e.defaultPrevented || e.metaKey || e.altKey || at.closest('input,textarea,select')) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-item]')];
  const i = all.findIndex((x) => x.contains(at));
  const next = all[i < 0 ? (by > 0 ? 0 : all.length - 1) : i + by];
  if (!next) return;
  e.preventDefault();
  next.querySelector<HTMLElement>('.hn-open,textarea,button')?.focus();
}

/* ---------- the lines ---------- */

interface Drawn {
  you: number; // where he stands: at the height of what he reads first
  lines: { key: string; d: string; is: string; first: boolean }[];
}

// from: the edge of his disc. middle: where he stands when there is no card.
function useLines(box: RefObject<HTMLDivElement | null>, from: number, keys: string, middle: number): Drawn {
  const [drawn, setDrawn] = useState<Drawn>({ you: middle, lines: [] });
  const measure = useCallback(() => {
    const el = box.current;
    if (!el) return;
    const cards = [...el.querySelectorAll<HTMLElement>('.hn-chats .hn-card')];
    const y = (x: HTMLElement) => Math.round(x.offsetTop + x.offsetHeight / 2);
    const first = cards.find((x) => x.dataset.first);
    const you = first ? y(first) : middle;
    const lines = cards.map((x) => {
      const [to, end, half] = [y(x), x.offsetLeft, (from + x.offsetLeft) / 2];
      return { key: x.dataset.item!, is: x.dataset.line ?? 'rests', first: x === first, d: Math.abs(to - you) < 2 ? `M${from} ${you}H${end}` : `M${from} ${you}C${half + 20} ${you} ${half - 20} ${to} ${end} ${to}` };
    });
    lines.sort((a, b) => Number(a.first) - Number(b.first)); // the one that he reads first lies on top
    const arrow = lines.at(-1);
    if (arrow?.first && arrow.is === 'waits') lines.push({ key: 'arrow', is: 'waits', first: true, d: `M${from + 15} ${you - 6}l-8 6l8 6` });
    setDrawn((d) => share(d, { you, lines }));
  }, [box, from, middle]);
  useLayoutEffect(measure);
  useLayoutEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(measure);
    for (const x of box.current.querySelectorAll('.hn-card')) ro.observe(x);
    return () => ro.disconnect();
  }, [measure, keys, box]);
  return drawn;
}

// Where something else is laid out while a thing is open, he finds the page as it was when that is shut.
function useBack(scroller: RefObject<HTMLElement | null>, open: boolean, other: boolean) {
  const before = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (!other) before.current = null;
    else if (open) before.current ??= el.scrollTop;
    else if (before.current !== null) {
      el.scrollTop = before.current;
      before.current = null;
    }
  }, [scroller, open, other]);
}

/* ---------- a chat ---------- */

const ageOf = (at: string, now: number) => (now - Date.parse(at) < 60_000 ? 'Now' : `${lasted(now - Date.parse(at))} ago`);

const ProjectName = ({ p, does }: { p: Piece; does: Does }) =>
  p.project.name ? (
    <button className="hn-project" title={`The map of ${p.project.name}`} onClick={() => does.map(p.project.id)}>
      {p.project.name}
    </button>
  ) : null;

const Review = ({ ready, does }: { ready: Out['ready']; does: Does }) =>
  ready && readyWords(ready) && (
    <button className="c-link hn-more" title="Open the task" onClick={() => does.act({ do: 'task', taskId: ready.taskId, projectId: ready.projectId })}>
      {readyWords(ready)}
    </button>
  );

// One of the two has to go: it is his turn.
const LookAtBoth = ({ out, does }: { out: Out; does: Does }) =>
  out.both && (
    <button className="c-link hn-more" onClick={() => does.result(out)}>
      Look at both
    </button>
  );

// At its limit, and another account has room.
const Way = ({ way, does }: { way: Piece['way']; does: Does }) =>
  way && (
    <RequestButton requestKey={`${way.chatId}:move:${way.to.id}`} className="c-link hn-more" onPress={() => does.act({ do: 'move', chatId: way.chatId, accountId: way.to.id, to: way.to.name, name: way.name })}>
      Move to {way.to.name}
    </RequestButton>
  );

// Waits for him, works, or its work ended while he is here: then its result stands in the same place.
const Card = memo(function Card({ p, open, first, order, width, said, restarting, starting, does: outer }: { p: Piece; open: string | null; first: boolean; order: boolean; width: number | undefined; said: Answer | null; restarting: boolean; starting: boolean; does: Does }) {
  const w = shownOf(p, open);
  const wide = !!w && w.key === open;
  const el = useRef<HTMLElement>(null);
  const [stood, setStood] = useState<{ width: number | undefined; height: number } | null>(null); // once he looked at who failed or was cut off it says less, and what is below it stays
  const does = useMemo<Does>(() => {
    const keeps = () => {
      if (w) setStood({ width, height: el.current!.offsetHeight });
      outer.looks(p);
    };
    return { ...outer, open: (x) => (keeps(), outer.open(x)), result: (x) => (keeps(), outer.result(x)) };
  }, [outer, p, w, width]);
  const inPlace = !!w && !wide && answersHere(w);
  const large = first && !w && width !== undefined && width > 420;
  const thing: Thing = w ? (w.offer ? { kind: 'task', id: w.offer.taskId } : { kind: 'chat', id: w.card.id }) : (p.out?.thing ?? p.pair ?? { kind: 'chat', id: p.chatId });
  const at = w ? w.at : said ? new Date(said.at).toISOString() : p.out ? p.out.at : sinceOf(p);
  const time = !at ? null : p.out && !w && !said ? (p.out.waits ? 'Waits' : whenOf(at, does.now)) : wide && w.card && w.is === 'waits' && w.card.kind !== 'cut' && ageOf(at, does.now) !== 'Now' ? `asked ${ageOf(at, does.now)}` : ageOf(at, does.now);
  return (
    <article ref={el} className="hn-card" style={{ width, minHeight: !w && stood?.width === width ? stood?.height : undefined }} data-item={p.key} data-first={first || undefined} data-line={w ? w.is : p.failed ? 'failed' : p.is} data-open={wide || undefined} data-large={large || undefined} data-lit={sameThing(thing, does.opened) || undefined}>
      <div className="hn-top">
        {p.account && <Who vendor={p.vendor}>{p.account}</Who>}
        <ProjectName p={p} does={does} />
        {at && <Time at={at}>{time}</Time>}
      </div>
      <button className="hn-open" title={inPlace && w.card ? 'Answer it here' : undefined} onClick={() => (inPlace ? does.wide(p, w) : !w && p.out ? does.result(p.out) : does.open(thing))}>
        <span className="c-name">{p.name}</span>
      </button>
      {order && !said && p.order && (
        <p className="hn-his" title={p.order.text}>
          You, {whenOf(p.order.at, does.now)}: {p.order.text}
        </p>
      )}
      {said && (
        <p className="hn-his">
          {said.night ? (
            LET_GO_ON
          ) : said.restart ? (
            'You restarted it.'
          ) : said.both ? (
            'You let both be built.'
          ) : (
            <>
              You answered: <b>{said.text}</b>
            </>
          )}
        </p>
      )}
      {w ? (
        w.offer ? <Suggested offer={w.offer} wide={wide} starting={starting} does={does} /> : restarting ? <p className="hn-question">Restarting…</p> : <Asks p={p} w={w} wide={wide} does={does} />
      ) : (
        <>
          <div className="hn-words" data-works={!p.out || undefined} title={p.out ? p.out.text : p.says}>
            {p.out && !said && <Mark is={p.out.is} />}
            <Said lines={p.out ? 4 : first && large ? 3 : 2} old={p.old && !p.out}>
              {said ? (said.restart && p.is === 'rests' ? 'It is open again. Write to it to go on.' : said.both ? 'Both go on.' : 'It goes on.') : p.out ? p.out.text : p.says}
            </Said>
          </div>
          {p.leads && !p.out && (
            <p className="hn-leads" data-vendor={p.vendor ?? undefined}>
              {p.leads}
            </p>
          )}
          {p.out && <LookAtBoth out={p.out} does={does} />}
          <Way way={p.way} does={does} />
          <Review ready={p.ready} does={does} />
        </>
      )}
    </article>
  );
});

// A suggested task: it waits for his Start.
function Suggested({ offer, wide, starting, does }: { offer: Offer; wide: boolean; starting: boolean; does: Does }) {
  const { taskId, by, why, base, night } = offer;
  const words = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const el = words.current?.firstElementChild;
    if (!el) return;
    const look = () => setCut(el.scrollHeight > el.clientHeight + 1);
    look();
    const ro = new ResizeObserver(look);
    ro.observe(el);
    return () => ro.disconnect();
  }, [why, wide]);
  return (
    <>
      <p className="hn-what" data-line title={by}>
        {by}
      </p>
      <div className="hn-since" ref={words}>
        <Said lines={wide ? 4 : 2}>{why}</Said>
      </div>
      {wide && (
        <>
          {cut && (
            <button className="c-link hn-more" onClick={() => does.open({ kind: 'task', id: taskId })}>
              Read all of it
            </button>
          )}
          <p className="hn-small">{night || `It gets its own copy of the code, on a new branch from the newest ${base}.`}</p>
          <div className="hn-buttons">
            <RequestButton requestKey={`${taskId}:start`} kind="filled" disabled={starting} onPress={() => does.act({ do: 'start_task', taskId })}>
              {starting ? 'Starting…' : 'Start'}
            </RequestButton>
            <RequestButton requestKey={`${taskId}:dismiss`} disabled={starting} onPress={() => does.act({ do: 'dismiss_task', taskId })}>
              Dismiss
            </RequestButton>
          </div>
        </>
      )}
    </>
  );
}

function Asks({ p, w, wide, does }: { p: Piece; w: Asking; wide: boolean; does: Does }) {
  const { card } = w;
  // A question says itself what it is.
  const word = (wide && card.head) || card.word;
  const what = p.pair && w.is === 'failed' ? p.says : card.kind === 'question' || card.trust ? w.who && `${w.who} asks` : w.who ? `${w.who} ${word[0]!.toLowerCase()}${word.slice(1)}` : word;
  return (
    <>
      {what && (
        <p className="hn-what" data-is={w.is}>
          {what}
        </p>
      )}
      {wide ? (
        <>
          {w.since && <p className="hn-since">{w.since}</p>}
          <Ask p={p} w={w} does={does} />
          {card.waits && <p className="hn-small">{card.waits}</p>}
        </>
      ) : (
        <>
          <p className={card.pending ? 'hn-command' : 'hn-question'}>{w.question}</p>
          {w.both?.both?.making && <p className="hn-small">{MAKING}</p>}
        </>
      )}
    </>
  );
}

// The way to answer it.
function Ask({ p, w, does }: { p: Piece; w: Asking; does: Does }) {
  const { card, question } = w;
  const { ask, pending } = card;
  const about = w.about ?? undefined;
  const reading = useRead(pending && { ...pending, about });
  const outer = useContext(BothDoing);
  const both = useMemo<BothDoes>(() => ({ ...outer, go: (...x) => does.both(p, ...x) }), [outer, does, p]);
  if (ask)
    return (
      <div className="hn-ask">
        <BothDoing value={both}>
        <QuestionCard atOnce both={w.both} id={`${card.id}:${ask.requestId}`} questions={ask.questions} raw={ask.raw} onAnswer={(answers) => does.answer(p, answers ? Object.values(answers).join(', ') : 'Go on without an answer', { do: 'answer', chatId: card.id, requestId: ask.requestId, answers })} />
        </BothDoing>
      </div>
    );
  if (pending) {
    const key = `${card.id}:${pending.requestId}`;
    const all = fits(reading) || !isTold(pending.input);
    const says = answersTo(pending.tool);
    return (
      <div className="hn-ask">
        <WholeRequest first className="hn-whole" reading={reading} tool={pending.tool} input={pending.input} about={about} />
        <div className="hn-buttons">
          {all ? (
            <AllowRead reading={reading} tool={pending.tool} input={pending.input} requestKey={key} onAllow={() => does.answer(p, says.yes, { do: 'allow', chatId: card.id, requestId: pending.requestId })} />
          ) : (
            <RequestButton requestKey={`${key}:read`} kind="filled" title={`All of it opens at the right, with ${says.yes} below its last line`} onPress={() => does.open({ kind: 'chat', id: card.id })}>
              Read all of it
            </RequestButton>
          )}
          <RequestButton requestKey={key} onPress={() => does.answer(p, says.no, { do: 'deny', chatId: card.id, requestId: pending.requestId })}>
            {all || says.no !== 'Deny' ? says.no : 'Do not allow'}
          </RequestButton>
        </div>
      </div>
    );
  }
  if (card.trust) {
    const { trust } = card;
    return <Trust ask={trust} acts="hn-buttons" onTrust={() => does.answer(p, 'Trust', { do: 'trust', ask: trust })} onLook={() => does.open({ kind: 'chat', id: card.id })} />;
  }
  const name = card.name;
  const chat: Thing = { kind: 'chat', id: card.id };
  return (
    <>
      {w.choices.length > 1 ? (
        w.choices.map((q) => <Choices key={q.question} q={q} />)
      ) : (
        <>
          <p className="hn-question">{question}</p>
          {w.choices[0] && <Choices q={{ ...w.choices[0], question: '' }} />}
        </>
      )}
      {w.where && <p className="hn-small">It waits in {w.where}. Answer it there.</p>}
      {(card.can || card.move || !(w.where || ask)) && (
        <div className="hn-buttons">
          {card.move && (
            <RequestButton requestKey={`${card.id}:move:${card.move.id}`} kind="filled" onPress={() => does.act({ do: 'move', chatId: card.id, accountId: card.move!.id, to: card.move!.name, name })}>
              Move to {card.move.name}
            </RequestButton>
          )}
          {card.can === 'restart' && (
            <RequestButton requestKey={`${card.id}:restart`} kind="filled" title="Starts its CLI again. The chat keeps what it knew." onPress={() => does.restart(p, { do: 'restart', chatId: card.id, name })}>
              Restart
            </RequestButton>
          )}
          {card.can === 'stop' && (
            <RequestButton requestKey={`${card.id}:stop`} title="Ends its turn and stops it. It goes on when you write to it." onPress={() => does.act({ do: 'stop', chatId: card.id, name })}>
              Stop
            </RequestButton>
          )}
          {card.screen && (
            <RequestButton
              requestKey={`${card.id}:terminal`}
              kind="filled"
              onPress={() => {
                openTerminal(card.id);
                does.open(chat);
              }}
            >
              Open its terminal
            </RequestButton>
          )}
          {!card.can && !card.move && !card.screen && (
            <button className="c-link" onClick={() => does.open(chat)}>
              {card.kind === 'question' ? 'Write the answer' : 'Open the chat'}
            </button>
          )}
        </div>
      )}
    </>
  );
}

const Choices = ({ q }: { q: Waiting['choices'][number] }) => (
  <>
    {q.question && <p className="hn-question">{q.question}</p>}
    <ol className="hn-choices">
      {q.options.map((o) => (
        <li key={o.label}>
          {o.label}
          {o.description && <small>{o.description}</small>}
        </li>
      ))}
    </ol>
  </>
);

/* ---------- what stands beside them ---------- */

const MARKS = { came: 'M1.5 6.5L5 10L11 2.5', failed: 'M2 2L10 10M10 2L2 10', stopped: 'M2 6H10', made: 'M2 6H10', unknown: 'M6 1.6a4.4 4.4 0 1 1 0 8.8a4.4 4.4 0 1 1 0-8.8' };
const Mark = ({ is }: { is: Out['is'] }) => (
  <svg className="hn-mark" data-is={is} viewBox="0 0 12 12" width="12" height="12" role="img" aria-label={{ came: 'Result', failed: 'Failed', stopped: 'Stopped', made: 'New', unknown: 'Not known' }[is]}>
    <path d={MARKS[is]} />
  </svg>
);

// A line keeps its place while he is there, also once he has read it. What comes meanwhile stands on top, but not while he points
// at one of them: then the head counts it.
export function rowsOf(was: Rows | null, out: readonly Out[], held: boolean): { rows: Out[]; more: number; now: Rows } {
  if (!was) return { rows: [...out], more: 0, now: { keys: out.map((x) => x.key), cut: out[0]?.isNew ? (out.find((x) => !x.isNew && x.is !== 'stopped')?.key ?? null) : null } };
  const by = new Map(out.map((x) => [x.key, x]));
  const fresh = out.filter((x) => !was.keys.includes(x.key));
  const rows = [...(held ? [] : fresh), ...was.keys.flatMap((key) => by.get(key) ?? [])];
  return { rows, more: held ? fresh.length : 0, now: { keys: rows.map((x) => x.key), cut: was.cut } };
}

function Line({ item, mark, text, whole = text, small, at, time, bold, failed, lit, cut, most = 3, onOpen, children }: { item: string; mark: ReactNode; text: string; whole?: string; small: string; at: string | null; time: string; bold?: boolean; failed?: boolean; lit?: boolean; cut?: boolean; most?: number; onOpen(): void; children?: ReactNode }) {
  const [wasBold] = useState(bold); // read, its words are less wide: it keeps the height that they had
  return (
    <li className="hn-row" data-item={item} data-new={bold || undefined} data-failed={failed || undefined} data-lit={lit || undefined} data-cut={cut || undefined}>
      {mark}
      <div>
        <button className="hn-open" title={whole} onClick={onOpen}>
          <Said lines={most}>{text}</Said>
          {wasBold && !bold && (
            <span className="hn-was" aria-hidden="true">
              <Said lines={most}>{text}</Said>
            </span>
          )}
        </button>
        {small && <p className="hn-small">{small}</p>}
        {children}
      </div>
      {at && <Time at={at}>{time}</Time>}
    </li>
  );
}

const Right = memo(function Right({ beside, ended, told, noticed, was, keep, most: room, any, does }: { beside: Beside; ended: readonly Ended[]; told: readonly ToldRow[]; noticed: readonly Noticed[]; was: Rows | null; keep(rows: Rows): void; most: number; any: boolean; does: Does }) {
  const [held, setHeld] = useState(false);
  const [all, setAll] = useState(false);
  const [allNoticed, setAllNoticed] = useState(false);
  const { also, work, limit, silent, older } = beside;
  const needs = also.filter((x) => !x.seen).length;
  const { rows, more, now } = rowsOf(was, beside.out, held);
  useLayoutEffect(() => {
    if (now.keys.length) keep(now);
  });
  const shown = all ? rows : rows.slice(0, Math.max(3, room - Math.min(told.length, TOLD)));
  const small = (p: Piece) => [p.name, p.project.name].filter(Boolean).join(' · ');
  return (
    <>
      {also.length > 0 && (
        <>
          <h2>Also {needs === 0 ? 'needed' : needs === 1 ? 'needs' : 'need'} you</h2>
          <ul>
            {also.map(({ p, w, seen }, i) => (
              <Line key={w.key} item={`also:${w.key}`} mark={seen ? <Mark is={p.out?.is ?? 'stopped'} /> : <i className="hn-dot" data-is={w.is} />} text={inOneLine(w)} small={w.offer ? [w.offer.by, p.project.name].filter(Boolean).join(' · ') : small(p)} at={w.at} time={w.at ? lasted(does.now - Date.parse(w.at)) : ''} bold={!seen} lit={!!w.card && does.opened?.kind === 'chat' && does.opened.id === w.card.id} onOpen={() => (!seen && answersHere(w) ? does.wide(p, w) : (does.looks(p, { w, above: also.slice(i + 1).map((x) => x.w.key) }), does.open({ kind: 'chat', id: w.card!.id })))} />
            ))}
          </ul>
        </>
      )}
      <EndedList list={ended} now={does.now} lit={does.opened?.kind === 'chat' ? does.opened.id : null} onOpen={(id) => does.open({ kind: 'chat', id })} onSeen={does.seen} />
      <ToldList rows={told} now={does.now} lit={does.opened?.kind === 'told' ? does.opened.look : null} onOpen={(x) => does.open({ kind: 'told', chatId: x.chatId, look: x.id })} />
      {noticed.length > 0 && (
        <>
          <h2>Noticed</h2>
          <ul>
            {(allNoticed ? noticed : noticed.slice(0, NOTICED)).map((x) => (
              <Line key={x.key} item={`noticed:${x.key}`} mark={<i className="hn-dot" data-is="silent" />} text={x.text} whole={x.whole} small={x.small} at={x.since} time={x.lasts ? lasted(does.now - Date.parse(x.since)) : whenOf(x.since, does.now)} lit={sameThing(x.thing, does.opened)} onOpen={() => does.noticed(x)} />
            ))}
          </ul>
          {!allNoticed && noticed.length > NOTICED && (
            <button className="hn-older" onClick={() => setAllNoticed(true)}>
              {noticed.length - NOTICED} more
            </button>
          )}
        </>
      )}
      {(rows.length > 0 || older > 0) && (
        <div data-big={(!any && !ended.length && !told.length && !noticed.length) || undefined} onMouseMove={() => setHeld(true)} onMouseLeave={() => setHeld(false)}>
          <h2>
            {any ? 'Results' : 'Latest results'} {more > 0 && <small>{more} new</small>}
          </h2>
          <ul>
            {shown.map((x) => (
              <Line key={x.key} item={`row:${x.key}`} mark={<Mark is={x.is} />} text={x.text} small={[x.name, x.by, x.project].filter(Boolean).join(' · ')} at={x.at} time={whenOf(x.at, does.now)} bold={x.isNew} failed={x.is === 'failed'} lit={sameThing(x.thing, does.opened)} cut={x.key === now.cut} onOpen={() => does.result(x)}>
                <LookAtBoth out={x} does={does} />
                <Review ready={x.ready} does={does} />
              </Line>
            ))}
          </ul>
          {rows.length > shown.length ? (
            <button className="hn-older" onClick={() => setAll(true)}>
              {rows.length - shown.length} more
            </button>
          ) : (
            older > 0 && (
              <button className="hn-older" onClick={does.all}>
                {older} older in All projects
              </button>
            )
          )}
        </div>
      )}
      {([['At work', work], [USED_UP, limit], [SILENT, silent]] as const).map(([head, list]) => list.length > 0 && (
        <Fragment key={head}>
          <h2 data-group={head}>{head}</h2>
          <ul>
            {list.map((p) => (
              <Line key={p.key} item={`work:${p.key}`} most={p.is === 'limit' ? 2 : 1} mark={<Sign vendor={p.vendor} size={11} />} text={p.says} small={[small(p), p.agents].filter(Boolean).join(' · ')} at={sinceOf(p)} time={sinceOf(p) ? lasted(does.now - Date.parse(sinceOf(p)!)) : ''} lit={sameThing({ kind: 'chat', id: p.chatId }, does.opened)} onOpen={() => does.open({ kind: 'chat', id: p.chatId })}>
                <Way way={p.way} does={does} />
                <Review ready={p.ready} does={does} />
              </Line>
            ))}
          </ul>
        </Fragment>
      ))}
    </>
  );
});

// Until he has done it or put it off.
const SetUp = ({ does }: { does: Does }) => (
  <button className="c-link" onClick={() => does.act({ do: 'guide' })}>
    Set up accounts
  </button>
);

/* ---------- the first start ---------- */

function First({ noAccount, chooses, projects, does }: { noAccount: string | null; chooses: boolean; projects: readonly Project[]; does: Does }) {
  const [text, setText] = useDraft('newchat:msg', ''); // the dialog has it too, and without a project asks for the folder
  const start = () => does.act({ do: 'new_chat' });
  return (
    <>
      <article className="hn-card" data-item="first" data-first data-line="works">
        {noAccount ? (
          <>
            <p>{noAccount}</p>
            <div className="hn-buttons">
              <button className="hn-go" onClick={() => does.act({ do: 'setup' })}>
                Open Settings
              </button>
            </div>
          </>
        ) : (
          <>
            <textarea
              aria-label="What should be done first?"
              placeholder="Write it here"
              rows={3}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
                e.preventDefault();
                start();
              }}
            />
            <div className="hn-buttons">
              <button className="hn-go" onClick={start}>
                {projects.length > 1 ? 'New chat' : projects[0] ? `New chat in ${named(projects[0].name)}` : 'Choose the folder'}
              </button>
              {chooses && <SetUp does={does} />}
            </div>
          </>
        )}
      </article>
      <p className="hn-small">A chat that you start in a terminal shows here by itself.</p>
    </>
  );
}

const named = (project: string) => (project.length > 24 ? `${cutTo(project, 24).trimEnd()}…` : project);

// He has no project of his own yet: the chats that the app found are only read.
function Found({ home, does }: { home: HomeNow; does: Does }) {
  const n = home.folders!.reduce((sum, f) => sum + f.chats.length, 0);
  if (!n) return null;
  return (
    <p>
      {n === 1 ? '1 chat is' : `${n} chats are`} open on this Mac outside the app. It only reads {n === 1 ? 'it' : 'them'}.{' '}
      {home.folders!.map(({ project }) => (
        <button key={project.repoPath} className="c-link hn-make" onClick={() => does.act({ do: 'project', project })}>
          Make {project.name} a project
        </button>
      ))}
    </p>
  );
}
