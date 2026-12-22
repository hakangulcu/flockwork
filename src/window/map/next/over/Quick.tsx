// One question with its answers on a card: a press on an answer sends it, Enter sends his own words.
import { useState, type ReactNode } from 'react';
import { RequestButton } from '../../../components/AllowButton';
import type { UserQuestion } from '../../../../shared/protocol';

const drafts = new Map<string, string>(); // what he began to write stays while the map is away

export function Quick({ id, q, onAnswer, children }: { id: string; q: UserQuestion; onAnswer(answer: string | null): void; children: ReactNode }) {
  const [own, setOwn] = useState(() => drafts.get(id) ?? '');
  const send = (answer: string | null) => {
    drafts.delete(id);
    onAnswer(answer);
  };
  return (
    <>
      <p className="ov-asks">{q.question}</p>
      <div className="ov-answers">
        {q.options.map((o) => (
          <RequestButton key={o.label} requestKey={`${id}:${o.label}`} onPress={() => send(o.label)}>
            <span>
              {o.label}
              {o.description && <small>{o.description}</small>}
            </span>
          </RequestButton>
        ))}
      </div>
      <form
        className="ov-own"
        onSubmit={(e) => {
          e.preventDefault();
          if (own.trim()) send(own.trim());
        }}
      >
        <input
          aria-label="Your own answer"
          placeholder={q.options.length ? 'Or write your own answer' : 'Write your answer'}
          value={own}
          onChange={(e) => {
            setOwn(e.target.value);
            drafts.set(id, e.target.value);
          }}
        />
        <RequestButton requestKey={`${id}:skip`} title="Tell the chat you will not answer, so it goes on" onPress={() => send(null)}>
          Skip
        </RequestButton>
        {children}
      </form>
    </>
  );
}
