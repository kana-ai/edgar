import { StatePage, type StatePageSize } from '#ui/feedback/index';
import { ActionButton } from '#ui/screens/document/actions/button';
import type { ScreenContext, ScreenFigure, ScreenState } from '#ui/screens/document/types';
import { Figure } from '#ui/screens/figures/index';

/** What each figure shows, for screen readers. */
const LABELS = {
  drawer: 'An empty filing drawer',
  sieve: 'A sieve with nothing caught in it',
  plug: 'A plug pulled from its socket',
  basket: 'An empty basket',
  query: 'A query that found nothing',
  loupe: 'A magnifying glass over a page',
  padlock: 'A closed padlock',
  plot: 'An empty plot',
  door: 'A locked door in its frame',
} as const satisfies Record<ScreenFigure, string>;

/**
 * A state in a page's or a section's place: its Hairline figure, 240px for a page and 160px for a section, its title as the level under the page's own heading, its line and its button.
 * @param props The state, how large it draws and the page's context.
 * @returns The state.
 */
export const StateBlock = ({
  state,
  size,
  context,
}: {
  state: ScreenState;
  size: StatePageSize;
  context: ScreenContext;
}) => (
  <StatePage
    size={size}
    heading="h2"
    figure={<Figure name={state.figure} label={LABELS[state.figure]} />}
    title={state.title}
    action={
      state.action === undefined ? undefined : (
        <ActionButton action={state.action} context={context} variant="secondary" />
      )
    }
  >
    {state.text}
  </StatePage>
);
