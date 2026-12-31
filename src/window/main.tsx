import { createRoot } from 'react-dom/client';
import type { ConnectionInfo, OrchestratorBridge } from '../main/bridge';
import { PROTOCOL_VERSION } from '../shared/protocol';
import { App, EngineDown } from './App';
import { breatheTogether } from './calm/breath';
import { NewBuildBar, NotesOffBar } from './components/chrome';
import { Empty } from './components/parts';
import { withAccounts, type AccountsDay } from './demo/accounts-day';
import { HOME, makeDemo } from './demo/data';
import { HEARD_DAYS, withHeardDay } from './demo/heard-day';
import type { Day } from './demo/days';
import { HOME_DAYS, withHomeDay } from './demo/home-days';
import { SMALL_DAYS, withSmallDay } from './demo/small-days';
import { BOTH_DAYS, openBothDay, withBothDay } from './demo/both-day';
import { withMessagesDay } from './demo/messages-day';
import { openTaskDay, withTaskDay } from './demo/task-days';
import { withAfarDay } from './demo/afar-day';
import { withProjects, type ProjectsDay } from './demo/projects-day';
import { openSwitchesDay, withSwitchesDay } from './demo/switches-day';
import { tellTimesAs } from './model';
import { DemoEngine } from './demo/engine';
import { tellHome } from './requestAbout';
import { EngineClient, type Connection } from './state/client';
import { growWithWindow } from './state/grow';
import './look.css';
import './components/parts.css';
import './styles.css';
import './calm/frame.css';
import './state/theme';

declare global {
  interface Window {
    orchestrator?: OrchestratorBridge;
  }
}

async function start() {
  const bridge = window.orchestrator;
  if (bridge) document.documentElement.classList.add('electron');
  tellTimesAs(bridge?.times);
  tellHome(bridge?.home);
  if (bridge) growWithWindow(bridge);
  breatheTogether(document);
  let info: ConnectionInfo;
  try {
    info = bridge ? await bridge.connection() : { mode: 'demo', reason: 'Opened outside the app.' };
  } catch (e) {
    info = { mode: 'demo', reason: `The app could not reach the engine: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (info.mode === 'demo') tellHome(HOME); // its paths are invented, and lie in this one
  const root = createRoot(document.getElementById('root')!);
  const render = (page: React.ReactNode) =>
    root.render(
      <>
        {page}
        {bridge && <NotesOffBar bridge={bridge} />}
        {bridge && <NewBuildBar bridge={bridge} />}
      </>,
    );
  if (info.mode === 'failed' && bridge) {
    // No engine: say so. Demo data only on the user's choice. A started engine reloads the page.
    const show = (reason: string, retrying: boolean) =>
      render(retrying ? <Waiting text={reason} /> : <EngineDown reason={reason} bridge={bridge} />);
    show(info.retrying ? `The engine did not start: ${info.reason} Trying again…` : info.reason, info.retrying);
    bridge.onEngineState((s) => {
      if (s.state === 'restarting') show(`${s.reason} Trying again (attempt ${s.attempt} of ${s.of})…`, true);
      if (s.state === 'failed') show(s.reason, false);
    });
    return;
  }
  const params = new URLSearchParams(location.search);
  if (info.mode === 'demo' && params.has('parts')) {
    const { PartsPage } = await import('./demo/PartsPage');
    return render(<PartsPage />);
  }
  if (info.mode === 'demo' && params.has('stage')) {
    const { StagePage } = await import('./demo/StagePage');
    return render(<StagePage />);
  }
  if (info.mode === 'demo' && params.has('map-next')) {
    const { NextMapPage } = await import('./demo/NextMapPage');
    return render(<NextMapPage which={params.get('map-next')!} play={params.has('play')} />);
  }
  if (info.mode === 'demo' && params.has('map-states')) {
    const { MapStatesPage } = await import('./demo/MapStatesPage');
    return render(<MapStatesPage which={params.get('map-states')!} />);
  }
  const day = params.get('day');
  const homeDay = HOME_DAYS.find((d) => d === params.get('home'));
  const smallDay = SMALL_DAYS.find((d) => d === params.get('small'));
  const heardDay = HEARD_DAYS.find((d) => d === (params.get('heard') || 'usual'));
  if (info.mode === 'demo' && params.has('task')) openTaskDay(params.get('task')!);
  const bothDay = BOTH_DAYS.find((d) => d === params.get('both'));
  if (info.mode === 'demo' && bothDay) openBothDay(params.get('on') ?? '');
  if (info.mode === 'demo' && params.has('switches')) openSwitchesDay();
  const conn: Connection =
    info.mode === 'engine'
      ? new EngineClient(`ws://127.0.0.1:${info.port}/?token=${encodeURIComponent(info.token)}&protocol=${PROTOCOL_VERSION}`)
      : new DemoEngine(
          params.has('swarm') ? 1200 : 3600,
          params.has('empty') || params.has('setup'),
          params.has('afar') ? withAfarDay(makeDemo(), params.get('afar')!, Date.now(), params.has('tasks')) : bothDay ? withBothDay(makeDemo(), bothDay, Date.now(), { led: params.get('led') !== '0' }) : params.has('messages') ? withMessagesDay(makeDemo()) : params.has('switches') ? withSwitchesDay(makeDemo(), params.get('switches')!) : params.has('task') ? withTaskDay(makeDemo()) : params.has('heard') && heardDay ? withHeardDay(makeDemo(), heardDay) : params.has('accounts') ? withAccounts(makeDemo(), params.get('accounts') as AccountsDay) : homeDay ? withHomeDay(makeDemo(), homeDay) : smallDay ? withSmallDay(makeDemo(), smallDay) : params.has('projects') ? withProjects(makeDemo(), (params.get('projects') || 'five') as ProjectsDay) : day !== null ? (day === 'few' || day === 'quiet' || day === 'side' || day === 'side-long' ? day : Number(day)) : params.has('swarm') ? 'swarm' : params.has('crowd') && (params.get('crowd') === 'task' ? 'task' : 'shared'),
          (params.get('swarm') || undefined) as Day | undefined,
        );
  render(<App conn={conn} demo={info.mode === 'demo' ? info.reason : null} bridge={bridge} lookedAt={conn instanceof DemoEngine ? conn.lookedAt : undefined} />);
}

function Waiting({ text }: { text: string }) {
  return (
    <div className="body">
      <Empty role="status">{text}</Empty>
    </div>
  );
}

void start();
