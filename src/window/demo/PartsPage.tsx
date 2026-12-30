// ?parts in the demo: every part of components/parts.tsx, dark and light side by side, to check them at one look.
import { useRef, useState } from 'react';
import type { Account } from '../../shared/protocol';
import { AccountIcon, Actions, Area, Button, Card, Check, Chip, Dialog, Dots, Empty, Field, IconButton, Input, MenuButton, MessageBar, Row, Segments, Select, Sign, Textarea, Word, type Dot } from '../components/parts';
import { Choose, Switch } from '../components/choose';
import { COLORS, COLOR_WORDS, SIGNS, type Shape } from '../model';
import './parts-page.css';

const acc = (name: string, color: Account['look']['color'], icon: Account['look']['icon']) => ({ name, look: { color, icon } });
const WORK = acc('Claude Work', 'blue', 'briefcase');
const PERSONAL = acc('Claude Personal', 'orange', 'person');
const GEMINI = acc('Gemini', 'green', 'star');
const ICONS: Account['look']['icon'][] = ['briefcase', 'person', 'star', 'server', 'circle', 'diamond'];
const AGENTS: Dot[] = Array.from({ length: 38 }, (_, i) => ({ id: String(i), state: [12, 21].includes(i) ? 'failed' : i % 7 === 3 ? 'done' : 'working', name: `Agent ${i + 1}` }));

export function PartsPage() {
  return (
    <main className="parts-page">
      {(['dark', 'light'] as const).map((look) => (
        <div key={look} className="parts-look" style={{ colorScheme: look }}>
          <h1>{look === 'dark' ? 'Dark' : 'Light'}</h1>
          <Parts />
        </div>
      ))}
    </main>
  );
}

function Parts() {
  const [tab, setTab] = useState('terminal');
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<string | null>(null);
  const [wide, setWide] = useState(true);
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <Area title="Buttons">
        <Actions>
          <Button kind="filled">Stop and go on</Button>
          <Button>Look</Button>
          <Button disabled>Not now</Button>
        </Actions>
        <Actions>
          <Button kind="danger">Remove project</Button>
          <Button kind="filled" disabled>
            Saving…
          </Button>
          <IconButton icon="close" label="Close" />
          <IconButton icon="chevron" label="Unfold" aria-expanded />
        </Actions>
        <Actions>
          <Button small kind="filled">
            Allow
          </Button>
          <Button small>Deny</Button>
          <IconButton small icon="close" label="Dismiss" />
        </Actions>
      </Area>

      <Area title="Menus and choices">
        <Actions>
          <MenuButton
            start
            label="New"
            kind="filled"
            items={[
              { label: 'New chat', keys: '⌘N', onPick() {} },
              { label: 'New task', onPick() {} },
              'line',
              { label: 'New project', disabled: true, onPick() {} },
            ]}
          />
          <MenuButton label="More actions" icon="more" items={[{ label: 'Rules', onPick() {} }]} />
        </Actions>
        <Segments label="Show as" value={tab} onChoose={setTab} options={[{ value: 'chat', label: 'Chat' }, { value: 'terminal', label: 'Terminal' }, { value: 'agents', label: 'Agents', disabled: true }]} />
      </Area>

      <Area title="Sentences that end in a choice">
        <Actions>
          Small jobs try a model on this Mac first <Switch label="On" on={wide} onSwitch={setWide} /> <Switch label="Off" on={!wide} onSwitch={(on) => setWide(!on)} /> <Switch label="Not now" on disabled onSwitch={() => {}} />
        </Actions>
        <Actions>
          Works on{' '}
          <Choose
            start
            menu="Accounts"
            label="Account"
            value={tab}
            shown={tab === 'terminal' ? 'Claude Work' : 'Gemini'}
            options={[
              { value: 'terminal', label: 'Claude Work', lead: <AccountIcon account={WORK} />, note: 'Used up until 00:10' },
              { value: 'messages', label: 'Gemini', lead: <AccountIcon account={GEMINI} />, line: true },
            ]}
            onChoose={setTab}
          />
        </Actions>
      </Area>

      <Area title="Fields">
        <div className="parts-two">
          <Field>
            Name
            <Input placeholder="Codebase questions" />
          </Field>
          <Field>
            Model
            <Select defaultValue="opus">
              <option value="opus">Opus 5.6</option>
              <option value="sonnet">Sonnet 5.5</option>
            </Select>
          </Field>
          <Field>
            Effort
            <Select disabled>
              <option>Not offered</option>
            </Select>
            <small>This model has one effort only.</small>
          </Field>
          <Field>
            First message
            <Textarea placeholder="Optional" />
          </Field>
        </div>
        <Check checked={wide} onChange={(e) => setWide(e.target.checked)}>
          Answers for the code
          <small>The one chat that writes code in this branch.</small>
        </Check>
      </Area>

      <Area title="State">
        <div className="parts-wrap">
          {[...new Map(Object.values(SIGNS).map((s) => [s.dot, s.word])).entries()].map(([dot, word]: [Shape, string]) => (
            <span key={dot} className="parts-pair">
              <Sign is={dot} />
              <Word is={dot}>{word}</Word>
            </span>
          ))}
        </div>
        <div className="parts-wrap">
          <Chip is="crashed">Failed</Chip>
          <Chip is="waiting">Asks you</Chip>
          <Chip is="working">Working</Chip>
          <Chip is="done">Done</Chip>
          <Chip>main</Chip>
          <Chip small tone="needs">
            3
          </Chip>
          <Chip small tone="stuck">
            1
          </Chip>
          <Chip small>reads only</Chip>
        </div>
      </Area>

      <Area title="Accounts">
        <div className="parts-wrap">
          {(Object.keys(COLORS) as Account['look']['color'][]).map((c, i) => (
            <span key={c} className="parts-pair">
              <AccountIcon tile account={acc(COLOR_WORDS[c], c, ICONS[i]!)} />
              {COLOR_WORDS[c]}
            </span>
          ))}
          <AccountIcon account={WORK} />
          <AccountIcon account={PERSONAL} />
          <AccountIcon account={GEMINI} />
        </div>
      </Area>

      <Area title="Area, cards and rows" end={<Chip is="waiting">Asks you</Chip>}>
        <div className="parts-two">
          <Card picked>
            <div className="parts-pair">
              <Sign is="working" />
              <b>Implementer</b>
              <span className="parts-gap" />
              <AccountIcon account={WORK} />
            </div>
            <p className="parts-second">Runs the refund tests</p>
          </Card>
          <Card quiet>
            <div className="parts-pair">
              <Sign is="done" />
              <span>Tester</span>
              <span className="parts-gap" />
              <AccountIcon account={PERSONAL} />
            </div>
            <p className="parts-second">18 cases pass</p>
          </Card>
        </div>
        <div>
          <Row lead={<AccountIcon tile account={WORK} state="working" />} name="Move orders to Postgres" onOpen={() => {}}>
            Compares 38 tables
          </Row>
          <Row lead={<AccountIcon tile account={GEMINI} state="waiting" />} name="Search filters" picked onOpen={() => {}} end={<Button>Allow</Button>}>
            Rebuild the search index on staging?
          </Row>
        </div>
      </Area>

      <Area title="Agents">
        <Dots dots={AGENTS} cols={19} pitch={16} onPick={() => {}} onPoint={setAt} />
        <p className="parts-second">{AGENTS.find((a) => a.id === at)?.name ?? '38 agents, 2 failed'}</p>
        <Dots dots={AGENTS.slice(0, 24)} />
      </Area>

      <Area title="Messages, empty state, dialog">
        <MessageBar onDismiss={() => {}}>A new version is ready.</MessageBar>
        <MessageBar tone="needs" actions={<Button small>Save</Button>}>
          <b>Unsaved changes</b> to Rules.
        </MessageBar>
        <MessageBar tone="stuck">The CLI stopped unexpectedly.</MessageBar>
        <Empty title="Nothing here yet" actions={<Button kind="filled">New chat</Button>}>
          Open a chat to ask about this project.
        </Empty>
        <Button onClick={() => setOpen(true)}>Open a dialog</Button>
        {open && (
          <Dialog ref={dialog} title="Remove project" onClose={() => setOpen(false)}>
            <p className="parts-second">Its chats stay on this Mac.</p>
            <Actions end>
              <Button onClick={() => dialog.current?.close()}>Cancel</Button>
              <Button kind="danger">Remove project</Button>
            </Actions>
          </Dialog>
        )}
      </Area>
    </>
  );
}
