// The one line under the map: the list of chats at the left, and the zoom.
import { Button, IconButton } from '../components/parts';

// `overlay`: how much of its right end the side panel covers.
export function MapBar({ tree, overlay, onTree, onZoom }: { tree: boolean; overlay: number; onTree(): void; onZoom(dir: 'in' | 'out' | 'fit'): void }) {
  return (
    <footer className="map-bar" style={overlay ? { paddingRight: overlay } : undefined}>
      <Button className="to-tree" aria-pressed={tree} title={`${tree ? 'Hide' : 'Show'} the list of all chats (⌘F finds one)`} onClick={onTree}>
        Chats
      </Button>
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
