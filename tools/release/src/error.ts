import type { ErrorCatalog } from '@edgar/core';

/** Every failure the release builder returns, by code. */
export const errors = {
  error_release_platform: {
    kind: 'invalid',
    description:
      'A release is built on the Linux machine it targets; this one is #{platform}-#{arch}.',
    fix: 'Run bun run release on Linux x64 (or arm64), since the web server ships native modules of the machine that builds it.',
  },
  error_release_command_failed: {
    kind: 'internal',
    description: '#{command} failed with exit code #{code}.',
    fix: 'Read the output above, fix the cause, and run bun run release again.',
  },
  error_release_standalone_missing: {
    kind: 'invalid',
    description: 'next build wrote no standalone server at #{path}.',
    fix: "Set output: 'standalone' in apps/web/next.config.ts, then run bun run release again.",
  },
  error_release_forbidden: {
    kind: 'rejected',
    description: 'The release would ship what it must not: #{entries}.',
    fix: 'Keep secrets, tests, sources and node_modules out of the folders the release copies.',
  },
  error_release_tag_invalid: {
    kind: 'invalid',
    description:
      'The packages are packed for a release tag such as v1.2.3 in an owner/name repository; got tag #{tag} in #{repository}.',
    fix: 'Set TAG to the release tag and GITHUB_REPOSITORY to owner/name, as the release workflow does, then run bun run release packages again.',
  },
  error_release_manifest_invalid: {
    kind: 'invalid',
    description: 'Package #{package} cannot be packed: #{reason}.',
    fix: 'Fix its package.json: give it an @edgar name, a license and exports, and name each dependency in the root catalog or as a workspace package the release packs too.',
  },
  error_release_io: {
    kind: 'unavailable',
    description: 'Could not #{action}: #{reason}',
    fix: 'Check the folder is writable and has free space, then run bun run release again.',
  },
} as const satisfies ErrorCatalog;
