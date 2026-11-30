import { Button } from '#ui/button/index';
import { Metrics, PropertyList } from '#ui/data-display/index';
import { Icon, RefreshIcon } from '#ui/icon/index';
import {
  Columns,
  FileName,
  Intro,
  Labeled,
  markdownLines,
  Rounds,
  SkillList,
  TextWell,
} from '#ui/screens/agents/agent/parts';
import type {
  Access,
  AgentPage,
  FailingAgent,
  StandingAgent,
  TemporaryAgent,
} from '#ui/screens/agents/types';
import { StateLine } from '#ui/screens/config-edit/index';

const StandingBody = ({ agent, onOpenRuns }: { agent: StandingAgent; onOpenRuns: () => void }) => (
  <>
    <Intro agent={agent} description={agent.description} />
    <Metrics items={agent.metrics} />
    <Columns
      left={
        <>
          <Labeled label="Instructions" end={<FileName name={agent.file} />}>
            <TextWell
              lines={markdownLines(agent.instructions)}
              label={`${agent.name} instructions`}
            />
          </Labeled>
          <Labeled label="Skills" end={agent.skillsNote}>
            <SkillList skills={agent.skills} />
          </Labeled>
        </>
      }
      right={<Rounds label="Recent rounds" rounds={agent.rounds} onOpenRuns={onOpenRuns} />}
    />
  </>
);

const TemporaryBody = ({ agent }: { agent: TemporaryAgent }) => (
  <>
    <Intro agent={agent} description={agent.description} />
    <Metrics items={agent.metrics} />
    <Columns
      left={
        <>
          <Labeled label="Instructions" end={agent.instructionsNote}>
            <TextWell
              lines={markdownLines(agent.instructions)}
              label={`${agent.name} instructions`}
            />
          </Labeled>
          <Labeled label="Skills" end={agent.skillsNote}>
            <SkillList skills={agent.skills} />
          </Labeled>
        </>
      }
      right={
        <>
          <PropertyList className="grid-cols-[76px_minmax(0,1fr)]" items={agent.facts} />
          <Labeled label="What it did">
            <ul className="m-0 list-none p-0">
              {agent.history.map((entry) => (
                <li key={entry.text} className="flex gap-3 py-0.5 text-body text-ink">
                  <span aria-hidden="true" className="mt-2 size-1 shrink-0 rounded-full bg-faint" />
                  <span className="min-w-0 flex-1">{entry.text}</span>
                  <span className="text-meta text-muted">{entry.when}</span>
                </li>
              ))}
            </ul>
          </Labeled>
        </>
      }
    />
  </>
);

export type AgentBodyProps = {
  agent: AgentPage;
  access: Access;
  onOpenRuns: () => void;
  onOpenIntegrations: () => void;
  onRetryRuns?: (() => void) | undefined;
};

const FailingBody = ({ agent, on }: { agent: FailingAgent; on: AgentBodyProps }) => (
  <>
    <Intro agent={agent} />
    <StateLine tone="bad" lead={agent.alert.lead}>
      {agent.alert.text}
    </StateLine>
    <Metrics items={agent.metrics} />
    <Columns
      left={
        <>
          <Labeled label="Common cause" end={agent.causeNote}>
            <TextWell lines={agent.cause} label="Common cause" />
          </Labeled>
          <p className="m-0 text-body text-text">
            <b className="font-medium text-ink">What to do:</b> {agent.whatToDo}
          </p>
          {on.access === 'viewer' ? null : (
            <div className="flex gap-2">
              <Button onClick={on.onOpenIntegrations}>Open Integrations</Button>
              {on.onRetryRuns === undefined ? null : (
                <Button
                  variant="primary"
                  startIcon={<Icon icon={RefreshIcon} size={14} />}
                  onClick={on.onRetryRuns}
                >
                  {agent.retryLabel}
                </Button>
              )}
            </div>
          )}
        </>
      }
      right={<Rounds label="Recent runs" rounds={agent.runs} onOpenRuns={on.onOpenRuns} />}
    />
  </>
);

/** What the agent is told, what it can use and how its recent work went, by kind of agent. */
export const AgentBody = (props: AgentBodyProps) => {
  const { agent } = props;
  switch (agent.kind) {
    case 'standing':
      return <StandingBody agent={agent} onOpenRuns={props.onOpenRuns} />;
    case 'temporary':
      return <TemporaryBody agent={agent} />;
    case 'failing':
      return <FailingBody agent={agent} on={props} />;
    default:
      agent satisfies never;
      throw new Error('unreachable');
  }
};
