import { Button } from '#ui/button/index';
import { StatusChip } from '#ui/data-display/index';
import { GitPullRequestIcon } from '#ui/icon/index';
import { KeyCap } from '#ui/screens/frame/index';

/** What a waiting run needs from you, as Home's panel shows it. */
export type HomeNeed =
  | {
      readonly kind: 'question';
      readonly question: string;
      readonly waiting: string;
      /** Set once answered: the answer and the ticket it was written to. */
      readonly answered?: { readonly answer: string; readonly ticket: string } | undefined;
    }
  | {
      readonly kind: 'approval';
      readonly question: string;
      readonly waiting: string;
      readonly changes: {
        readonly added: number;
        readonly removed: number;
        readonly files: number;
      };
      readonly checksPassed: number;
    };

export type NeedCardProps = {
  need: HomeNeed;
  /** Viewers follow along; only operators answer and approve. */
  canAct: boolean;
  onAnswer: () => void;
  onApprove: () => void;
  onDeny: () => void;
};

const CARD = 'flex flex-col gap-2 rounded-[10px] bg-panel py-2.5 ps-3 pe-2.5 shadow-card';
const HEAD = 'flex items-center gap-2 text-meta text-muted';

export const NeedCard = ({ need, canAct, onAnswer, onApprove, onDeny }: NeedCardProps) => {
  switch (need.kind) {
    case 'question':
      if (need.answered !== undefined) {
        return (
          <div className={CARD}>
            <div className={HEAD}>
              <StatusChip state="succeeded" label="Answered" />
              <span>by you, just now</span>
            </div>
            <p className="m-0 text-body text-ink">{need.question}</p>
            <p className="m-0 flex flex-wrap items-center gap-2 text-meta text-muted">
              Answer
              <b className="text-body font-medium text-ink">{need.answered.answer}</b>
              {`· written to ${need.answered.ticket}`}
            </p>
          </div>
        );
      }
      return (
        <div className={CARD}>
          <div className={HEAD}>
            <StatusChip state="waiting" label="Question" />
            <span>{`waiting ${need.waiting}`}</span>
          </div>
          <div className="flex items-end gap-3">
            <p className="m-0 flex-1 text-body text-ink">{need.question}</p>
            {canAct ? (
              <Button variant="primary" onClick={onAnswer}>
                Answer
              </Button>
            ) : null}
          </div>
        </div>
      );
    case 'approval':
      return (
        <div className={CARD}>
          <div className={HEAD}>
            <StatusChip state="waiting" label="Approval" icon={GitPullRequestIcon} />
            <span>{`waiting ${need.waiting}`}</span>
          </div>
          <p className="m-0 text-body text-ink">{need.question}</p>
          <div className="flex gap-3.5 text-meta text-muted">
            <span>
              <b className="font-medium text-ink">{`+${need.changes.added} −${need.changes.removed}`}</b>
              {` in ${need.changes.files} files`}
            </span>
            <span>
              <b className="font-medium text-ink">{need.checksPassed}</b> checks passed
            </span>
          </div>
          {canAct ? (
            <div className="flex justify-end gap-2">
              <Button size="lg" onClick={onDeny}>
                Deny <KeyCap>Esc</KeyCap>
              </Button>
              <Button size="lg" variant="primary" onClick={onApprove}>
                Approve <KeyCap onPrimary>⌘↵</KeyCap>
              </Button>
            </div>
          ) : (
            <p className="m-0 text-meta text-muted">
              Only operators can approve. You can follow the run and its review here.
            </p>
          )}
        </div>
      );
    default:
      need satisfies never;
      throw new Error('unreachable');
  }
};
