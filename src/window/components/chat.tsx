// Parts of a chat that the side panel and the full-size view share: its settings, the composer (with the "/" menu
// and images), permission and question cards, who sent a message, images and diffs.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ImageCache } from '../state/images';
import { LOCAL_CONTEXT_BLOCK_PCT, LOCAL_CONTEXT_WARN_PCT, permissionLabel } from '../../shared/local';
import { IMAGE_MAX_BYTES, imageTypeOf, megabytes, type Chat, type Effort, type FileDiff, type Id, type ImageRef, type ImportChatsResult, type PermissionMode, type UserQuestion, type WindowCommandBody } from '../../shared/protocol';
import { onlyAnswers } from '../../shared/ranks';
import { appWords, readIncoming, senderOf } from '../exchanges';
import { preview } from '../markdown';
import { Model, accountBlocked, alternateModel, asksThere, clock, effectiveRules, foundPlace, freeMoveAccount, inputText, isWorking, knowsParts, modelLimitLabel, resetTime, shortPath, wantsTo } from '../model';
import { diffStats, fold, type Row, type ToolCall } from '../rows';
import { appCommand, commandsOf, type Answer, type Choice } from '../slash';
import { useBeside } from '../state/live';
import { useSession } from '../state/session';
import { Icon, accColor } from './icons';
import { ALLOW_HOLD_MS } from '../allowGuard';
import { AllowButton, RequestButton } from './AllowButton';
import { Markdown } from './Markdown';
import { ToolInput } from './writePreview';
import { Meter } from '../map/MapView';
import { useShort } from '../state/sizes';
import { Actions, Button, Chip, Field, IconButton, Input, MessageBar, Select, Textarea } from './parts';

// done: what to say when it worked; false: the caller says it, also when it failed.
export type Run = (body: WindowCommandBody, done?: string | false) => Promise<unknown>;

// agy 1.6.0 has no mode that asks before every shell command: its strictest ("default") asks before edits, and runs the
// commands the user's own agy permission settings allow (git add and commit ran unasked for tester E).
export const GEMINI_ASK_FIRST = 'Gemini asks before file edits; shell commands your agy settings allow run without asking.';
export const ACCEPT_EDITS_NOTE = 'Accept edits lets Claude Code edit files and run simple file commands inside the folder without asking; other shell commands still ask.';

/* ---------- settings ---------- */

function ChatSettings({ model, c, run, children }: { model: Model; c: Chat; run: Run; children?: React.ReactNode }) {
  const a = model.account(c.accountId);
  const rules = effectiveRules(model.app.rules, c.projectId, c.taskId);
  const offered = model.usableAccounts.filter((x) => !accountBlocked(rules, x));
  const manages = model.managed(c.id).length > 0;
  const allowed = offered.filter((x) => !manages || !onlyAnswers(x));
  const accounts = allowed.some((x) => x.id === a.id) ? allowed : [a, ...allowed];
  const busy = isWorking(c) || c.state === 'asked_you';
  const others = accounts.filter((x) => x.id !== a.id);
  const accountTitle = c.openElsewhere
    ? 'Read only while it is open elsewhere.'
    : busy
      ? 'Wait for its turn to end, or stop it first.'
      : !others.length
        ? 'No other allowed account is available.'
        : undefined;
  const isLocal = a.provider === 'local';
  const hasSame = !isLocal && others.some((x) => x.provider === a.provider);
  const hasOther = isLocal ? others.length > 0 : others.some((x) => x.provider !== a.provider);
  const accountHint = !others.length
    ? null
    : hasSame && hasOther
      ? `Another ${a.provider === 'claude' ? 'Claude' : 'Gemini'} account copies the session, with the whole conversation and the files read in it; switching providers starts fresh with a summary.`
      : hasSame
        ? 'Copies the session to the new account, with the whole conversation and the files read in it.'
        : 'Starts fresh on the new account with a summary of this chat.';
  // A model read from disk ("claude-opus-5-5") shows by its label, with the efforts of the listed model it matches.
  const models = a.models.some((m) => m.id === c.model)
    ? a.models
    : [{ ...(model.modelInfo(c) ?? { efforts: [], contextWindow: null }), id: c.model, label: model.modelLabel(c) }, ...a.models];
  const efforts = model.modelInfo(c)?.efforts ?? [];
  return (
    <div className="set">
      <Field>
        Account
        <Select
          value={c.accountId}
          disabled={c.openElsewhere || busy || accounts.length <= 1}
          title={accountTitle}
          onChange={(e) => {
            const to = model.account(e.target.value);
            void run({ type: 'move_chat_account', chatId: c.id, accountId: to.id }, `Moved ${c.name} to ${to.name}`);
          }}
        >
          {accounts.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </Select>
      </Field>
      {accountHint && <p className="hintw">{accountHint}</p>}
      {allowed.length < offered.length && <p className="hintw">It manages chats, so it cannot move to a local model: hand over its master role first.</p>}
      <Field>
        Model
        <Select value={c.model} disabled={c.openElsewhere} onChange={(e) => void run({ type: 'set_model', chatId: c.id, model: e.target.value })}>
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </Select>
      </Field>
      <p className="hintw">A new model re-reads the whole chat.</p>
      <Field>
        Effort
        <Select
          value={c.effort ?? ''}
          disabled={c.openElsewhere || !efforts.length}
          onChange={(e) => void run({ type: 'set_effort', chatId: c.id, effort: e.target.value as Effort })}
        >
          {!efforts.length && <option value="">Not offered</option>}
          {!!efforts.length && !c.effort && <option value="">Default</option>}
          {c.effort && !efforts.includes(c.effort) && <option value={c.effort}>{c.effort}</option>}
          {efforts.map((x) => (
            <option key={x} value={x}>
              {x}
            </option>
          ))}
        </Select>
      </Field>
      <Field>
        Permissions
        <Select
          value={c.permissionMode}
          disabled={c.openElsewhere}
          onChange={(e) => void run({ type: 'set_permission_mode', chatId: c.id, mode: e.target.value as PermissionMode })}
        >
          {!isLocal && <option value="auto">Auto</option>}
          {a.provider !== 'gemini' && <option value="accept_edits">Accept edits</option>}
          <option value="manual">Ask first</option>
        </Select>
      </Field>
      {c.permissionMode === 'accept_edits' && <p className="hintw">{ACCEPT_EDITS_NOTE}</p>}
      {a.provider === 'gemini' && c.permissionMode === 'manual' && <p className="hintw">{GEMINI_ASK_FIRST}</p>}
      {children}
    </div>
  );
}

// The settings and the memory of a chat, above its transcript. In a low window they fold into one line, so the transcript
// keeps the room.
export function ChatAbout({ model, c, run, onMerge }: { model: Model; c: Chat; run: Run; onMerge(fromId: Id, toId: Id): void }) {
  const short = useShort();
  const [open, setOpen] = useSession('about', false);
  if (c.found) return null; // nothing of it can be set here
  return (
    <>
      {short && (
        <button className="fold" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name="chevron" />
          <span>
            {[model.modelLabel(c), c.effort, permissionLabel(c.permissionMode), model.ctxText(c)].filter(Boolean).join(' · ')}
          </span>
          <span className="lnk">Settings</span>
        </button>
      )}
      {(!short || open) && (
        <div className="about">
          <ChatSettings model={model} c={c} run={run}>
            <HandOver model={model} c={c} run={run} />
          </ChatSettings>
          <ChatMemory model={model} c={c} run={run} onMerge={onMerge} />
        </div>
      )}
    </>
  );
}

// Instead of an empty transcript: what the chat was given while its CLI still starts.
// What the chat said it waits for. A message to it closes these too; Done closes one without a word to the chat.
export function Needs({ c, run }: { c: Chat; run: Run }) {
  return c.needs?.map((n) => (
    <MessageBar
      key={n.id}
      tone="needs"
      actions={
        <Button small title="Takes this away. The chat gets no message: write to it when it should go on." onClick={() => void run({ type: 'close_need', chatId: c.id, needId: n.id })}>
          Done
        </Button>
      }
    >
      <b>Needs you:</b> {n.what}
    </MessageBar>
  ));
}

// Chats outside the app that this outside chat called.
export function Called({ model, c, run }: { model: Model; c: Chat; run: Run }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  return c.called?.map((x) => (
    <MessageBar
      key={x.sessionId}
      actions={
        <>
          <Button
            small
            title="Adds it to this project and follows it live"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void run({ type: 'import_chats', projectId: c.projectId, taskId: null, items: [{ accountId: x.accountId, sessionId: x.sessionId }] })
                .then((r) => setFailed((r as ImportChatsResult | null)?.failed[0]?.error ?? ''))
                .catch(() => {})
                .finally(() => setBusy(false));
            }}
          >
            Add
          </Button>
          <Button small title="Do not offer this chat again" onClick={() => void run({ type: 'ignore_called', chatId: c.id, sessionId: x.sessionId })}>
            No
          </Button>
        </>
      }
    >
      {model.account(x.accountId).provider === 'gemini' ? 'Gemini' : 'Claude'} chat “{x.title}” was called from here. {failed}
    </MessageBar>
  ));
}

// Shown under the chat header when a single model (not the whole account) hit its limit.
export function LimitBanner({ model, c, run }: { model: Model; c: Chat; run: Run }) {
  if (c.state !== 'account_limit' || !c.limitModel) return null;
  const acc = model.account(c.accountId);
  const at = model.limitReset(c);
  const alt = alternateModel(model, c);
  const next = freeMoveAccount(model, c);
  return (
    <MessageBar
      tone="stuck"
      actions={
        <>
          {alt && (
            <Button
              small
              onClick={() => void run({ type: 'set_model', chatId: c.id, model: alt.id, resume: true }, `Switched ${c.name} to ${alt.label}`)}
            >
              Use {alt.label}
            </Button>
          )}
          {next && (
            <Button
              small
              onClick={() => void run({ type: 'move_chat_account', chatId: c.id, accountId: next.id }, `Moved ${c.name} to ${next.name}`)}
            >
              Move to {next.name}
            </Button>
          )}
        </>
      }
    >
      {modelLimitLabel(c.limitModel)} limit on {acc.name}
      {at ? `, resets ${resetTime(at, model.now)}` : ''}.
    </MessageBar>
  );
}

export function FirstMessage({ model, c, loading }: { model: Model; c: Chat; loading?: boolean }) {
  if (c.lastTurnAt) return <p className="note">{loading ? 'Loading the chat…' : 'No messages yet.'}</p>;
  const given = model.messages.filter((m) => m.to === c.id && (m.kind === 'user' || m.kind === 'ask' || m.kind === 'tell'));
  if (!given.length) return <p className="note">{c.state === 'starting' ? 'Starting. You can write to it already.' : 'No messages yet.'}</p>;
  return (
    <>
      {given.map((m) => (
        <div key={m.id} className={senderOf(m) === 'user' ? 'row you' : 'row in'}>
          <div className="who">
            <b>{senderOf(m) === 'user' ? 'You' : m.byApp ? 'App' : (model.named(m.from)?.name ?? 'A closed chat')}</b>
          </div>
          <div className="txt">{m.text}</div>
        </div>
      ))}
      {c.state === 'starting' && <p className="note">The chat is starting; it reads this first.</p>}
    </>
  );
}

// What to type into, by the chat's state.
export function writeTo(c: Chat, asks: number, more = ''): string {
  if (c.openElsewhere) return 'Followed live; read only until closed there';
  if (asks) return 'Your answer to its question, in your own words';
  return c.state === 'stopped' ? 'Stopped. Write to start it again.' : `Message ${c.name}${more}`;
}

/* ---------- composer ---------- */

interface Pasted {
  mimeType: string;
  data: string; // base64
  url: string; // for the preview
  name: string;
}

// Why images cannot go to this chat, or null.
export function imageRefusal(model: Model, c: Chat): string | null {
  if (c.imageInput === false) return 'Images are not supported for this chat: its CLI does not take them.';
  if (c.imageInput === null && model.account(c.accountId).provider === 'gemini') {
    return 'Images: not known until this chat has run once (agy says whether it takes them).';
  }
  return null;
}

// The type comes from the file's first bytes (the name and the browser's guess do not count); the engine checks again.
async function readImage(file: File): Promise<Pasted> {
  const type = imageTypeOf(new Uint8Array(await file.slice(0, 16).arrayBuffer()));
  if (!type) throw new Error(`${file.name || 'That file'} is not a PNG, JPEG, GIF or WebP image.`);
  if (file.size > IMAGE_MAX_BYTES) throw new Error(`${file.name || 'That image'} is ${megabytes(file.size)}; images up to ${megabytes(IMAGE_MAX_BYTES)} can be sent.`);
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('The image could not be read.'));
    reader.readAsDataURL(file);
  });
  return { mimeType: type, data: url.slice(url.indexOf(',') + 1), url, name: file.name || 'pasted image' };
}

// In place of the text box of a chat that the app only shows.
function OnlyShown({ model, c }: { model: Model; c: Chat }) {
  return (
    <div className="say">
      <b>{model.whereFound(c)}</b>
      <p>
        {[c.found === 'command' ? (c.closedAt ? 'Continue here to write to it.' : 'This follows it live.') : c.closedAt ? 'Continue here, or open it there again.' : asksThere(c) ? 'It asks you something: answer it there.' : 'Write to it there; this follows it live.', model.modelLabel(c), model.ctxText(c)].filter(Boolean).join(' · ')}
      </p>
    </div>
  );
}

export function Composer(props: ComposerProps) {
  return props.c.found ? <OnlyShown model={props.model} c={props.c} /> : <TextBox {...props} />;
}

interface ComposerProps {
  model: Model;
  c: Chat;
  run: Run;
  placeholder: string;
  drafted?: string; // text to put in the input once
  onDrafted?(): void;
  footer?: React.ReactNode;
  big?: boolean;
  term?: boolean; // the prompt of the terminal
  onApp(what: 'new' | 'resume', c: Chat): void; // "/new" and "/resume": the app's dialogs
  onSay?(command: string, text: string): void; // the terminal's lines; without it what a command did shows below the input
}

function TextBox(props: ComposerProps) {
  const { model, c, run, drafted, onDrafted, term } = props;
  const [draft, setDraft] = useSession(`composer:${c.id}`, '');
  const [images, setImages] = useState<Pasted[]>([]);
  const [{ note, good }, setSaid] = useState({ note: '', good: false });
  const setNote = (text: string, ok = false) => setSaid({ note: text, good: ok });
  const [pick, setPick] = useState(0);
  const [menuShut, setMenuShut] = useState(false);
  const [list, setList] = useState<{ command: string; title: string; choices: Choice[] } | null>(null); // "/model" asks which
  const past = useRef<{ at: number; text: string } | null>(null); // the line that arrow up brought back
  const box = useRef<HTMLTextAreaElement>(null);
  // A chat that opens is ready to be written to, unless the user is typing somewhere else.
  useEffect(() => {
    if (!document.activeElement?.matches('input, textarea, select, [contenteditable]')) box.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!drafted) return;
    setDraft(drafted);
    onDrafted?.();
  }, [drafted, onDrafted, setDraft]);

  // The "/" menu: while the first word is a command being typed.
  const typed = /^\/(\S*)$/.exec(draft)?.[1];
  const query = typed?.toLowerCase() ?? '';
  const matches =
    typed === undefined
      ? []
      : commandsOf(c)
          .filter((x) => x.name.toLowerCase().includes(query))
          .sort((a, b) => Number(!a.name.toLowerCase().startsWith(query)) - Number(!b.name.toLowerCase().startsWith(query)))
          .slice(0, 60);
  const menu = typed !== undefined && !menuShut && !list;
  const options = list ? list.choices.length : menu ? matches.length : 0;
  const at = Math.min(pick, Math.max(0, options - 1));
  const shell = draft.startsWith('!');
  useEffect(() => {
    setPick(0);
    if (typed === undefined) setMenuShut(false);
  }, [typed]);
  useEffect(() => {
    document.querySelector('.cmds [aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [at]);

  const choose = (name: string) => {
    setDraft(`/${name} `);
    setMenuShut(true);
    box.current?.focus();
  };

  const add = (files: File[]) => {
    const why = imageRefusal(model, c);
    if (why) return setNote(why);
    setNote('');
    for (const f of files) {
      readImage(f).then(
        (img) => setImages((list) => (list.length >= 10 ? list : [...list, img])),
        (e: unknown) => setNote(e instanceof Error ? e.message : String(e)),
      );
    }
  };

  const why = (e: unknown) => (e instanceof Error ? e.message : String(e));
  const tell = (command: string, text: string, ok: boolean) => (props.onSay ? props.onSay(command, text) : setNote(text, ok));
  const change = (command: string, { body, done }: Pick<Choice, 'body' | 'done'>) =>
    void run(body, false).then(
      () => tell(command, done, true),
      (e: unknown) => tell(command, why(e), false),
    );
  // A "/" command of the app itself.
  const answer = (command: string, a: Answer) => {
    setDraft('');
    setNote('');
    if (a.do === 'say') tell(command, a.text, true);
    else if (a.do === 'set') change(command, a);
    else if (a.do === 'pick') {
      setList({ command, ...a });
      setPick(Math.max(0, a.choices.findIndex((x) => x.now)));
    } else props.onApp(a.do, c);
  };
  const choice = (i: number) => {
    if (!list) return;
    setList(null);
    change(list.command, list.choices[i]!);
  };
  // Enter on a command of the menu: the app's own run at once, the CLI's wait for what goes after them.
  const take = (name: string, only = false) => {
    const own = only ? null : appCommand(`/${name}`, c, model, model.infoOf(c));
    if (own) answer(`/${name}`, own);
    else choose(name);
  };

  const send = () => {
    const text = draft.trim();
    if ((!text && !images.length) || c.openElsewhere) return;
    if (shell) {
      // The one place a shell command comes from: the user's own Enter.
      if (text === '!') return;
      setDraft('');
      setNote('');
      run({ type: 'run_shell', chatId: c.id, command: text.slice(1) }, false).catch((e: unknown) => {
        setDraft((d) => d || text);
        tell(text, why(e), false);
      });
      return;
    }
    const own = images.length ? null : appCommand(text, c, model, model.infoOf(c));
    if (own) return answer(text, own);
    const sent = images;
    setDraft('');
    setImages([]);
    setNote('');
    run({ type: 'send', chatId: c.id, text, ...(sent.length ? { images: sent.map(({ mimeType, data }) => ({ mimeType, data })) } : {}) }, props.onSay && false).catch((e: unknown) => {
      props.onSay?.(text.split('\n')[0]!, why(e));
      if (props.onSay && text.startsWith('/') && !sent.length) return; // a command the app does not run: its line says why
      // Refused (a command the app does not run, an image too large): the text and images come back to fix.
      setDraft((d) => d || text);
      setImages((list) => (list.length ? list : sent));
    });
  };

  // The user's own lines in this chat, oldest first, as they would type them.
  const lines = () =>
    (model.transcripts[c.id] ?? [])
      .flatMap(({ item }) => (item.type === 'user_text' && item.from === 'user' && item.text ? [item.text] : item.type === 'shell' ? [`!${item.command}`] : []))
      .filter((x, i, all) => x !== all[i + 1]);
  // True: the key brought a line back (or went past the newest one).
  const recall = (key: string): boolean => {
    const back = past.current?.text === draft ? past.current : null;
    if (key === 'ArrowUp' ? draft && !back : !back) return false;
    const all = lines();
    const i = key === 'ArrowUp' ? (back?.at ?? all.length) - 1 : back!.at + 1;
    if (i < 0) return true;
    const text = all[i] ?? '';
    past.current = text ? { at: i, text } : null;
    setDraft(text);
    setMenuShut(true);
    return true;
  };
  // True: there was something here for Esc to close or end; else it belongs to the view around it.
  const escape = (): boolean => {
    if (menu) setMenuShut(true);
    else if (list) setList(null);
    else if (shell) setDraft('');
    else if (c.shell) void run({ type: 'stop_shell', chatId: c.id }).catch(() => {});
    else return false;
    return true;
  };
  const branch = model.task(c.taskId)?.branch;

  return (
    <form
      className={'say' + (props.big ? ' big' : '') + (term ? ' term' : '') + (shell ? ' shell' : '')}
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => {
        const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith('image/'));
        if (!files.length) return;
        e.preventDefault();
        add(files);
      }}
    >
      {menu && (
        <div className="cmds" role="listbox" aria-label="Commands">
          {matches.map((x, i) => (
            <button
              key={x.name}
              type="button"
              role="option"
              aria-selected={i === at}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => take(x.name)}
            >
              <b>/{x.name}</b>
              {x.hint && <span className="hint2">{x.hint}</span>}
              {x.description && <small>{x.description}</small>}
            </button>
          ))}
          {!matches.length && (
            <p className="note">
              {c.commands.length ? `No command has "${typed}" in its name.` : 'The chat reports its other commands once it has started.'}
            </p>
          )}
        </div>
      )}
      {list && (
        <div className="cmds" role="listbox" aria-label={list.title}>
          <p className="note">{list.title}</p>
          {list.choices.map((x, i) => (
            <button key={x.value} type="button" role="option" aria-selected={i === at} onMouseDown={(e) => e.preventDefault()} onClick={() => choice(i)}>
              <b>{x.label}</b>
              {(x.now || x.note) && <span className="hint2">{[x.now && 'now', x.note].filter(Boolean).join(' · ')}</span>}
            </button>
          ))}
        </div>
      )}
      {images.length > 0 && (
        <div className="pasted">
          {images.map((img, i) => (
            <span key={i}>
              <img src={img.url} alt={img.name} />
              <IconButton small type="button" icon="close" label={`Remove ${img.name}`} onClick={() => setImages((list) => list.filter((_, j) => j !== i))} />
            </span>
          ))}
        </div>
      )}
      <div className="in">
        {term && (
          <span className="sign" aria-hidden="true">
            &gt;
          </span>
        )}
        <Textarea
          ref={box}
          rows={props.big ? 2 : 1}
          value={draft}
          disabled={c.openElsewhere}
          aria-label={`Message ${c.name}`}
          placeholder={props.placeholder}
          onChange={(e) => {
            setDraft(e.target.value);
            setList(null);
          }}
          spellCheck={!term && !shell}
          onPaste={(e) => {
            const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'));
            if (!files.length) return;
            e.preventDefault();
            add(files);
          }}
          onKeyDown={(e) => {
            const arrow = e.key === 'ArrowDown' || e.key === 'ArrowUp';
            if (options) {
              if (arrow) {
                e.preventDefault();
                setPick((at + (e.key === 'ArrowDown' ? 1 : options - 1)) % options);
                return;
              }
              if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing)) {
                e.preventDefault();
                if (list) choice(at);
                else take(matches[at]!.name, e.key === 'Tab');
                return;
              }
            }
            if (arrow && !e.shiftKey && !e.metaKey && !e.altKey && recall(e.key)) {
              e.preventDefault();
              return;
            }
            if (e.key === 'Escape' && !e.nativeEvent.isComposing && escape()) {
              e.preventDefault();
              e.stopPropagation(); // this only, not the view
              return;
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }}
        />
        {!term && (
          <Button kind="filled" disabled={c.openElsewhere}>
            {shell ? 'Run' : 'Send'}
          </Button>
        )}
      </div>
      {note && (
        <p className={good ? 'told' : 'warn'} role={good ? 'status' : 'alert'}>
          {note}
        </p>
      )}
      {shell ? (
        <p className="where">
          Runs in {branch ? `the folder of ${branch}` : shortPath(c.cwd)}. {c.name} reads the output with your next message.
        </p>
      ) : (
        props.footer
      )}
    </form>
  );
}

/* ---------- the user's shell commands ---------- */

const SHELL_LINES = 16;

// "! npm test" and what it printed: the last lines while it runs, the first ones when it is done.
export function ShellRow({ c, row }: { c: Chat; row: Extract<Row, { kind: 'shell' }> }) {
  const live = useBeside(c.id).live.shell;
  const runs = !row.end && c.shell?.id === row.id;
  const { end } = row;
  const how = runs ? 'Running. Esc ends it.' : !end ? 'It was cut off.' : end.ended ? `${end.ended}.` : end.exitCode ? `Exit code ${end.exitCode}` : end.text ? null : 'No output';
  const text = runs ? (live ?? '').trimEnd().split('\n').slice(-SHELL_LINES).join('\n') : (end?.text ?? '');
  return (
    <div className="row sh">
      <div className="cmd">
        <span>! </span>
        {row.command}
      </div>
      <div className="got">
        {text && <Folded plus id={row.key} text={text} lines={SHELL_LINES} />}
        {how && <p className={end && (end.exitCode || end.ended) ? 'bad' : 'note'}>{how}</p>}
      </div>
    </div>
  );
}

/* ---------- cards ---------- */

export function PermissionCard({ requestId, tool, input, onAnswer }: { requestId?: string; tool: string; input: unknown; onAnswer(allow: boolean): void }) {
  const key = requestId ?? `${tool}:${inputText(input)}`;
  return (
    <div className="permit">
      <p>Wants to {wantsTo(tool)}</p>
      <ToolInput tool={tool} input={input} />
      <Actions>
        <AllowButton requestKey={key} onAllow={() => onAnswer(true)} />
        <RequestButton requestKey={key} onPress={() => onAnswer(false)}>
          Deny
        </RequestButton>
      </Actions>
    </div>
  );
}

// A question the chat asked the user: pick an option (or several), or write an own answer (here or in the
// message box), or skip it. One that could not be read shows raw, with Skip only: the chat waits for an answer.
// What was picked so far survives the card unmounting (a long transcript draws only the rows in view).
const drafts = new Map<string, { picked: Record<number, string[]>; own: Record<number, string> }>();

interface QuestionProps {
  id: string; // of the chat and its request
  questions: UserQuestion[];
  raw: string | null;
  onAnswer(answers: Record<string, string> | null): void;
}
// A card for each request, wherever it stands: what was picked for one must never be there for the next.
export const QuestionCard = (props: QuestionProps) => <Question key={props.id} {...props} />;

function Question(props: QuestionProps) {
  const { id, questions, raw, onAnswer } = props;
  const [picked, setPickedState] = useState<Record<number, string[]>>(() => drafts.get(id)?.picked ?? {});
  const [own, setOwnState] = useState<Record<number, string>>(() => drafts.get(id)?.own ?? {});
  const setPicked = (f: (p: Record<number, string[]>) => Record<number, string[]>) =>
    setPickedState((p) => {
      const next = f(p);
      drafts.set(id, { picked: next, own: drafts.get(id)?.own ?? {} });
      return next;
    });
  const setOwn = (f: (p: Record<number, string>) => Record<number, string>) =>
    setOwnState((p) => {
      const next = f(p);
      drafts.set(id, { picked: drafts.get(id)?.picked ?? {}, own: next });
      return next;
    });
  const answerOf = (i: number) => own[i]?.trim() || (picked[i] ?? []).join(', ');
  const ready = questions.length > 0 && questions.every((_, i) => answerOf(i));
  const [shownAt] = useState(Date.now);
  const pick = (i: number, q: UserQuestion, label: string) => {
    if (Date.now() - shownAt < ALLOW_HOLD_MS) return; // a click for what stood here before
    setPicked((p) => {
      const now = p[i] ?? [];
      const next = q.multiSelect ? (now.includes(label) ? now.filter((l) => l !== label) : [...now, label]) : [label];
      return { ...p, [i]: next };
    });
  };
  return (
    <div className="permit" role="group" aria-label="Question for you">
      {questions.map((q, i) => (
        <div key={i} className="q">
          <p>
            {q.header ? `${q.header}: ` : ''}
            {q.question}
          </p>
          <div className="opts">
            {q.options.map((o) => (
              <button key={o.label} type="button" className="opt" aria-pressed={(picked[i] ?? []).includes(o.label)} onClick={() => pick(i, q, o.label)}>
                {o.label}
                {o.description && <small>{o.description}</small>}
              </button>
            ))}
            <Input aria-label="Your own answer" placeholder="Or write your own answer" value={own[i] ?? ''} onChange={(e) => setOwn((x) => ({ ...x, [i]: e.target.value }))} />
          </div>
        </div>
      ))}
      {!questions.length && (
        <div className="q">
          <p>It asked a question the app could not read:</p>
          <pre>{raw ?? 'no details'}</pre>
        </div>
      )}
      <Actions>
        {questions.length > 0 && (
          <RequestButton requestKey={id} kind="filled" disabled={!ready} onPress={() => onAnswer(Object.fromEntries(questions.map((q, i) => [q.question, answerOf(i)])))}>
            Answer
          </RequestButton>
        )}
        <RequestButton requestKey={id} title="Tell the chat you will not answer, so it goes on" onPress={() => onAnswer(null)}>
          Skip
        </RequestButton>
      </Actions>
    </div>
  );
}

// A message from another chat, in its account's colour and with its name: first what it wrote for the user, then the
// text, folded when it is long (it is written for the chat, not for the user).
export function FromChat({ model, c, from, text, id, onOpen }: { model: Model; c: Chat; from: Id; text: string; id: string; onOpen(id: Id): void }) {
  const f = model.named(from);
  const a = f && model.account(f.accountId);
  const m = useMemo(() => readIncoming(from === 'app' ? appWords(text) : text, f?.name), [text, from, f?.name]);
  return (
    <div className="row in" style={{ '--c': a && accColor(a) } as React.CSSProperties}>
      <div className="who">
        {a && (
          <span className="own" title={a.name}>
            <Icon name={a.look.icon} />
          </span>
        )}
        {f && model.chat(from) ? (
          <button className="link" title={`Open ${f.name}`} onClick={() => onOpen(f.id)}>
            {f.name}
          </button>
        ) : (
          <b>{f?.name ?? (from === 'app' ? 'App' : 'A closed chat')}</b>
        )}
        <span>
          {m.how === 'answer' ? 'answered' : 'wrote'}
          {f && f.projectId !== c.projectId ? `, in ${model.project(f.projectId)?.name ?? 'another project'}` : ''}
        </span>
      </div>
      {m.notes && <p className="note">{m.notes}</p>}
      {m.summary && <p className="sum">{preview(m.summary)}</p>}
      <Long id={id} height={m.summary ? 200 : 340}>
        <Markdown text={m.text} />
      </Long>
    </div>
  );
}

// The chat that should take over work a master gave to a new chat: another chat under the same master,
// preferably on another account (the prototype's rule).
export function mergeTarget(model: Model, c: Chat): Chat | undefined {
  if (!c.parentId) return undefined;
  const sibs = model.kids(c.parentId).filter((k) => k.id !== c.id && k.state !== 'stopped' && model.live(k));
  return sibs.find((k) => k.accountId !== c.accountId) ?? sibs[0];
}

// Hand its managed chats to another chat in the same place (only for a chat that manages some): in the same task, or
// another shared chat for a shared master. The engine refuses any other.
function HandOver({ model, c, run }: { model: Model; c: Chat; run: Run }) {
  const [heir, setHeir] = useState('');
  const k = model.kids(c.id).filter((x) => model.live(x));
  if (!k.length) return null;
  const heirs = model.chats.filter(
    (x) => x.projectId === c.projectId && x.taskId === c.taskId && x.id !== c.id && model.live(x) && x.state !== 'stopped' && x.state !== 'crashed' && !onlyAnswers(model.account(x.accountId)),
  );
  return (
    <div className="row2 w">
      <Field>
        Hand over master to
        <Select value={heir} onChange={(e) => setHeir(e.target.value)}>
          <option value="">Choose a chat</option>
          {heirs.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name} ({model.account(x.accountId).name})
            </option>
          ))}
        </Select>
      </Field>
      <Button
        disabled={!heir}
        title="Its chats and open questions move too"
        onClick={() => {
          const to = model.chat(heir);
          if (!to) return;
          setHeir('');
          void run({ type: 'hand_over_master', fromChatId: c.id, toChatId: to.id }, `${to.name} now manages the chats of ${c.name}`);
        }}
      >
        Hand over
      </Button>
    </div>
  );
}

// Why a master opened it (with "Use an open chat instead"), what it already knows, what it asks first, its context.
function ChatMemory({ model, c, run, onMerge }: { model: Model; c: Chat; run: Run; onMerge(fromId: Id, toId: Id): void }) {
  const up = model.chat(c.parentId);
  const target = c.openReason ? mergeTarget(model, c) : undefined;
  const knows = knowsParts(c.card.knows);
  return (
    <div className="mem">
      {c.openReason && up && (
        <p>
          <b>New chat, opened by {up.name}.</b> {c.openReason}{' '}
          {target && (
            <button className="lnk" onClick={() => onMerge(c.id, target.id)}>
              Use an open chat instead
            </button>
          )}
        </p>
      )}
      {knows.length > 0 && (
        <>
          <p>Already knows</p>
          <div className="tags">
            {knows.map((x) => (
              <Chip small key={x}>
                {x}
              </Chip>
            ))}
          </div>
        </>
      )}
      {c.card.asksUserFirst && <p>Asks you first: {c.card.asksUserFirst}</p>}
      <Meter model={model} c={c} jobs={model.infoOf(c).jobs} />
      {(() => {
        const isLocal = model.account(c.accountId).provider === 'local';
        const pct = model.ctxPct(c);
        if (!isLocal || pct == null || pct < LOCAL_CONTEXT_WARN_PCT) return null;
        const busy = isWorking(c) || c.state === 'asked_you';
        const msg =
          pct >= LOCAL_CONTEXT_BLOCK_PCT
            ? `Context is at ${pct}%: other chats will not send new work here. You can keep writing, or start fresh with a summary.`
            : `Context is at ${pct}%: consider starting fresh with a summary soon.`;
        return (
          <MessageBar
            tone="needs"
            actions={
              <Button
                type="button"
                disabled={busy || c.openElsewhere}
                onClick={() => void run({ type: 'start_fresh_chat', chatId: c.id }, `Started ${c.name} fresh with a summary`)}
              >
                Start fresh with a summary
              </Button>
            }
          >
            {msg}
          </MessageBar>
        );
      })()}
    </div>
  );
}

// Under the composer of a managed chat: its master hears about what the user writes here.
export function ComposerFooter({ model, c }: { model: Model; c: Chat }) {
  const up = model.chat(c.parentId);
  return up && !up.found ? <p>{up.name} is told when you change the direction here.</p> : null;
}

/* ---------- images and diffs ---------- */

// Shown images as Blob URLs; ones no row shows are freed past 100 MB.
const images = new ImageCache(100 * 1024 * 1024);

// An image kept by the engine, loaded once per window while some row shows it.
export function Img({ image, run }: { image: ImageRef; run: Run }) {
  const [url, setUrl] = useState<string | null>(() => images.peek(image.id));
  const [failed, setFailed] = useState(false);
  const [big, setBig] = useState(false);
  useEffect(() => {
    let live = true;
    images
      .acquire(image.id, () => run({ type: 'get_image', imageId: image.id }) as Promise<{ mimeType: string; data: string }>)
      .then(
        (u) => live && setUrl(u),
        () => live && setFailed(true),
      );
    return () => {
      live = false;
      images.release(image.id);
    };
  }, [image.id, run]);
  if (failed) return <span className="img gone">Image not available</span>;
  if (!url) return <span className="img wait">Loading image…</span>;
  return (
    <button type="button" className={'img' + (big ? ' big' : '')} title={big ? 'Smaller' : 'Larger'} onClick={() => setBig((b) => !b)}>
      <img src={url} alt={`Image, ${megabytes(image.bytes)}`} />
    </button>
  );
}

const DIFF_LINES = 24;
// What the user unfolded, by id: rows of a long transcript unmount when scrolled away and must come back unfolded.
const unfolded = new Set<string>();
export function useUnfolded(id: string): [boolean, (open: boolean) => void] {
  const [all, setAll] = useState(() => unfolded.has(id));
  return [
    all,
    (open) => {
      if (open) unfolded.add(id);
      else unfolded.delete(id);
      setAll(open);
    },
  ];
}

export function DiffView({ diff, id }: { diff: FileDiff; id: string }) {
  const [all, showAll] = useUnfolded(id);
  const { added, removed } = diffStats(diff);
  const total = diff.hunks.reduce((n, h) => n + h.lines.length, 0);
  let left = all ? Infinity : DIFF_LINES;
  return (
    <div className="diff">
      <div className="dh">
        <code>{shortPath(diff.path)}</code>
        {diff.created && <Chip small>new file</Chip>}
        <span className="add">+{added}</span>
        <span className="del">−{removed}</span>
      </div>
      <div className="dl">
        {diff.hunks.map((h, hi) => {
          if (left <= 0) return null;
          let o = h.oldStart;
          let n = h.newStart;
          const lines = h.lines.slice(0, left);
          left -= lines.length;
          return (
            <div key={hi}>
              {hi > 0 && <div className="gap">⋯</div>}
              {lines.map((l, i) => {
                const k = l[0];
                const row = (
                  <div key={i} className={k === '+' ? 'a' : k === '-' ? 'd' : ''}>
                    <i>{k === '+' ? '' : o}</i>
                    <i>{k === '-' ? '' : n}</i>
                    <span>{k === ' ' ? ' ' : k}</span>
                    <pre>{l.slice(1)}</pre>
                  </div>
                );
                if (k !== '+') o++;
                if (k !== '-') n++;
                return row;
              })}
            </div>
          );
        })}
      </div>
      {!all && total > DIFF_LINES && (
        <Button small className="more" onClick={() => showAll(true)}>
          Show all {total} lines
        </Button>
      )}
      {diff.truncated && <p className="note">The rest of this diff was too long to keep.</p>}
    </div>
  );
}

// Anything tall, folded to `height` pixels with "Show all".
export function Long({ id, height, children }: { id: string; height: number; children: React.ReactNode }) {
  const [all, showAll] = useUnfolded(id);
  const [tall, setTall] = useState(false);
  const inner = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el || all) return;
    const measure = () => setTall(el.offsetHeight > height * 1.25); // not for a few lines more
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [all, height]);
  const cut = tall && !all;
  return (
    <>
      <div className={cut ? 'long cut' : 'long'} style={cut ? { maxHeight: height } : undefined}>
        <div ref={inner}>{children}</div>
      </div>
      {cut && (
        <Button small className="more" onClick={() => showAll(true)}>
          Show all
        </Button>
      )}
    </>
  );
}

// A tool call's input as the user reads it: the command, else all of it.
export function inputOf(t: ToolCall): string {
  const i = t.input as Record<string, unknown> | null;
  if (i && typeof i === 'object' && typeof i.command === 'string') return i.command;
  try {
    return JSON.stringify(t.input, null, 2) ?? '';
  } catch {
    return String(t.input);
  }
}

// Long text, folded to its first lines with "Show all"; plus: as a terminal says it, "… +12 lines".
export function Folded({ text, lines, className, id, plus }: { text: string; lines: number; className?: string; id: string; plus?: boolean }) {
  const [all, showAll] = useUnfolded(id);
  const f = fold(text, lines);
  return (
    <>
      {(all || f.shown) && <pre className={className}>{all ? text : f.shown}</pre>}
      {!all && f.hidden > 0 && (
        <Button small className="more" onClick={() => showAll(true)}>
          {plus ? `… +${f.hidden} lines` : `Show all (${f.hidden} more lines)`}
        </Button>
      )}
    </>
  );
}
