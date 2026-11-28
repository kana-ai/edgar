import { describe, expect, test } from 'bun:test';
import * as core from '@edgar/core';
import { builtInExtensions, builtInNames } from '../../src/registry/builtin';
import { resolveHostModule } from '../../src/registry/resolve';

describe('resolveHostModule', () => {
  test('hands back the loaded module of core and of every built-in extension', () => {
    expect(resolveHostModule('@edgar/core')).toBe(core);
    for (const name of builtInNames) {
      const { importFrom, exportName } = builtInExtensions[name];
      expect(resolveHostModule(importFrom)).toHaveProperty(exportName);
    }
  });

  test('answers undefined for a package this Edgar does not ship', () => {
    expect(resolveHostModule('@edgar/configuration')).toBeUndefined();
  });
});
