import { Button } from '#ui/button/index';
import { Input, RadioList } from '#ui/field/index';
import { Kbd } from '#ui/navigation/index';
import { KeyCap } from '#ui/screens/frame/index';
import type { AnswerOption } from './types';

type AnswerFormProps = {
  options: readonly AnswerOption[];
  /** The picked answer; undefined only when the question has no options. */
  selected: string | undefined;
  text: string;
  busy: boolean;
  /** Why the last answer was refused; the question stays open. */
  refusal: string | null;
  onSelect: (id: string) => void;
  onText: (text: string) => void;
  onSend: () => void;
  onLater: () => void;
};

const KEYS = [
  { keys: ['1', '3'], label: 'pick', range: true },
  { keys: ['↵'], label: 'send', range: false },
  { keys: ['L'], label: 'later', range: false },
  { keys: ['J', 'K'], label: 'next question', range: false },
] as const;

const KeyHints = () => (
  <p className="m-0 flex flex-wrap gap-3.5 text-meta text-muted">
    {KEYS.map((hint) => (
      <span key={hint.label} className="inline-flex items-center gap-1.25">
        {hint.keys.map((key, i) => (
          <span key={key} className="inline-flex items-center gap-1.25">
            {i > 0 && hint.range ? '–' : null}
            <Kbd>{key}</Kbd>
          </span>
        ))}
        {hint.label}
      </span>
    ))}
  </p>
);

const Points = ({ option }: { option: AnswerOption | undefined }) =>
  option?.points === undefined ? null : (
    <ul
      aria-label={`For and against ${option.title}`}
      className="m-0 flex list-none flex-col p-0 ps-4 text-meta text-text"
    >
      {option.points.map((point) => (
        <li
          key={point.text}
          className="flex gap-3.5 border-t border-dashed border-rule py-1.5 first:border-t-0"
        >
          <span aria-hidden="true" className="w-4 shrink-0 text-center text-muted">
            {point.sign}
          </span>
          <span>
            <span className="sr-only">{point.sign === '+' ? 'For: ' : 'Against: '}</span>
            {point.text}
          </span>
        </li>
      ))}
    </ul>
  );

const Foot = ({ refusal, own }: { refusal: string | null; own: boolean }) => {
  if (refusal !== null) {
    return (
      <p role="alert" className="m-0 text-meta text-bad">
        {refusal}
      </p>
    );
  }
  if (own)
    return (
      <p className="m-0 text-meta text-muted">
        Your instruction goes to the run with your answer, as written
      </p>
    );
  return <KeyHints />;
};

/**
 * The answers as the kit's radio list, what speaks for and against the picked one, an optional instruction, Later and Send.
 * @param props The answers, what is picked or typed, and the actions.
 * @returns The form.
 */
export const AnswerForm = (props: AnswerFormProps) => {
  const own = props.text.trim() !== '';
  return (
    <div className="mt-7 flex flex-col gap-4">
      <RadioList
        label="Answers"
        value={props.selected ?? ''}
        choices={props.options.map((option) => ({
          value: option.id,
          label: option.title,
          description: option.description,
          badge: option.recommended === true ? 'Recommended' : undefined,
        }))}
        onValueChange={props.onSelect}
        numbered
      />
      <Points option={props.options.find((option) => option.id === props.selected)} />
      <form
        className="flex items-center gap-2 max-sm:flex-wrap"
        onSubmit={(event) => {
          event.preventDefault();
          props.onSend();
        }}
      >
        <Input
          aria-label="Instruction"
          placeholder={
            props.options.length === 0 ? 'Your answer' : 'Add an instruction, if you like'
          }
          maxLength={4000}
          value={props.text}
          disabled={props.busy}
          onValueChange={props.onText}
          className="min-w-0 flex-1 max-sm:basis-full"
        />
        <Button
          variant="quiet"
          size="lg"
          className="h-10 px-3.5 max-sm:ms-auto"
          disabled={props.busy}
          onClick={props.onLater}
        >
          Later
        </Button>
        <Button type="submit" variant="primary" size="lg" className="h-10" busy={props.busy}>
          Send <KeyCap onPrimary>↵</KeyCap>
        </Button>
      </form>
      <Foot refusal={props.refusal} own={own} />
    </div>
  );
};
