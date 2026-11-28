import { useId } from 'react';
import { cn } from '#ui/styling/index';
import type { AnswerOption } from './types';

export type AnswerOptionsProps = {
  options: readonly AnswerOption[];
  selected: string | undefined;
  onSelect: (id: string) => void;
};

/** The run's answers as one radio group: number, title, the recommended chip, pros and cons on the picked one. */
export const AnswerOptions = ({ options, selected, onSelect }: AnswerOptionsProps) => {
  const name = useId();
  return (
    <div
      role="radiogroup"
      aria-label="Answers"
      className="mt-7 flex flex-col rounded-[12px] p-1 shadow-card inset-ring-[0.5px] inset-ring-line"
    >
      {options.map((option, i) => {
        const on = option.id === selected;
        const prevOn = options[i - 1]?.id === selected;
        return (
          <label
            key={option.id}
            className={cn(
              'relative grid min-h-14 cursor-pointer grid-cols-[20px_minmax(0,1fr)] items-start gap-x-3 rounded-[9px] p-3 text-start has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-focus',
              on ? 'bg-wash' : 'hover-fine:hover:bg-hover',
              /* Dashed rule between rows, inset past the number; none next to the picked row. */
              i > 0 &&
                !on &&
                !prevOn &&
                'before:absolute before:inset-x-3 before:start-11 before:top-0 before:border-t before:border-dashed before:border-rule',
            )}
          >
            <input
              type="radio"
              name={name}
              value={option.id}
              checked={on}
              /* Mirrors the native state for tests that read the attribute. */
              aria-checked={on}
              onChange={() => {
                onSelect(option.id);
              }}
              className="sr-only"
            />
            <span
              className={cn(
                'inline-flex size-5 items-center justify-center rounded-[5px] text-[11px] leading-none font-medium',
                on
                  ? 'bg-primary text-on-primary'
                  : 'text-muted inset-ring-[0.5px] inset-ring-faint',
              )}
            >
              {i + 1}
            </span>
            <span className="min-w-0">
              <span className="flex items-center gap-2 text-body font-medium text-ink">
                {option.title}
                {option.recommended === true ? (
                  <span className="inline-flex h-4.5 items-center rounded-[4px] bg-run-soft px-1.5 text-[11px] font-medium text-run">
                    Recommended
                  </span>
                ) : null}
              </span>
              <span className="block text-body text-muted">{option.description}</span>
              {on && option.points !== undefined ? (
                <span className="mt-2 flex flex-col gap-0.5 text-meta leading-[18px] text-text">
                  {option.points.map((point) => (
                    <span key={point.text} className="flex gap-2">
                      <span aria-hidden="true" className="w-2 text-muted">
                        {point.sign}
                      </span>
                      <span>
                        <span className="sr-only">
                          {point.sign === '+' ? 'For: ' : 'Against: '}
                        </span>
                        {point.text}
                      </span>
                    </span>
                  ))}
                </span>
              ) : null}
            </span>
          </label>
        );
      })}
    </div>
  );
};
