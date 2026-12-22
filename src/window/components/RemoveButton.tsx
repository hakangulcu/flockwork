import type { Chat, Id } from '../../shared/protocol';
import { Button } from './parts';

// Takes the chat out of the app; the window offers Undo for a moment before it tells the engine.
export function RemoveButton({ c, onRemove }: { c: Chat; onRemove(id: Id): void }) {
  return (
    <Button
      small
      title={`Take it off the map and out of the lists.${c.found ? ' It does not come back by itself.' : ''} Its session stays on this Mac: Import can bring it back.`}
      aria-label={`Remove ${c.name}`}
      onClick={() => onRemove(c.id)}
    >
      Remove
    </Button>
  );
}
