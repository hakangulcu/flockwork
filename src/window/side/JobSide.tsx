// A job of agents, near, and all jobs that a chat leads. To look at only: what it does or what came of it, what it was asked, how far it
// is as far as the app saw it, and who works on it. Nobody writes to it but the chat that leads it, and what it asks is allowed there.
import { useState } from 'react';
import { jobAt, jobsOf, type JobNow } from '../../shared/jobs';
import type { Chat, ChatAgent, IsoTime } from '../../shared/protocol';
import { nameOf } from '../../shared/says';
import { JOB_SIGN, opensJob } from '../calm/jobs';
import { Row, Sign, lasted, type Vendor } from '../calm/parts';
import { WorkSign, type WorkIs } from '../calm/work';
import { Icon } from '../components/icons';
import { clock } from '../model';
import { Asked, Came, goTo, useDid } from './AgentSide';
import { lastSign } from './around';
import { Body, Foot, Frame, Go, vendorOf, type SideProps } from './parts';
import type { Thing } from './thing';

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const signOf = (a: ChatAgent): WorkIs => (a.state === 'working' ? 'works' : a.state === 'failed' ? 'failed' : a.state === 'done' && a.result ? 'done' : 'stopped');
const standsSince = (j: JobNow, now: number): string => (j.is === 'asks' ? `${j.word}, ${lasted(now - Date.parse(j.at!))}` : j.is === 'works' ? `${j.word} since ${clock(j.at!, now)}` : j.word);

export function JobSide({ s, thing }: { s: SideProps; thing: Extract<Thing, { kind: 'job' }> }) {
  const { model } = s;
  const j = jobAt(model.app, thing.key);
  const lead = j && model.chat(j.leadId);
  if (!j || !lead) return null; // isThere (thing.ts) shuts it
  const go = () => s.onGo({ kind: 'chat', id: lead.id });
  const doer = j.agents.find((a) => a.id === j.job.doer);
  const from = model.chat(j.job.agents.find((a) => a.id === j.job.doer)?.chatId) ?? lead;
  return (
    <Frame
      s={s}
      thing={thing}
      name={j.name}
      who={<Of what="Job" s={s} c={lead} />}
      about={
        <p className="s-words">
          <span className="s-job" data-is={j.is}>
            {standsSince(j, model.now)}
          </span>
          {j.atWork > 0 && <span>{many(j.atWork, 'agent')} at work</span>}
          {j.pull && (
            <span>
              {j.pull.url ? (
                <button className="s-link" title="Open it on GitHub" onClick={() => void s.run({ type: 'open_in', of: { projectId: lead.projectId, branch: j.job.branch }, what: 'github' }).catch(() => {})}>
                  {j.pull.text}
                </button>
              ) : (
                j.pull.text
              )}
            </span>
          )}
          {j.branch && <Branch name={j.branch} />}
        </p>
      }
    >
      <Body thing={thing}>
        {j.is === 'asks' ? (
          <section className="s-now" aria-label="Now">
            <p>{j.does ?? 'Asks you for your yes'}</p>
            <div className="s-to-allow">
              <Go onClick={() => s.onGo(opensJob(model, j))}>Open to allow</Go>
            </div>
          </section>
        ) : (
          j.is === 'works' && (
            <section className="s-now" aria-label="Now">
              <p>{j.does ?? 'It works'}</p>
            </section>
          )
        )}
        {doer && <Doer s={s} j={j} c={from} a={doer} />}
        <section>
          <h3>How far it is</h3>
          {howFar(j).map(({ at, text }) => (
            <Row key={text} at={at}>
              {text}
            </Row>
          ))}
        </section>
        <section>
          <h3>{j.agents.length === 1 ? 'Its agent' : `Its ${j.agents.length} agents`}</h3>
          {j.agents.map((a) => (
            <Row key={a.id} at={a.endedAt ?? lastSign(a, j.agents)} plain onOpen={() => s.onGo({ kind: 'agent', chatId: j.job.agents.find((x) => x.id === a.id)!.chatId, agentId: a.id })}>
              <Signed is={signOf(a)} vendor={vendorOf(model, lead)} name={a.name}>
                {a.state === 'working' ? a.step : (a.result ?? (a.state === 'failed' ? 'It did not finish.' : 'It ended without a report.'))}
              </Signed>
            </Row>
          ))}
        </section>
      </Body>
      <Foot to={<Go onClick={go}>{goTo(lead)}</Go>}>Only {nameOf(lead)} can write to it.</Foot>
    </Frame>
  );
}

// Of the agent that does it: what came out, and what it was asked.
function Doer({ s, j, c, a }: { s: SideProps; j: JobNow; c: Chat; a: ChatAgent }) {
  const { job, answer } = useDid(s.model, c, a);
  return (
    <>
      {j.is !== 'asks' && j.is !== 'works' && (j.does || answer ? <Came a={a} answer={answer} says={j.does ?? ''} /> : null)}
      {job && <Asked a={a} job={job} by={nameOf(c)} now={s.model.now} />}
    </>
  );
}

// Only what the app saw, the newest first. That it saw no push is no "Not pushed".
export function howFar({ job: { went, pull }, branch }: Pick<JobNow, 'job' | 'branch'>): { at: IsoTime; text: string }[] {
  const steps: [IsoTime | undefined, string][] = [
    [went.started, 'Started, with a folder of its own'],
    [went.changed, 'First change of a file'],
    [went.pushed, branch ? `Pushed as ${branch}` : 'Pushed'],
    [went.opened, pull ? `Pull request ${pull.number} opened` : 'Pull request opened'],
    [went.merged, 'Merged'],
  ];
  return steps.flatMap(([at, text], i) => (at ? [{ at, text, i }] : [])).sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.i - a.i).map(({ at, text }) => ({ at, text }));
}

function Branch({ name }: { name: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => void navigator.clipboard.writeText(name).then(() => (setCopied(true), setTimeout(() => setCopied(false), 2_000)), () => {});
  return (
    <span>
      <button className="s-link s-branch" title="Copy the name of its branch" onClick={copy}>
        <Icon name="branch" />
        {copied ? 'Copied' : name}
      </button>
    </span>
  );
}

const Of = ({ what, s, c }: { what: string; s: SideProps; c: Chat }) => (
  <span className="c-who">
    <Sign vendor={vendorOf(s.model, c)} />
    {what} of
    <button className="s-to" onClick={() => s.onGo({ kind: 'chat', id: c.id })}>
      {nameOf(c)}
    </button>
  </span>
);

const Signed = ({ is, vendor, name, children }: { is: WorkIs; vendor: Vendor; name: string; children?: React.ReactNode }) => (
  <div className="s-signed">
    <WorkSign is={is} vendor={vendor} />
    <div>
      <p>{name}</p>
      {children && <p className="c-more">{children}</p>}
    </div>
  </div>
);

// What came of it, and its pull request: here no time says that it is merged.
function inShort({ is, does, pull }: JobNow): string {
  const far = is === 'merged' ? (pull ? `${pull.text} merged` : 'Merged') : pull?.text;
  return [does, far].filter(Boolean).join(/[.!?…]$/.test(does ?? '') ? ' ' : ' · ');
}

const PARTS: [string, JobNow['is'][]][] = [
  ['Asks you', ['asks']],
  ['Failed', ['failed']],
  ['At work', ['works']],
  ['Finished', ['finished', 'merged']],
  ['Ended without a report', ['silent']],
];

// All jobs of a chat, also those that no page shows any more.
export function JobsSide({ s, thing, c }: { s: SideProps; thing: Extract<Thing, { kind: 'jobs' }>; c: Chat }) {
  const { stand, more } = jobsOf(s.model.app, c.id, s.model.now);
  const all = [...stand, ...more].sort((a, b) => b.at!.localeCompare(a.at!));
  return (
    <Frame s={s} thing={thing} name={all.length > 1 ? `All ${all.length} jobs` : many(all.length, 'job')} who={<Of what="Jobs" s={s} c={c} />}>
      <Body thing={thing}>
        {PARTS.map(([title, which]) => {
          const of = all.filter((j) => which.includes(j.is));
          return (
            of.length > 0 && (
              <section key={title}>
                <h3>{title}</h3>
                {of.map((j) => (
                  <Row key={j.key} at={j.at!} plain onOpen={() => s.onGo({ kind: 'job', key: j.key })}>
                    <Signed is={JOB_SIGN[j.is]} vendor={vendorOf(s.model, c)} name={j.name}>
                      {inShort(j)}
                    </Signed>
                  </Row>
                ))}
              </section>
            )
          );
        })}
        {!all.length && <p className="s-none">Its jobs are no longer listed. What they brought is in the chat.</p>}
      </Body>
      <Foot to={<Go onClick={() => s.onGo({ kind: 'chat', id: c.id })}>{goTo(c)}</Go>}>Only {nameOf(c)} can write to them.</Foot>
    </Frame>
  );
}
