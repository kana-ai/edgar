import type { ErrorCatalog } from '@edgar/core';

/** Every failure the generator returns, by code. */
export const errors = {
  error_preset_unknown: {
    kind: 'not_found',
    description: 'Unknown preset "#{preset}". Known presets: #{known}.',
    fix: 'Pass a known preset, or the path of a preset .toml file, with --preset.',
  },
  error_preset_unreadable: {
    kind: 'not_found',
    description: 'Cannot read the preset file #{file}: #{reason}',
    fix: 'Check the path given to --preset.',
  },
  error_workspace_exists: {
    kind: 'conflict',
    description: '#{root} already holds #{path}.',
    fix: 'Pick an empty folder, or pass --force to write over the generated files.',
  },
  error_workspace_link: {
    kind: 'rejected',
    description: '#{path} is a symbolic link, so edgar init will not write through it.',
    fix: 'Remove the link, or pick a folder without links.',
  },
  error_workspace_unwritable: {
    kind: 'unavailable',
    description: 'Could not write #{path} (#{written} files were written before it): #{reason}',
    fix: 'Check the folder is writable and has free space, then run edgar init again with --force.',
  },
} as const satisfies ErrorCatalog;
