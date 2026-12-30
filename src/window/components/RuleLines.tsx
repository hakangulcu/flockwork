// The rules as lines of Settings, for the whole app, a project or a task: one sentence each, with what it is set to.
import type { Effort, LimitHandoverMode, RuleSet } from '../../shared/protocol';
import { RANKS_RULE } from '../../shared/ranks';
import { Model } from '../model';
import { PROVIDERS, flipped, inheritedOr, type RuleDraft } from '../ruleDraft';
import { sameScope } from '../state/reducer';
import { Choose, Drop, Switch } from './choose';
import { Own } from './icons';
import { Line } from './line';
import { Button, Check, Field, IconButton, Select, Textarea } from './parts';
import { About, HINT } from '../switches/About';
import { LeftFolders } from '../switches/Setting';
import type { Run } from './chat';

export interface RuleProps {
  model: Model;
  rules: RuleDraft;
  onGo(place: string): void; // to the project or task that has a value of its own
}

const AT_LIMIT: Record<LimitHandoverMode, string> = { off: 'stop', most_weekly: 'go on where most of the week is left', order: 'go on in a fixed order' };
const FORCED = 'The app holds to this.';
const TOLD = 'Chats are told this. That is usually followed, not guaranteed.';

export const quietFor = (m: number): string =>
  m < 60 ? `${m} minutes` : m < 1440 ? (m === 60 ? '1 hour' : `${m / 60} hours`) : m < 10080 ? (m === 1440 ? '1 day' : `${m / 1440} days`) : m === 10080 ? '1 week' : `${m / 10080} weeks`;

// Whose value counts where a project or a task sets none.
const aboveOf = ({ model, rules }: RuleProps): string => (rules.scope.level === 'task' ? (model.project(model.task(rules.scope.taskId)?.projectId)?.name ?? 'the project') : 'the whole app');
const isApp = ({ rules }: RuleProps) => rules.scope.level === 'app';

// The projects and open tasks below this scope that set the same thing themselves: "On in Shop", and the way there.
function Own_({ p, of, says }: { p: RuleProps; of(r: RuleSet): boolean; says?(r: RuleSet): string }) {
  const { model, rules, onGo } = p;
  const at = model.app.rules.flatMap((r) => {
    if (sameScope(r.scope, rules.scope) || !of(r)) return [];
    if (r.scope.level === 'project') {
      const project = isApp(p) ? model.project(r.scope.projectId) : undefined;
      return project ? [{ r, place: `p:${project.id}`, name: project.name }] : [];
    }
    const task = r.scope.level === 'task' ? model.task(r.scope.taskId) : undefined;
    const inside = rules.scope.level === 'app' || (rules.scope.level === 'project' && task?.projectId === rules.scope.projectId);
    return task?.status === 'open' && inside && model.project(task.projectId) ? [{ r, place: `t:${task.id}`, name: task.name }] : [];
  });
  if (!at.length) return null;
  const word = (r: RuleSet) => says?.(r) ?? 'Different';
  const same = at.every((x) => word(x.r) === word(at[0]!.r));
  if (at.length === 1)
    return (
      <Button type="button" className="quiet" data-goes={at[0]!.place} title={`${at[0]!.name} has its own choice: open it`} onClick={() => onGo(at[0]!.place)}>
        <span className="cut">
          {word(at[0]!.r)} in {at[0]!.name}
        </span>
      </Button>
    );
  return (
    <Choose
      quiet
      menu="Where it is different"
      value={undefined}
      shown={`${same ? word(at[0]!.r) : 'Different'} in ${at.length} places`}
      options={at.map((x) => ({ value: x.place, label: x.name, note: says ? word(x.r) : undefined }))}
      onChoose={onGo}
    />
  );
}

// Yes or no. For the whole app a switch, where nothing set means off (nothing: on); below it there is a third way: as above.
function OnOff({ p, field, above, nothing = false }: { p: RuleProps; field: 'mayPublish' | 'localFirst' | 'askOutside' | 'switches'; above: boolean; nothing?: boolean }) {
  const { d, saved, set } = p.rules;
  if (isApp(p)) return <Switch on={d[field] ?? nothing} onSwitch={(on) => set({ [field]: on === (saved[field] ?? nothing) ? (saved[field] ?? null) : on })} />;
  return (
    <Choose
      menu="On or off"
      value={d[field] ?? null}
      shown={d[field] == null ? `${above ? 'on' : 'off'}, as ${aboveOf(p)}` : undefined}
      options={[
        { value: null, label: `as ${aboveOf(p)}`, note: above ? 'on' : 'off' },
        { value: true, label: 'on' },
        { value: false, label: 'off' },
      ]}
      onChoose={(x) => set({ [field]: x })}
    />
  );
}

/* ---------- Limits ---------- */

export function LimitLines(p: RuleProps) {
  const { model, rules } = p;
  const { d, saved, above, taking } = rules;
  const app = isApp(p);
  const mode = d.handover?.mode ?? null;
  const words = (h: RuleSet['handover']) => AT_LIMIT[h?.mode ?? 'off'];
  const names = taking.map((id) => model.account(id).name).join(', ');
  return (
    <>
      <Line
        setting="handover"
        words="When an account is used up, its chats"
        hint={(mode ?? above.handover?.mode ?? 'off') === 'off' ? null : 'To the same provider the whole conversation goes along, to another one a summary.'}
        about="Same provider: the whole conversation goes along, so the other account also gets every file that was read in it. Another provider or a local account: only a summary goes along, so details can get lost."
        error={mode && mode !== 'off' ? null : rules.handoverError}
      >
        <Own_ p={p} of={(r) => r.handover != null} />
        <Choose
          menu="What chats do at a limit"
          value={app ? (mode ?? 'off') : mode}
          shown={!app && mode === null ? `${words(above.handover)}, as ${aboveOf(p)}` : undefined}
          options={[
            ...(app ? [] : [{ value: null, label: `as ${aboveOf(p)}`, note: words(above.handover) }]),
            ...(Object.keys(AT_LIMIT) as LimitHandoverMode[]).map((value) => ({ value, label: AT_LIMIT[value] })),
          ]}
          onChoose={(x) => rules.setMode(x === null || (app && x === 'off' && saved.handover == null) ? '' : x)}
        />
      </Line>
      {mode && mode !== 'off' && (
        <Line
          words={mode === 'order' ? 'These accounts take over, in this order' : 'These accounts may take over'}
          about="A local account takes over only if you tick it here. An account that Permissions does not allow cannot."
          error={rules.handoverError}
        >
          <Drop shown={names || 'no account'}>
            {() => <TakeOver p={p} mode={mode} />}
          </Drop>
        </Line>
      )}
      <Line
        setting="localFirst"
        words="Small jobs try a model on this Mac first"
        hint="Jobs of one to three files. After two failed checks a frontier model does them."
        about={`For jobs of one to three files with a check or a line quote. After two failed checks a chat goes back to a frontier model. ${RANKS_RULE}`}
      >
        <Own_ p={p} of={(r) => r.localFirst != null} says={(r) => (r.localFirst ? 'On' : 'Off')} />
        <OnOff p={p} field="localFirst" above={above.localFirst} />
      </Line>
    </>
  );
}

function TakeOver({ p: { model, rules }, mode }: { p: RuleProps; mode: LimitHandoverMode }) {
  const { d, set, taking, blocked } = rules;
  const put = (accounts: string[]) => set({ handover: { ...d.handover!, accounts } });
  const order = mode === 'order';
  const list = order ? [...taking.flatMap((id) => model.accounts.filter((a) => a.id === id)), ...model.accounts.filter((a) => !taking.includes(a.id))] : model.accounts;
  return (
    <div className="pick-checks" role="group" aria-label="Accounts that may take over">
      {list.map((a) => {
        const no = blocked(a);
        const at = taking.indexOf(a.id);
        const picked = !no && at >= 0;
        const move = (by: number) => {
          const next = [...taking];
          [next[at], next[at + by]] = [next[at + by]!, next[at]!];
          put(next);
        };
        return (
          <div key={a.id}>
            <Check title={no ?? undefined} disabled={!!no} checked={picked} onChange={() => put(picked ? taking.filter((id) => id !== a.id) : [...taking, a.id])}>
              <Own account={a} full />
              {no && <small>not allowed</small>}
            </Check>
            {order && picked && (
              <>
                <IconButton small icon="up" type="button" disabled={at === 0} label={`Move ${a.name} up`} onClick={() => move(-1)} />
                <IconButton small icon="down" type="button" disabled={at === taking.length - 1} label={`Move ${a.name} down`} onClick={() => move(1)} />
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

/* ---------- Permissions ---------- */

export function AllowedAccounts(p: RuleProps) {
  const { model, rules } = p;
  const { d, set, above } = rules;
  const all = model.accounts.map((a) => a.id);
  const app = isApp(p);
  const names = (ids: string[]) => model.accounts.filter((a) => ids.includes(a.id)).map((a) => a.name).join(', ') || 'no account';
  const start = inheritedOr(above.accounts, all);
  const upper = above.accounts ? names(above.accounts.ids) : 'every account';
  return (
    <Line setting="allowedAccounts" words="Chats may use" about={FORCED}>
      <Own_ p={p} of={(r) => r.allowedAccounts !== null} />
      <Drop shown={d.allowedAccounts ? names(d.allowedAccounts) : app ? 'every account' : `${upper}, as ${aboveOf(p)}`}>
        {() => (
          <div className="pick-checks" role="group" aria-label="Accounts that chats may use">
            <Check checked={d.allowedAccounts === null} onChange={(e) => set({ allowedAccounts: e.target.checked ? null : start })}>
              {app ? 'Every account, also new ones' : `As ${aboveOf(p)}`}
            </Check>
            <hr />
            {model.accounts.map((a) => (
              <Check key={a.id} checked={(d.allowedAccounts ?? start).includes(a.id)} onChange={() => set({ allowedAccounts: flipped(d.allowedAccounts, above.accounts, all, a.id) })}>
                <Own account={a} full />
              </Check>
            ))}
          </div>
        )}
      </Drop>
    </Line>
  );
}

export function AllowedProviders(p: RuleProps) {
  const { model, rules } = p;
  const { d, set, above } = rules;
  // Only the providers the user has accounts for, and any a rule that counts here already names.
  const providers = PROVIDERS.filter((x) => model.accounts.some((a) => a.provider === x.id) || (d.allowedProviders ?? above.providers?.ids)?.includes(x.id));
  const all = providers.map((x) => x.id);
  const app = isApp(p);
  const names = (ids: string[]) => PROVIDERS.filter((x) => ids.includes(x.id)).map((x) => x.name).join(', ') || 'none';
  const start = inheritedOr(above.providers, all);
  const upper = above.providers ? names(above.providers.ids) : 'every provider';
  return (
    <Line setting="allowedProviders" words="Chats may run on" about={`${FORCED} An account must be allowed above too.`}>
      <Own_ p={p} of={(r) => r.allowedProviders !== null} />
      <Drop shown={d.allowedProviders ? names(d.allowedProviders) : app ? 'every provider' : `${upper}, as ${aboveOf(p)}`}>
        {() => (
          <div className="pick-checks" role="group" aria-label="Providers that chats may use">
            <Check checked={d.allowedProviders === null} onChange={(e) => set({ allowedProviders: e.target.checked ? null : start })}>
              {app ? 'Every provider' : `As ${aboveOf(p)}`}
            </Check>
            <hr />
            {providers.map((x) => (
              <Check key={x.id} checked={(d.allowedProviders ?? start).includes(x.id)} onChange={() => set({ allowedProviders: flipped(d.allowedProviders, above.providers, all, x.id) })}>
                {x.name}
              </Check>
            ))}
          </div>
        )}
      </Drop>
    </Line>
  );
}

export function MayPublish(p: RuleProps) {
  const { model, rules } = p;
  const inherited = [{ level: 'app' as const }, ...(rules.scope.level === 'task' ? [{ level: 'project' as const, projectId: model.task(rules.scope.taskId)?.projectId ?? '' }] : [])]
    .map((scope) => model.app.rules.find((r) => sameScope(r.scope, scope))?.mayPublish)
    .reduce((up, x) => x ?? up, false);
  return (
    <Line
      setting="mayPublish"
      words="Chats may push their branch and open its pull request"
      hint="Nobody but you merges. Off is no lock: the app cannot stop a push in a shell."
      about="Chats are told this as your word: only the chat that writes a branch's code pushes, and nobody but you merges. Off is not a lock, because the app cannot stop a push in a shell."
    >
      <Own_ p={p} of={(r) => r.mayPublish !== null} says={(r) => (r.mayPublish ? 'On' : 'Off')} />
      <OnOff p={p} field="mayPublish" above={inherited === true} />
    </Line>
  );
}

export function AskOutside(p: RuleProps) {
  return (
    <Line
      setting="askOutside"
      words="Ask me before text from outside gives another chat work"
      about="A web page or a mail can hold words that are meant as orders. A chat that has read one then waits for your answer before it gives another chat work; your answer holds until you give it a new order. Without this, the other chat is only told where the words may come from. The app goes by the tools and commands a chat uses, so it does not see every way in."
    >
      <Own_ p={p} of={(r) => r.askOutside != null} says={(r) => (r.askOutside ? 'On' : 'Off')} />
      <OnOff p={p} field="askOutside" above={p.rules.above.askOutside} />
    </Line>
  );
}

export function Switches({ run, ...p }: RuleProps & { run: Run }) {
  return (
    <Line
      setting="switches"
      words="Switches"
      hint={HINT}
      about={<About />}
      below={<LeftFolders model={p.model} rules={p.rules} run={run} />}
    >
      <Own_ p={p} of={(r) => r.switches != null} says={(r) => (r.switches ? 'On' : 'Off')} />
      <OnOff p={p} field="switches" above={p.rules.above.switches} nothing />
    </Line>
  );
}

/* ---------- Chats ---------- */

export function StartsOn(p: RuleProps) {
  const { model, rules } = p;
  const { d, set, above } = rules;
  const app = isApp(p);
  const acc = d.defaults.accountId ? model.account(d.defaults.accountId) : undefined;
  const models = acc?.models ?? [];
  const efforts = models.find((m) => m.id === d.defaults.model)?.efforts ?? ['low', 'medium', 'high', 'xhigh', 'max'];
  const words = (x: { accountId: string | null; model: string | null; effort: string | null }) => {
    const a = x.accountId ? model.account(x.accountId) : undefined;
    return [a?.name, x.model && (a?.models.find((m) => m.id === x.model)?.label ?? x.model), x.effort && `${x.effort} effort`].filter(Boolean).join(', ');
  };
  const own = words(d.defaults);
  const none = app ? 'No fixed choice' : `As ${aboveOf(p)}`;
  return (
    <Line
      setting="defaults"
      words="A new chat starts on"
      hint="New chat offers this first, and you can choose another one there."
      about="New chat offers this first, and you can choose another one there. The effort is also the most that a chat can give to a chat it opens."
    >
      <Own_ p={p} of={(r) => !!(r.defaults.accountId || r.defaults.model || r.defaults.effort)} />
      <Drop shown={own || (app ? 'your first account' : `${words(above) || 'no fixed choice'}, as ${aboveOf(p)}`)}>
        {() => (
          <div className="pick-form">
            <Field>
              Account
              <Select autoFocus value={d.defaults.accountId ?? ''} onChange={(e) => set({ defaults: { accountId: e.target.value || null, model: null, effort: d.defaults.effort } })}>
                <option value="">{none}</option>
                {model.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field>
              Model
              <Select value={d.defaults.model ?? ''} disabled={!acc} onChange={(e) => set({ defaults: { ...d.defaults, model: e.target.value || null } })}>
                <option value="">{acc ? 'No fixed choice' : 'Choose an account first'}</option>
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field>
              Effort
              <Select value={d.defaults.effort ?? ''} onChange={(e) => set({ defaults: { ...d.defaults, effort: (e.target.value || null) as Effort | null } })}>
                <option value="">{none}</option>
                {efforts.map((x) => (
                  <option key={x} value={x}>
                    {x}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        )}
      </Drop>
    </Line>
  );
}

export function UsedAgain(p: RuleProps) {
  const { d, set, above } = p.rules;
  const app = isApp(p);
  const words = (m: number | null) => (m === null ? 'any time' : `at most ${quietFor(m)}`);
  const minutes = [...new Set([30, 60, 240, 1440, 10080, ...(d.maxChatAgeMinutes ? [d.maxChatAgeMinutes] : [])])].sort((x, y) => x - y);
  return (
    <Line setting="maxChatAgeMinutes" words="A chat can be used again after it was quiet for" hint="Quiet for longer, it gets no work from other chats. You still can use it." about={`${FORCED} Other chats do not see one that was quiet for longer, so they give it no work. You still can.`}>
      <Own_ p={p} of={(r) => r.maxChatAgeMinutes !== null} />
      <Choose
        menu="How long"
        value={d.maxChatAgeMinutes}
        shown={!app && d.maxChatAgeMinutes === null ? `${words(above.maxChatAgeMinutes)}, as ${aboveOf(p)}` : undefined}
        options={[{ value: null, label: app ? 'any time' : `as ${aboveOf(p)}`, note: app ? undefined : words(above.maxChatAgeMinutes) }, ...minutes.map((m) => ({ value: m, label: words(m) }))]}
        onChoose={(m) => set({ maxChatAgeMinutes: m })}
      />
    </Line>
  );
}

export function Instructions({ open, onOpen, ...p }: RuleProps & { open: boolean; onOpen(open: boolean): void }) {
  const { model, rules } = p;
  const { d, set } = rules;
  const several = new Set(model.accounts.map((a) => a.provider)).size > 1;
  return (
    <Line
      setting="text"
      words={isApp(p) ? 'Every chat gets these instructions' : `Every chat here gets these instructions, besides those of ${aboveOf(p)}`}
      hint={TOLD}
      about={`${TOLD} They go only to chats that this app opens: your CLAUDE.md, your Gemini settings and the chats in your terminals stay as they are.`}
      below={
        open && (
          <Textarea
            autoFocus
            rows={4}
            aria-label="Instructions"
            value={d.text}
            placeholder={several ? 'No Gemini in this branch. Keep answers short.' : 'Keep answers short. Run the tests before you finish.'}
            onChange={(e) => set({ text: e.target.value })}
          />
        )
      }
    >
      <Own_ p={p} of={(r) => !!r.text.trim()} says={() => 'More'} />
      <Button type="button" aria-expanded={open} onClick={() => onOpen(!open)}>
        {open ? 'Close' : d.text.trim() ? 'Edit' : 'Write some'}
      </Button>
    </Line>
  );
}
