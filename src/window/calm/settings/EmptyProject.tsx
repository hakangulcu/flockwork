// A project in which nothing is open: the two things one can do in it, on the line that leaves him, as in the first steps.
import { Button } from '../../components/parts';
import './settings.css';

export function EmptyProject({ before, noAccount, onSettings, onChat, onBranch }: {
  before: boolean; // something was done here before
  noAccount: string | null; // why no account can run a chat
  onSettings(): void;
  onChat(): void;
  onBranch(): void;
}) {
  return (
    <div className="over pass c-page cs-first cs-over">
      <div className="cs-steps">
        <div className="cs-now">
          <i aria-hidden="true">You</i>
          <section className="c-card">
            <h2 className="c-name">{before ? 'No chat is open here' : 'What should be done first?'}</h2>
            {noAccount && (
              <div className="cs-vendor">
                <p>{noAccount}</p>
                <Button kind="filled" onClick={onSettings}>
                  Open Settings
                </Button>
              </div>
            )}
            <div className="cs-vendor cs-way">
              <p>
                <b>Ask about this project.</b> A chat reads the code and answers.
              </p>
              <Button kind={noAccount ? 'text' : 'filled'} onClick={onChat}>
                New chat
              </Button>
            </div>
            <div className="cs-vendor cs-way">
              <p>
                <b>Change code.</b> A branch gets a worktree of its own, and one chat in it writes the code.
              </p>
              <Button onClick={onBranch}>New branch…</Button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
