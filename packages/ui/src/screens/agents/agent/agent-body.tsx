import { Button } from '#ui/button/index';
import { Metrics, PropertyList } from '#ui/data-display/index';
import { Icon, RefreshIcon } from '#ui/icon/index';
import { Tab, TabList, TabPanel, Tabs } from '#ui/navigation/index';
import {
  AllInRuns,
  Columns,
  FileName,
  Intro,
  Labeled,
  markdownLines,
  Rounds,
  SetupRail,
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

/** Above this width the set-up facts sit in a rail beside the tabs; below it they are a tab of their own. */
const RAIL = 'hidden min-[1100px]:block';

/** On a phone the metrics sit two by two, each row starting without its rule. */
const PHONE_METRICS =
  'max-sm:grid-flow-row max-sm:grid-cols-2 max-sm:gap-y-3 max-sm:[&>div:nth-child(odd)]:border-s-0 max-sm:[&>div:nth-child(odd)]:ps-0';

/**
 * A standing agent: what it does and its week, then its runs, instructions and skills as tabs whose content scrolls alone (the whole page scrolls on a phone), beside how it is set up.
 * @param props The agent and the way into Runs.
 * @returns The body.
 */
const StandingBody = ({ agent, onOpenRuns }: { agent: StandingAgent; onOpenRuns: () => void }) => (
  <>
    <Intro agent={agent} description={agent.description} />
    <Metrics items={agent.metrics} className={PHONE_METRICS} />
    <Tabs defaultValue="runs" className="min-h-0 flex-1 max-md:flex-none">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <TabList label={`${agent.name} views`} className="-ms-2">
          <Tab value="runs" count={agent.rounds.length}>
            Recent runs
          </Tab>
          <Tab value="instructions">Instructions</Tab>
          <Tab value="skills" count={agent.skills.length}>
            Skills
          </Tab>
          <Tab value="setup" className="min-[1100px]:hidden">
            Set up
          </Tab>
        </TabList>
        <span className="ms-auto whitespace-nowrap">
          <AllInRuns onOpenRuns={onOpenRuns} />
        </span>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-1 max-md:flex-none gap-8 pt-3 min-[1100px]:grid-cols-[minmax(0,1fr)_280px]">
        <div className="flex min-h-0 flex-col overflow-y-auto max-md:overflow-visible">
          <TabPanel value="runs">
            <Rounds label="Recent runs" quiet rounds={agent.rounds} onOpenRuns={onOpenRuns} />
          </TabPanel>
          <TabPanel value="instructions">
            <Labeled label="Instructions" quiet end={<FileName name={agent.file} />}>
              <TextWell
                lines={markdownLines(agent.instructions)}
                label={`${agent.name} instructions`}
              />
            </Labeled>
          </TabPanel>
          <TabPanel value="skills">
            <Labeled label="Skills" quiet end={agent.skillsNote}>
              <SkillList skills={agent.skills} />
            </Labeled>
          </TabPanel>
          <TabPanel value="setup">
            <SetupRail facts={agent.setup} />
          </TabPanel>
        </div>
        <SetupRail facts={agent.setup} className={RAIL} />
      </div>
    </Tabs>
  </>
);

const TemporaryBody = ({ agent }: { agent: TemporaryAgent }) => (
  <>
    <Intro agent={agent} description={agent.description} />
    <Metrics items={agent.metrics} className={PHONE_METRICS} />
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
    <Metrics items={agent.metrics} className={PHONE_METRICS} />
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
            <div className="flex flex-wrap gap-2">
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
