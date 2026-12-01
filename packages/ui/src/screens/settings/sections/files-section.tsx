import { type ReactNode, useState } from 'react';
import { Button } from '#ui/button/index';
import { StatusChip } from '#ui/data-display/index';
import { CodeEditor } from '#ui/field/index';
import { type Editing, PageTitle, Row } from '#ui/screens/settings/sections/settings-rows';
import type { FilesData, SettingsVariable } from '#ui/screens/settings/types';

type FileName = 'edgar.config.ts' | 'edgar.toml' | '.env';

const HELP = {
  'edgar.config.ts': 'Projects, feeds and extensions',
  'edgar.toml':
    'Seeded the organization, roles and invitations at first setup. The database holds them now.',
  '.env': 'Workspace secrets. Only names are shown, never values.',
} as const satisfies Record<FileName, string>;

/** The variables .env can set, by name, each with whether it is set; never a value. */
const Names = ({ variables }: { variables: readonly SettingsVariable[] }) => (
  <ul
    aria-label=".env names"
    className="m-0 mb-3 list-none rounded-[10px] bg-well px-3 py-1 inset-ring-[0.5px] inset-ring-line"
  >
    {variables.map((variable) => (
      <li
        key={variable.name}
        className="flex min-h-8 items-center justify-between gap-3 py-1 not-first:border-t not-first:border-dashed not-first:border-rule"
      >
        <code className="min-w-0 font-mono text-meta break-all text-ink">{variable.name}</code>
        {variable.set ? (
          <StatusChip state="succeeded" label="Set" size="sm" />
        ) : (
          <StatusChip state="parked" label="Not set" size="sm" />
        )}
      </li>
    ))}
  </ul>
);

/**
 * One file: its name and what it holds, with a button that opens it under the row, or a plain line when the deployment has none.
 * @param props The file, what its button says, and what it opens.
 * @returns The row, and what it shows while open.
 */
const FileRow = ({
  name,
  view,
  children,
}: {
  name: FileName;
  /** "View", or "View names" for .env. */
  view: string;
  /** What the button opens; left out when the deployment has no such file. */
  children: ReactNode | undefined;
}) => {
  const [open, setOpen] = useState(false);
  const absent = children === undefined;
  return (
    <>
      <Row
        label={<code className="font-mono text-body">{name}</code>}
        help={HELP[name]}
        hint={absent ? 'Not in this deployment' : undefined}
      >
        {absent ? undefined : (
          <Button
            aria-expanded={open}
            aria-label={`${open ? 'Hide' : view}, ${name}`}
            onClick={() => {
              setOpen(!open);
            }}
          >
            {open ? 'Hide' : view}
          </Button>
        )}
      </Row>
      {open ? children : null}
    </>
  );
};

/** A file's text, read-only; a line wider than the page scrolls inside the box, not the page. */
const Text = ({ name, text, toml }: { name: string; text: string; toml: boolean }) => (
  <div className="mb-3 overflow-x-auto rounded-[10px]">
    <CodeEditor
      label={name}
      value={text}
      language={toml ? 'toml' : 'plain'}
      readOnly
      className="w-max min-w-full pe-3"
    />
  </div>
);

export type FilesSectionProps = {
  files: FilesData;
  editing: Editing;
};

/**
 * The files this deployment reads at start, each shown read-only under its row; .env shows only its names.
 * shortcut: edgar.config.ts shows as plain text, since the code editor knows no TypeScript; colour it when the editor learns it.
 * @param props The files and the editing state.
 * @returns The Files page.
 */
export const FilesSection = ({ files, editing }: FilesSectionProps) => (
  <>
    <PageTitle title="Files" editing={editing}>
      The files this deployment reads at start. Shown read-only; change them where EDGAR is
      deployed.
    </PageTitle>
    <div className="mt-5">
      <FileRow name="edgar.config.ts" view="View">
        {files.config === undefined ? undefined : (
          <Text name="edgar.config.ts" text={files.config} toml={false} />
        )}
      </FileRow>
      <FileRow name="edgar.toml" view="View">
        {files.toml === undefined ? undefined : <Text name="edgar.toml" text={files.toml} toml />}
      </FileRow>
      <FileRow name=".env" view="View names">
        {files.variables === undefined ? undefined : <Names variables={files.variables} />}
      </FileRow>
    </div>
  </>
);
