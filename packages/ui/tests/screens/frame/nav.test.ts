import { describe, expect, test } from 'bun:test';
import { Rocket01Icon } from '#ui/icon/index';
import { navGroups } from '#ui/screens/frame/nav';

const linksOf = (costs: boolean | undefined) =>
  navGroups({ waiting: 0, ...(costs === undefined ? {} : { costs }) }).map((group) => [
    group.label,
    group.items.flatMap((item) => ('href' in item ? [item.label] : [])),
  ]);

describe('navGroups', () => {
  test('lists Errors, Agents, Integrations and Usage for a person who may see costs, and when left unsaid', () => {
    const shown = [
      ['Work', ['Home', 'Runs', 'Errors', 'Chat']],
      ['Build', ['Agents', 'Integrations']],
      ['Workspace', ['Usage', 'Settings']],
    ];
    expect(linksOf(true)).toEqual(shown);
    expect(linksOf(undefined)).toEqual(shown);
  });

  test('leaves Errors, Usage, Agents and Integrations out for a person who may not see costs', () => {
    expect(linksOf(false)).toEqual([
      ['Work', ['Home', 'Runs', 'Chat']],
      ['Workspace', ['Settings']],
    ]);
  });

  test('lists the extension screens at the end of Build, even for a person who may not see costs', () => {
    const releases = {
      id: 'x:kana:releases',
      label: 'Releases',
      href: '/x/kana/releases',
      icon: Rocket01Icon,
    };
    const groups = navGroups({ waiting: 0, costs: false, screens: [releases] });
    expect(groups.map((group) => [group.label, group.items.map((item) => item.label)])).toEqual([
      ['Work', ['Home', 'Runs', 'Chat']],
      ['Build', ['Releases']],
      ['Workspace', ['Settings']],
    ]);
  });
});
