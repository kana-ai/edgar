import { KindTile } from '#ui/data-display/index';
import {
  CodeSquareIcon,
  Database01Icon,
  FilterHorizontalIcon,
  Icon,
  type IconSvgElement,
  Route01Icon,
  TaskDone01Icon,
  Timer01Icon,
} from '#ui/icon/index';
import { cn } from '#ui/styling/index';
import type { AgentIcon } from './types';

const ICONS = {
  triage: FilterHorizontalIcon,
  plan: Route01Icon,
  impl: CodeSquareIcon,
  review: TaskDone01Icon,
  db: Database01Icon,
  timer: Timer01Icon,
} as const satisfies Record<AgentIcon, IconSvgElement>;

/** The agent's square: its stage for a standing agent, its task for a temporary one. */
export const AgentTile = ({
  icon,
  className,
}: {
  icon: AgentIcon;
  className?: string | undefined;
}) => (
  <KindTile tone="stage" className={cn('size-6 rounded-md [&_svg]:size-3.5', className)}>
    <Icon icon={ICONS[icon]} size={14} />
  </KindTile>
);
