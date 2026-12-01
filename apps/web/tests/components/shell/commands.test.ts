import { describe, expect, test } from 'bun:test';
import { PlayListIcon } from '@edgar/ui/icon';
import { commandGroupsOf } from '#web/components/shell/commands';
import { runId } from '#tests/fixtures/runs';

const pages = ['/', '/runs', '/errors', '/chat', '/agents', '/integrations', '/usage', '/settings'];

describe('commandGroupsOf', () => {
  test('leaves Errors, Agents, Integrations and Usage out for a person who may not see costs', () => {
    const [goTo] = commandGroupsOf([], false);
    expect(goTo?.items.map((item) => item.id)).toEqual(
      pages.filter((page) => !['/errors', '/usage', '/agents', '/integrations'].includes(page)),
    );
  });

  test('lists the extension screens the person may open after the Build pages', () => {
    const releases = {
      id: 'x:kana:releases',
      label: 'Releases',
      href: '/x/kana/releases',
      icon: PlayListIcon,
    };
    const [goTo] = commandGroupsOf([], true, [releases]);
    expect(goTo?.items.map((item) => item.id)).toEqual([
      ...pages.slice(0, 6),
      '/x/kana/releases',
      ...pages.slice(6),
    ]);
  });

  test('lists every page, each opening its address', () => {
    const groups = commandGroupsOf([], true);
    expect(groups.map((group) => group.label)).toEqual(['Go to']);
    expect(groups[0]?.items.map((item) => item.id)).toEqual(pages);
    expect(groups[0]?.items.map((item) => item.label)).toEqual([
      'Home',
      'Runs',
      'Errors',
      'Chat',
      'Agents',
      'Integrations',
      'Usage',
      'Settings',
    ]);
  });

  test("shows a run by its card's short key and still matches its tracker id", () => {
    const groups = commandGroupsOf(
      [
        {
          runId,
          ticket: '00000000-0000-4000-8000-000000000412',
          ticketKey: 'ENG-412',
          source: 'linear',
          title: 'Export',
        },
      ],
      true,
    );
    expect([groups[0]?.items[0]?.detail, groups[0]?.items[0]?.keywords]).toEqual([
      'ENG-412',
      `ENG-412 00000000-0000-4000-8000-000000000412 ${runId}`,
    ]);
  });

  test('names a run with no card by its source and a revision by its number, never by its id', () => {
    const groups = commandGroupsOf(
      [
        {
          runId,
          ticket: '',
          source: 'google-cloud-logging',
          sourceName: 'Cloud Logging',
          title: 'Errors in checkout',
        },
        {
          runId,
          ticket: 'OCT-12',
          ticketKey: 'OCT-12',
          source: 'revise',
          revision: 2,
          title: 'Fix',
        },
      ],
      true,
    );
    expect(groups[0]?.items.map((item) => item.detail)).toEqual([
      'Cloud Logging run',
      'OCT-12 · revision 2',
    ]);
  });

  test('puts the runs found first, each opening its run page and matching its ticket and id', () => {
    const groups = commandGroupsOf(
      [
        {
          runId,
          ticket: 'OCT-12',
          ticketKey: 'OCT-12',
          source: 'linear',
          title: 'Add the export button',
        },
      ],
      true,
    );
    expect(groups.map((group) => group.label)).toEqual(['Runs', 'Go to']);
    expect(groups[0]?.items).toEqual([
      {
        id: `/runs/${runId}`,
        label: 'Add the export button',
        detail: 'OCT-12',
        keywords: `OCT-12 OCT-12 ${runId}`,
        icon: PlayListIcon,
      },
    ]);
    expect(groups[1]?.items.map((item) => item.id)).toEqual(pages);
  });
});
