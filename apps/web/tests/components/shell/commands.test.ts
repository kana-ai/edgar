import { describe, expect, test } from 'bun:test';
import { PlayListIcon } from '@edgar/ui/icon';
import { commandGroupsOf } from '#web/components/shell/commands';
import { runId } from '#tests/fixtures/runs';

const pages = [
  '/',
  '/runs',
  '/releases',
  '/chat',
  '/agents',
  '/integrations',
  '/usage',
  '/settings',
];

describe('commandGroupsOf', () => {
  test('lists every page, each opening its address', () => {
    const groups = commandGroupsOf([]);
    expect(groups.map((group) => group.label)).toEqual(['Go to']);
    expect(groups[0]?.items.map((item) => item.id)).toEqual(pages);
    expect(groups[0]?.items.map((item) => item.label)).toEqual([
      'Home',
      'Runs',
      'Releases',
      'Chat',
      'Agents',
      'Integrations',
      'Usage',
      'Settings',
    ]);
  });

  test("shows a run by its card's short key and still matches its tracker id", () => {
    const groups = commandGroupsOf([
      {
        runId,
        ticket: '00000000-0000-4000-8000-000000000412',
        ticketKey: 'ENG-412',
        source: 'linear',
        title: 'Export',
      },
    ]);
    expect([groups[0]?.items[0]?.detail, groups[0]?.items[0]?.keywords]).toEqual([
      'ENG-412',
      `ENG-412 00000000-0000-4000-8000-000000000412 ${runId}`,
    ]);
  });

  test('names a run with no card by its source and a revision by its number, never by its id', () => {
    const groups = commandGroupsOf([
      { runId, ticket: '', source: 'google-cloud-logging', title: 'Errors in checkout' },
      { runId, ticket: 'OCT-12', ticketKey: 'OCT-12', source: 'revise', revision: 2, title: 'Fix' },
    ]);
    expect(groups[0]?.items.map((item) => item.detail)).toEqual([
      'Cloud Logging run',
      'OCT-12 · revision 2',
    ]);
  });

  test('puts the runs found first, each opening its run page and matching its ticket and id', () => {
    const groups = commandGroupsOf([
      {
        runId,
        ticket: 'OCT-12',
        ticketKey: 'OCT-12',
        source: 'linear',
        title: 'Add the export button',
      },
    ]);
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
