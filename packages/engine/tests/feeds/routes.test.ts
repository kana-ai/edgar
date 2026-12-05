import { describe, expect, test } from 'bun:test';
import { leadOf, routeOf, type Routing } from '../../src/feeds/routes';

const routing: Routing = {
  projects: [
    { name: 'api', names: ['api', 'backend'] },
    { name: 'web', names: ['web'] },
    { name: 'deploy', names: ['deploy'] },
  ],
  defaultProject: 'api',
};

const withoutDefault: Routing = { projects: routing.projects };

/**
 * Builds the routable part of an item.
 * @param labels The labels.
 * @param text The title; the body is empty.
 * @returns The item.
 */
function item(labels: readonly string[], text: string = 'A card') {
  return { labels, title: text, body: '' };
}

describe('routeOf', () => {
  test('routes by the one project whose repository holds the commit when no label or name decides, before the default', () => {
    const shaped = item(['incident', 'error', 'svc:gce_instance'], 'cache flush failed');
    expect(routeOf(shaped, routing, 'deploy')).toEqual({ project: 'deploy', rule: 'commit' });
    expect(routeOf(item(['default:web'], 'Something fails'), routing, 'deploy')).toEqual({
      project: 'deploy',
      rule: 'commit',
    });
    expect(routeOf(shaped, routing)).toEqual({ project: 'api', rule: 'default' });
  });

  test('lets a label win over the commit, and the commit win over a name in the text', () => {
    expect(routeOf(item(['web'], 'Something fails'), routing, 'deploy')).toEqual({
      project: 'web',
      rule: 'label',
    });
    expect(routeOf(item([], 'web fails'), routing, 'deploy')).toEqual({
      project: 'deploy',
      rule: 'commit',
    });
    expect(routeOf(item([], 'web fails'), routing)).toEqual({ project: 'web', rule: 'text' });
  });

  test('routes labels that name two projects by the commit, still noting the conflict', () => {
    expect(routeOf(item(['web', 'api']), routing, 'deploy')).toEqual({
      project: 'deploy',
      rule: 'commit',
      conflict: true,
    });
  });

  test.each([
    ['a label equal to a project name', ['web'], 'web'],
    ['a label with the svc: prefix, case aside', ['SVC:Deploy'], 'deploy'],
    ['a label equal to an alias', ['backend'], 'api'],
  ])('routes by %s', (_case, labels, project) => {
    expect(routeOf(item(labels), routing)).toEqual({ project, rule: 'label' });
  });

  test('lets a label win over a name in the text', () => {
    expect(routeOf(item(['web'], 'deploy is broken'), routing)).toEqual({
      project: 'web',
      rule: 'label',
    });
  });

  test('routes by the one project name in the title or body, standing alone', () => {
    expect(
      routeOf({ labels: ['bug'], title: 'Broken', body: 'The deploy job fails.' }, routing),
    ).toEqual({
      project: 'deploy',
      rule: 'text',
    });
    expect(routeOf(item([], 'webhooks fail'), withoutDefault)).toEqual({
      project: undefined,
      rule: 'nowhere',
    });
  });

  test('falls to the project a default: label names before the workspace default, by name or alias', () => {
    expect(routeOf(item(['default:deploy'], 'Something fails'), routing)).toEqual({
      project: 'deploy',
      rule: 'item-default',
    });
    expect(routeOf(item(['Default:Backend'], 'Something fails'), withoutDefault)).toEqual({
      project: 'api',
      rule: 'item-default',
    });
  });

  test('lets a label and the text win over a default: label, and ignores one naming no project', () => {
    expect(routeOf(item(['web', 'default:deploy']), routing)).toEqual({
      project: 'web',
      rule: 'label',
    });
    expect(routeOf(item(['default:deploy'], 'web fails'), routing)).toEqual({
      project: 'web',
      rule: 'text',
    });
    expect(routeOf(item(['default:docs'], 'Something fails'), routing)).toEqual({
      project: 'api',
      rule: 'default',
    });
  });

  test('falls to a default: label when the labels name two projects, flagged as a conflict', () => {
    expect(routeOf(item(['web', 'deploy', 'default:deploy']), routing)).toEqual({
      project: 'deploy',
      rule: 'item-default',
      conflict: true,
    });
  });

  test('falls to the default project when the text names two projects or none', () => {
    expect(routeOf(item([], 'web and deploy both fail'), routing)).toEqual({
      project: 'api',
      rule: 'default',
    });
    expect(routeOf(item([], 'Something fails'), routing)).toEqual({
      project: 'api',
      rule: 'default',
    });
  });

  test('refuses to guess between two labelled projects: the default takes it, flagged as a conflict', () => {
    expect(routeOf(item(['web', 'deploy'], 'web fails'), routing)).toEqual({
      project: 'api',
      rule: 'default',
      conflict: true,
    });
    expect(routeOf(item(['web', 'deploy']), withoutDefault)).toEqual({
      project: undefined,
      rule: 'nowhere',
      conflict: true,
    });
  });

  test('routes nowhere when nothing decides and no default feeds from the mount', () => {
    const elsewhere = { ...withoutDefault, defaultProject: 'docs' };
    expect(routeOf(item([], 'Something fails'), elsewhere)).toEqual({
      project: undefined,
      rule: 'nowhere',
    });
  });

  test('routes to the only project when one feeds from the mount', () => {
    const only = { projects: [{ name: 'web', names: ['web'] }] };
    expect(routeOf(item([], 'Something fails'), only)).toEqual({ project: 'web', rule: 'only' });
  });
});

describe('leadOf', () => {
  test('is the default project when it feeds from the mount, else the first', () => {
    expect(leadOf({ ...routing, defaultProject: 'deploy' })).toBe('deploy');
    expect(leadOf({ ...routing, defaultProject: 'docs' })).toBe('api');
    expect(leadOf({ projects: [] })).toBeUndefined();
  });
});
