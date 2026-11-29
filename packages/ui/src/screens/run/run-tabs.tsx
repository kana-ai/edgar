import { type ReactNode, useState } from 'react';
import { Button } from '#ui/button/index';
import { Changes, ChecksList, LoadMore, Transcript } from '#ui/data-display/index';
import { StatePage } from '#ui/feedback/index';
import { Tab, TabList, TabPanel, Tabs } from '#ui/navigation/index';
import { RunTimeline } from '#ui/timeline/index';
import { Figure } from '#ui/screens/figures/index';
import type { RunPage, RunTab } from './types';

const TABS = [
  ['timeline', 'Timeline'],
  ['changes', 'Changes'],
  ['checks', 'Checks'],
  ['screenshots', 'Screenshots'],
  ['transcript', 'Transcript'],
] as const satisfies readonly (readonly [RunTab, string])[];

const isTab = (value: string): value is RunTab => TABS.some(([tab]) => tab === value);

const countOf = (run: RunPage, tab: RunTab): string | undefined => {
  switch (tab) {
    case 'changes':
    case 'checks':
    case 'screenshots':
      return run.counts[tab];
    case 'timeline':
    case 'transcript':
      return undefined;
    default:
      tab satisfies never;
      throw new Error('unreachable');
  }
};

const Quiet = ({ children }: { children: string }) => (
  <p className="m-0 px-2.5 py-2 text-body text-muted">{children}</p>
);

type LoadedProps = {
  run: RunPage;
  tab: RunTab;
  onReload: () => void;
  children: ReactNode;
};

/** The tab's content, or, when its data did not load, the plug figure and Try again. */
const Loaded = ({ run, tab, onReload, children }: LoadedProps) => {
  if (run.failed?.includes(tab) !== true) return children;
  const label = TABS.find(([value]) => value === tab)?.[1] ?? tab;
  return (
    <StatePage
      size="section"
      heading="h2"
      className="pt-6"
      figure={<Figure name="plug" label="A plug pulled from its socket" />}
      title={`${label} didn’t load`}
      action={<Button onClick={onReload}>Try again</Button>}
    >
      The server didn’t answer. The run keeps going without this page.
    </StatePage>
  );
};

/** How many changed files the list shows at a time. */
const FILE_PAGE = 20;

/** The later pages of a transcript, read in the background after the first. */
export type MoreTurns = { readonly busy: boolean };

type ChangesPanelProps = {
  changes: NonNullable<RunPage['changes']>;
  selectedFile: string | undefined;
  onSelectFile: (path: string) => void;
};

/** The changed files, 20 at a time, and the diff of the selected one. */
const ChangesPanel = ({ changes, selectedFile, onSelectFile }: ChangesPanelProps) => {
  const [count, setCount] = useState(FILE_PAGE);
  const shown = changes.files.slice(0, count);
  const file = selectedFile ?? shown[0]?.path ?? '';
  return (
    <>
      <Changes
        files={shown}
        selectedKey={file}
        onSelect={onSelectFile}
        lines={changes.lines[file] ?? []}
        note={changes.note}
      />
      {changes.files.length > shown.length ? (
        <LoadMore
          note={`${shown.length} of ${changes.files.length} files`}
          onLoad={() => {
            setCount((current) => current + FILE_PAGE);
          }}
        />
      ) : null}
    </>
  );
};

type TranscriptPanelProps = {
  transcript: RunPage['transcript'];
  live: boolean;
  moreTurns: MoreTurns | undefined;
  onDownload: () => void;
  onCopy: ((text: string) => void) | undefined;
};

/** The run's log under the secrets note and its toolbar, the transcript's note under it; later pages load in the background. */
const TranscriptPanel = ({
  transcript,
  live,
  moreTurns,
  onDownload,
  onCopy,
}: TranscriptPanelProps) => {
  if (transcript === undefined) return <Quiet>Nothing has run yet.</Quiet>;
  return (
    <>
      <Transcript
        turns={transcript.turns}
        stages={transcript.stages}
        live={live}
        loading={moreTurns?.busy ?? false}
        note="Secrets are hidden before anything is saved"
        onDownload={onDownload}
        onCopy={onCopy}
      />
      {transcript.note === undefined ? null : (
        <p className="m-0 px-2.5 py-2 text-body text-muted">{transcript.note}</p>
      )}
    </>
  );
};

export type RunTabsProps = {
  run: RunPage;
  tab: RunTab;
  onTabChange: (tab: RunTab) => void;
  selectedStep: string | undefined;
  onSelectStep: (id: string) => void;
  selectedFile: string | undefined;
  onSelectFile: (path: string) => void;
  onDownloadTranscript: () => void;
  /** Told when Try again is pressed on a tab that did not load. */
  onReload: () => void;
  /** Set while the transcript has later turns than it shows. */
  moreTurns?: MoreTurns | undefined;
  /** Told a log line's link, to copy it. */
  onCopy?: ((text: string) => void) | undefined;
};

/** Timeline, Changes, Checks, Screenshots and Transcript, under one row of tabs. */
export const RunTabs = ({
  run,
  tab,
  onTabChange,
  selectedStep,
  onSelectStep,
  selectedFile,
  onSelectFile,
  onDownloadTranscript,
  onReload,
  moreTurns,
  onCopy,
}: RunTabsProps) => (
  <Tabs
    value={tab}
    onValueChange={(next) => {
      if (isTab(next)) onTabChange(next);
    }}
    className="min-h-0 flex-1 gap-4.5"
  >
    <TabList label="Run views" className="-my-1.5 -ms-2">
      {TABS.map(([value, label]) => (
        <Tab key={value} value={value} count={countOf(run, value)}>
          {label}
        </Tab>
      ))}
    </TabList>
    <TabPanel value="timeline" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <Loaded run={run} tab="timeline" onReload={onReload}>
        <RunTimeline
          stages={run.stages}
          now={run.now}
          selectedKey={selectedStep}
          onSelect={onSelectStep}
        />
      </Loaded>
    </TabPanel>
    <TabPanel value="changes" className="min-h-0 flex-1 overflow-y-auto">
      <Loaded run={run} tab="changes" onReload={onReload}>
        {run.changes === undefined ? (
          <Quiet>No changes yet.</Quiet>
        ) : (
          <ChangesPanel
            changes={run.changes}
            selectedFile={selectedFile}
            onSelectFile={onSelectFile}
          />
        )}
      </Loaded>
    </TabPanel>
    <TabPanel value="checks" className="min-h-0 flex-1 overflow-y-auto">
      <Loaded run={run} tab="checks" onReload={onReload}>
        {run.checks === undefined ? (
          <Quiet>No checks have run yet.</Quiet>
        ) : run.checks.listed === false ? (
          <Quiet>This project lists no checks.</Quiet>
        ) : (
          <ChecksList
            failed={run.checks.failed}
            passed={run.checks.passed}
            notRun={run.checks.notRun}
            heading="h2"
          />
        )}
      </Loaded>
    </TabPanel>
    <TabPanel value="screenshots" className="min-h-0 flex-1 overflow-y-auto">
      <Quiet>Screenshots from the browser checks show here.</Quiet>
    </TabPanel>
    <TabPanel value="transcript" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <Loaded run={run} tab="transcript" onReload={onReload}>
        <TranscriptPanel
          transcript={run.transcript}
          live={run.now !== undefined}
          moreTurns={moreTurns}
          onDownload={onDownloadTranscript}
          onCopy={onCopy}
        />
      </Loaded>
    </TabPanel>
  </Tabs>
);
