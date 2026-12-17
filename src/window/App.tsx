import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { Id, Message, TranscriptEvent, WindowCommandBody } from '../shared/protocol';
import type { OrchestratorBridge } from '../main/bridge';
import { ExistingDialog, NewChatDialog } from './components/dialogs';
import { Log, StatusBar, Tree, TopBar, runningCount } from './components/chrome';
import { SidePanel, type Panel } from './components/SidePanel';
import { MapView } from './map/MapView';
import { Model, needsYou } from './model';
import type { Connection, ConnectionStatus } from './state/client';
import { initialState, reduce } from './state/reducer';

interface Toast {
  text: string;
  undo?: () => void;
}

export function App({ conn, demo, bridge }: { conn: Connection; demo: string | null; bridge?: OrchestratorBridge }) {
  const [client, dispatch] = useReducer(reduce, initialState);
  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  const [view, setView] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>('');
  const [only, setOnly] = useState<Id | null>(null);
  const [shut, setShut] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const [dialog, setDialog] = useState<'' | 'new' | 'existing'>('');
  const [fitKey, setFitKey] = useState(0);
  const [hidden, setHidden] = useState<ReadonlySet<Id>>(new Set());
  const [theme, setTheme] = useState<'' | 'light' | 'dark'>('');
  const [olderBusy, setOlderBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const [width, setWidth] = useState(() => innerWidth);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const loaded = useRef(new Set<Id>());

  const say = useCallback((text: string, undo?: () => void) => {
    clearTimeout(toastTimer.current);
    setToast({ text, undo });
    toastTimer.current = setTimeout(() => setToast(null), 6000);
  }, []);

  // Every command goes through here: errors show as a toast, a success text if given.
  const run = useCallback(
    (body: WindowCommandBody, done?: string) =>
      conn.send(body).then(
        (data) => {
          if (done) say(done);
          return data;
        },
        (e: unknown) => {
          say(e instanceof Error ? e.message : String(e));
          throw e;
        },
      ),
    [conn, say],
  );

  useEffect(() => {
    const off = conn.subscribe((e) => {
      dispatch(e);
      if (e.type === 'notify') bridge?.notify({ chatId: e.chatId, title: e.title, body: e.body });
      if (e.type === 'snapshot') loaded.current.clear();
    });
    const offStatus = conn.onStatus(setStatus);
    return () => {
      off();
      offStatus();
    };
  }, [conn, bridge]);

  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30_000);
    const r = () => setWidth(innerWidth);
    addEventListener('resize', r);
    return () => {
      clearInterval(t);
      removeEventListener('resize', r);
    };
  }, []);

  useEffect(() => {
    if (theme) document.documentElement.dataset.theme = theme;
    else delete document.documentElement.dataset.theme;
  }, [theme]);

  const app = client.app;
  const model = useMemo(
    () => (app ? new Model(app, client.transcripts, hidden, Date.now()) : null),
    // tick refreshes times and warm or cold
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [app, client.transcripts, hidden, tick],
  );

  const loadTranscript = useCallback(
    (chatId: Id) => {
      if (loaded.current.has(chatId)) return;
      loaded.current.add(chatId);
      conn.send({ type: 'get_transcript', chatId, afterSeq: 0 }).then(
        (data) => Array.isArray(data) && dispatch({ type: 'transcript_batch', events: data as TranscriptEvent[] }),
        () => loaded.current.delete(chatId),
      );
    },
    [conn],
  );

  // The cards of chats that need you show the request, so load those transcripts.
  useEffect(() => {
    if (status !== 'open' || !app) return;
    for (const c of app.chats) if (needsYou(c) && !(client.transcripts[c.id]?.length)) loadTranscript(c.id);
  }, [app, status, client.transcripts, loadTranscript]);

  const running = app ? runningCount(app.chats) : 0;
  useEffect(() => bridge?.setRunningCount(demo ? 0 : running), [bridge, running, demo]);

  // First view: the project with the most chats.
  useEffect(() => {
    if (!app) return;
    if (view === null || (view !== 'all' && !app.projects.some((p) => p.id === view))) {
      const done = new Set(app.tasks.filter((t) => t.status === 'done').map((t) => t.id));
      const count = (p: Id) => app.chats.filter((c) => c.projectId === p && !(c.taskId && done.has(c.taskId))).length;
      const best = [...app.projects].sort((a, b) => count(b.id) - count(a.id))[0];
      setView(best?.id ?? 'all');
    }
  }, [app, view]);

  const open = useCallback(
    (id: Id) => {
      const c = app?.chats.find((x) => x.id === id);
      if (!c) return;
      if (c.projectId !== view) {
        setView(c.projectId);
        setFitKey((k) => k + 1);
      }
      setSel(id);
      setPanel('chat');
      loadTranscript(id);
      if (c.unread) void conn.send({ type: 'mark_read', chatId: id }).catch(() => {});
    },
    [app, view, conn, loadTranscript],
  );

  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => bridge?.onOpenChat((id) => openRef.current(id)), [bridge]);
  // After a dialog, the new chat arrives with the next state update: open it then.
  const openSoon = (id: Id) => setTimeout(() => openRef.current(id), 50);

  const go = (v: string) => {
    setView(v);
    setSel(null);
    setPanel('');
    setFitKey((k) => k + 1);
  };
  const shutAll = () => {
    setSel(null);
    setPanel('');
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !dialog && (sel || panel)) shutAll();
    };
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  });

  // "Use an open chat instead": hidden at once, sent when the undo time is over.
  const merge = (chatId: Id, toId: Id) => {
    const c = model?.chat(chatId);
    const to = model?.chat(toId);
    const boss = model?.chat(c?.parentId);
    if (!c || !to || !boss) return;
    setHidden((h) => new Set([...h, chatId]));
    setSel(toId);
    setFitKey((k) => k + 1);
    let undone = false;
    const timer = setTimeout(() => {
      if (undone) return;
      void run({
        type: 'send',
        chatId: boss.id,
        text: `Use ${to.name} for the work you gave ${c.name}, instead of a new chat. Move that work to ${to.name} and remember this choice.`,
      })
        .then(() => run({ type: 'stop_chat', chatId: c.id }))
        .catch(() => {})
        .finally(() =>
          setHidden((h) => {
            const n = new Set(h);
            n.delete(chatId);
            return n;
          }),
        );
    }, 6000);
    say(`${boss.name} moves this work to ${to.name} and will remember`, () => {
      undone = true;
      clearTimeout(timer);
      setHidden((h) => {
        const n = new Set(h);
        n.delete(chatId);
        return n;
      });
      setSel(chatId);
      setPanel('chat');
    });
  };

  const older = () => {
    if (!app || olderBusy) return;
    setOlderBusy(true);
    const first = app.messages[0];
    conn
      .send({ type: 'get_messages', beforeId: first?.id ?? null, limit: 50 })
      .then(
        (data) => dispatch({ type: 'older_messages', messages: Array.isArray(data) ? (data as Message[]) : [] }),
        (e: unknown) => say(e instanceof Error ? e.message : String(e)),
      )
      .finally(() => setOlderBusy(false));
  };

  if (!model || view === null) {
    return (
      <>
        <div className="bar">
          <div className="lights" aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
        </div>
        <div className="body">
          <p className="note" style={{ margin: 'auto' }}>
            {status === 'open' ? 'Reading the state…' : 'Connecting to the engine…'}
          </p>
        </div>
      </>
    );
  }

  const panelOpen = panel !== '' && (panel !== 'chat' || !!model.chat(sel));
  const overlay = panelOpen && width <= 1080 ? Math.min(372, width) : 0;
  const projectForNew = view === 'all' ? (model.projects[0]?.id ?? '') : view;

  return (
    <>
      <TopBar
        model={model}
        view={view}
        onGo={go}
        onNeeds={() => {
          const c = model.chats.find((x) => needsYou(x) && model.live(x));
          if (c) open(c.id);
        }}
        onRules={() => {
          setPanel('rules');
        }}
        onSetup={() => {
          setSel(null);
          setPanel('setup');
        }}
        onExisting={() => setDialog('existing')}
        onNew={() => {
          if (view === 'all' && projectForNew) setView(projectForNew);
          setDialog('new');
        }}
      />
      <div className="body">
        <Tree
          model={model}
          view={view}
          sel={sel}
          only={only}
          onOpen={open}
          onGo={go}
          onTask={(id) => {
            setSel('t:' + id);
            setPanel('task');
          }}
          onOnly={setOnly}
        />
        <div className="mid">
          <MapView
            model={model}
            view={view}
            sel={sel}
            only={only}
            overlay={overlay}
            fitKey={fitKey}
            liveMessageId={client.liveMessageId}
            onOpenChat={open}
            onPickMsg={(id) => {
              setSel((s) => (s === 'm#' + id ? null : 'm#' + id));
              setPanel('');
              setShut(false);
            }}
            onPickTask={(id) => {
              setSel('t:' + id);
              setPanel('task');
            }}
            onGo={go}
            onStopTask={(id) => void run({ type: 'stop_task', taskId: id }, `Stopped everyone in ${model.task(id)?.name ?? 'the task'}`)}
            onStartSuggested={(id) => void run({ type: 'start_suggested_task', taskId: id }, `${model.task(id)?.name ?? 'The task'} started`)}
            onAnswer={(chatId, requestId, allow) => void run({ type: 'answer_permission', chatId, requestId, allow })}
            onBlank={() => (sel || panel) && shutAll()}
            toast={
              toast && (
                <div className="toast" role="status" onClick={(e) => e.stopPropagation()}>
                  <span>{toast.text}</span>
                  {toast.undo && (
                    <button
                      onClick={() => {
                        toast.undo!();
                        setToast(null);
                      }}
                    >
                      Undo
                    </button>
                  )}
                </div>
              )
            }
          />
          <Log
            model={model}
            view={view}
            sel={sel}
            shut={shut}
            loadingOlder={olderBusy}
            onPick={(id) => {
              setSel((s) => (s === 'm#' + id ? null : 'm#' + id));
              setPanel('');
              setShut(false);
            }}
            onToggle={() => setShut((s) => !s)}
            onOlder={older}
          />
        </div>
        <SidePanel model={model} panel={panel} sel={sel} view={view} run={run} onClose={shutAll} onMerge={merge} />
      </div>
      <StatusBar model={model} status={status} demo={!!demo} />
      {demo !== null && (
        <div className="proto">
          <span>
            <b>Demo data.</b> Recorded sample events, not your chats. {demo}
          </span>
          <div className="seg" role="group" aria-label="Theme">
            {(['light', 'dark'] as const).map((t) => (
              <button key={t} aria-pressed={theme === t} onClick={() => setTheme(theme === t ? '' : t)}>
                {t === 'light' ? 'Light' : 'Dark'}
              </button>
            ))}
          </div>
        </div>
      )}
      {dialog === 'new' && projectForNew && (
        <NewChatDialog
          model={model}
          projectId={projectForNew}
          run={run}
          onClose={() => setDialog('')}
          onUse={(id) => {
            open(id);
            setTimeout(() => document.querySelector<HTMLTextAreaElement>('.say textarea')?.focus());
          }}
          onOpened={openSoon}
        />
      )}
      {dialog === 'existing' && (
        <ExistingDialog
          model={model}
          projectId={view === 'all' ? null : view}
          run={run}
          onClose={() => setDialog('')}
          onOpened={openSoon}
        />
      )}
    </>
  );
}
