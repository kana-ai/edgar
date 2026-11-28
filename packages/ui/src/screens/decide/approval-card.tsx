import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '#ui/button/index';
import { StatusIcon } from '#ui/data-display/index';
import { Field, TextArea } from '#ui/field/index';
import {
  GitPullRequestIcon,
  Icon,
  type IconSvgElement,
  Key01Icon,
  Rocket01Icon,
  Tick02Icon,
} from '#ui/icon/index';
import { KeyCap, type Result } from '#ui/screens/frame/index';
import { cn } from '#ui/styling/index';
import { DiffPreview } from './diff-preview';
import type { Gate, GateFact, GateResult } from './types';

const GATE_ICON = {
  merge: GitPullRequestIcon,
  deploy: Rocket01Icon,
  secret: Key01Icon,
} as const satisfies Record<Gate['kind'], IconSvgElement>;

/** A refused approval says why; the card stays open. */
export type GateOutcome = Result<null, string>;

export type ApprovalCardProps = {
  gate: Gate;
  /** Set once the gate is settled; the card folds to it. */
  result?: GateResult | undefined;
  onApprove: () => Promise<GateOutcome> | GateOutcome;
  /** Sends the run back with what should change. */
  onDeny: (note: string) => void;
};

/** Five blocks split between added and removed lines, as GitHub draws them. */
const ChangeBar = ({ added, removed }: { added: number; removed: number }) => {
  const adds = Math.round((added / Math.max(added + removed, 1)) * 5);
  return (
    <span aria-hidden="true" className="flex gap-px">
      {[0, 1, 2, 3, 4].map((i) => (
        <i key={i} className={cn('size-[7px] rounded-[1.5px]', i < adds ? 'bg-add' : 'bg-del')} />
      ))}
    </span>
  );
};

const Fact = ({ fact }: { fact: GateFact }) => (
  <>
    <dt className="text-muted">{fact.label}</dt>
    <dd className="m-0 flex min-w-0 items-center gap-2 text-ink">
      {fact.state === undefined ? null : <StatusIcon state={fact.state} />}
      {fact.changes === undefined ? null : (
        <>
          <span className="font-medium text-add">{`+${fact.changes.added}`}</span>
          <span className="font-medium text-del">{`−${fact.changes.removed}`}</span>
          <ChangeBar added={fact.changes.added} removed={fact.changes.removed} />
        </>
      )}
      <span
        className={cn(
          'min-w-0 truncate',
          fact.mono === true && 'font-mono text-meta',
          fact.changes !== undefined && 'text-muted',
        )}
      >
        {fact.value}
      </span>
    </dd>
  </>
);

/** Esc denies and ⌘↵ approves while the card waits on you. */
const useGateKeys = (active: boolean, approve: () => void, deny: () => void) => {
  const latest = useRef({ approve, deny });
  /* Refreshed after each commit so the listener reads this render's values. */
  useLayoutEffect(() => {
    latest.current = { approve, deny };
  });
  useEffect(() => {
    if (!active) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement)
        return;
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        latest.current.approve();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        latest.current.deny();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [active]);
};

/** The approval beside the run: risk, what it touches, the proof, then Deny and Approve. */
export const ApprovalCard = ({ gate, result, onApprove, onDeny }: ApprovalCardProps) => {
  const [mode, setMode] = useState<'asking' | 'denying' | 'busy'>('asking');
  const [note, setNote] = useState('');
  const [refusal, setRefusal] = useState<string | null>(null);

  const approve = () => {
    if (mode !== 'asking') return;
    setRefusal(null);
    const outcome = onApprove();
    const settle = (r: GateOutcome) => {
      setMode('asking');
      if (!r.ok) setRefusal(r.error);
    };
    if (outcome instanceof Promise) {
      setMode('busy');
      outcome.then(settle, (bug: unknown) => {
        setMode('asking');
        reportError(bug);
      });
    } else settle(outcome);
  };
  useGateKeys(result === undefined && mode === 'asking', approve, () => {
    setMode('denying');
  });

  if (result !== undefined) {
    return (
      <div className="rounded-[20px] bg-wash p-1">
        <div className="flex items-start gap-3 rounded-tray bg-panel p-4 shadow-card">
          <span className="inline-flex size-5.5 shrink-0 items-center justify-center rounded-full bg-ok-soft text-ok">
            <Icon icon={Tick02Icon} size={14} className="size-[13px]" />
          </span>
          <div className="min-w-0">
            <p className="m-0 text-body font-medium text-ink">{result.title}</p>
            {result.lines.map((line) => (
              <p key={line} className="m-0 text-meta text-muted">
                {line}
              </p>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-[20px] bg-wash p-1">
      <div className="flex flex-col rounded-tray bg-panel p-4 shadow-card">
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3">
          <span className="inline-flex size-8 items-center justify-center rounded-[9px] text-ink inset-ring inset-ring-line">
            <Icon icon={GATE_ICON[gate.kind]} />
          </span>
          <div>
            <h3 className="m-0 text-toast font-semibold tracking-[-0.011em] text-ink">
              {gate.title}
            </h3>
            <p className="m-0 text-body leading-[18px] text-muted">{gate.description}</p>
          </div>
          <span className="inline-flex h-5.5 items-center rounded-[6px] bg-risk-soft px-[7px] text-meta font-medium whitespace-nowrap text-risk">
            {gate.risk}
          </span>
        </div>
        <div className="mt-3.5 flex flex-col gap-3 border-t border-line pt-3.5">
          <dl className="m-0 grid grid-cols-[fit-content(110px)_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-body">
            {gate.facts.map((fact) => (
              <Fact key={fact.label} fact={fact} />
            ))}
          </dl>
          {gate.diff === undefined ? null : <DiffPreview {...gate.diff} />}
        </div>
        {mode === 'denying' ? (
          <>
            <Field.Root className="mt-3">
              <Field.Label>What should change?</Field.Label>
              <TextArea
                value={note}
                onValueChange={(value: string) => {
                  setNote(value);
                }}
              />
            </Field.Root>
            <div className="mt-3 flex min-h-11 flex-wrap items-center justify-end gap-2">
              <p className="m-0 basis-full text-[12.5px] leading-4 text-muted">
                Goes back to Implement with your note
              </p>
              <Button
                size="lg"
                onClick={() => {
                  setMode('asking');
                }}
              >
                Cancel <KeyCap>Esc</KeyCap>
              </Button>
              <Button
                size="lg"
                variant="primary"
                onClick={() => {
                  onDeny(note);
                }}
              >
                Send back <KeyCap onPrimary>⌘↵</KeyCap>
              </Button>
            </div>
          </>
        ) : (
          <div className="mt-3 flex min-h-11 flex-wrap items-center justify-end gap-2">
            <p
              role={refusal === null ? undefined : 'alert'}
              className={cn(
                'm-0 basis-full text-[12.5px] leading-4',
                refusal === null ? 'text-muted' : 'text-bad',
              )}
            >
              {refusal ?? (mode === 'busy' ? 'Merging…' : gate.footnote)}
            </p>
            <Button
              size="lg"
              disabled={mode === 'busy'}
              onClick={() => {
                setMode('denying');
              }}
            >
              Deny <KeyCap>Esc</KeyCap>
            </Button>
            <Button size="lg" variant="primary" busy={mode === 'busy'} onClick={approve}>
              Approve <KeyCap onPrimary>⌘↵</KeyCap>
            </Button>
          </div>
        )}
      </div>
    </div>
  );
};
