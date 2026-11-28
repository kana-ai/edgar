import { describe, expect, test } from 'bun:test';
import { placeLabels } from '../../src/sources/routing';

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

  test('adds the default project as a default: label, also when no place is named', () => {
    expect(placeLabels([], { places: {}, defaultProject: 'api' })).toEqual(['default:api']);
    expect(placeLabels(['acme/web'], { places: {}, defaultProject: 'api' })).toEqual([
      'svc:web',
      'default:api',
    ]);
  });
});
