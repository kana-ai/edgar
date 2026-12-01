import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import { Select } from '#ui/field/index';
import type { Theme } from '#ui/navigation/index';
import { type Editing, PageTitle, Row, Section } from '#ui/screens/settings/sections/settings-rows';
import type { PreferencesData } from '#ui/screens/settings/types';

/** The appearances in the order the account menu shows them, with their names. */
const THEMES = [
  ['system', 'System'],
  ['light', 'Light'],
  ['dark', 'Dark'],
] as const satisfies readonly (readonly [Theme, string])[];

/**
 * The appearance as three side-by-side choices, the chosen one filled.
 * @param props The chosen appearance and what picks another.
 * @returns The radio group.
 */
const ThemeChoice = ({ theme, onTheme }: { theme: Theme; onTheme: (theme: Theme) => void }) => (
  <RadioGroup
    aria-label="Theme"
    value={theme}
    onValueChange={(next: unknown) => {
      const picked = THEMES.find(([value]) => value === next);
      if (picked !== undefined) onTheme(picked[0]);
    }}
    className="inline-flex gap-0.5"
  >
    {THEMES.map(([value, label]) => (
      <Radio.Root
        key={value}
        value={value}
        className="inline-flex h-6.5 cursor-pointer items-center rounded-[6px] border-0 bg-transparent px-2.5 text-body text-muted outline-none focus-visible:ring-2 focus-visible:ring-focus data-[checked]:bg-selected data-[checked]:font-medium data-[checked]:text-ink"
      >
        {label}
      </Radio.Root>
    ))}
  </RadioGroup>
);

export type PreferencesSectionProps = {
  data: PreferencesData;
  editing: Editing;
  onTheme: (theme: Theme) => void;
  onTimeZone: (zone: string) => void;
  onStartPage: (page: string) => void;
};

/**
 * Your own display choices: the appearance, the time zone times are shown in, and the page EDGAR opens on; a Viewer changes them too, since they are only theirs.
 * @param props The choices, the editing state, read only for the title's locked line, and what changes each choice.
 * @returns The Preferences page.
 */
export const PreferencesSection = ({
  data,
  editing,
  onTheme,
  onTimeZone,
  onStartPage,
}: PreferencesSectionProps) => (
  <>
    <PageTitle title="Preferences" editing={{ ...editing, readOnly: false }}>
      Only for you. Teammates keep their own.
    </PageTitle>
    <Section title="Display">
      <Row label="Theme" help="Also in the account menu. Saved in this browser.">
        <ThemeChoice theme={data.theme} onTheme={onTheme} />
      </Row>
      <Row label="Time zone" help="For times on runs, chat and usage. Saved in this browser.">
        <Select
          label="Time zone"
          value={data.timeZone}
          options={data.timeZones}
          onValueChange={onTimeZone}
        />
      </Row>
      <Row label="Start page" help="Where EDGAR opens after you sign in or follow a link to it.">
        <Select
          label="Start page"
          value={data.startPage}
          options={data.startPages}
          onValueChange={onStartPage}
        />
      </Row>
    </Section>
  </>
);
