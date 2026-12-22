// The map of a project in which nobody has started yet: him, and what he can do first.
import { Button } from '../../../components/parts';
import './over.css';

// noAccount: why no account can run a chat.
export function NoChat({ noAccount, onSettings, onChat, onTask }: { noAccount?: string | null; onSettings(): void; onChat(): void; onTask(): void }) {
  return (
    <section className="ov-none" aria-label="No chat yet">
      <i aria-hidden="true">You</i>
      <div>
        <p>{noAccount || 'A chat reads this project and answers; a task changes it, on a branch of its own.'}</p>
        <div className="ov-acts">
          {noAccount && (
            <Button kind="filled" onClick={onSettings}>
              Open Settings
            </Button>
          )}
          <Button kind={noAccount ? 'text' : 'filled'} onClick={onChat}>
            New chat
          </Button>
          <Button onClick={onTask}>New task</Button>
        </div>
      </div>
    </section>
  );
}
