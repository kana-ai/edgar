import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { Transcript, type Turn } from '#ui/data-display/index';
import { fullIn } from '#ui/data-display/log-state';
import { LINE_HEIGHT } from '#ui/data-display/log-window';

const TURNS: readonly Turn[] = [
  {
    id: 'm1',
    kind: 'model',
    who: 'Claude Code',
    stage: 'plan',
    text: 'I will **stream** it.',
    time: '09:12',
  },
  {
    id: 't1',
    kind: 'tool',
    who: 'read_file',
    stage: 'build',
    text: '{"path":"src/audit/export.ts","lines":120}',
    summary: 'src/audit/export.ts',
    time: '09:14',
    outcome: 'ok',
    took: '320ms',
  },
  {
    id: 't2',
    kind: 'tool',
    who: 'bash',
    stage: 'build',
    text: '\x1b[1;31mFAIL\x1b[0m <b>export</b> returns 200',
    time: '09:19',
    outcome: 'failed',
    took: '4.2s',
  },
];

const STAGES = {
  plan: { label: 'Plan', state: 'succeeded', took: '1m 02s' },
  build: { label: 'Build', state: 'running' },
} as const;

const group = (name: RegExp): HTMLElement => screen.getByRole('button', { name });

const log = (): HTMLElement => screen.getByRole('log', { name: 'Run log' });

/**
 * Gives the pane a size and a scroll height, which the test DOM does not lay out.
 * @param el The pane.
 * @param scrollHeight Its whole height.
 */
const size = (el: HTMLElement, scrollHeight: number): void => {
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: scrollHeight });
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: 400 });
};

/**
 * Points the test DOM at an address without loading it, as the test DOM starts on a blank page that has no address to anchor.
 * @param url The address.
 */
const setUrl = (url: string): void => {
  const dom: unknown = Reflect.get(window, 'happyDOM');
  const setURL: unknown =
    typeof dom === 'object' && dom !== null ? Reflect.get(dom, 'setURL') : undefined;
  if (typeof setURL !== 'function') throw new Error('the test DOM cannot set its address');
  Reflect.apply(setURL, dom, [url]);
};

beforeEach(() => {
  setUrl('http://localhost/runs/r1');
  window.history.replaceState(null, '');
});

afterEach(() => {
  setUrl('about:blank');
});

describe('Transcript', () => {
  test('one group per stage in run order, the running stage open and a finished one folded', () => {
    render(<Transcript turns={TURNS} stages={STAGES} />);
    const stages = screen.getAllByRole('button', { name: /(Plan|Build)/ });
    expect(
      stages.map((button) => [button.textContent, button.getAttribute('aria-expanded')]),
    ).toEqual([
      ['DonePlan1m 02s', 'false'],
      ['RunningBuild', 'true'],
    ]);
    expect(within(group(/Build/)).getByText('Running')).toBeInTheDocument();
  });

  test('a failed stage opens by itself', () => {
    render(<Transcript turns={TURNS} stages={{ ...STAGES, plan: { state: 'failed' } }} />);
    expect(group(/plan/).getAttribute('aria-expanded')).toBe('true');
  });

  test('a tool call is a nested group: folded until clicked, a failed one open', () => {
    render(<Transcript turns={TURNS} stages={STAGES} />);
    const read = group(/read_file/);
    expect([
      read.getAttribute('aria-expanded'),
      group(/bash/).getAttribute('aria-expanded'),
    ]).toEqual(['false', 'true']);
    expect(screen.queryByText('"src/audit/export.ts"')).toBeNull();
    fireEvent.click(read);
    expect(group(/read_file/).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('"src/audit/export.ts"').className).toContain('text-add');
  });

  test('colour codes draw as colours, never as escapes or as markup', () => {
    render(<Transcript turns={TURNS} stages={STAGES} />);
    expect(screen.getByText('FAIL').className).toContain('text-bad');
    expect(log().textContent.includes('\x1b')).toBe(false);
    expect(log().querySelector('b')).toBeNull();
    expect(log().textContent).toContain('<b>export</b> returns 200');
  });

  test('an open group stays open when a live refresh sends new copies of the turns', () => {
    const { rerender } = render(<Transcript turns={TURNS} stages={STAGES} />);
    fireEvent.click(group(/read_file/));
    rerender(<Transcript turns={TURNS.map((turn) => ({ ...turn }))} stages={STAGES} />);
    expect(group(/read_file/).getAttribute('aria-expanded')).toBe('true');
  });

  test('Expand all opens every group, then Collapse all folds them', () => {
    render(<Transcript turns={TURNS} stages={STAGES} />);
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    const states = () => screen.getAllByRole('button', { expanded: true }).length;
    expect(states()).toBe(4);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(screen.queryAllByRole('button', { expanded: true })).toHaveLength(0);
  });

  test('search keeps only matching lines, marks the matches and moves between them', () => {
    render(<Transcript turns={TURNS} stages={STAGES} />);
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search the log' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search the log' }), {
      target: { value: 'export' },
    });
    const marks = log().querySelectorAll('mark');
    expect([...marks].map((mark) => mark.textContent)).toEqual(['export', 'export', 'export']);
    expect(screen.getByText('1 of 3')).toBeInTheDocument();
    expect(screen.queryByText('I will')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Next match' }));
    expect(screen.getByText('2 of 3')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Previous match' }));
    fireEvent.click(screen.getByRole('button', { name: 'Previous match' }));
    expect(screen.getByText('3 of 3')).toBeInTheDocument();
  });

  test('a search with no match says so, and Escape closes it and shows every line again', () => {
    render(<Transcript turns={TURNS} stages={STAGES} />);
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search the log' }), {
      target: { value: 'nowhere' },
    });
    expect([
      screen.getByText('No matches').tagName,
      screen.getByText('No line matches the search').tagName,
    ]).toEqual(['SPAN', 'P']);
    fireEvent.keyDown(screen.getByRole('searchbox', { name: 'Search the log' }), { key: 'Escape' });
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.getByRole('button', { name: 'Search' }).getAttribute('aria-pressed')).toBe(
      'false',
    );
    expect(screen.queryByText('No line matches the search')).toBeNull();
  });

  test('a line number copies its line, puts its anchor in the address and marks it', () => {
    const copied: string[] = [];
    render(
      <Transcript
        turns={TURNS}
        stages={STAGES}
        onCopy={(text) => {
          copied.push(text);
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Copy line 7' }));
    expect([copied[0], window.location.hash]).toEqual([
      'FAIL <b>export</b> returns 200',
      '#build-7',
    ]);
    expect(document.getElementById('build-7')?.className).toContain('bg-wait-soft');
  });

  test('an anchor in the address opens the folded stage and tool call of its line and marks it', () => {
    setUrl('http://localhost/runs/r1#build-2');
    render(<Transcript turns={TURNS} stages={{ ...STAGES, build: { state: 'succeeded' } }} />);
    expect(group(/build/).getAttribute('aria-expanded')).toBe('true');
    expect(group(/read_file/).getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById('build-2')?.className).toContain('bg-wait-soft');
  });

  test('timestamps show by default and turn off from the header', () => {
    render(<Transcript turns={TURNS} stages={STAGES} />);
    const toggle = screen.getByRole('button', { name: 'Timestamps' });
    expect([toggle.getAttribute('aria-pressed'), log().querySelector('time')?.textContent]).toEqual(
      ['true', '09:14'],
    );
    fireEvent.click(toggle);
    expect([toggle.getAttribute('aria-pressed'), log().querySelector('time')]).toEqual([
      'false',
      null,
    ]);
  });

  test('long lines wrap by default into as many rows as they need; off, they keep one row', () => {
    const long = 'x'.repeat(300);
    render(
      <Transcript
        turns={[
          { id: 'w', kind: 'model', who: 'Claude Code', stage: 'build', text: long, time: '09:00' },
        ]}
      />,
    );
    const pane = log();
    Object.defineProperty(pane, 'clientWidth', { configurable: true, value: 864 });
    fireEvent.scroll(pane);
    const row = () => document.getElementById('build-1');
    expect(screen.getByRole('button', { name: 'Wrap lines' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(row()?.style.height).toBe(`${3 * LINE_HEIGHT}px`);
    expect(row()?.lastElementChild?.className).toContain('whitespace-break-spaces');
    fireEvent.click(screen.getByRole('button', { name: 'Wrap lines' }));
    expect(row()?.style.height).toBe(`${LINE_HEIGHT}px`);
    expect(row()?.lastElementChild?.className).toContain('whitespace-pre');
  });

  test('full screen fills the window with a history entry, and Escape leaves it', async () => {
    const { container } = render(<Transcript turns={TURNS} stages={STAGES} />);
    const panel = () => container.firstElementChild;
    fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
    expect(panel()?.getAttribute('data-full')).toBe('true');
    expect(panel()?.className).toContain('fixed');
    expect(fullIn(window.history.state)).toBe(true);
    expect(
      screen.getByRole('button', { name: 'Exit full screen' }).getAttribute('aria-pressed'),
    ).toBe('true');
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(panel()?.getAttribute('data-full')).toBeNull();
    });
    expect(screen.getByRole('button', { name: 'Full screen' })).toBeInTheDocument();
  });

  test('a live log follows its end and announces lines; scrolling up stops it, and Jump to newest returns', () => {
    render(<Transcript turns={TURNS} stages={STAGES} live />);
    const pane = log();
    expect(pane.getAttribute('aria-live')).toBe('polite');
    size(pane, 5000);
    pane.scrollTop = 1000;
    fireEvent.scroll(pane);
    expect([
      pane.getAttribute('aria-live'),
      screen.getByRole('button', { name: 'Follow newest lines' }).getAttribute('aria-pressed'),
    ]).toEqual(['off', 'false']);
    fireEvent.click(screen.getByRole('button', { name: 'Jump to newest' }));
    expect([pane.scrollTop, pane.getAttribute('aria-live')]).toEqual([5000, 'polite']);
    expect(screen.queryByRole('button', { name: 'Jump to newest' })).toBeNull();
  });

  test('a finished log does not follow or announce', () => {
    render(<Transcript turns={TURNS} stages={STAGES} />);
    expect(log().getAttribute('aria-live')).toBe('off');
  });

  test('Download log asks for the file, and a loading log says the rest is coming', () => {
    let downloads = 0;
    render(
      <Transcript
        turns={TURNS}
        loading
        onDownload={() => {
          downloads += 1;
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Download raw log' }));
    expect([downloads, screen.getByText('Loading the rest of the log').tagName]).toEqual([1, 'P']);
  });

  test('arrow keys move focus between groups, Home and End to the first and last', () => {
    render(<Transcript turns={TURNS} stages={STAGES} />);
    group(/Plan/).focus();
    fireEvent.keyDown(group(/Plan/), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(group(/Build/));
    fireEvent.keyDown(group(/Build/), { key: 'End' });
    expect(document.activeElement).toBe(group(/bash/));
    fireEvent.keyDown(group(/bash/), { key: 'Home' });
    expect(document.activeElement).toBe(group(/Plan/));
  });

  test('a log of 20,000 lines draws only the rows in view', () => {
    const text = Array.from({ length: 20_000 }, (_, i) => `line ${i + 1}`).join('\n');
    render(
      <Transcript
        turns={[
          { id: 'big', kind: 'model', who: 'Claude Code', stage: 'build', text, time: '09:00' },
        ]}
      />,
    );
    const drawn = log().querySelectorAll('[id^="build-"]').length;
    expect(drawn).toBeGreaterThan(10);
    expect(drawn).toBeLessThan(100);
  });
});
