import { z } from 'zod';
import type { ProviderError } from '../errors/provider';
import type { RunId } from '../ids/schemas';
import type { Result } from '../result/value';
import type { RepositoryName } from './forge';

/** The most characters one provider's markdown section may hold. */
export const evidenceSectionLimit = 10_000;

/** The most bytes one evidence file may hold. */
const evidenceFileBytes = 5 * 1024 * 1024;

/** What a provider gives back: a markdown section for the pull request body, and at most 20 files, each named by one plain file name, kept in the run's folder. */
export const RunEvidence = z.strictObject({
  section: z.string().max(evidenceSectionLimit),
  files: z
    .array(
      z.strictObject({
        name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/, 'use a plain file name'),
        contents: z
          .custom<Uint8Array>((value) => value instanceof Uint8Array, 'use bytes')
          .refine((bytes) => bytes.byteLength <= evidenceFileBytes, {
            error: `use at most ${evidenceFileBytes} bytes`,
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
 * What a provider is asked about: the run, the repository and its checkout after the checks passed, the paths the change touched, the run's variables, and the signal that stops the work.
 * shortcut: `variables` is empty until a slot can carry its own environment; fill it from the slot once that exists.
 */
export interface EvidenceRequest {
  readonly runId: RunId;
  readonly repository: RepositoryName;
  readonly checkout: string;
  readonly changedPaths: readonly string[];
  readonly variables: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
}

/** Shows what a change does before a person reviews it, such as screenshots, as a section of the pull request body. */
export interface EvidenceProvider {
  /** Collects the evidence for one change; a failure leaves a note in the body and never stops the pull request. */
  readonly collect: (request: EvidenceRequest) => Promise<Result<RunEvidence, ProviderError>>;
}
