import type { ReactNode } from 'react';
import { InputGroup, Select, type SelectOption } from '#ui/field/index';
import { type ConfigChange, StateLine } from '#ui/screens/config-edit/index';
import type { SettingsData } from '#ui/screens/settings/types';

/** What every section needs to show an edit in place and report the next one. */
export type Editing = {
  readonly readOnly: boolean;
  /** Who a Viewer should ask. */
  readonly admin: string;
  readonly change: ConfigChange | undefined;
  readonly justChanged: SettingsData['justChanged'];
  readonly onEdit: (key: string, value: string) => void;
};

export const valueOf = (editing: Editing, key: string, saved: string): string =>
  editing.change?.key === key ? editing.change.value : saved;

export const isChanged = (editing: Editing, key: string): boolean =>
  editing.change?.key === key && editing.change.state.kind !== 'saved';

/** What is wrong with a setting's value: the rule it breaks as typed, or the server's refusal. */
export const reasonOf = (editing: Editing, key: string): string | undefined => {
  if (editing.change?.key !== key) return undefined;
  const { state, problem } = editing.change;
  return state.kind === 'refused' ? state.reason : problem;
};

export const helpOf = (editing: Editing, key: string, help: string): string =>
  editing.justChanged?.key === key ? editing.justChanged.note : help;

/** A file or command name inside running text. */
export const Mono = ({ children }: { children: string }) => (
  <code className="font-mono text-[11.5px] whitespace-nowrap text-ink">{children}</code>
);

export const PageTitle = ({
  title,
  editing,
  children,
}: {
  title: string;
  editing: Editing;
  children: ReactNode;
}) => (
  <div>
    <h2 className="m-0 text-[22px] leading-[30px] font-medium tracking-[-0.02em] text-ink">
      {title}
    </h2>
    <p className="m-0 mt-1 max-w-155 text-body text-text">{children}</p>
    {editing.readOnly ? (
      <StateLine tone="locked" className="mt-3 text-ink">
        {`Only Admins can change settings. You can see every value; ask ${editing.admin} to change one.`}
      </StateLine>
    ) : null}
  </div>
);

export const Section = ({
  title,
  description,
  action,
  children,
  after,
}: {
  title: string;
  description?: string | undefined;
  /** A button beside the title, such as Add. */
  action?: ReactNode | undefined;
  children: ReactNode;
  /** A note under the card. */
  after?: ReactNode | undefined;
}) => (
  <section className="mt-7">
    <div className="flex items-end justify-between gap-4">
      <div className="min-w-0">
        <h3 className="m-0 text-body font-medium text-ink">{title}</h3>
        {description === undefined ? null : (
          <p className="m-0 mt-0.5 text-body text-muted">{description}</p>
        )}
      </div>
      {action}
    </div>
    <div className="mt-2">{children}</div>
    {after}
  </section>
);

export type RowProps = {
  label: ReactNode;
  /** What the setting does; left out when its name says it all. */
  help?: ReactNode | undefined;
  /** The edgar.toml key the row writes. */
  settingKey?: string | undefined;
  changed?: boolean | undefined;
  /** A tile before the label, as on model keys. */
  lead?: ReactNode | undefined;
  /** A quiet line under the help, such as the rule a value follows. */
  hint?: string | undefined;
  children?: ReactNode | undefined;
};

/** One setting: its name, what it does and the key it writes, with the control on the right. */
export const Row = ({
  label,
  help,
  settingKey,
  changed = false,
  lead,
  hint,
  children,
}: RowProps) => (
  <div className="relative flex min-h-15 flex-wrap items-center gap-x-5 gap-y-2 py-2.5 not-first:before:pointer-events-none not-first:before:absolute not-first:before:start-0 not-first:before:end-0 not-first:before:top-0 not-first:before:border-t not-first:before:border-dashed not-first:before:border-rule">
    {lead}
    <div className="min-w-0 flex-1 basis-56">
      <div className="flex items-center gap-1.5 text-body font-medium text-ink">
        {label}
        {changed ? (
          <>
            <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-run" />
            <span className="sr-only">Changed, not saved</span>
          </>
        ) : null}
      </div>
      <p className="m-0 text-meta text-muted">
        {help}
        {settingKey === undefined ? null : (
          <>
            {help === undefined ? null : ' · '}
            <code className="font-mono text-[11.5px]">{settingKey}</code>
          </>
        )}
      </p>
      {hint === undefined ? null : <span className="block text-meta text-muted">{hint}</span>}
    </div>
    {children === undefined ? null : (
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    )}
  </div>
);

/** A value shown as text: for read-only facts and for Viewers. */
export const Value = ({ children, sub }: { children: ReactNode; sub?: string | undefined }) => (
  <span className="text-end text-body whitespace-nowrap text-ink">
    {children}
    {sub === undefined ? null : <span className="block text-meta text-muted">{sub}</span>}
  </span>
);

/** A setting typed as text, with a unit before or after the value when it has one. */
export const TextSetting = ({
  label,
  value,
  onChange,
  invalid = false,
  prefix,
  suffix,
  placeholder,
  className,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  invalid?: boolean | undefined;
  /** A unit in front, e.g. "$". */
  prefix?: string | undefined;
  /** A unit after, e.g. "USD a day". */
  suffix?: string | undefined;
  /** What an empty field means, e.g. "No limit". */
  placeholder?: string | undefined;
  className?: string | undefined;
}) => (
  <InputGroup
    aria-label={label}
    start={prefix}
    end={suffix}
    invalid={invalid}
    placeholder={placeholder}
    value={value}
    onValueChange={(next: string) => {
      onChange(next);
    }}
    className={className}
  />
);

const labelOf = (options: readonly SelectOption[], value: string): string =>
  options.find((option) => option.value === value)?.label ?? value;

/** A setting picked from a list; a Viewer sees the chosen label. */
export const Choice = ({
  editing,
  settingKey,
  label,
  saved,
  options,
  className,
}: {
  editing: Editing;
  settingKey: string;
  label: string;
  saved: string;
  options: readonly SelectOption[];
  className?: string | undefined;
}) => {
  const value = valueOf(editing, settingKey, saved);
  return editing.readOnly ? (
    <Value>{labelOf(options, value)}</Value>
  ) : (
    <Select
      label={label}
      value={value}
      options={options}
      className={className}
      onValueChange={(next) => {
        editing.onEdit(settingKey, next);
      }}
    />
  );
};
