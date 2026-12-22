// The bar at the top: home or the map, which project, a new chat, and one menu for the rest.
import type { Id } from '../../shared/protocol';
import { Button, MenuButton, Segments, type MenuItem } from './parts';
import './home.css';

export type Page = 'home' | 'map';

export function TopBar(props: {
  page: Page | null; // null: Settings, which lies over both
  view: string; // a project's id, or 'all'
  projects: readonly { id: Id; name: string; found?: boolean; needs: number }[];
  needs: number; // chats that need the user, in all projects
  onPage(page: Page): void;
  onView(view: string): void;
  onNew(): void;
  onNewTask(): void;
  onNewProject(): void;
  onProjectSettings(): void;
  onImport(): void;
  onHistory(): void;
  onPalette(): void;
  onSettings(): void;
}) {
  const { page, view, projects, needs } = props;
  const own = projects.filter((p) => !p.found);
  const found = projects.filter((p) => p.found);
  const shown = projects.find((p) => p.id === view);
  const item = (p: (typeof projects)[number]): MenuItem => {
    const at = projects.indexOf(p);
    return {
      label: p.name,
      keys: p.needs ? `${p.needs} ${p.needs === 1 ? 'needs' : 'need'} you` : undefined,
      title: [at < 7 && `⌘${at + 3}`, p.found && 'Here while a chat is open in its folder'].filter(Boolean).join(' · ') || undefined,
      onPick: () => props.onView(p.id),
    };
  };
  const settings: MenuItem = { label: 'Settings', keys: '⌘,', title: 'Accounts, limits, permissions, chats, projects and look', onPick: props.onSettings };
  const menu: MenuItem[] = [
    { label: 'All projects', onPick: () => props.onView('all') },
    ...own.map(item),
    ...(found.length ? (['line', ...found.map(item)] as const) : []),
    'line',
    { label: 'New project', onPick: props.onNewProject },
    { label: 'Project settings', disabled: !shown, title: shown ? 'What its new tasks start from, and what its chats may do' : 'Choose a project first', onPick: props.onProjectSettings },
    settings,
  ];
  const more: MenuItem[] = [
    { label: 'Find or do anything', keys: '⌘K', onPick: props.onPalette },
    'line',
    { label: 'New task', disabled: !own.length, onPick: props.onNewTask },
    { label: 'Import chats', onPick: props.onImport },
    { label: 'History', title: 'Chats that were open on this Mac and are closed now', onPick: props.onHistory },
    'line',
    settings,
  ];
  const count = needs > 0 && page !== 'home' && (
    <span className="tb-count" title={`${needs} ${needs === 1 ? 'chat needs' : 'chats need'} you (⌘J goes to the next)`}>
      {needs}
    </span>
  );
  return (
    <header className="tb">
      <Lights />
      <Segments
        label="Screen"
        className="on-back"
        value={page}
        onChoose={props.onPage}
        options={[
          { value: 'home', label: <>Home{count}</>, title: 'Home (⌘1)' },
          { value: 'map', label: 'Map', title: 'Map (⌘2)' },
        ]}
      />
      <div className="tb-end">
        {projects.length > 0 && <MenuButton label={shown?.name ?? 'All projects'} title="Which project shows" items={menu} />}
        <Button title="New chat (⌘N)" onClick={props.onNew}>
          New chat
        </Button>
        <MenuButton icon="more" label="More" items={more} />
      </div>
    </header>
  );
}

// Before there is anything to go to.
export const Bare = () => (
  <header className="tb">
    <Lights />
  </header>
);

const Lights = () => (
  <div className="tb-lights" aria-hidden="true">
    <i />
    <i />
    <i />
  </div>
);
