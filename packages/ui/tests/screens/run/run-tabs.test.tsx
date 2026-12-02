import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { AUDIT_RUN } from '#ui/screens/fixtures/index';
import { RunTabs, type RunTabsProps } from '#ui/screens/run/run-tabs';
import type { RunPage } from '#ui/screens/run/types';

const files = Array.from({ length: 60 }, (_, index) => ({
  path: `src/file-${index + 1}.ts`,
  added: 1,
  removed: 0,
}));

const RUN: RunPage = {
  ...AUDIT_RUN,
  changes: { files, lines: {} },
  transcript: {
    turns: [
      {
        id: 'turn-1',
        kind: 'model',
        who: 'Claude Code',
        stage: 'implement',
        text: 'I added the button.',
        time: '09:45',
      },
    ],
  },
};

const props = (overrides: Partial<RunTabsProps>): RunTabsProps => ({
  run: RUN,
  tab: 'timeline',
  onTabChange: () => undefined,
  selectedStep: undefined,
  onSelectStep: () => undefined,
  selectedFile: undefined,
  onSelectFile: () => undefined,
  onDownloadTranscript: () => undefined,
  onReload: () => undefined,
  ...overrides,
});

describe('RunTabs', () => {
  test('an empty tab says "yet" only while the run can still fill it', () => {
    const ended = { ...RUN, changes: undefined, status: { state: 'succeeded' as const } };
    const { unmount } = render(<RunTabs {...props({ tab: 'changes', run: ended })} />);
    expect(screen.getByText('No changes.')).toBeVisible();
    unmount();
    const going = { ...ended, status: { state: 'running' as const } };
    render(<RunTabs {...props({ tab: 'changes', run: going })} />);
    expect(screen.getByText('No changes yet.')).toBeVisible();
  });

  test('a tab whose data did not load names why and offers Try again, not its empty text', () => {
    const reloads: string[] = [];
    render(
      <RunTabs
        {...props({
          tab: 'checks',
          run: {
            ...RUN,
            checks: undefined,
            failed: [{ tab: 'checks', cause: 'Your role may not read it.' }],
          },
          onReload: () => {
            reloads.push('reload');
          },
        })}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Checks didn’t load' })).toBeVisible();
    expect(screen.getByText(/Your role may not read it\./)).toBeVisible();
    expect(screen.queryByText('No checks have run yet.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(reloads).toEqual(['reload']);
  });

  test('the Screenshots tab says why there is no image, and shows the images in order under what was written', () => {
    const note = 'There is no picture of web: with this change, its build failed.';
    const ended = { ...RUN, status: { state: 'succeeded' as const } };
    const noted = { ...ended, screenshotNotes: [note, note] };
    const { unmount } = render(<RunTabs {...props({ tab: 'screenshots', run: noted })} />);
    expect(screen.getAllByText(note)).toHaveLength(1);
    expect(screen.queryByText('No screenshots.')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Images' })).toBeNull();
    unmount();
    const images = ['Before: /', 'After: /'].map((name, index) => ({ name, src: `/pub/${index}` }));
    render(<RunTabs {...props({ tab: 'screenshots', run: { ...ended, screenshots: images } })} />);
    const items = within(screen.getByRole('list', { name: 'Images' })).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual(['Before: /', 'After: /']);
    expect(screen.queryByRole('list', { name: 'Notes' })).toBeNull();
  });

  test('the file list pages 10 files at a time with the same pager as every list', () => {
    render(<RunTabs {...props({ tab: 'changes' })} />);
    const list = screen.getByRole('list', { name: 'Changed files' });
    expect(within(list).getAllByRole('button')).toHaveLength(10);
    expect(screen.getByText('1–10 of 60 files')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Page 3' }));
    expect(screen.getByText('21–30 of 60 files')).toBeInTheDocument();
    expect(within(list).getByText('src/file-21.ts')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  test('the Checks tab lists checks not run, and says so when the project lists none', () => {
    const notRun = [{ id: 'listed-1', name: 'lint', durationSeconds: 0 }];
    const { unmount } = render(
      <RunTabs
        {...props({ tab: 'checks', run: { ...RUN, checks: { failed: [], passed: [], notRun } } })}
      />,
    );
    const group = screen.getByRole('region', { name: 'Not run' });
    expect(within(group).getByText('lint')).toBeInTheDocument();
    unmount();
    render(
      <RunTabs
        {...props({
          tab: 'checks',
          run: { ...RUN, checks: { failed: [], passed: [], listed: false } },
        })}
      />,
    );
    expect(screen.getByText('This project lists no checks.')).toBeInTheDocument();
  });

  test('while later pages load in the background, the log says the rest is coming', () => {
    render(<RunTabs {...props({ tab: 'transcript', moreTurns: { busy: true } })} />);
    expect(screen.getByText('Loading the rest of the log').tagName).toBe('P');
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  test('a complete transcript shows its lines in the log, and Download raw log asks for the file', () => {
    let downloads = 0;
    render(
      <RunTabs
        {...props({
          tab: 'transcript',
          onDownloadTranscript: () => {
            downloads += 1;
          },
        })}
      />,
    );
    const log = screen.getByRole('log', { name: 'Run log' });
    expect(within(log).getByText('I added the button.')).toBeInTheDocument();
    expect(screen.queryByText('Loading the rest of the log')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Download raw log' }));
    expect(downloads).toBe(1);
  });
});
