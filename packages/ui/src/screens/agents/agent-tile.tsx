import { KindTile } from '#ui/data-display/index';
import {
  BubbleChatQuestionIcon,
  CheckmarkCircle02Icon,
  CodeSquareIcon,
  Database01Icon,
  FilterHorizontalIcon,
  GitMergeIcon,
  Icon,
  type IconSvgElement,
  PencilEdit02Icon,
  Route01Icon,
  Search02Icon,
  Shield01Icon,
  TaskDone01Icon,
  Timer01Icon,
  Wrench01Icon,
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
  search: Search02Icon,
  answer: BubbleChatQuestionIcon,
  guard: Shield01Icon,
  fix: Wrench01Icon,
  merge: GitMergeIcon,
  verify: CheckmarkCircle02Icon,
  edit: PencilEdit02Icon,
} as const satisfies Record<AgentIcon, IconSvgElement>;

/** The agent's square: what a standing agent does, or a temporary one's task. */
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
