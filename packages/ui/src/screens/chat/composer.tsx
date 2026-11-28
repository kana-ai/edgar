import type { ReactNode } from 'react';
import { Button } from '#ui/button/index';
import { StatusIcon } from '#ui/data-display/index';
import {
  ArrowUp02Icon,
  HashtagIcon,
  Icon,
  Image01Icon,
  WifiDisconnected01Icon,
} from '#ui/icon/index';
import { Kbd } from '#ui/navigation/index';
import { cn } from '#ui/styling/index';
import { DraftField, useDraft } from './draft';
import { MentionMenu } from './mention-menu';
import type { Banner, Mention } from './types';

export type ComposerProps = {
  placeholder: string;
  /** The line on top, e.g. the run's stage or that the run waits for you. */
  banner?: ReactNode | undefined;
  initialDraft?: string | undefined;
  hint?: boolean | undefined;
  disabled?: boolean | undefined;
  /** Offline, the draft is kept and nothing sends until the connection is back. */
  offline?: boolean | undefined;
  mentions: readonly Mention[];
  onSend: (text: string) => void;
  onAttach: () => void;
};

const BANNER_ICON = 'size-3.5 shrink-0 [&_svg]:size-3.5';

/** The run or waiting line drawn in the composer's tray. */
export const BannerLine = ({ banner }: { banner: Banner }) => (
  <>
    {banner.tone === 'offline' ? (
      <Icon icon={WifiDisconnected01Icon} size={14} className="text-muted" />
    ) : (
      <StatusIcon state={banner.tone === 'run' ? 'running' : 'waiting'} className={BANNER_ICON} />
    )}
    <span>
      {banner.lead === undefined ? null : <b className="font-medium text-ink">{banner.lead}</b>}{' '}
      {banner.text}
    </span>
  </>
);

const Tool = ({
  label,
  icon,
  onClick,
}: {
  label: string;
  icon: typeof Image01Icon;
  onClick: () => void;
}) => (
  <Button
    variant="quiet"
    iconOnly={{ label }}
    startIcon={<Icon icon={icon} size={16} className="text-muted" />}
    onClick={onClick}
  />
);

/**
 * Styles the composer's input box: rounder alone than inside the run line's tray, and flat while disabled.
 * @param tray Whether the box sits in the tray.
 * @param disabled Whether the composer waits.
 * @returns The class names.
 */
const inputLook = (tray: boolean, disabled: boolean) =>
  cn(
    'flex flex-col gap-1.5 pt-3 pe-2.5 pb-2 ps-3.5 transition-shadow duration-140 ease-arrive motion-reduce:transition-none',
    tray ? 'rounded-[12px]' : 'rounded-[14px]',
    disabled
      ? 'bg-canvas inset-ring-[0.5px] inset-ring-line'
      : 'bg-panel shadow-card inset-ring-[0.5px] inset-ring-faint focus-within:inset-ring-1 focus-within:inset-ring-focus focus-within:ring-3 focus-within:ring-focus/18',
  );

/** Where you write: ⌘↵ sends, # mentions a ticket or run (sending while the menu is open tags the highlighted one), a picked mention is one token, and the run's line sits on top. */
export const Composer = ({
  placeholder,
  banner,
  initialDraft = '',
  hint = true,
  disabled = false,
  offline = false,
  mentions,
  onSend,
  onAttach,
}: ComposerProps) => {
  const draft = useDraft({ initialDraft, mentions, blocked: disabled || offline, onSend });
  const idle = draft.draft.trim() === '' || disabled || offline;
  return (
    <div className={cn('relative w-full', banner !== undefined && 'rounded-tray bg-wash p-1')}>
      {banner === undefined ? null : (
        <div className="flex min-h-[34px] items-center gap-2 ps-2.5 pe-1 pt-0.5 pb-1 text-[12.5px] leading-[17px] text-text">
          {banner}
        </div>
      )}
      {draft.items.length > 0 ? (
        <MentionMenu
          items={draft.items}
          active={draft.at}
          tray={banner !== undefined}
          onPick={draft.pick}
        />
      ) : null}
      <div data-composer-input="" className={inputLook(banner !== undefined, disabled)}>
        <DraftField
          field={draft.field}
          value={draft.draft}
          placeholder={placeholder}
          disabled={disabled}
          ids={draft.ids}
          onChange={draft.change}
          onKeyDown={draft.onKeyDown}
        />
        <Tools
          hint={hint}
          idle={idle}
          onAttach={onAttach}
          onMention={draft.mention}
          onSend={draft.send}
        />
      </div>
    </div>
  );
};

/** The row under the text: attach, mention, the ⌘↵ hint and Send. */
const Tools = ({
  hint,
  idle,
  onAttach,
  onMention,
  onSend,
}: {
  hint: boolean;
  idle: boolean;
  onAttach: () => void;
  onMention: () => void;
  onSend: () => void;
}) => (
  <div className="-ms-1.5 flex items-center gap-0.5">
    <Tool label="Attach a screenshot" icon={Image01Icon} onClick={onAttach} />
    <Tool label="Mention a ticket or run" icon={HashtagIcon} onClick={onMention} />
    <span className="flex-1" />
    {hint ? (
      <span className="me-2 inline-flex items-center gap-1 text-meta text-muted">
        <Kbd className="h-4.5 min-w-4.5 text-[10.5px]">⌘</Kbd>
        <Kbd className="h-4.5 min-w-4.5 text-[10.5px]">↵</Kbd> send
      </span>
    ) : null}
    <button
      type="button"
      aria-label="Send"
      disabled={idle}
      onClick={onSend}
      className={cn(
        'inline-flex size-7 items-center justify-center rounded-[8px] border-0 outline-none focus-visible:ring-2 focus-visible:ring-focus',
        idle
          ? 'cursor-default bg-wash text-muted'
          : 'cursor-pointer bg-primary text-on-primary hover-fine:hover:bg-primary-hover',
      )}
    >
      <Icon icon={ArrowUp02Icon} size={16} />
    </button>
  </div>
);
