// What he can do for a chat that waits for him, failed or is at its limit, on its card of the new map: as on the earlier one.
import { useState } from 'react';
import type { Chat } from '../../../shared/protocol';
import { Menu, type MenuItem } from '../../components/parts';
import { useOpenTrail } from '../../components/TrailButton';
import { Wants } from '../Wants';
import { chatAt } from '../words';
import { chatItems, type ChatActs } from '../chatItems';

export function ChatWants({ acts, c }: { acts: ChatActs; c: Chat }) {
  const openTrail = useOpenTrail();
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  return (
    <div role="group" aria-label={chatAt(acts.model, c)} style={{ display: 'contents' }}>
      <Wants
        model={acts.model}
        c={c}
        act={{
          open: () => acts.onOpenChat(c.id),
          answer: (_, requestId, allow) => acts.onAnswer(c.id, requestId, allow),
          stop: () => acts.onStop(c.id),
          restart: () => acts.onRestart(c.id),
          move: (_, accountId) => acts.onMove(c.id, accountId),
          switchModel: (_, model) => acts.onSwitchModel(c.id, model),
          rules: () => acts.onRules(c.id),
          menu: (e) => {
            e.preventDefault();
            const at = e.currentTarget.getBoundingClientRect();
            setMenu({ x: at.left, y: at.bottom, items: chatItems(acts, c, openTrail) });
          },
        }}
      />
      {menu && <Menu label={`More of ${c.name}`} at={menu} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
}
