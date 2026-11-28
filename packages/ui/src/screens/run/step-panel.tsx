import { Button } from '#ui/button/index';
import {
  CodeWell,
  KindTile,
  PropertyList,
  ShowMore,
  StatusChip,
  StatusIcon,
} from '#ui/data-display/index';
import {
  AiBrain01Icon,
  Alert02Icon,
  CommandLineIcon,
  Copy01Icon,
  GitBranchIcon,
  Icon,
  type IconSvgElement,
  TestTube01Icon,
} from '#ui/icon/index';
import { Tab, TabList, TabPanel, Tabs } from '#ui/navigation/index';
import { cn } from '#ui/styling/index';
import { DetailPanel } from '#ui/surfaces/index';
import { StepRequests } from './step-requests';
import type { ListItem, StepBlock, StepDetail, StepMark, WellLine } from './types';

const MARK = {
  model: AiBrain01Icon,
  tool: CommandLineIcon,
  test: TestTube01Icon,
  alert: Alert02Icon,
  branch: GitBranchIcon,
} as const satisfies Record<StepMark, IconSvgElement>;

const LINE = { muted: 'text-muted', bad: 'text-bad' } as const satisfies Record<
  NonNullable<WellLine['tone']>,
  string
>;

const ITEM = { good: 'text-ok', bad: 'text-bad', muted: 'text-muted' } as const satisfies Record<
  NonNullable<ListItem['tone']>,
  string
>;

/**
 * Past this many characters a text block opens clamped to six lines.
 * shortcut: counts characters instead of measuring the rendered lines, so text just over it may hide little; measure the clamped paragraph if that shows.
 */
const TEXT_CHARS = 400;

const LIST_ITEMS = 6;

const WELL_LINES = 12;

export type StepPanelProps = {
  open: boolean;
  step: StepDetail;
  onClose: () => void;
  onCopy: (text: string) => void;
  onAction: (id: string) => void;
};

const Linked = ({
  text,
  link,
}: {
  text: string;
  link: { text: string; href: string } | undefined;
}) => {
  if (link === undefined || !text.includes(link.text)) return text;
  const [before, after] = [
    text.slice(0, text.indexOf(link.text)),
    text.slice(text.indexOf(link.text) + link.text.length),
  ];
  return (
    <>
      {before}
      <a
        href={link.href}
        className="text-ink underline outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        {link.text}
      </a>
      {after}
    </>
  );
};

/**
 * The lines a well shows: all once opened, else its first lines, or its last ones for the end of a log.
 * @param block The well.
 * @param open Whether Show more opened it.
 * @returns The lines to draw.
 */
const shownLines = (
  block: Extract<StepBlock, { kind: 'well' }>,
  open: boolean,
): readonly WellLine[] => {
  if (open) return block.lines;
  return block.end === true ? block.lines.slice(-WELL_LINES) : block.lines.slice(0, WELL_LINES);
};

const Well = ({
  block,
  onCopy,
}: { block: Extract<StepBlock, { kind: 'well' }> } & Pick<StepPanelProps, 'onCopy'>) => (
  <div>
    <div className="mb-1.5 flex items-center justify-between text-meta font-medium text-muted">
      {block.label}
      {block.copy ? (
        <button
          type="button"
          onClick={() => {
            onCopy(block.lines.map((line) => line.text).join('\n'));
          }}
          className="inline-flex cursor-pointer items-center gap-1 rounded-[4px] border-0 bg-transparent p-0 text-meta font-normal text-muted outline-none hover-fine:hover:text-ink focus-visible:ring-2 focus-visible:ring-focus"
        >
          <Icon icon={Copy01Icon} size={14} className="size-3" />
          Copy
        </button>
      ) : null}
    </div>
    <ShowMore long={block.lines.length > WELL_LINES}>
      {(open) => (
        <CodeWell label={block.label} end={block.end}>
          {shownLines(block, open).map((line, i) => (
            <span
              key={i}
              className={cn('block min-h-[18px]', line.tone === undefined ? '' : LINE[line.tone])}
            >
              {line.text}
            </span>
          ))}
        </CodeWell>
      )}
    </ShowMore>
  </div>
);

const Prose = ({ block }: { block: Extract<StepBlock, { kind: 'text' }> }) => (
  <ShowMore long={block.text.length > TEXT_CHARS}>
    {(open) => (
      <p
        className={cn(
          'm-0 text-body',
          block.quiet === true ? 'text-muted' : 'text-text',
          !open && 'line-clamp-6',
        )}
      >
        {block.lead === undefined ? null : (
          <b className="font-medium text-ink">{`${block.lead} `}</b>
        )}
        <Linked text={block.text} link={block.link} />
      </p>
    )}
  </ShowMore>
);

const List = ({ block }: { block: Extract<StepBlock, { kind: 'list' }> }) => (
  <ShowMore long={block.items.length > LIST_ITEMS}>
    {(open) => (
      <ul className="m-0 list-disc space-y-1 pl-5 text-body text-text">
        {(open ? block.items : block.items.slice(0, LIST_ITEMS)).map((item, i) => (
          <li key={i} className={item.tone === undefined ? undefined : ITEM[item.tone]}>
            {item.text}
          </li>
        ))}
      </ul>
    )}
  </ShowMore>
);

const Block = ({
  block,
  onCopy,
  onAction,
}: { block: StepBlock } & Pick<StepPanelProps, 'onCopy' | 'onAction'>) => {
  switch (block.kind) {
    case 'well':
      return <Well block={block} onCopy={onCopy} />;
    case 'text':
      return <Prose block={block} />;
    case 'list':
      return <List block={block} />;
    case 'actions':
      return (
        <div className="flex gap-2">
          {block.actions.map((action) => (
            <Button
              key={action.id}
              variant={action.primary === true ? 'primary' : 'secondary'}
              onClick={() => {
                onAction(action.id);
              }}
            >
              {action.label}
            </Button>
          ))}
        </div>
      );
    default:
      block satisfies never;
      throw new Error('unreachable');
  }
};

type BodyProps = Pick<StepPanelProps, 'step' | 'onCopy' | 'onAction'>;

const Summary = ({ step, onCopy, onAction }: BodyProps) => (
  <>
    <PropertyList
      items={step.properties.map((p) => ({
        label: p.label,
        value: (
          <>
            {p.state === undefined ? null : <StatusIcon state={p.state} />}
            <span className={cn('min-w-0 truncate', p.mono === true && 'font-mono text-meta')}>
              {p.value}
            </span>
          </>
        ),
      }))}
    />
    {step.blocks.map((block, i) => (
      <Block key={i} block={block} onCopy={onCopy} onAction={onAction} />
    ))}
  </>
);

const StepTabs = ({
  requests,
  ...body
}: BodyProps & { requests: NonNullable<StepDetail['requests']> }) => (
  <Tabs defaultValue="summary">
    <TabList
      label="Step details views"
      className="sticky -top-2 z-10 -mx-[15px] -mt-2 bg-panel px-[9px] pt-2"
    >
      <Tab value="summary">Summary</Tab>
      <Tab value="requests" count={requests.length === 0 ? undefined : requests.length}>
        Requests
      </Tab>
    </TabList>
    <TabPanel value="summary" className="flex flex-col gap-6 pt-4">
      <Summary {...body} />
    </TabPanel>
    <TabPanel value="requests" className="pt-4">
      <StepRequests requests={requests} />
    </TabPanel>
  </Tabs>
);

/** The selected stage or step: what ran, how long, what it cost, and what to do next, with its model requests in their own tab once they load. */
export const StepPanel = ({ open, step, onClose, onCopy, onAction }: StepPanelProps) => (
  <DetailPanel
    open={open}
    onClose={onClose}
    label="Step details"
    tile={
      <KindTile tone={step.tile.tone} className="size-5.5 rounded-[6px] text-meta [&_svg]:size-3.5">
        {typeof step.tile.mark === 'number' ? (
          step.tile.mark
        ) : (
          <Icon icon={MARK[step.tile.mark]} size={14} />
        )}
      </KindTile>
    }
    title={step.title}
    sub={step.sub}
    status={
      step.status === undefined ? undefined : (
        <StatusChip state={step.status.state} label={step.status.label} />
      )
    }
  >
    {step.requests === undefined ? (
      <Summary
        key={`${step.title} · ${step.sub}`}
        step={step}
        onCopy={onCopy}
        onAction={onAction}
      />
    ) : (
      <StepTabs
        key={`${step.title} · ${step.sub}`}
        requests={step.requests}
        step={step}
        onCopy={onCopy}
        onAction={onAction}
      />
    )}
  </DetailPanel>
);
