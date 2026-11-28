import { useState } from 'react';
import { Button } from '#ui/button/index';
import { StatusIcon } from '#ui/data-display/index';
import { StatePage } from '#ui/feedback/index';
import { CodeEditor } from '#ui/field/index';
import { Tab, TabList, Tabs } from '#ui/navigation/index';
import { diffLines } from '#ui/screens/config-edit/index';
import { Figure } from '#ui/screens/figures/index';
import { KeyCap } from '#ui/screens/frame/index';
import { type Editing, Mono, PageTitle } from '#ui/screens/settings/sections/settings-rows';
import type { SettingsFile } from '#ui/screens/settings/types';

const changedLines = (file: SettingsFile): readonly number[] =>
  file.draft === undefined
    ? []
    : diffLines(file.saved, file.draft, 0)
        .lines.filter((line) => line.kind === 'add')
        .map((line) => line.number);

const Footer = ({ file }: { file: SettingsFile }) => {
  if (file.note !== undefined) return <span>{file.note}</span>;
  if (file.problem !== undefined) {
    return (
      <>
        <StatusIcon state="failed" />
        <span>
          Checked as you type · <b className="font-medium text-bad">1 problem</b> · Save is off
          until it passes
        </span>
      </>
    );
  }
  return (
    <span>
      {file.draft === undefined ? 'Matches the file on disk' : 'Checked as you type · no problems'}
    </span>
  );
};

export type FilesSectionProps = {
  files: readonly SettingsFile[];
  /** "Last written 10:14 by Ada Park, in Settings". */
  written: string;
  editing: Editing;
  onChange: (name: string, text: string) => void;
  onSave: (name: string) => void;
  onDiscard: (name: string) => void;
};

/** The two files behind every setting, editable as text with the same check as the CLI. */
export const FilesSection = ({
  files,
  written,
  editing,
  onChange,
  onSave,
  onDiscard,
}: FilesSectionProps) => {
  const [name, setName] = useState(files[0]?.name ?? '');
  const file = files.find((f) => f.name === name) ?? files[0];
  return (
    <>
      <PageTitle title="Files" editing={editing}>
        The two files behind every setting. Settings, <Mono>edgar config set</Mono> and a text
        editor on the server all change them, and each change gets the same check.
      </PageTitle>
      <div className="mt-5 mb-2 flex items-center gap-2">
        <Tabs value={name} onValueChange={setName}>
          <TabList label="Settings files">
            {files.map((f) => (
              <Tab key={f.name} value={f.name}>
                {f.name}
              </Tab>
            ))}
          </TabList>
        </Tabs>
        {file?.note === undefined ? (
          <span className="ms-auto text-meta text-muted">{written}</span>
        ) : null}
      </div>
      {file?.absent === true ? (
        <StatePage
          size="section"
          className="pt-10"
          figure={<Figure name="drawer" label="An empty filing drawer" />}
          title={`No ${file.name}`}
        >
          {file.note}
        </StatePage>
      ) : null}
      {file === undefined || file.absent === true ? null : (
        <>
          <CodeEditor
            label={file.name}
            value={file.draft ?? file.saved}
            language={file.language}
            changedLines={changedLines(file)}
            problem={file.problem}
            readOnly={editing.readOnly || file.note !== undefined}
            onValueChange={(text) => {
              onChange(file.name, text);
            }}
          />
          <div className="mt-3 flex items-center gap-2 text-meta text-muted">
            <Footer file={file} />
            <span className="flex-1" />
            {editing.readOnly || file.note !== undefined ? null : (
              <>
                <Button
                  disabled={file.draft === undefined}
                  onClick={() => {
                    onDiscard(file.name);
                  }}
                >
                  Discard
                </Button>
                <Button
                  variant="primary"
                  disabled={file.draft === undefined || file.problem !== undefined}
                  onClick={() => {
                    onSave(file.name);
                  }}
                >
                  Save <KeyCap onPrimary>⌘S</KeyCap>
                </Button>
              </>
            )}
          </div>
        </>
      )}
    </>
  );
};
