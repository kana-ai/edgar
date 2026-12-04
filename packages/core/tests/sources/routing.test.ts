import { describe, expect, test } from 'bun:test';
import { fixTarget, placedProject, placeLabels } from '../../src/sources/routing';

describe('placeLabels', () => {
  test('names each place by the project the map gives it, case aside, then by its last path segment', () => {
    const placement = { places: { Frontend: 'web', 'acme/tools': 'api' } };
    expect(placeLabels(['acme/frontend', 'ACME/Tools', 'acme/web'], placement)).toEqual([
      'svc:web',
      'svc:api',
    ]);
  });

  test('names an unmapped place by its own last path segment, and drops blank places', () => {
    expect(placeLabels(['registry/images/worker', '  '], { places: {} })).toEqual(['svc:worker']);
  });

  test('names an image by its path without its tag or digest, and a pull request by its repository without its number', () => {
    const placement = {
      places: { 'registry.example.com/acme/images/api': 'web', 'acme/tools': 'api' },
    };
    expect(
      placeLabels(
        [
          'registry.example.com/acme/images/api:1.4.2',
          'registry.example.com/acme/images/api@sha256:0a1b2c3d4e5f',
          'acme/tools#12',
        ],
        placement,
      ),
    ).toEqual(['svc:web', 'svc:api']);
    expect(
      placeLabels(['acme/web#7', 'registry.example.com/acme/worker:2.0'], { places: {} }),
    ).toEqual(['svc:web', 'svc:worker']);
  });

  test('keeps a name with several colons in its last segment whole, as a cloud resource name', () => {
    expect(
      placeLabels(['arn:aws:s3:::acme-logs', 'arn:aws:s3:::acme-data'], { places: {} }),
    ).toEqual(['svc:arn:aws:s3:::acme-logs', 'svc:arn:aws:s3:::acme-data']);
  });

  test('prefers the whole name, tag included, to the name without it', () => {
    const placement = { places: { 'acme/api:legacy': 'old', 'acme/api': 'web' } };
    expect(placeLabels(['acme/api:legacy', 'acme/api:2.0'], placement)).toEqual([
      'svc:old',
      'svc:web',
    ]);
  });

  test('adds the default project as a default: label, also when no place is named', () => {
    expect(placeLabels([], { places: {}, defaultProject: 'api' })).toEqual(['default:api']);
    expect(placeLabels(['acme/web'], { places: {}, defaultProject: 'api' })).toEqual([
      'svc:web',
      'default:api',
    ]);
  });
});

describe('placedProject', () => {
  test('is the project of a place in lower case, cut to the longest name, and nothing for a blank place', () => {
    expect(
      placedProject('registry/images/payments:1.2', { 'registry/images/payments': 'API' }),
    ).toBe('api');
    expect(placedProject(`acme/${'W'.repeat(90)}`, {})).toBe('w'.repeat(80));
    expect(placedProject(' ', {})).toBeUndefined();
  });
});

describe('fixTarget', () => {
  test('names a package in a repository or an image the same way, lower case, without owner, registry, tag or digest', () => {
    expect(fixTarget('Acme/Web', 'NPM', 'Tar')).toBe('web|npm|tar');
    expect(fixTarget('registry.example.com/images/web:2', 'npm', 'tar')).toBe('web|npm|tar');
    expect(fixTarget('registry.example.com/images/web@sha256:abc1', 'npm', ' tar ')).toBe(
      'web|npm|tar',
    );
  });

  test('keeps the same package name of two ecosystems apart', () => {
    expect(fixTarget('acme/api', 'npm', 'tar')).not.toBe(fixTarget('acme/api', 'deb', 'tar'));
  });

  test('names nothing when the place, the ecosystem or the package is blank', () => {
    expect(fixTarget(' ', 'npm', 'tar')).toBeUndefined();
    expect(fixTarget('acme/web', ' ', 'tar')).toBeUndefined();
    expect(fixTarget('acme/web', 'npm', '  ')).toBeUndefined();
  });
});
