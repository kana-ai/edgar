import { type ReactNode, useId } from 'react';
import { Alert02Icon, Icon } from '#ui/icon/index';
import { cn } from '#ui/styling/index';
import { type CodeLanguage, codeTokens, type TokenTone } from './code-tokens';

export type CodeProblem = {
  /** 1-based. */
  readonly line: number;
  /** The columns to underline, 0-based and end-exclusive; the whole line when left out. */
  readonly from?: number | undefined;
  readonly to?: number | undefined;
  readonly message: ReactNode;
};

export type CodeEditorProps = {
  /** Names the text box for screen readers, e.g. "edgar.toml". */
  label: string;
  value: string;
  onValueChange?: ((value: string) => void) | undefined;
  language?: CodeLanguage | undefined;
  /** 1-based lines that differ from the saved file; they get a green tint. */
  changedLines?: readonly number[] | undefined;
  problem?: CodeProblem | undefined;
  readOnly?: boolean | undefined;
  /** Classes for the box, e.g. a panel background instead of the grey well. */
  className?: string | undefined;
};

const TONE = {
  comment: 'text-muted',
  heading: 'text-run',
  string: 'text-add',
} as const satisfies Record<TokenTone, string>;

const Tokens = ({ text, language }: { text: string; language: CodeLanguage }) =>
  codeTokens(text, language).map((token, i) => (
    <span key={i} className={token.tone === undefined ? undefined : TONE[token.tone]}>
      {token.text}
    </span>
  ));

const Line = ({
  text,
  language,
  problem,
}: {
  text: string;
  language: CodeLanguage;
  problem: CodeProblem | undefined;
}) => {
  if (problem === undefined) return <Tokens text={text} language={language} />;
  const from = problem.from ?? 0;
  const to = problem.to ?? text.length;
  return (
    <>
      <Tokens text={text.slice(0, from)} language={language} />
      <span className="underline decoration-bad decoration-wavy underline-offset-4">
        <Tokens text={text.slice(from, to)} language={language} />
      </span>
      <Tokens text={text.slice(to)} language={language} />
    </>
  );
};

/**
 * A plain text area over a drawn copy of the same text, so the file keeps line numbers,
 * a green tint on changed lines and a wavy underline under the problem while you type.
 */
export const CodeEditor = ({
  label,
  value,
  onValueChange,
  language = 'plain',
  changedLines = [],
  problem,
  readOnly = false,
  className,
}: CodeEditorProps) => {
  const messageId = useId();
  const lines = value.split('\n');
  return (
    <div>
      <div
        className={cn(
          'relative rounded-[10px] bg-well py-2 font-mono text-meta leading-5 text-ink inset-ring-[0.5px] inset-ring-line',
          'transition-shadow duration-140 ease-arrive motion-reduce:transition-none',
          'focus-within:inset-ring-1 focus-within:inset-ring-focus focus-within:ring-3 focus-within:ring-focus/18',
          className,
        )}
      >
        <div aria-hidden="true">
          {lines.map((text, i) => {
            const bad = problem?.line === i + 1;
            return (
              <div
                key={i}
                data-line={i + 1}
                data-changed={changedLines.includes(i + 1) || undefined}
                className={cn(
                  'grid grid-cols-[40px_minmax(0,1fr)] whitespace-pre',
                  changedLines.includes(i + 1) && 'bg-add-soft',
                  bad && 'bg-del-soft',
                )}
              >
                <span
                  className={cn('pe-3.5 text-end select-none', bad ? 'text-bad' : 'text-muted')}
                >
                  {i + 1}
                </span>
                <span className="min-h-5 overflow-hidden">
                  <Line text={text} language={language} problem={bad ? problem : undefined} />
                </span>
              </div>
            );
          })}
        </div>
        <textarea
          aria-label={label}
          aria-invalid={problem === undefined ? undefined : true}
          aria-describedby={problem === undefined ? undefined : messageId}
          value={value}
          readOnly={readOnly}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          wrap="off"
          onChange={(event) => {
            onValueChange?.(event.target.value);
          }}
          className="absolute inset-y-2 start-10 end-0 m-0 resize-none overflow-hidden border-0 bg-transparent p-0 font-mono text-meta leading-5 whitespace-pre text-transparent caret-ink outline-none selection:bg-focus/25"
        />
      </div>
      {problem === undefined ? null : (
        <p
          id={messageId}
          className="m-0 mt-1.5 flex gap-1.5 ps-10 text-meta leading-[18px] text-bad"
        >
          <Icon icon={Alert02Icon} size={14} className="mt-0.5 shrink-0" />
          <span>
            {`Line ${problem.line}: `}
            {problem.message}
          </span>
        </p>
      )}
    </div>
  );
};
