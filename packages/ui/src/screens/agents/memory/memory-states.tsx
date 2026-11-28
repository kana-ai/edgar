import { Button } from '#ui/button/index';
import { StatePage } from '#ui/feedback/index';
import { Figure } from '#ui/screens/figures/index';

/**
 * The memory tab before a search: what project memory is, and how to search it.
 * @returns The state page.
 */
export const MemoryIntro = () => (
  <StatePage
    className="pt-25"
    figure={<Figure name="loupe" label="A magnifying glass over a page" />}
    title="Search project memory"
  >
    Agents read what operators accepted into a project’s memory: facts, fixes and answers. Type a
    few words in the search above and press Enter.
  </StatePage>
);

/**
 * A memory search that found nothing.
 * @param props The words searched, and the handler that clears them.
 * @returns The state page.
 */
export const MemoryNoMatch = ({ query, onClear }: { query: string; onClear: () => void }) => (
  <StatePage
    className="pt-25"
    figure={<Figure name="sieve" label="A sieve with nothing caught in it" />}
    title={`Nothing in memory matches “${query}”`}
    action={<Button onClick={onClear}>Clear search</Button>}
  >
    Search covers accepted memory in the projects you can see. A proposed memory shows once an
    operator accepts it.
  </StatePage>
);

/**
 * A memory search the server refused, in its own words.
 * @param props The server's sentence, and the handler that searches again.
 * @returns The state page.
 */
export const MemoryRefused = ({ message, onRetry }: { message: string; onRetry: () => void }) => (
  <StatePage
    className="pt-25"
    figure={<Figure name="plug" label="A plug pulled from its socket" />}
    title="Memory search didn’t answer"
    action={<Button onClick={onRetry}>Try again</Button>}
  >
    {message}
  </StatePage>
);
