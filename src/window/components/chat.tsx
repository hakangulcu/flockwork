// Parts of a chat that its views share: the composer (with the "/" menu and images), permission and question cards, who sent
// a message, images and diffs.
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BothActs, BothRow, Ticks, useBoth } from '../both/Both';
import type { Asked } from '../both/words';
import { ImageCache } from '../state/images';
import { IMAGE_MAX_BYTES, imageTypeOf, megabytes, type Chat, type FileDiff, type Id, type ImageRef, type ImportChatsResult, type RequestAbout, type TranscriptEvent, type UserQuestion, type WindowCommandBody } from '../../shared/protocol';
import { isTold, readRequest } from '../../shared/request';
import { asksFor } from '../../shared/says';
import { fold as foldLetters } from '../../shared/text';
import { appWords, readIncoming, senderOf } from '../exchanges';
import { preview } from '../markdown';
import { answerTo } from '../chatNow';
import { inAuto } from '../chatSettings';
import { useEscape } from '../escape';
import { Model, answersTo, asksThere, inputText, shortPath, wantsTo, writePreview, type ChatInfo } from '../model';
import { diffStats, fold, type Row, type ToolCall } from '../rows';
import { appCommand, commandsOf, type Answer, type Choice } from '../slash';
import { useBeside } from '../state/live';
import { composerOf, forShell, ownWords, sendDraft, useDraft } from '../state/drafts';
import { LoadLines, present } from '../state/transcript';
import { Icon, Mark, accColor } from './icons';
import { ALLOW_HOLD_MS } from '../allowGuard';
import { AllowButton, RequestButton } from './AllowButton';
import { Markdown } from './Markdown';
import { ForWhom, Why } from './RequestAbout';
import { ToolInput } from './writePreview';
import { useCut } from './useCut';
import { aboutIt, type ReadWith } from '../requestAbout';
import { About, AllowRead, UnderIt, WholeRequest, askedText, useRead } from './WholeRequest';
import { Actions, Button, Chip, IconButton, Input, MessageBar, Textarea } from './parts';
import './chat.css';

// done: what to say when it worked; false: the caller says it, also when it failed.
export type Run = (body: WindowCommandBody, done?: string | false) => Promise<unknown>;


/* ---------- what the user must know ---------- */

// What the chat said it waits for. A message to it closes these too; Done closes one without a word to the chat.
export function Needs({ c, run }: { c: Chat; run: Run }) {
  return c.needs?.map((n) => (
    <MessageBar
      key={n.id}
      tone="needs"
      actions={
        <RequestButton requestKey={`${n.id}:done`} small title="Takes this away. The chat gets no message: write to it when it should go on." onPress={() => void run({ type: 'close_need', chatId: c.id, needId: n.id })}>
          Done
        </RequestButton>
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
          <RequestButton
            requestKey={`${x.sessionId}:add`}
            small
            title="Adds it to this project and follows it live"
            disabled={busy}
            onPress={() => {
              setBusy(true);
              void run({ type: 'import_chats', projectId: c.projectId, taskId: null, items: [{ accountId: x.accountId, sessionId: x.sessionId }] })
                .then((r) => setFailed((r as ImportChatsResult | null)?.failed[0]?.error ?? ''))
                .catch(() => {})
                .finally(() => setBusy(false));
            }}
          >
            Add
          </RequestButton>
          <RequestButton requestKey={`${x.sessionId}:no`} small title="Do not offer this chat again" onPress={() => void run({ type: 'ignore_called', chatId: c.id, sessionId: x.sessionId })}>
            No
          </RequestButton>
        </>
      }
    >
      {{ claude: 'Claude', gemini: 'Gemini', local: 'Local', grok: 'Grok', codex: 'Codex' }[model.account(x.accountId).provider]} chat “{x.title}” was called from here. {failed}
    </MessageBar>
  ));
}

// Instead of an empty transcript: what the chat was given while its CLI still starts.
export function FirstMessage({ model, c, loading }: { model: Model; c: Chat; loading?: boolean }) {
  if (c.lastTurnAt) return <p className="note">{loading ? 'Loading the chat…' : 'No messages yet.'}</p>;
  const given = model.messages.filter((m) => m.to === c.id && (m.kind === 'user' || m.kind === 'ask' || m.kind === 'tell'));
  if (!given.length) return <p className="note">{c.state === 'starting' ? 'Starting. You can write to it already.' : 'No messages yet.'}</p>;
  return (
    <>
      {given.map((m) => (
        <div key={m.id} className={senderOf(m) === 'user' ? 'row you' : 'row in'}>
          {senderOf(m) !== 'user' && (
            <div className="who">
              <b>{m.byApp ? 'App' : (model.named(m.from)?.name ?? 'A closed chat')}</b>
            </div>
          )}
          <div className="txt">{m.text}</div>
        </div>
      ))}
      {c.state === 'starting' && <p className="note">The chat is starting; it reads this first.</p>}
    </>
  );
}

// What to type into, by the chat's state.
export function writeTo(c: Chat, info: ChatInfo, more = ''): string {
  const answers = answerTo(info);
  if (answers) return answers.says;
  return c.state === 'stopped' ? 'Stopped. Write to start it again.' : `Message ${c.name.length > 40 ? 'this chat' : c.name}${more}`; // the field is no place for a name of three lines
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

// The images that wait to be sent, by chat: they stay while another view or chat shows, like the text beside them.
const pasted = new Map<Id, Pasted[]>();
function usePasted(id: Id): [Pasted[], (f: (list: Pasted[]) => Pasted[]) => void] {
  const [list, setList] = useState(() => pasted.get(id) ?? []);
  const change = useCallback(
    (f: (list: Pasted[]) => Pasted[]) => {
      const next = f(pasted.get(id) ?? []);
      if (next.length) pasted.set(id, next);
      else pasted.delete(id);
      setList(next);
    },
    [id],
  );
  return [list, change];
}

// In place of the text box of a chat that the app only shows: where it runs, and what can be done (children).
export function OnlyShown({ model, c, children }: { model: Model; c: Chat; children?: React.ReactNode }) {
  const wants = asksFor(c)?.text;
  const there = c.closedAt ? `Continue here to write to it. ${inAuto('It then runs', model.app.policy)}`.trim() : c.found === 'command' ? 'This follows it live.' : asksThere(c) ? (wants ? `Answer it there. ${wants}` : 'It asks you something: answer it there.') : c.found === 'claude_app' ? 'Write to it there and follow it here.' : c.found ? 'Write to it there; this follows it live.' : 'Write to it there, or here once it is closed there.';
  // Why its terminal does not show here, where it has none. One in his terminal has one, which shows above when he lets the app see it (Settings).
  const where = c.closedAt ? model.whereFound(c) : c.found === 'command' ? `${model.whereFound(c)}, as one command without a terminal` : c.found === 'claude_app' ? 'It runs in the Claude app, which has no terminal' : model.whereFound(c);
  return (
    <div className="say only">
      <p>
        <b>{where}.</b> {there}
      </p>
      {children}
    </div>
  );
}

interface ComposerProps {
  model: Model;
  c: Chat;
  run: Run;
  placeholder: string;
  drafted?: string; // text to put in the input once
  onDrafted?(): void;
  footer?: React.ReactNode;
  term?: boolean; // the prompt of the terminal
  files?: boolean; // a button that chooses images too
  onApp(what: 'new' | 'resume', c: Chat): void; // "/new" and "/resume": the app's dialogs
  onSay?(command: string, text: string): void; // the terminal's lines; without it what a command did shows below the input
}

export function Composer(props: ComposerProps) {
  const { model, c, run, drafted, onDrafted, term } = props;
  const [draft, setDraft] = useDraft(composerOf(c.id), '');
  const [images, setImages] = usePasted(c.id);
  const [{ note, good }, setSaid] = useState({ note: '', good: false });
  const setNote = (text: string, ok = false) => setSaid({ note: text, good: ok });
  const [pick, setPick] = useState(0);
  const [menuShut, setMenuShut] = useState(false);
  const [list, setList] = useState<{ command: string; title: string; choices: Choice[] } | null>(null); // "/model" asks which
  const past = useRef<{ fromEnd: number; text: string } | null>(null); // the line that arrow up brought back
  const box = useRef<HTMLTextAreaElement>(null);
  const cmds = useId();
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
  const query = foldLetters(typed ?? '');
  const matches =
    typed === undefined
      ? []
      : commandsOf(c)
          .filter((x) => foldLetters(x.name).includes(query))
          .sort((a, b) => Number(!foldLetters(a.name).startsWith(query)) - Number(!foldLetters(b.name).startsWith(query)))
          .slice(0, 60);
  const menu = typed !== undefined && !menuShut && !list;
  const options = list ? list.choices.length : menu ? matches.length : 0;
  const at = Math.min(pick, Math.max(0, options - 1));
  const shell = forShell(draft);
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

  // What it asks now, and since when: what is written goes to it as its answer.
  const answers = answerTo(model.infoOf(c));
  const asked = useRef({ id: answers?.requestId, at: 0 });
  if (asked.current.id !== answers?.requestId) asked.current = { id: answers?.requestId, at: Date.now() };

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
      const { taken, refused } = sendDraft(`composer:${c.id}`);
      setNote('');
      run({ type: 'run_shell', chatId: c.id, command: text.slice(1) }, false).then(taken, (e: unknown) => {
        refused();
        tell(text, why(e), false);
      });
      return;
    }
    const own = images.length ? null : appCommand(text, c, model, model.infoOf(c));
    if (own) return answer(text, own);
    if (answers?.hidden) return setNote('Not sent: it asks you a question too, and would take this as the answer. Allow or deny the request first, then you see the question.');
    if (answers && Date.now() - asked.current.at < ALLOW_HOLD_MS) return setNote('Not sent: it has just asked you something. Send again to answer it with this.');
    const sent = images;
    const { taken, refused } = sendDraft(`composer:${c.id}`);
    setImages(() => []);
    setNote('');
    run({ type: 'send', chatId: c.id, text, ...(sent.length ? { images: sent.map(({ mimeType, data }) => ({ mimeType, data })) } : {}) }, props.onSay && false).then(taken, (e: unknown) => {
      props.onSay?.(text.split('\n')[0]!, why(e));
      if (props.onSay && text.startsWith('/') && !sent.length) return taken(); // a command the app does not run: its line says why
      // Refused (a command the app does not run, an image too large): the text and images come back to fix.
      refused();
      setImages((list) => (list.length ? list : sent));
    });
  };

  // The user's own lines in this chat, oldest first, as they would type them: those of the lines that are held without a gap,
  // and in front of them the ones that arrow up asked for.
  const older = useRef<{ events: TranscriptEvent[]; upTo: number }>({ events: [], upTo: 0 }); // all of them before upTo
  const mine = () => {
    const held = present(model.transcripts[c.id] ?? []);
    const first = held[0]?.seq ?? 1;
    if (older.current.upTo < first) older.current = { events: [], upTo: first }; // the window let go of lines between the two
    const before = older.current.events;
    const all = [...before.filter((e) => e.seq < first), ...held];
    return {
      from: Math.min(first, before[0]?.seq ?? first),
      lines: all
        .flatMap(({ item }) => (item.type === 'user_text' && item.from === 'user' && item.text ? [item.text] : item.type === 'shell' ? [`!${item.command}`] : []))
        .filter((x, i, list) => x !== list[i + 1]),
    };
  };
  const asking = useRef(false);
  const { read } = useContext(LoadLines);
  // True: the key brought a line back (or went past the newest one).
  const recall = (key: string): boolean => {
    const back = past.current?.text === draft ? past.current : null;
    if (key === 'ArrowUp' ? draft && !back : !back) return false;
    const { lines, from } = mine();
    const last = back ? back.fromEnd : 0; // counted from the newest one, as older ones come in front
    const next = key === 'ArrowUp' ? last + 1 : last - 1;
    if (next > lines.length) {
      if (from <= 1 || asking.current) return true;
      asking.current = true;
      read(c.id, { own: from })
        .then(({ events }) => {
          const none: TranscriptEvent = { chatId: c.id, seq: 1, at: '', item: { type: 'note', text: '' } }; // there are no more
          older.current.events = [...(events.length ? events : [none]), ...older.current.events];
          if (!events.length) return;
          // Still where the key was pressed: this is what it asked for.
          if (box.current && box.current.value === draft) show(next);
        })
        .catch(() => {})
        .finally(() => (asking.current = false));
      return true;
    }
    show(next);
    return true;
  };
  const show = (fromEnd: number) => {
    const text = mine().lines.at(-fromEnd) ?? '';
    past.current = fromEnd && text ? { fromEnd, text } : null;
    setDraft(fromEnd ? text : '');
    setMenuShut(true);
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
      className={'say' + (term ? ' term' : '') + (shell ? ' shell' : '')}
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
        <div className="cmds" id={cmds} role="listbox" aria-label="Commands">
          {matches.map((x, i) => (
            <button
              key={x.name}
              id={`${cmds}-${i}`}
              type="button"
              role="option"
              tabIndex={-1}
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
        <div className="cmds" id={cmds} role="listbox" aria-label={list.title}>
          <p className="note">{list.title}</p>
          {list.choices.map((x, i) => (
            <button key={x.value} id={`${cmds}-${i}`} type="button" role="option" tabIndex={-1} aria-selected={i === at} onMouseDown={(e) => e.preventDefault()} onClick={() => choice(i)}>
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
        {props.files && (
          <label className="ui-icon-button add-file" title={imageRefusal(model, c) ?? 'Add images. You can also paste them or drop them here.'}>
            <Icon name="plus" />
            <input
              type="file"
              multiple
              accept="image/png,image/jpeg,image/gif,image/webp"
              aria-label="Add images"
              disabled={c.openElsewhere}
              onChange={(e) => {
                add([...(e.target.files ?? [])]);
                e.target.value = '';
              }}
            />
          </label>
        )}
        <Textarea
          ref={box}
          rows={1}
          value={draft}
          disabled={c.openElsewhere}
          aria-label={`Message ${c.name}`}
          {...((menu || list) && { role: 'combobox', 'aria-expanded': true, 'aria-autocomplete': 'list' as const, 'aria-controls': cmds, 'aria-activedescendant': options ? `${cmds}-${at}` : undefined })}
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
            // A held Enter sends nothing: it can have begun on the button that put the words here.
            if (e.key === 'Enter' && e.repeat && !e.shiftKey && !e.nativeEvent.isComposing) return e.preventDefault();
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
          <Button disabled={c.openElsewhere}>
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
export function ShellRow({ c, row, run }: { c: Chat; row: Extract<Row, { kind: 'shell' }>; run: Run }) {
  const live = useBeside(c.id).live.shell;
  const runs = !row.end && c.shell?.id === row.id;
  const { end } = row;
  const how = runs ? 'Running.' : !end ? 'It was cut off.' : end.ended ? `${end.ended}.` : end.exitCode ? `Exit code ${end.exitCode}` : end.text ? null : 'No output';
  const text = runs ? (live ?? '').trimEnd().split('\n').slice(-SHELL_LINES).join('\n') : (end?.text ?? '');
  return (
    <div className="row sh">
      <div className="cmd">
        <span>! </span>
        {row.command}
      </div>
      <div className="got">
        {text && <Folded plus id={row.key} text={text} lines={SHELL_LINES} />}
        {how && (
          <p className={end && (end.exitCode || end.ended) ? 'bad' : 'note'}>
            {how} {runs && <EndCommand c={c} run={run} />}
          </p>
        )}
      </div>
    </div>
  );
}

// Esc ends it too, but only while the message box has the keys.
export const EndCommand = ({ c, run }: { c: Chat; run: Run }) => (
  <Button small type="button" title={`End “${c.shell?.command}” and all it started`} onClick={() => void run({ type: 'stop_shell', chatId: c.id }).catch(() => {})}>
    End the command
  </Button>
);

/* ---------- cards ---------- */

interface PermissionProps {
  requestId: string; // of the chat and its request
  tool: string;
  input: unknown;
  of?: number; // so many wait, this one first
  whole?: boolean; // all of it shows from the start: Allow takes a press once its end was in sight
  model?: Model; // names the chats that wait for it
  about?: RequestAbout; // where it runs and what it does: read with it. And why, and for whom
  read?: ReadWith; // what is read with it, when the engine says nothing about it
  onAnswer(allow: boolean): void;
}
// A card for each request: one that was opened must not leave the next one open.
export const PermissionCard = (props: PermissionProps) => <Permission key={props.requestId} {...props} />;

// Allow only for what can be read: it stands there when all of the request does. Else "See what" opens all of it, and Allow
// takes a press once the user has seen its end. The buttons stay in view while the text scrolls.
function Permission({ requestId, tool, input, model, about, read, of = 1, whole: at1, onAnswer }: PermissionProps) {
  const [all, setAll] = useState(!!at1);
  const asked = { tool, input, about: aboutIt({ tool, input, about }) ?? read };
  const says = answersTo(tool);
  const [box, cut] = useCut<HTMLDivElement>(askedText(asked));
  const whole = !isTold(input) || (!cut && !writePreview(tool, input)?.rest.length);
  const reading = useRead(all ? asked : null);
  const card = useRef<HTMLDivElement>(null);
  const open = (on: boolean) => {
    card.current?.focus({ preventScroll: true }); // the button that was pressed goes
    setAll(on);
  };
  useEscape(all && !at1, card, () => setAll(false), true); // back to the short card only
  return (
    <div className="permit" ref={card} tabIndex={-1} role="group" aria-label={`Asks you: wants to ${wantsTo(tool)}`}>
      <div className="ask-top">
        <Chip is="waiting">Asks you</Chip>
        {of > 1 && <small>1 of {of}</small>}
      </div>
      <h3>Wants to {wantsTo(tool)}</h3>
      {about && <Why about={about} />}
      {all ? (
        <WholeRequest className="req all" reading={reading} {...asked} />
      ) : (
        <div className={cut ? 'req short cut' : 'req short'} ref={box}>
          {asked.about && <About about={asked.about} />}
          <ToolInput tool={tool} input={input} />
          <UnderIt tool={tool} input={input} />
        </div>
      )}
      {about && <ForWhom about={about} name={(id) => model?.chat(id)?.name ?? 'a chat that is gone'} />}
      <Actions>
        {all ? (
          <AllowRead reading={reading} tool={tool} input={input} requestKey={requestId} onAllow={() => onAnswer(true)} />
        ) : whole ? (
          <AllowButton input={input} says={says.yes} requestKey={`${requestId} ${askedText(asked)}`} onAllow={() => onAnswer(true)} />
        ) : (
          <Button kind="filled" aria-expanded={false} title={`All that it asks for, and ${says.yes} or ${says.no}`} onClick={() => open(true)}>
            See what
          </Button>
        )}
        <RequestButton requestKey={requestId} onPress={() => onAnswer(false)}>
          {says.no}
        </RequestButton>
        {all && !at1 && <Button onClick={() => open(false)}>Less</Button>}
      </Actions>
    </div>
  );
}

// A question the chat asked the user: pick an option (or several), or write an own answer (here or in the
// message box), or skip it. One that could not be read shows raw, with Skip only: the chat waits for an answer.
// What was picked so far survives the card unmounting (a long transcript draws only the rows in view), his own words a restart too:
// App lets go of them once the engine has the answer.
const choices = new Map<string, Record<number, string[]>>();

interface QuestionProps {
  id: string; // of the chat and its request
  questions: UserQuestion[];
  raw: string | null;
  of?: number; // so many wait, this one first
  field?: boolean; // the text field below takes an own answer to a question that comes alone
  both?: Asked | null; // what is known of building both answers of it: then a row for that stands below them
  atOnce?: boolean; // a press on a choice of a single question is the answer; Answer is there for several and for own words
  onAnswer(answers: Record<string, string> | null): void | Promise<boolean>; // whether the engine took it
}
// A card for each request, wherever it stands: what was picked for one must never be there for the next.
export const QuestionCard = (props: QuestionProps) => <Question key={props.id} {...props} />;

function Question(props: QuestionProps) {
  const { id, questions, raw, of = 1, field, atOnce, both = null, onAnswer } = props;
  const card = useRef<HTMLDivElement>(null);
  const cut = id.indexOf(':');
  const way = useBoth(id.slice(0, cut), id.slice(cut + 1), questions, both, card);
  const shut = !!way.row?.shut;
  const [picked, setPickedState] = useState<Record<number, string[]>>(() => choices.get(id) ?? {});
  const [own, setOwn] = useDraft<Record<number, string>>(ownWords(id.slice(0, id.indexOf(':')), questions), {});
  const setPicked = (f: (p: Record<number, string[]>) => Record<number, string[]>) =>
    setPickedState((p) => {
      const next = f(p);
      choices.set(id, next);
      return next;
    });
  const answerOf = (i: number) => own[i]?.trim() || (picked[i] ?? []).join(', ');
  const ready = questions.length > 0 && questions.every((_, i) => answerOf(i));
  const [shownAt] = useState(Date.now);
  const sent = useRef(false); // a second Return while the engine takes the first sends nothing
  // What he picked goes only when it arrived; App does the same with his own words.
  const send = (answers: Record<string, string> | null) => {
    if (shut || sent.current) return;
    sent.current = true;
    void Promise.resolve(onAnswer(answers))
      .then((ok) => ok && choices.delete(id))
      .finally(() => (sent.current = false));
  };
  const sendAll = () => ready && send(Object.fromEntries(questions.map((q, i) => [q.question, answerOf(i)])));
  const one = questions.length === 1;
  const press = !!atOnce && one && !questions[0]!.multiSelect;
  const [below] = useState(() => !!field && one && !own[0]); // what was typed into its own field stays there
  const pick = (i: number, q: UserQuestion, label: string) => {
    if (Date.now() - shownAt < ALLOW_HOLD_MS) return; // a click for what stood here before
    setPicked((p) => {
      const now = p[i] ?? [];
      const next = q.multiSelect ? (now.includes(label) ? now.filter((l) => l !== label) : [...now, label]) : [label];
      return { ...p, [i]: next };
    });
  };
  return (
    <div className="permit" role="group" aria-label="Question for you" ref={card}>
      <div className="ask-top">
        <Chip is="waiting">Asks you</Chip>
        {one && <small>{questions[0]!.header}</small>}
        {of > 1 && <small>1 of {of}</small>}
      </div>
      <div className="ask-all">
        {questions.map((q, i) => (
          <div key={i} className="q">
            {!one && q.header && <small>{q.header}</small>}
            <h3>{q.question}</h3>
            <div className="opts">
              {way.chooses ? <Ticks way={way} options={q.options} className="opt" /> : q.options.map((o) => {
                const words = (
                  <>
                    {o.label}
                    {o.description && <small>{o.description}</small>}
                  </>
                );
                return press ? (
                  <RequestButton key={o.label} className="opt" requestKey={`${id}:${o.label}`} disabled={shut} onPress={() => send({ [q.question]: o.label })}>
                    {words}
                  </RequestButton>
                ) : (
                  <button key={o.label} type="button" className="opt" aria-pressed={(picked[i] ?? []).includes(o.label)} onClick={() => pick(i, q, o.label)}>
                    {words}
                  </button>
                );
              })}
            </div>
            <BothRow way={way} />
            {!below && (
              <Textarea
                rows={1}
                aria-label="Your own answer"
                placeholder="Or write your own answer"
                value={own[i] ?? ''}
                onChange={(e) => setOwn((x) => ({ ...x, [i]: e.target.value }))}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  if (!e.repeat && own[i]?.trim()) sendAll();
                }}
              />
            )}
          </div>
        ))}
        {!questions.length && (
          <div className="q">
            <h3>It asked a question the app could not read:</h3>
            <pre>{raw ?? 'no details'}</pre>
          </div>
        )}
      </div>
      <Actions>
        {way.chooses ? (
          <BothActs way={way} />
        ) : (
          <>
            {questions.length > 0 && (!press || ready) && (
              <RequestButton requestKey={`${id}:own`} kind="filled" disabled={!ready || shut} onPress={sendAll}>
                Answer
              </RequestButton>
            )}
            <RequestButton requestKey={id} title="Tell the chat you will not answer, so it goes on" disabled={shut} onPress={() => send(null)}>
              Skip
            </RequestButton>
          </>
        )}
      </Actions>
    </div>
  );
}

// A message from another chat, in its account's colour and with its name: first what it wrote for the user, then the
// text, folded when it is long (it is written for the chat, not for the user).
export function FromChat({ model, c, from, text, id, onOpen }: { model: Model; c: Chat; from: Id; text: string; id: string; onOpen(id: Id): void }) {
  const f = model.named(from);
  const a = f && model.accountOf(f);
  const m = useMemo(() => readIncoming(from === 'app' ? appWords(text) : text, f?.name), [text, from, f?.name]);
  return (
    <div className="row in" style={{ '--c': a && accColor(a) } as React.CSSProperties}>
      <div className="who">
        {a && (
          <span className="own" title={a.name}>
            <Mark account={a} />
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
      <Long id={id} height={m.summary ? 80 : 200}>
        <Markdown text={m.text} />
      </Long>
    </div>
  );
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

export const DIFF_LINES = 24;
// What the user unfolded, by id: rows of a long transcript unmount when scrolled away and must come back unfolded.
const unfolded = new Set<string>();
export const isUnfolded = (id: string): boolean => unfolded.has(id);
export const setUnfolded = (id: string, open: boolean): void => void (open ? unfolded.add(id) : unfolded.delete(id));
export function useUnfolded(id: string): [boolean, (open: boolean) => void] {
  const [all, setAll] = useState(() => unfolded.has(id));
  return [
    all,
    (open) => {
      setUnfolded(id, open);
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

// A tool call's input as the user reads it: the command, when that is all that matters of it, else all of it.
export function inputOf(t: ToolCall): string {
  const { command } = readRequest(t.name, t.input);
  if (command !== null) return command;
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
