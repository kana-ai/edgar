import { describe, expect, test } from 'bun:test';
import { navGroups } from '#ui/screens/frame/nav';

const linksOf = (costs: boolean | undefined) =>
  navGroups({ waiting: 0, ...(costs === undefined ? {} : { costs }) }).map((group) => [
    group.label,
    group.items.flatMap((item) => ('href' in item ? [item.label] : [])),
  ]);

describe('navGroups', () => {
  test('lists Usage under Workspace for a person who may see costs, and when left unsaid', () => {
    const shown = [
      ['Work', ['Home', 'Runs', 'Chat']],
      ['Build', ['Agents', 'Integrations', 'Releases']],
      ['Workspace', ['Usage', 'Settings']],
    ];
    expect(linksOf(true)).toEqual(shown);
    expect(linksOf(undefined)).toEqual(shown);
  });

  test('leaves Usage out for a person who may not see costs', () => {
    expect(linksOf(false)).toEqual([
      ['Work', ['Home', 'Runs', 'Chat']],
      ['Build', ['Agents', 'Integrations', 'Releases']],
      ['Workspace', ['Settings']],
    ]);
  });
});
