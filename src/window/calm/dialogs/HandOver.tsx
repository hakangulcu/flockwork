// Handing over, asked as one question: a chat goes on in another account, or another chat manages the chats that it manages.
// What can be chosen, and why not now, is as in its menu (chatSettings.ts).
import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import type { Chat, Id } from '../../../shared/protocol';
import { heirsOf, settingsOf } from '../../chatSettings';
import type { Run } from '../../components/chat';
import { Actions, Button, Dialog } from '../../components/parts';
import { freeMoveAccount, type Model } from '../../model';
import { Who } from '../parts';
import { leftOf, warningOf } from './limits';
import { Accounts, Asked, Tiles } from './parts';

export type Handing = 'account' | 'chats';

const alone = (e: SyntheticEvent) => e.stopPropagation(); // what is pressed here is not for the card or the side it was opened from

export function HandOver({ model, c, what, run, onClose }: { model: Model; c: Chat; what: Handing; run: Run; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [picked, setPicked] = useState<Id>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const from = model.account(c.accountId);
  const account = settingsOf(model, c).find((s) => s.name === 'Account')!;
  const accounts = account.choices.filter((x) => !x.now).map((x) => model.account(x.value)).filter((a) => a.id !== from.id);
  const heirs = heirsOf(model, c) ?? [];
  const [first] = useState(() => (what === 'account' ? (freeMoveAccount(model, c) ?? accounts.find((a) => a.provider !== 'local') ?? accounts[0])?.id : heirs[0]?.id) ?? '');
  const all: { id: Id; name: string }[] = what === 'account' ? accounts : heirs;
  const to = all.find((x) => x.id === picked) ?? all.find((x) => x.id === first) ?? all[0];
  const off = what === 'account' ? account.off : all.length ? null : 'No other chat of this project or branch can take them.';
  const next = what === 'account' ? accounts.find((a) => a.id === to?.id) : undefined;
  const warning = next && warningOf(model, next, undefined, c);
  const copies = !!next && next.provider === from.provider && (from.provider === 'claude' || from.provider === 'gemini');
  const kids = model.kids(c.id).filter((x) => model.live(x) && x.id !== to?.id);
  useEffect(() => ref.current?.querySelector<HTMLElement>('input:checked')?.focus(), []); // Enter does it, the arrow keys choose

  const submit = async () => {
    if (busy || off || !to) return;
    setBusy(true);
    setError('');
    try {
      if (what === 'account') await run({ type: 'move_chat_account', chatId: c.id, accountId: to.id }, `Moved ${c.name} to ${to.name}`);
      else await run({ type: 'hand_over_master', fromChatId: c.id, toChatId: to.id }, `${to.name} now leads the chats of ${c.name}`);
      ref.current?.close();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <Dialog ref={ref} className="q-hand" title={what === 'account' ? `Move ${c.name} to another account` : `Hand over the chats of ${c.name}`} onClose={onClose} onClick={alone} onMouseDown={alone} onPointerDown={alone} onDoubleClick={alone} onKeyDown={alone}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {all.length > 0 && (
          <Asked word="To">
            {what === 'account' ? (
              <Accounts model={model} accounts={accounts} value={to?.id} onChoose={setPicked} disabled={busy || !!off} />
            ) : (
              <Tiles
                label="Chat that takes over"
                value={to?.id}
                onChoose={setPicked}
                disabled={busy}
                tiles={heirs.map((x) => ({
                  value: x.id,
                  body: (
                    <>
                      <b>{x.name}</b>
                      <Who vendor={model.account(x.accountId).provider}>{model.account(x.accountId).name}</Who>
                    </>
                  ),
                }))}
              />
            )}
            {warning && (
              <p className="q-note" data-full={warning.full || undefined} role="status">
                {warning.text}
              </p>
            )}
            {!off && (
              <p className="q-note">
                {what === 'chats'
                  ? 'It leads them from then on. Their open questions go to it too.'
                  : copies
                    ? 'The whole conversation goes with it, and the files read in it.'
                    : 'It starts fresh there, with a summary of this chat. What was said stays here to read.'}
              </p>
            )}
          </Asked>
        )}
        {what === 'account' ? (
          <Asked word="From">
            <div className="q-now">
              <Who vendor={from.provider}>{from.name}</Who>
              <small data-is={leftOf(model, from).is}>{leftOf(model, from).text}</small>
            </div>
          </Asked>
        ) : (
          kids.length > 0 && (
            <Asked word="Chats">
              <p className="q-names">{kids.map((x) => x.name).join(', ')}</p>
            </Asked>
          )
        )}
        {off && (
          <p className="q-off" role="status">
            {off}
          </p>
        )}
        {error && (
          <p className="err" role="alert">
            {error}
          </p>
        )}
        <Actions end>
          <Button type="button" onClick={() => ref.current?.close()}>
            Cancel
          </Button>
          <Button kind="filled" disabled={busy || !!off || !to}>
            {what === 'account' ? (busy ? 'Moving…' : to && !off ? `Move to ${to.name}` : 'Move') : busy ? 'Handing over…' : to ? `Hand over to ${to.name}` : 'Hand over'}
          </Button>
        </Actions>
      </form>
    </Dialog>
  );
}
