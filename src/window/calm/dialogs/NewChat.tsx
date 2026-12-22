// New chat and New task in the new look. What to do, where, on which account: that much is seen, the rest is folded. What it
// sends, and what holds when a start is refused or cancelled, is in components/dialogs.tsx.
import type { ReactNode, Ref } from 'react';
import { permissionLabel } from '../../../shared/local';
import type { Account, Effort, Id, ModelInfo, PermissionMode } from '../../../shared/protocol';
import { ACCEPT_EDITS_NOTE, GEMINI_ASK_FIRST, inAuto } from '../../chatSettings';
import { Choose, type Option } from '../../components/choose';
import { Actions, Button, Check, Dialog, Field, Input, MessageBar, Select, Textarea } from '../../components/parts';
import type { Model } from '../../model';
import { roomiest, warningOf } from './limits';
import { Accounts, Asked } from './parts';

export interface NewChatLook {
  ref: Ref<HTMLDialogElement>;
  model: Model;
  title: string;
  busy: boolean;
  error: string;
  onShut(): void; // it was closed, in whatever way
  close(): void;
  submit(): void;
  msg: string;
  setMsg(text: string): void;
  at: { projectId: Id | null; taskId: Id | null }; // where it will work
  project: ReactNode; // the choice of the project, and of the place in it
  place: { value: string; shown: string; options: Option<string>[]; choose(to: string): void };
  happens: string; // what will happen, in a line
  none: { text: string; place: string } | null; // no account can work here
  onSetup(place: string): void;
  accounts: Account[];
  acc: Account | undefined;
  setAccount(id: Id): void;
  mi: ModelInfo | undefined;
  setModel(id: string): void;
  more: boolean;
  setMore(on: boolean): void;
  name: string;
  called: string;
  setName(name: string): void;
  eff: Effort | null;
  setEffort(e: Effort): void;
  mode: PermissionMode;
  setMode(m: PermissionMode): void;
  branch: ReactNode; // of a new task
  canCode: boolean;
  coder: boolean;
  setCoder(on: boolean): void;
  notes: string[]; // why an account is not offered
}

const capital = (s: string) => s[0]!.toUpperCase() + s.slice(1);

export function NewChatForm(p: NewChatLook) {
  const { model, acc, mi, none } = p;
  const warning = acc && !none ? warningOf(model, acc, mi?.id, p.at) : null;
  const other = warning?.full && acc ? roomiest(model, p.accounts, acc.id) : null;
  const local = acc?.provider === 'local';
  const gemini = acc?.provider === 'gemini';
  const folded = [p.eff && `${capital(p.eff)} effort`, permissionLabel(p.mode)].filter(Boolean).join(', ');
  return (
    <Dialog ref={p.ref} title={p.title} className="q-new" onClose={p.onShut}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          p.submit();
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing || (e.target as Element).closest('[popover]')) return; // in an open list it chooses
          // As in a chat: Enter sends what was typed, with Shift it is a new line.
          if (!e.metaKey && (e.shiftKey || !(e.target instanceof HTMLTextAreaElement))) return;
          e.preventDefault();
          p.submit();
        }}
      >
        <Textarea
          className="q-what"
          aria-label="What should it do?"
          autoFocus
          rows={4}
          placeholder={'What should it do? A question or a job, in your words.\nLeave it empty to write to it later.'}
          value={p.msg}
          readOnly={p.busy}
          onChange={(e) => p.setMsg(e.target.value)}
          onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
        />
        <Asked word="Works in">
          <div className="q-picks">
            {p.project}
            <Choose start menu="Where it works" label="Place" shown={p.place.shown} value={p.place.value} options={p.place.options} onChoose={p.place.choose} />
          </div>
          {!none && <p className="q-note">{p.happens}</p>}
          {!none && p.mode === 'auto' && <p className="q-note">{inAuto('It runs', model.app.policy)}</p>}
        </Asked>
        {none ? (
          <MessageBar
            tone="needs"
            role="alert"
            actions={
              <Button
                type="button"
                onClick={() => {
                  p.close();
                  p.onSetup(none.place);
                }}
              >
                Open Settings
              </Button>
            }
          >
            {none.text}
          </MessageBar>
        ) : (
          <>
            <Asked word="Account">
              <Accounts model={model} accounts={p.accounts} value={acc?.id} onChoose={p.setAccount} disabled={p.busy} />
              {warning && (
                <p className="q-note" data-full={warning.full || undefined} role="status">
                  {warning.text}{' '}
                  {other && (
                    <button type="button" className="c-link" onClick={() => p.setAccount(other.id)}>
                      Use {other.name}
                    </button>
                  )}
                </p>
              )}
            </Asked>
            <Asked word="Model">
              <div className="q-picks">
                <Choose start menu="Models" label="Model" value={mi?.id} shown={mi ? undefined : 'its default model'} options={(acc?.models ?? []).map((m) => ({ value: m.id, label: m.label }))} onChoose={p.setModel} />
              </div>
            </Asked>
          </>
        )}
        {p.more && (
          <div id="newchat-opts" className="q-more">
            <Asked word="Name">
              <Input aria-label="Name" maxLength={40} placeholder={p.called || 'New chat'} readOnly={p.busy} value={p.name} onChange={(e) => p.setName(e.target.value)} />
            </Asked>
            <div className="q-two">
              <Field>
                Effort
                <Select value={p.eff ?? ''} disabled={!mi?.efforts.length} onChange={(e) => p.setEffort(e.target.value as Effort)}>
                  {!mi?.efforts.length && <option value="">This model has none</option>}
                  {mi?.efforts.map((x) => (
                    <option key={x} value={x}>
                      {capital(x)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field>
                Permissions
                <Select value={p.mode} onChange={(e) => p.setMode(e.target.value as PermissionMode)}>
                  {!local && <option value="auto">{permissionLabel('auto')}</option>}
                  {!gemini && <option value="accept_edits">{permissionLabel('accept_edits')}</option>}
                  <option value="manual">{permissionLabel('manual')}</option>
                </Select>
              </Field>
            </div>
            {p.mode === 'accept_edits' && <p className="q-note">{ACCEPT_EDITS_NOTE}</p>}
            {gemini && p.mode === 'manual' && <p className="q-note">{GEMINI_ASK_FIRST}</p>}
            {p.branch && (
              <Asked word="Branch">
                <div className="q-picks">{p.branch}</div>
              </Asked>
            )}
            {p.canCode && (
              <Check checked={p.coder} onChange={(e) => p.setCoder(e.target.checked)}>
                Writes the code
                <small>Only one chat in a task writes code, in the task's worktree. All others only read.</small>
              </Check>
            )}
            {gemini && !(p.canCode && p.coder) && <p className="q-note">It should only read: the app refuses its edits. That is not tested with Gemini yet.</p>}
            {!none && p.notes.length > 0 && <p className="q-note">{p.notes.map((b) => b + '.').join(' ')}</p>}
          </div>
        )}
        {p.error && (
          <p className="err" role="alert">
            {p.error}
          </p>
        )}
        <Actions end>
          <Button type="button" className="at-start" aria-expanded={p.more} aria-controls={p.more ? 'newchat-opts' : undefined} onClick={() => p.setMore(!p.more)}>
            {p.more ? 'Fewer choices' : 'More choices'}
          </Button>
          {!p.more && !none && <span className="q-folded">{folded}</span>}
          <Button type="button" onClick={p.close}>
            Cancel
          </Button>
          <Button kind="filled" title="Return" disabled={p.busy || !!none}>
            {p.busy ? 'Starting…' : 'Start'}
          </Button>
        </Actions>
      </form>
    </Dialog>
  );
}
