import { createRoot } from 'react-dom/client';
import type { ConnectionInfo, OrchestratorBridge } from '../main/bridge';
import { App } from './App';
import { DemoEngine } from './demo/engine';
import { EngineClient, type Connection } from './state/client';
import './styles.css';

declare global {
  interface Window {
    orchestrator?: OrchestratorBridge;
  }
}

async function start() {
  const bridge = window.orchestrator;
  if (bridge) document.documentElement.classList.add('electron');
  let info: ConnectionInfo;
  try {
    info = bridge ? await bridge.connection() : { mode: 'demo', reason: 'Opened outside the app.' };
  } catch (e) {
    info = { mode: 'demo', reason: `The app could not reach the engine: ${e instanceof Error ? e.message : String(e)}` };
  }
  const conn: Connection =
    info.mode === 'engine'
      ? new EngineClient(`ws://127.0.0.1:${info.port}/?token=${encodeURIComponent(info.token)}`)
      : new DemoEngine();
  createRoot(document.getElementById('root')!).render(
    <App conn={conn} demo={info.mode === 'demo' ? info.reason : null} bridge={bridge} />,
  );
}

void start();
