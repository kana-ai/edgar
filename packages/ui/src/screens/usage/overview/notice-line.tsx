import { Button } from '#ui/button/index';
import { Notice } from '#ui/feedback/index';
import type { UsageNotice } from '#ui/screens/usage/types';

export type NoticeLineProps = {
  notice: UsageNotice;
  /** How many runs the limit holds, for "See the N runs". */
  heldCount: number;
  canChangeLimits: boolean;
  onHeld: () => void;
  onRaiseLimit: () => void;
};

/** What the limits are doing right now, with the way to the held runs and, for an Admin, to raise it. */
export const NoticeLine = ({
  notice,
  heldCount,
  canChangeLimits,
  onHeld,
  onRaiseLimit,
}: NoticeLineProps) => (
  <div className="flex items-start gap-4">
    <Notice tone={notice.tone} className="flex-1">
      <span className="text-text">
        <b className="font-medium text-ink">{notice.lead}</b> {notice.text}
        {notice.showsHeld === true ? (
          <>
            {' '}
            <button
              type="button"
              onClick={onHeld}
              className="cursor-pointer rounded-[4px] border-0 bg-transparent p-0 font-medium text-ink underline outline-none focus-visible:ring-2 focus-visible:ring-focus"
            >
              {`See the ${heldCount} runs`}
            </button>
          </>
        ) : null}
      </span>
    </Notice>
    {notice.raise === true && canChangeLimits ? (
      <Button variant="primary" className="shrink-0" onClick={onRaiseLimit}>
        Raise the limit in Settings
      </Button>
    ) : null}
  </div>
);
