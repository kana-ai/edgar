import { ProjectFile, type Project } from '@edgar/configuration';
import { routes } from '@edgar/contracts';
import { defineExtension, ok, type MountContext } from '@edgar/core';
import { redactor } from '@edgar/runtime';
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { createLogsQuery, logSearchesOf } from '../../src/handlers/logs';
import { contextOf } from './seed';

const entry = {
  time: '2026-12-07T05:59:00.000Z',
  severity: 'ERROR',
  resource: 'k8s_container',
  service: 'payments',
  logName: 'stderr',
  text: 'connection reset by peer',
};

const SearchInput = z.strictObject({
  text: z.string(),
  start: z.string().optional(),
  end: z.string().optional(),
  limit: z.int().optional(),
});

/** What the fake search answers for one input. */
type Answer = (input: z.output<typeof SearchInput>) => unknown;

/**
 * Answers one entry over the window asked, or the last 24 hours, as a log search does.
 * @param input The search.
 * @returns The answer.
 */
const found: Answer = (input) => ({
  status: 'found',
  start: input.start ?? '2026-12-06T06:00:00.000Z',
  end: input.end ?? '2026-12-07T06:00:00.000Z',
  entries: [entry],
  complete: true,
  notes: [],
});

/**
 * Builds a project whose `[[investigate]]` entries read the given mounts.
 * @param name The project's name.
 * @param sources The mounts it reads.
 * @returns The project.
 */
function projectOf(name: string, sources: readonly string[]): Project {
  return {
    folder: `/w/projects/${name}`,
    file: ProjectFile.parse({
      project: { name },
      repositories: [{ url: `https://example.com/acme/${name}` }],
      investigate: sources.map((source) => ({ source, tracker: 'tracker', every_minutes: 15 })),
    }),
  };
}

/**
 * Builds the handler over two mounts of a fake log extension, whose search records each input and answers as told, and a mount of an extension with no search.
 * @param answer What the search answers.
 * @returns The handler and the inputs the search got.
 */
function setup(answer: Answer = found) {
  const calls: unknown[] = [];
  const vendor = defineExtension({
    name: 'vendor',
    version: '1.0.0',
    options: z.strictObject({}).default({}),
    environment: z.object({}),
    tools: [
      {
        name: 'search',
        description: 'Searches logs.',
        reads: true,
        input: SearchInput,
        run: async (input) => {
          calls.push(input);
          return ok(answer(SearchInput.parse(input)));
        },
      },
    ],
  });
  const quiet = defineExtension({
    name: 'quiet',
    version: '1.0.0',
    options: z.strictObject({}).default({}),
    environment: z.object({}),
  });
  const mounts = [
    vendor({}, { id: 'app-logs' }),
    vendor({}, { id: 'edge-logs' }),
    quiet({}, { id: 'status' }),
  ];
  const projects = [projectOf('shop', ['app-logs', 'edge-logs']), projectOf('docs', ['status'])];
  const context: MountContext = { environment: {}, fetch: async () => new Response() };
  const handler = createLogsQuery({
    logSearches: logSearchesOf(projects, mounts, context),
    redact: redactor(['super-secret-value']),
  });
  return { handler, calls };
}

/**
 * Parses a search the way the route does.
 * @param raw The query.
 * @returns The parsed input.
 */
function queryOf(raw: Readonly<Record<string, unknown>>) {
  return routes.logsQuery.input.parse(raw);
}

/**
 * Builds a viewer of every project.
 * @returns Their context.
 */
async function viewer() {
  return contextOf('vic@example.com', { default_role: 'viewer' });
}

describe('logs query', () => {
  test("answers the entries of the project's first log source, with the workspace's secrets redacted", async () => {
    const { handler, calls } = setup((input) => ({
      ...z.record(z.string(), z.unknown()).parse(found(input)),
      entries: [{ ...entry, text: 'login with super-secret-value refused' }],
    }));
    const result = await handler(queryOf({ project: 'shop', text: 'refused' }), await viewer());
    expect(calls).toHaveLength(1);
    expect(result).toEqual({
      ok: true,
      value: {
        source: 'app-logs',
        start: '2026-12-06T06:00:00.000Z',
        end: '2026-12-07T06:00:00.000Z',
        entries: [{ ...entry, text: 'login with [redacted] refused' }],
        complete: true,
        notes: [],
      },
    });
  });

  test('searches the source named, and refuses one the project does not read', async () => {
    const { handler } = setup();
    const context = await viewer();
    const named = await handler(
      queryOf({ project: 'shop', text: 'x', source: 'edge-logs' }),
      context,
    );
    const unknown = await handler(
      queryOf({ project: 'shop', text: 'x', source: 'other' }),
      context,
    );
    expect([
      named.ok ? named.value.source : named.error.code,
      unknown.ok ? unknown.value.source : unknown.error.code,
    ]).toEqual(['edge-logs', 'error_logs_source_unknown']);
  });

  test('refuses a caller with no role in the project as if it did not exist, and never searches', async () => {
    const { handler, calls } = setup();
    const outsider = await contextOf('ola@example.com', {
      grants: [{ email: 'ola@example.com', project: 'docs', role: 'viewer' }],
    });
    const result = await handler(queryOf({ project: 'shop', text: 'x' }), outsider);
    expect([result.ok ? 'answered' : result.error.code, calls.length]).toEqual([
      'error_project_not_found',
      0,
    ]);
  });

  test('refuses a project with no log source that can be searched, and a project not in the workspace', async () => {
    const { handler } = setup();
    const context = await viewer();
    const quiet = await handler(queryOf({ project: 'docs', text: 'x' }), context);
    const missing = await handler(queryOf({ project: 'ghost', text: 'x' }), context);
    expect([
      quiet.ok ? 'answered' : quiet.error.code,
      missing.ok ? 'answered' : missing.error.code,
    ]).toEqual(['error_logs_unmounted', 'error_project_not_found']);
  });

  test('hands the window and the limit to the search as asked, and answers the window and notes it clamped them to', async () => {
    const clamped = '2026-11-30T06:00:00.000Z';
    const note = `The start was moved to ${clamped}: a search reaches 7 days back at most.`;
    const { handler, calls } = setup((input) => ({
      ...z.record(z.string(), z.unknown()).parse(found(input)),
      start: clamped,
      notes: [note],
    }));
    const asked = {
      text: 'timeout',
      start: '2026-11-01T00:00:00Z',
      end: '2026-12-07T06:00:00Z',
      limit: 500,
    };
    const result = await handler(queryOf({ project: 'shop', ...asked }), await viewer());
    expect(calls).toEqual([asked]);
    expect(result.ok ? [result.value.start, result.value.notes] : result.error.code).toEqual([
      clamped,
      [note],
    ]);
  });

  test("refuses with the search's own reason when it answers no entries, and an answer it cannot read", async () => {
    const codes = await Promise.all(
      [
        { status: 'invalid', message: 'The start must be before the end.' },
        { status: 'rate_limited', message: 'Try again in a minute.' },
        { status: 'unavailable', message: 'The key was refused.' },
        { status: 'found', entries: 'none' },
      ].map(async (answer) => {
        const result = await setup(() => answer).handler(
          queryOf({ project: 'shop', text: 'x' }),
          await viewer(),
        );
        return result.ok ? 'answered' : result.error.code;
      }),
    );
    expect(codes).toEqual([
      'error_logs_search_invalid',
      'error_logs_search_unavailable',
      'error_logs_search_unavailable',
      'error_logs_search_unreadable',
    ]);
  });
});
