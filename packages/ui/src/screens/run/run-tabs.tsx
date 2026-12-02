import type { ReactNode } from 'react';
import { Button } from '#ui/button/index';
import { Changes, ChecksList, type ShownState, Transcript } from '#ui/data-display/index';
import { StatePage } from '#ui/feedback/index';
import { Tab, TabList, TabPanel, Tabs, usePaged } from '#ui/navigation/index';
import { RunTimeline } from '#ui/timeline/index';
import { Attachment } from '#ui/screens/chat/attachment';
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

const ENDED: ReadonlySet<ShownState> = new Set(['succeeded', 'failed', 'cancelled', 'declined']);

/**
 * Picks the empty line of a tab: "yet" only while the run can still fill it.
 * @param run The run.
 * @param open The words while the run is queued or going.
 * @param ended The words once it ended.
 * @returns The words that fit the run.
 */
const emptyLine = (run: RunPage, open: string, ended: string): string =>
  ENDED.has(run.status.state) ? ended : open;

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

/** The tab's content, or, when its data did not load, the plug figure, why it did not load, and Try again. */
const Loaded = ({ run, tab, onReload, children }: LoadedProps) => {
  const failed = run.failed?.find((part) => part.tab === tab);
  if (failed === undefined) return children;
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
      {`${failed.cause} The run keeps going without this page.`}
    </StatePage>
  );
};

type ScreenshotsPanelProps = {
  images: NonNullable<RunPage['screenshots']>;
  notes: NonNullable<RunPage['screenshotNotes']>;
};

/**
 * What was written beside the images a run kept, then the images, each a thumbnail that opens the whole image, with its words under it.
 * @param props The images and the lines.
 * @returns The lines and the list.
 */
const ScreenshotsPanel = ({ images, notes }: ScreenshotsPanelProps) => (
  <>
    {notes.length > 0 && (
      <ul aria-label="Notes" className="m-0 flex list-none flex-col gap-1 px-2.5 py-2">
        {[...new Set(notes)].map((note) => (
          <li key={note} className="text-body text-muted">
            {note}
          </li>
        ))}
      </ul>
    )}
    {images.length > 0 && (
      <ul aria-label="Images" className="m-0 flex list-none flex-wrap gap-4 px-2.5 py-2">
        {images.map((image) => (
          <li key={image.src} className="flex w-60 flex-col gap-1.5">
            <Attachment image={{ src: image.src, alt: image.name, progress: 1 }} />
            <span className="text-body text-muted wrap-anywhere">{image.name}</span>
          </li>
        ))}
      </ul>
    )}
  </>
);

/** The later pages of a transcript, read in the background after the first. */
export type MoreTurns = { readonly busy: boolean };

type ChangesPanelProps = {
  changes: NonNullable<RunPage['changes']>;
  selectedFile: string | undefined;
  onSelectFile: (path: string) => void;
};

/** The changed files, a page at a time, and the diff of the selected one; the pager stays under them while the list and the code scroll. */
const ChangesPanel = ({ changes, selectedFile, onSelectFile }: ChangesPanelProps) => {
  const [shown, pager] = usePaged(changes.files, 'files', 'ps-0 pe-0', 'Pages of changed files');
  const file = selectedFile ?? shown[0]?.path ?? '';
  return (
    <>
      <Changes
        files={shown}
        selectedKey={file}
        onSelect={onSelectFile}
        lines={changes.lines[file] ?? []}
        note={changes.note}
        className="min-h-0 flex-1"
      />
      <div className="shrink-0">{pager}</div>
    </>
  );
};

type TranscriptPanelProps = {
  transcript: RunPage['transcript'];
  /** What the tab says while the run has no transcript. */
  empty: string;
  live: boolean;
  moreTurns: MoreTurns | undefined;
  onDownload: () => void;
  onCopy: ((text: string) => void) | undefined;
};

/** The run's log under the secrets note and its toolbar, the transcript's note under it; later pages load in the background. */
const TranscriptPanel = ({
  transcript,
  empty,
  live,
  moreTurns,
  onDownload,
  onCopy,
}: TranscriptPanelProps) => {
  if (transcript === undefined) return <Quiet>{empty}</Quiet>;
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
    <TabPanel value="changes" className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <Loaded run={run} tab="changes" onReload={onReload}>
        {run.changes === undefined ? (
          <Quiet>{emptyLine(run, 'No changes yet.', 'No changes.')}</Quiet>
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
          <Quiet>{emptyLine(run, 'No checks have run yet.', 'No checks ran.')}</Quiet>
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
      <Loaded run={run} tab="screenshots" onReload={onReload}>
        {run.screenshots === undefined && run.screenshotNotes === undefined ? (
          <Quiet>{emptyLine(run, 'No screenshots yet.', 'No screenshots.')}</Quiet>
        ) : (
          <ScreenshotsPanel images={run.screenshots ?? []} notes={run.screenshotNotes ?? []} />
        )}
      </Loaded>
    </TabPanel>
    <TabPanel value="transcript" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <Loaded run={run} tab="transcript" onReload={onReload}>
        <TranscriptPanel
          transcript={run.transcript}
          empty={emptyLine(run, 'Nothing has run yet.', 'Nothing ran.')}
          live={run.now !== undefined}
          moreTurns={moreTurns}
          onDownload={onDownloadTranscript}
          onCopy={onCopy}
        />
      </Loaded>
    </TabPanel>
  </Tabs>
);
