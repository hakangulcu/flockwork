// The parts every screen is put together from. Their look is in parts.css, in the named values of look.css; ?parts in the
// demo shows them all. A part takes what its HTML element takes (title, disabled, onClick, ref …) besides what is listed.
// Beside the main button of a group stand text buttons: one `filled` per group.
import { useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type ComponentPropsWithRef, type ReactNode, type Ref } from 'react';
import type { Account } from '../../shared/protocol';
import { useEscape } from '../escape';
import { focusBack } from '../focus';
import type { Shape } from '../model';
import { Icon, Mark, accColor, type IconName } from './icons';

const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(' ');

/* ---------- buttons ---------- */

export type ButtonKind = 'filled' | 'text' | 'danger'; // danger: filled too, for what cannot be undone
export type ButtonProps = ComponentPropsWithRef<'button'> & { kind?: ButtonKind; small?: boolean };

export function Button({ kind = 'text', small, className, ...rest }: ButtonProps) {
  return <button className={cx('ui-button', kind, small && 'small', className)} {...rest} />;
}

// `label` is what a screen reader says and, without a title, what shows on hover.
export function IconButton({ icon, label, small, className, ...rest }: Omit<ComponentPropsWithRef<'button'>, 'children'> & { icon: IconName; label: string; small?: boolean }) {
  return (
    <button className={cx('ui-icon-button', small && 'small', className)} aria-label={label} title={label} {...rest}>
      <Icon name={icon} />
    </button>
  );
}

// Buttons in a row. `end`: at the right, as in a dialog.
export function Actions({ end, className, ...rest }: ComponentPropsWithRef<'div'> & { end?: boolean }) {
  return <div className={cx('ui-actions', end && 'end', className)} {...rest} />;
}

/* ---------- fields ---------- */

// Its name, then the control, then perhaps a <small> line: <Field>Effort<Select …/></Field>
export function Field({ className, ...rest }: ComponentPropsWithRef<'label'>) {
  return <label className={cx('ui-field', className)} {...rest} />;
}
export function Input({ className, ...rest }: ComponentPropsWithRef<'input'>) {
  return <input className={cx('ui-input', className)} {...rest} />;
}
export function Textarea({ className, ...rest }: ComponentPropsWithRef<'textarea'>) {
  return <textarea className={cx('ui-input', className)} {...rest} />;
}
export function Select({ className, ...rest }: ComponentPropsWithRef<'select'>) {
  return (
    <span className={cx('ui-select', className)}>
      <select className="ui-input" {...rest} />
      <Icon name="down" />
    </span>
  );
}
// The children stand beside the box: words, and perhaps a <small> line that explains them.
export function Check({ children, className, title, ...rest }: Omit<ComponentPropsWithRef<'input'>, 'type'>) {
  return (
    <label className={cx('ui-check', className)} title={title}>
      <input type="checkbox" {...rest} />
      <span>{children}</span>
    </label>
  );
}

// One of a few, all in sight.
export function Segments<T extends string | boolean>({ label, value, options, onChoose, className }: {
  label: string;
  value: T | null;
  options: readonly { value: T; label: ReactNode; title?: string; disabled?: boolean }[];
  onChoose(value: NoInfer<T>): void;
  className?: string; // on-back: it stands on the window itself, not on an area
}) {
  return (
    <div className={cx('ui-segments', className)} role="group" aria-label={label}>
      {options.map((o) => (
        <button key={String(o.value)} type="button" aria-pressed={value === o.value} title={o.title} disabled={o.disabled} onClick={() => onChoose(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/* ---------- what opens under a button ---------- */

// Something that a button opens and that a click elsewhere or Escape shuts. `ref` goes on what holds both.
export function useDrop<E extends HTMLElement = HTMLDivElement>() {
  const ref = useRef<E>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => ref.current?.contains(e.target as Node) || setOpen(false);
    document.addEventListener('mousedown', down);
    return () => document.removeEventListener('mousedown', down);
  }, [open]);
  useEscape(open, ref, () => {
    setOpen(false);
    ref.current?.querySelector('button')?.focus();
  });
  return { ref, open, setOpen };
}

export type MenuItem = { label: string; keys?: string; title?: string; disabled?: boolean; onPick(): void } | 'line';

// The arrow keys walk through a menu.
const step = (list: HTMLElement | null) => (e: React.KeyboardEvent) => {
  const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  const all = [...(list?.querySelectorAll<HTMLElement>('button:enabled') ?? [])];
  if (!by || !all.length) return;
  e.preventDefault();
  e.stopPropagation();
  const at = all.indexOf(document.activeElement as HTMLElement);
  all[at < 0 ? (by > 0 ? 0 : all.length - 1) : (at + by + all.length) % all.length]!.focus();
};

function MenuList({ label, items, onPicked, ...rest }: { label: string; items: readonly MenuItem[]; onPicked(): void } & ComponentPropsWithRef<'div'>) {
  // While it is open its lines never move: one that is gone stays in its place, greyed, and a new one comes the next time.
  const [first] = useState(items);
  const lines = first.map((x) => (x === 'line' ? x : (items.find((y): y is Exclude<MenuItem, 'line'> => y !== 'line' && y.label === x.label) ?? { ...x, disabled: true })));
  return (
    <div className="ui-menu" role="menu" aria-label={label} {...rest}>
      {lines.map((x, i) =>
        x === 'line' ? (
          <hr key={i} />
        ) : (
          <button
            key={x.label}
            type="button"
            role="menuitem"
            title={x.title}
            disabled={x.disabled}
            onClick={() => {
              onPicked();
              x.onPick();
            }}
          >
            <span>{x.label}</span>
            {x.keys && <kbd>{x.keys}</kbd>}
          </button>
        ),
      )}
    </div>
  );
}

// A button with a menu under it. With an icon it is an icon button, and `label` is its name. The menu ends where the button
// ends; `start`: it starts where the button starts, for one at the left.
export function MenuButton({ label, icon, items, kind, title, start }: { label: string; icon?: IconName; items: readonly MenuItem[]; kind?: ButtonKind; title?: string; start?: boolean }) {
  const { ref, open, setOpen } = useDrop();
  const list = useRef<HTMLDivElement>(null);
  const button = { 'aria-haspopup': 'menu', 'aria-expanded': open, title: title ?? label, onClick: () => setOpen(!open) } as const;
  return (
    <div className={cx('ui-drop', start && 'start')} ref={ref} onKeyDown={open ? (e) => step(list.current)(e) : undefined}>
      {icon ? (
        <IconButton icon={icon} label={label} {...button} />
      ) : (
        <Button kind={kind} {...button}>
          {label}
          <Icon name="down" />
        </Button>
      )}
      {open && <MenuList label={label} items={items} ref={list} onPicked={() => {
        setOpen(false);
        ref.current?.querySelector('button')?.focus(); // what is picked may take the focus from here, and gives it back to here
      }} />}
    </div>
  );
}

// The same menu at a point of the window, as after a right click. back: it was shut with Escape.
export function Menu({ label, items, at, onClose }: { label: string; items: readonly MenuItem[]; at: { x: number; y: number }; onClose(back: boolean): void }) {
  const list = useRef<HTMLDivElement>(null);
  const from = useRef(globalThis.document?.activeElement); // before the first entry takes the keys
  const close = useRef(onClose);
  close.current = (back) => {
    if (back && from.current instanceof HTMLElement) from.current.focus({ preventScroll: true });
    onClose(back);
  };
  useLayoutEffect(() => {
    const el = list.current!;
    // Under and right of the point, unless the window ends there.
    el.style.left = `${Math.max(8, Math.min(at.x, innerWidth - el.offsetWidth - 8))}px`;
    el.style.top = `${Math.max(8, Math.min(at.y, innerHeight - el.offsetHeight - 8))}px`;
    el.querySelector<HTMLElement>('button:enabled')?.focus();
    const down = (e: Event) => el.contains(e.target as Node) || close.current(false);
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      e.preventDefault();
      e.stopPropagation(); // shuts this only
      close.current(true);
    };
    document.addEventListener('mousedown', down);
    document.addEventListener('wheel', down);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('wheel', down);
      document.removeEventListener('keydown', key, true);
    };
  }, [at]);
  useEscape(true, list, () => close.current(true));
  return <MenuList label={label} items={items} ref={list} style={{ position: 'fixed', right: 'auto' }} onPicked={() => {
    if (from.current instanceof HTMLElement) from.current.focus({ preventScroll: true });
    onClose(false);
  }} onKeyDown={(e) => step(list.current)(e)} onClick={(e) => e.stopPropagation()} />;
}

/* ---------- state, number, account ---------- */

// says: no word stands beside it, so a screen reader reads its title.
// The sign of a state: model.outcome(c).is, model.dot(c), taskSummary(…).dot, agentDot(a). Its word stands beside it, or is its title.
export function Sign({ is, title, says }: { is: Shape; title?: string; says?: boolean }) {
  return <i className={'ui-sign ' + is} title={title} {...(says && title && { role: 'img', 'aria-label': title })} />;
}
export function Word({ is, children }: { is: Shape; children: ReactNode }) {
  return <span className={'ui-word ' + is}>{children}</span>;
}

const TONES: Partial<Record<Shape, 'working' | 'needs' | 'stuck'>> = { starting: 'working', working: 'working', waiting: 'needs', limit: 'stuck', crashed: 'stuck', problem: 'stuck' };

// says: it is a bare number or a mark, and a screen reader reads its title instead.
// A state with its sign and word (`is`), a number that asks for attention (`tone`), or, with neither, a plain fact.
export function Chip({ is, tone, small, title, says, className, children }: { is?: Shape; tone?: 'working' | 'needs' | 'stuck'; small?: boolean; title?: string; says?: boolean; className?: string; children: ReactNode }) {
  return (
    <span className={cx('ui-chip', tone ?? (is && TONES[is]), small && 'small', className)} title={title} {...(says && { role: 'img', 'aria-label': title })}>
      {is && <Sign is={is} />}
      {children}
    </span>
  );
}

// An account by its icon alone, its name on hover. `tile`: on a square of its colour, with room for a state at the corner.
export function AccountIcon({ account, tile, state }: { account: Pick<Account, 'name' | 'look'>; tile?: boolean; state?: Shape }) {
  return (
    <span className={cx('ui-account', tile && 'tile')} role="img" aria-label={account.name} title={account.name} style={{ '--c': accColor(account) } as React.CSSProperties}>
      <Mark account={account} />
      {state && <Sign is={state} />}
    </span>
  );
}

/* ---------- surfaces ---------- */

// A part of a screen with a title. `end`: at the right of the title, such as a state or a button.
export function Area({ title, end, className, children, ...rest }: Omit<ComponentPropsWithRef<'section'>, 'title'> & { title?: ReactNode; end?: ReactNode }) {
  const id = useId();
  return (
    <section className={cx('ui-area', className)} aria-labelledby={title ? id : undefined} {...rest}>
      {(title || end) && (
        <header>
          <h2 id={id}>{title}</h2>
          {end}
        </header>
      )}
      {children}
    </section>
  );
}

// One thing on an area. quiet: it is over; picked: it is the one shown elsewhere.
export function Card({ quiet, picked, className, ...rest }: ComponentPropsWithRef<'div'> & { quiet?: boolean; picked?: boolean }) {
  return <div className={cx('ui-card', quiet && 'quiet', picked && 'picked', className)} {...rest} />;
}

// One of a list. A click on it does `onOpen`; `end` holds what else one can do with it.
export function Row({ lead, name, children, end, title, picked, onOpen }: { lead?: ReactNode; name: ReactNode; children?: ReactNode; end?: ReactNode; title?: string; picked?: boolean; onOpen?(): void }) {
  const main = (
    <>
      {lead}
      <b>{name}</b>
      <span>{children}</span>
    </>
  );
  return (
    <div className={cx('ui-row', onOpen && 'act', picked && 'picked')}>
      {onOpen ? (
        <button type="button" className="ui-row-main" title={title} aria-pressed={picked} onClick={onOpen}>
          {main}
        </button>
      ) : (
        <div className="ui-row-main" title={title}>
          {main}
        </div>
      )}
      {end}
    </div>
  );
}

// The open dialogs, the one on top last. An open one takes all presses and keys, wherever it is drawn: while the small window
// shows they are put away, and come back as they were, with the keys where he had them.
const open: HTMLDialogElement[] = [];
let away: { all: HTMLDialogElement[]; keys: Element | null; caret: [number | null, number | null] | null } | null = null;
export function putDialogsAway(): void {
  const keys = document.activeElement;
  const field = keys instanceof HTMLTextAreaElement || (keys instanceof HTMLInputElement && keys.selectionStart !== null);
  away ??= { all: open.filter((d) => d.open), keys, caret: field ? [keys.selectionStart, keys.selectionEnd] : null };
  for (const d of away.all.toReversed()) d.close();
}
export function bringDialogsBack(): void {
  const { all, keys, caret } = away ?? { all: [], keys: null, caret: null };
  away = null;
  for (const d of all) if (!d.open) d.showModal();
  if (!(keys instanceof HTMLElement) || !all.at(-1)?.contains(keys)) return;
  keys.focus({ preventScroll: true });
  if (caret) (keys as HTMLTextAreaElement).setSelectionRange(...caret);
}

// Over the window until it is shut: with Escape, its cross, or ref.current.close(). `onClose` comes after each.
export function Dialog({ ref, title, wide, className, onClose, children, ...rest }: Omit<ComponentPropsWithRef<'dialog'>, 'title' | 'onClose' | 'ref'> & {
  ref?: Ref<HTMLDialogElement>;
  title?: ReactNode; // without one it draws its own head
  wide?: boolean;
  onClose(): void;
}) {
  const own = useRef<HTMLDialogElement>(null);
  const from = useRef(globalThis.document?.activeElement); // asked before autoFocus: the browser would come back to a field of the dialog itself
  useImperativeHandle(ref, () => own.current!, []);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const d = own.current!;
    open.push(d);
    if (away) away.all.push(d);
    else if (!d.open) d.showModal();
    // Ready to be filled in: the first control below the head, not the cross in it.
    if (d.querySelector(':scope>header')) [...d.querySelectorAll<HTMLElement>(':is(input,select,textarea,button):enabled')].find((x) => !x.closest('header'))?.focus();
    const shut = () => d.open || away?.all.includes(d) || close.current(); // the event comes a little after, when it may be back already
    d.addEventListener('close', shut);
    return () => {
      d.removeEventListener('close', shut);
      for (const list of [open, away?.all ?? []]) if (list.includes(d)) list.splice(list.indexOf(d), 1);
      focusBack(from.current);
    };
  }, []);
  const id = useId();
  return (
    <dialog ref={own} className={cx('ui-dialog', wide && 'wide', className)} aria-labelledby={title ? id : undefined} {...rest}>
      {title && (
        <header>
          <h2 id={id}>{title}</h2>
          <IconButton type="button" icon="close" label="Close" onClick={() => own.current?.close()} />
        </header>
      )}
      {children}
    </dialog>
  );
}

// Where there is nothing: what that means, and what to do next. `actions`: buttons.
export function Empty({ title, actions, children, ...rest }: Omit<ComponentPropsWithRef<'div'>, 'title'> & { title?: string; actions?: ReactNode }) {
  return (
    <div className="ui-empty" {...rest}>
      {title && <h2>{title}</h2>}
      {typeof children === 'string' ? <p>{children}</p> : children}
      {actions && <Actions>{actions}</Actions>}
    </div>
  );
}

// A line with something the user should know, above what it is about. `actions`: buttons at its end.
export function MessageBar({ tone, actions, onDismiss, className, children, ...rest }: ComponentPropsWithRef<'div'> & { tone?: 'needs' | 'stuck'; actions?: ReactNode; onDismiss?(): void }) {
  return (
    <div className={cx('ui-bar', tone, className)} role="status" {...rest}>
      {tone && <Sign is={tone === 'needs' ? 'waiting' : 'crashed'} />}
      <div>{children}</div>
      {actions && <Actions end>{actions}</Actions>}
      {onDismiss && <IconButton type="button" small icon="close" label="Dismiss" onClick={onDismiss} />}
    </div>
  );
}

/* ---------- agents ---------- */

export interface Dot {
  id: string;
  state: 'working' | 'done' | 'failed';
  name: string; // what a screen reader says
}

// Many agents, a dot each. With `onPick` each is a button: Tab goes to one of them, the arrow keys go on from there, and
// `onPoint` tells which one the mouse or the keyboard is on.
export function Dots({ dots, cols = 12, pitch = 12, onPick, onPoint }: { dots: readonly Dot[]; cols?: number; pitch?: number; onPick?(id: string, e: React.MouseEvent): void; onPoint?(id: string | null): void }) {
  const box = useRef<HTMLDivElement>(null);
  const [stop, setStop] = useState(0);
  const go = useCallback(
    (e: React.KeyboardEvent) => {
      const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols, Home: -Infinity, End: Infinity }[e.key];
      if (by === undefined) return;
      e.preventDefault();
      e.stopPropagation();
      const next = Math.max(0, Math.min(dots.length - 1, stop + by));
      setStop(next);
      (box.current?.children[next] as HTMLElement | undefined)?.focus();
    },
    [cols, dots.length, stop],
  );
  const style = { '--p': `${pitch}px`, '--cols': cols } as React.CSSProperties;
  if (!onPick)
    return (
      <div className="ui-dots" style={style} role="img" aria-label={`${dots.length} ${dots.length === 1 ? 'agent' : 'agents'}`}>
        {dots.map((d) => (
          <i key={d.id} className={d.state} />
        ))}
      </div>
    );
  return (
    <div ref={box} className="ui-dots" style={style} role="group" aria-label="Agents: the arrow keys go from one to the next" onKeyDown={go} onMouseLeave={() => onPoint?.(null)} onBlur={() => onPoint?.(null)}>
      {dots.map((d, i) => (
        <button
          key={d.id}
          type="button"
          className={d.state}
          tabIndex={i === Math.min(stop, dots.length - 1) ? 0 : -1}
          aria-label={d.name}
          onMouseEnter={() => onPoint?.(d.id)}
          onFocus={() => {
            onPoint?.(d.id);
            setStop(i);
          }}
          onClick={(e) => onPick(d.id, e)}
        />
      ))}
    </div>
  );
}
