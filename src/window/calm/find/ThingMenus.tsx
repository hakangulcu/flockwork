// The menus of an agent and of a project. Nobody but its chat can write to an agent or end it, so its menu only leads on.
import type { Chat, ChatAgent, Id } from '../../../shared/protocol';
import { nameOf } from '../../../shared/says';
import { MenuButton, type MenuItem } from '../../components/parts';
import { useOpenTrail } from '../../components/TrailButton';
import type { Thing } from '../../side/thing';

const many = (n: number) => `${n} ${n === 1 ? 'agent' : 'agents'}`;

export function AgentMenu({ c, a, onGo }: { c: Chat; a: ChatAgent; onGo(t: Thing): void }) {
  const openTrail = useOpenTrail();
  const all = c.agents ?? [];
  const [team, own] = [a.run ? all.filter((x) => x.run?.id === a.run!.id) : [], all.filter((x) => x.parentId === a.id)];
  const to = (name: string, of: ChatAgent[]) => () => onGo({ kind: 'team', chatId: c.id, name, agentIds: of.map((x) => x.id) });
  const items: MenuItem[] = [
    { label: `Open ${nameOf(c).length > 28 ? 'its chat' : nameOf(c)}`, title: 'The chat that called it', onPick: () => onGo({ kind: 'chat', id: c.id }) },
    { label: 'What happened', title: 'The order that it was called for, and all that came of that', onPick: () => openTrail({ chatId: c.id }) },
    'line',
    ...(own.length ? [{ label: `Its own ${many(own.length)}`, onPick: to(`Agents of ${a.name}`, own) }] : []),
    ...(team.length > 1 ? [{ label: `Its team, ${many(team.length)}`, title: a.run!.name, onPick: to(a.run!.name, team) }] : []),
    { label: `All ${many(all.length + (c.agentsMore ?? 0))} of the chat`, onPick: to('All its agents', all) },
  ];
  return <MenuButton icon="more" label={`More of ${a.name}`} title="Where it belongs" items={items} />;
}

// After a right click on the tab of a project.
export interface ProjectActs {
  onGo(id: Id): void;
  onNewChatIn?(id: Id): void;
  onProjectSettings(id: Id): void;
  onRecord(id: Id): void;
  onSwitches(id: Id): void;
  switches(id: Id): boolean;
  onRemoveProject?(id: Id): void;
}
export const projectItems = (p: ProjectActs, id: Id): MenuItem[] => [
  { label: 'Show its map', onPick: () => p.onGo(id) },
  ...(p.switches(id) ? [{ label: 'Switches', title: 'Try finished branches together before anything is merged', onPick: () => p.onSwitches(id) }] : []),
  ...(p.onNewChatIn ? [{ label: 'New chat in it', onPick: () => p.onNewChatIn!(id) }] : []),
  'line',
  { label: 'Project settings', title: 'What its new branches start from, and what its chats may do', onPick: () => p.onProjectSettings(id) },
  { label: 'Write a record…', title: 'Who gave which work to whom, and what came of it, as two files', onPick: () => p.onRecord(id) },
  ...(p.onRemoveProject ? (['line', { label: 'Remove it from the app', title: 'Its folder and its code stay as they are. It asks first if something is going on in it.', onPick: () => p.onRemoveProject!(id) }] as const) : []),
];
