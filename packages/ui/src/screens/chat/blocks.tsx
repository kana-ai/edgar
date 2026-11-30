import { Button } from '#ui/button/index';
import {
  Alert02Icon,
  Icon,
  type IconSvgElement,
  RefreshIcon,
  SquareIcon,
  WifiDisconnected01Icon,
} from '#ui/icon/index';
import { cn } from '#ui/styling/index';
import { Code } from './code-block';
import { Costs } from './cost-table';
import { OutsideCard, QuestionCard } from './operator-cards';
import { RichText } from './rich-text';
import { ToolCall } from './tool-call';
import type { Block, StateTone } from './types';

/** What a block can do; the screen hands these down from its actions. */
export type BlockActions = {
  readonly canAct: boolean;
  readonly onRetry?: (() => void) | undefined;
  readonly onCopy: (code: string) => void;
  readonly onAnswer?: ((id: string) => void) | undefined;
  readonly onDecideOutside?: ((decision: 'in' | 'out') => void) | undefined;
};

const STATE_LOOK = {
  stopped: { icon: SquareIcon, className: 'text-muted' },
  failed: { icon: Alert02Icon, className: 'text-bad' },
  offline: { icon: WifiDisconnected01Icon, className: 'text-wait' },
  limit: { icon: Alert02Icon, className: 'text-wait' },
} as const satisfies Record<StateTone, { icon: IconSvgElement; className: string }>;

/** One block of an agent's answer. `writing` puts the caret after text still being written. */
export const BlockView = ({
  block,
  writing,
  actions,
}: {
  block: Block;
  writing: boolean;
  actions: BlockActions;
}) => {
  switch (block.kind) {
    case 'text':
      return (
        <p className="m-0">
          <RichText text={block.text} />
          {writing ? (
            <span
              aria-hidden="true"
              className="ms-0.5 inline-block h-[15px] w-0.5 rounded-[1px] bg-ink align-[-2px] motion-safe:animate-pulse"
            />
          ) : null}
        </p>
      );
    case 'note':
      return <p className="m-0 text-meta text-muted">{block.text}</p>;
    case 'tool':
      return (
        <ToolCall
          summary={block.summary}
          took={block.took}
          running={block.running}
          groups={block.groups}
          defaultOpen={block.open}
        />
      );
    case 'costs':
      return <Costs rows={block.rows} />;
    case 'code':
      return (
        <Code
          path={block.path}
          code={block.code}
          onCopy={() => {
            actions.onCopy(block.code);
          }}
        />
      );
    case 'state': {
      const look = STATE_LOOK[block.tone];
      return (
        <div className="flex flex-col gap-2.5">
          <p className="m-0 flex items-start gap-2 text-body text-text">
            <Icon icon={look.icon} size={14} className={cn('mt-[3px]', look.className)} />
            <span>
              <b className="font-medium text-ink">{block.lead}</b> {block.text}
            </span>
          </p>
          {block.retry === true && actions.onRetry !== undefined ? (
            <div>
              <Button startIcon={<Icon icon={RefreshIcon} size={14} />} onClick={actions.onRetry}>
                Retry
              </Button>
            </div>
          ) : null}
        </div>
      );
    }
    case 'question':
      return (
        <QuestionCard
          question={block.question}
          answered={block.answered}
          canAct={actions.canAct}
          onAnswer={actions.onAnswer}
        />
      );
    case 'outside':
      return (
        <OutsideCard
          asked={block.asked}
          text={block.text}
          decided={block.decided}
          canAct={actions.canAct}
          onDecide={actions.onDecideOutside}
        />
      );
    default:
      block satisfies never;
      throw new Error('unreachable');
  }
};
