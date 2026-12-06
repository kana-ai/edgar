import { z } from 'zod';
import type { ProviderError } from '../errors/provider';
import type { RunId } from '../ids/schemas';
import type { Result } from '../result/value';
import type { RepositoryName } from './forge';
import { fileBytes, PlainFileName, type Sandbox } from './sandbox';

/** The most characters one provider's markdown section may hold. */
export const evidenceSectionLimit = 10_000;

/** What a provider gives back: a markdown section for the pull request body, and at most 20 files, each named by one plain file name, kept in the run's folder. */
export const RunEvidence = z.strictObject({
  section: z.string().max(evidenceSectionLimit),
  files: z
    .array(
      z.strictObject({
        name: PlainFileName,
        contents: z
          .custom<Uint8Array>((value) => value instanceof Uint8Array, 'use bytes')
          .refine((bytes) => bytes.byteLength <= fileBytes, {
            error: `use at most ${fileBytes} bytes`,
          }),
      }),
    )
    .max(20)
    .refine((files) => new Set(files.map((file) => file.name)).size === files.length, {
      error: 'use each file name once',
    }),
});
/** What a provider gives back. */
export type RunEvidence = z.infer<typeof RunEvidence>;

/** The public name of a kept image: 32 random hex characters and the extension its bytes show, never derived from the run. */
export const EvidenceImageName = z
  .string()
  .regex(/^[0-9a-f]{32}\.(?:png|jpg|webp)$/, 'use a public image name');

/**
 * What a provider is asked about: the run, the repository and its checkout after the checks passed, the paths the change touched, the run's variables, what its project sets for the mount under `[extensions.<mount>]` (checked against the extension's `project` schema when the worker starts, and parsed by the provider again), a sandbox for its own programs, and the signal that stops the work.
 * shortcut: `variables` is empty until a slot can carry its own environment; fill it from the slot once that exists.
 */
export interface EvidenceRequest {
  readonly runId: RunId;
  readonly repository: RepositoryName;
  readonly checkout: string;
  readonly changedPaths: readonly string[];
  readonly variables: Readonly<Record<string, string>>;
  readonly settings: Readonly<Record<string, unknown>>;
  readonly sandbox: Sandbox;
  readonly signal: AbortSignal;
}

/** Shows what a change does before a person reviews it, such as screenshots, as a section of the pull request body. */
export interface EvidenceProvider {
  /** Collects the evidence for one change; a failure leaves a note in the body and never stops the pull request. */
  readonly collect: (request: EvidenceRequest) => Promise<Result<RunEvidence, ProviderError>>;
  /** Tells whether a change to these paths of a checkout can change what the provider shows, so a later push that touches none of them keeps the evidence taken before; a provider without it is asked again after every such push. */
  readonly draws?: (change: {
    readonly checkout: string;
    readonly paths: readonly string[];
  }) => Promise<boolean>;
}
