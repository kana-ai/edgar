import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  anchorOf,
  groupsOf,
  type LogLine,
  type LogRow,
  type LogStage,
  openByDefault,
  rowsOf,
  stageKey,
  type StageGroup,
  type ToolLine,
  toolKey,
  type Turn,
} from './log-lines';
import { LINE_HEIGHT, offsetsOf, rowHeight, type Wrap } from './log-window';

/** The scrolling element of the log. */
export type Pane = RefObject<HTMLDivElement | null>;

/** What the log's state is built from. */
export type LogInput = {
  readonly turns: readonly Turn[];
  readonly stages?: Readonly<Record<string, LogStage>> | undefined;
  readonly live?: boolean | undefined;
  /** Whether timestamps start shown; they do when left out. */
  readonly times?: boolean | undefined;
  readonly onCopy?: ((text: string) => void) | undefined;
};

/** The width of the line number column, in pixels; matches the gutter's `w-14`. */
const NUMBER_WIDTH = 56;

/** The width of the clock column, in pixels; matches the gutter's `w-18`. */
const TIME_WIDTH = 72;

/** The width of one monospace character used before the pane is measured. */
const FALLBACK_CHAR = 7.2;

/** The history entry key that marks the log as full screen, so Back leaves it and a reload keeps it. */
const FULL_KEY = 'edgarLog';

/**
 * Says whether a row is a group a click folds: a stage or a tool call.
 * @param row The row.
 * @returns True for a group.
 */
export const isGroup = (row: LogRow | undefined): boolean =>
  row !== undefined && row.kind !== 'line';

/**
 * The key a group row keeps its open state under.
 * @param row The row.
 * @returns The key, or undefined for a plain line.
 */
export const keyOf = (row: LogRow): string | undefined => {
  if (row.kind === 'stage') return stageKey(row.group.name);
  return row.kind === 'tool' ? toolKey(row.turn.id) : undefined;
};

/**
 * Says what a scroll means for following: within two lines of the end the pane is at its end; anywhere else the reader moved away and following stops.
 * @param distance The pixels between the view's bottom and the log's end.
 * @returns Whether the pane is at its end, and whether to keep following.
 */
export const followAfter = (distance: number): { atEnd: boolean; keep: boolean } => {
  const atEnd = distance <= LINE_HEIGHT * 2;
  return { atEnd, keep: atEnd };
};

/**
 * Reads the line anchor from an address's hash.
 * @param hash The hash, e.g. "#build-12".
 * @returns The anchor, or undefined for none.
 */
export const anchorIn = (hash: string): string | undefined => {
  const id = decodeURIComponent(hash.replace(/^#/, ''));
  return id === '' ? undefined : id;
};

/**
 * Says whether a history entry marks the log as full screen.
 * @param state The entry's state.
 * @returns True when it does.
 */
export const fullIn = (state: unknown): boolean =>
  typeof state === 'object' && state !== null && FULL_KEY in state && state[FULL_KEY] === 'full';

/**
 * Keeps which stages and tool calls are open: Expand all or Collapse all sets every one, a click flips one, an anchor opens what it needs, else each follows its default.
 * @param groups The stages.
 * @returns Whether a key is open, the toggle, the opener for an anchor, whether every group is open, and the setter for all.
 */
const useOpen = (groups: readonly StageGroup[]) => {
  const defaults = useMemo(() => openByDefault(groups), [groups]);
  const [every, setEveryState] = useState<boolean | undefined>(undefined);
  const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const isOpen = useCallback(
    (key: string): boolean => chosen.get(key) ?? every ?? defaults.has(key),
    [chosen, every, defaults],
  );
  const onToggle = useCallback(
    (key: string) => {
      setChosen((current) =>
        new Map(current).set(key, !(current.get(key) ?? every ?? defaults.has(key))),
      );
    },
    [every, defaults],
  );
  const reveal = useCallback((keys: readonly string[]) => {
    setChosen(
      (current) => new Map([...current, ...keys.map((key): [string, boolean] => [key, true])]),
    );
  }, []);
  const setEvery = (open: boolean) => {
    setEveryState(open);
    setChosen(new Map());
  };
  const everyOpen =
    groups.length > 0 &&
    groups.every(
      (group) =>
        isOpen(stageKey(group.name)) &&
        group.lines.every((line) => line.kind !== 'tool' || isOpen(toolKey(line.turn.id))),
    );
  return { isOpen, onToggle, reveal, everyOpen, setEvery };
};

/**
 * Tracks how far the pane is scrolled, its size, and the width of one character of its font.
 * @param pane The scrolling pane.
 * @param probe A hidden run of 100 characters in the pane's font.
 * @returns The view and the function that measures it again.
 */
const useView = (pane: Pane, probe: RefObject<HTMLSpanElement | null>) => {
  const [view, setView] = useState({ top: 0, height: 0, width: 0, char: FALLBACK_CHAR });
  const measure = useCallback(() => {
    const el = pane.current;
    if (el === null) return;
    const char = (probe.current?.getBoundingClientRect().width ?? 0) / 100;
    setView({
      top: el.scrollTop,
      height: el.clientHeight,
      width: el.clientWidth,
      char: char > 0 ? char : FALLBACK_CHAR,
    });
  }, [pane, probe]);
  useEffect(() => {
    const el = pane.current;
    if (el === null || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [measure, pane]);
  return { view, measure };
};

/**
 * Keeps whether the pane follows the newest line, and whether it sits at its end; scrolling away from the end stops following.
 * @param live Whether to follow from the start.
 * @returns Whether it follows, whether the pane is at its end, the setter, and the scroll handler.
 */
const useFollow = (live: boolean) => {
  const [follow, setFollow] = useState(live);
  const [atEnd, setAtEnd] = useState(true);
  const onScroll = (el: HTMLElement) => {
    const next = followAfter(el.scrollHeight - el.scrollTop - el.clientHeight);
    setAtEnd(next.atEnd);
    if (!next.keep) setFollow(false);
  };
  return { follow, atEnd, setFollow, onScroll };
};

/**
 * Keeps the search: whether its box is open, the words, and which match is current.
 * @param rows The rows shown, already filtered to matches while searching.
 * @param query The words searched for.
 * @returns The search state, the matches, the current one's place and the moves.
 */
const useSearch = (rows: readonly LogRow[], query: string) => {
  const [hit, setHit] = useState(0);
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (needle === '') return [];
    return rows.flatMap((row, i) =>
      row.kind !== 'stage' && row.text.toLowerCase().includes(needle) ? [i] : [],
    );
  }, [rows, query]);
  const move = (step: number): number | undefined => {
    if (matches.length === 0) return undefined;
    const next = (hit + step + matches.length) % matches.length;
    setHit(next);
    return matches[next];
  };
  return {
    matches,
    current: matches.length === 0 ? undefined : matches[hit % matches.length],
    place: matches.length === 0 ? 0 : (hit % matches.length) + 1,
    move,
    reset: () => {
      setHit(0);
    },
  };
};

/**
 * Follows the address's line anchor: once that line has loaded, it opens its stage and tool call, marks it and scrolls to it.
 * @param groups The stages.
 * @param reveal Opens the keys an anchor needs.
 * @param onFound Told the anchor once its line is open.
 */
const useAnchor = (
  groups: readonly StageGroup[],
  reveal: (keys: readonly string[]) => void,
  onFound: (id: string) => void,
) => {
  const pending = useRef<string | undefined>(undefined);
  const [changed, setChanged] = useState(0);
  useEffect(() => {
    pending.current = anchorIn(window.location.hash);
    const read = () => {
      pending.current = anchorIn(window.location.hash);
      setChanged((count) => count + 1);
    };
    window.addEventListener('hashchange', read);
    return () => {
      window.removeEventListener('hashchange', read);
    };
  }, []);
  useEffect(() => {
    const id = pending.current;
    const keys = id === undefined ? undefined : anchorOf(groups, id);
    if (id === undefined || keys === undefined) return;
    pending.current = undefined;
    reveal(keys);
    onFound(id);
  }, [changed, groups, reveal, onFound]);
};

const onHistory = (changed: () => void) => {
  window.addEventListener('popstate', changed);
  return () => {
    window.removeEventListener('popstate', changed);
  };
};
const fullNow = () => fullIn(window.history.state);
const notFull = () => false;

/**
 * Keeps whether the log fills the window: opening adds a history entry, so Back or Escape leaves it and a reload keeps it; Escape is taken before the page's own keys see it.
 * @returns Whether it is full screen and the setter.
 */
const useFullScreen = () => {
  const full = useSyncExternalStore(onHistory, fullNow, notFull);
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const setFull = useCallback((open: boolean) => {
    const marked = fullIn(window.history.state);
    if (open && !marked) {
      const state: unknown = window.history.state;
      const base = typeof state === 'object' && state !== null ? state : {};
      window.history.pushState({ ...base, [FULL_KEY]: 'full' }, '');
      redraw();
    }
    if (!open && marked) window.history.back();
  }, []);
  useEffect(() => {
    if (!full) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      setFull(false);
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
    };
  }, [full, setFull]);
  return { full, setFull };
};

/**
 * Keeps the heights of rows that came out taller than counted, e.g. lines of wide characters, until the layout changes.
 * @param layout A key of what the counted heights depend on.
 * @returns The corrected heights and the function that records one.
 */
const useTaller = (layout: string) => {
  const [taller, setTaller] = useState({ layout, heights: new Map<string, number>() });
  const heights = taller.layout === layout ? taller.heights : undefined;
  const record = useCallback(
    (id: string, height: number) => {
      setTaller((current) => {
        const known = current.layout === layout ? current.heights : new Map<string, number>();
        if ((known.get(id) ?? 0) >= height) return current;
        return { layout, heights: new Map(known).set(id, height) };
      });
    },
    [layout],
  );
  return { heights, record };
};

/**
 * Scrolls an element to a height.
 * @param el The element.
 * @param top The height, in pixels from the top.
 */
export const scrollPane = (el: HTMLElement, top: number): void => {
  el.scrollTo({ top });
};

/**
 * Scrolls the pane so a row sits in view.
 * @param pane The scrolling pane.
 * @param offsets Where each row starts.
 * @param index The row.
 * @param center True puts it in the middle, else it only comes into view.
 */
const scrollToRow = (
  pane: Pane,
  offsets: readonly number[],
  index: number,
  center: boolean,
): void => {
  const el = pane.current;
  const top = offsets[index];
  if (el === null || top === undefined) return;
  const bottom = offsets[index + 1] ?? top;
  const height = el.clientHeight;
  if (center) scrollPane(el, Math.max(0, top - height / 2));
  else if (top < el.scrollTop) scrollPane(el, top);
  else if (bottom > el.scrollTop + height) scrollPane(el, bottom - height);
};

/**
 * Finds the group row a key moves focus to: the next or previous group, the first or the last.
 * @param rows The rows.
 * @param at The focused row.
 * @param key The key pressed.
 * @returns The row to focus, or undefined when the key does not move focus.
 */
const groupTarget = (rows: readonly LogRow[], at: number, key: string): number | undefined => {
  const groups = rows.flatMap((row, i) => (isGroup(row) ? [i] : []));
  switch (key) {
    case 'ArrowDown':
      return groups.find((i) => i > at);
    case 'ArrowUp':
      return groups.findLast((i) => i < at);
    case 'Home':
      return groups[0];
    case 'End':
      return groups.at(-1);
    default:
      return undefined;
  }
};

/**
 * Puts the view settings together: timestamps and wrap, on by default, the search box, the marked line and full screen.
 * @param shown Whether timestamps start shown.
 * @returns The settings and their setters.
 */
const useSettings = (shown: boolean) => {
  const [times, setTimes] = useState(shown);
  const [wrap, setWrap] = useState(true);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [lit, setLit] = useState<string | undefined>(undefined);
  const [scrollTo, setScrollTo] = useState<string | undefined>(undefined);
  const [focusRow, setFocusRow] = useState<number | undefined>(undefined);
  return {
    times,
    setTimes,
    wrap,
    setWrap,
    searching,
    setSearching,
    query,
    setQuery,
    lit,
    setLit,
    scrollTo,
    setScrollTo,
    focusRow,
    setFocusRow,
  };
};

/**
 * Puts the log's state together: its stages and rows with their heights, open groups, settings, search, follow, full screen and the view.
 * @param input The turns, stages and live flag.
 * @returns The state the header and pane draw from.
 */
const useLogState = (input: LogInput) => {
  const pane = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const groups = useMemo(() => groupsOf(input.turns, input.stages), [input.turns, input.stages]);
  const open = useOpen(groups);
  const settings = useSettings(input.times ?? true);
  const { view, measure } = useView(pane, probe);
  const wrap: Wrap | undefined = settings.wrap
    ? {
        width: view.width,
        char: view.char,
        gutter: NUMBER_WIDTH + (settings.times ? TIME_WIDTH : 0),
      }
    : undefined;
  const taller = useTaller(
    wrap === undefined ? 'nowrap' : `${wrap.width}:${wrap.char}:${wrap.gutter}`,
  );
  const rows = useMemo(
    () => rowsOf(groups, open.isOpen, settings.query),
    [groups, open.isOpen, settings.query],
  );
  const heightOf = (row: LogRow): number =>
    (row.kind === 'line' ? taller.heights?.get(row.id) : undefined) ?? rowHeight(row, wrap);
  const offsets = offsetsOf(rows, heightOf);
  return {
    ...settings,
    pane,
    probe,
    groups,
    open,
    rows,
    offsets,
    heightOf,
    taller,
    view,
    measure,
    follow: useFollow(input.live ?? false),
    search: useSearch(rows, settings.query),
    screen: useFullScreen(),
  };
};

type LogState = ReturnType<typeof useLogState>;

/**
 * Moves the pane on its own: to the address's anchor once its line loads, to the end while following, to a row asked for, and focus to a group moved to.
 * @param log The log's state.
 */
const usePaneMoves = (log: LogState): void => {
  const { pane, rows, offsets, measure, setLit, setScrollTo, scrollTo, focusRow, view } = log;
  const { follow, setFollow } = log.follow;
  const onFound = useCallback(
    (id: string) => {
      setLit(id);
      setFollow(false);
      setScrollTo(id);
    },
    [setLit, setFollow, setScrollTo],
  );
  useAnchor(log.groups, log.open.reveal, onFound);
  const total = offsets.at(-1) ?? 0;
  useLayoutEffect(() => {
    const el = pane.current;
    if (follow && el !== null) scrollPane(el, el.scrollHeight);
  }, [follow, total, pane, log.screen.full]);
  useLayoutEffect(() => {
    if (scrollTo === undefined) return;
    const index = rows.findIndex((row) => row.kind !== 'stage' && row.id === scrollTo);
    if (index === -1) return;
    scrollToRow(pane, offsets, index, true);
    setScrollTo(undefined);
    measure();
  }, [scrollTo, rows, offsets, pane, measure, setScrollTo]);
  useLayoutEffect(() => {
    if (focusRow === undefined) return;
    pane.current?.querySelector<HTMLElement>(`[data-row="${focusRow}"]`)?.focus();
  }, [focusRow, view, pane]);
};

/**
 * The log's state with what the reader does: copying a line and marking its anchor, the next or previous match, focus between groups, a new search, and back to the top.
 * @param input The turns, stages, live flag and copy handler.
 * @returns The state, with the handlers the header and pane call.
 */
export const useLog = (input: LogInput) => {
  const log = useLogState(input);
  usePaneMoves(log);
  const { pane, rows, offsets, measure, search, setLit, setFocusRow } = log;
  const { setFollow } = log.follow;
  const { onCopy } = input;
  const onAnchor = useCallback(
    (line: LogLine | ToolLine) => {
      const url = new URL(window.location.href);
      url.hash = line.id;
      window.history.replaceState(window.history.state, '', url);
      setLit(line.id);
      onCopy?.(line.text);
    },
    [onCopy, setLit],
  );
  const onMove = (step: number) => {
    const index = search.move(step);
    if (index === undefined) return;
    setFollow(false);
    scrollToRow(pane, offsets, index, true);
    measure();
  };
  const onKey = useCallback(
    (at: number, key: string): boolean => {
      const index = groupTarget(rows, at, key);
      if (index === undefined) return false;
      setFollow(false);
      scrollToRow(pane, offsets, index, false);
      setFocusRow(index);
      measure();
      return true;
    },
    [rows, offsets, setFollow, pane, setFocusRow, measure],
  );
  const onQuery = (query: string) => {
    log.setQuery(query);
    search.reset();
    setFollow(false);
    if (pane.current !== null) scrollPane(pane.current, 0);
  };
  return { ...log, onAnchor, onMove, onKey, onQuery };
};

/** The log's state and handlers, as the header and pane read them. */
export type Log = ReturnType<typeof useLog>;
