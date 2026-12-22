// The one line under the map: the list of chats at the left, the last message, and the zoom.
import { Icon } from '../components/icons';
import { LastSaid } from '../components/messages';
import { Button, IconButton } from '../components/parts';
import type { Model } from '../model';

// `overlay`: how much of its right end the side panel covers.
export function MapBar({ model, view, tree, log, overlay, onTree, onLog, onZoom }: { model: Model; view: string; tree: boolean; log: boolean; overlay: number; onTree(): void; onLog(): void; onZoom(dir: 'in' | 'out' | 'fit'): void }) {
  return (
    <footer className="map-bar" style={overlay ? { paddingRight: overlay } : undefined}>
      <Button className="to-tree" aria-pressed={tree} title={`${tree ? 'Hide' : 'Show'} the list of all chats (⌘F finds one)`} onClick={onTree}>
        Chats
      </Button>
      <button className="last-said" aria-expanded={log} title={`${log ? 'Hide' : 'Show'} what the chats wrote to each other`} onClick={onLog}>
        <LastSaid model={model} view={view} />
        <Icon name={log ? 'down' : 'up'} />
      </button>
      <div className="zoom" role="group" aria-label="Zoom">
        <IconButton icon="minus" label="Zoom out" title="Zoom out (⌘−)" onClick={() => onZoom('out')} />
        <Button title="All of the map, in order (⌘0)" onClick={() => onZoom('fit')}>
          Fit
        </Button>
        <IconButton icon="plus" label="Zoom in" title="Zoom in (⌘+)" onClick={() => onZoom('in')} />
      </div>
    </footer>
  );
}
