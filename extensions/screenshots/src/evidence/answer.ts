import {
  err,
  fromThrowing,
  ok,
  describeThrown,
  type Result,
  type SandboxAnswer,
} from '@edgar/core';
import { z } from 'zod';
import { redactor } from '@edgar/runtime';
import type { Built, Found, Look, Seen } from '../program/shapes';
import type { Looked, Viewed } from './compare';
import { lineLimit } from './settings';

/** The first bytes of every PNG picture. */
const pngMark = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A path inside the copy. */
const Inside = z
  .string()
  .min(1)
  .max(1000)
  .refine((path) => !path.startsWith('/') && !path.split('/').includes('..'), {
    error: 'use a path inside the copy',
  });

/** What the program found, as it must be written. */
const FoundAnswer: z.ZodType<Found> = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('site'),
    root: Inside,
    entries: z.array(Inside).min(1).max(40),
  }),
  z.strictObject({ kind: z.literal('build'), folder: Inside }),
  z.strictObject({
    kind: z.literal('stories'),
    folder: Inside,
    stories: z.array(Inside).min(1).max(10),
  }),
  z.strictObject({ kind: z.literal('none') }),
]);

/** The programs a package is built with. */
const Manager = z.enum(['npm', 'pnpm', 'yarn', 'bun']);

/** What a build made, as it must be written. */
const BuiltAnswer: z.ZodType<Built> = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('files'),
    root: Inside,
    entries: z.array(Inside).min(1).max(40),
    single: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal('stories'),
    root: Inside,
    stories: z.array(z.string().min(1).max(300)).max(40),
  }),
  z.discriminatedUnion('program', [
    z.strictObject({
      kind: z.literal('server'),
      folder: Inside,
      program: Manager,
      script: z.enum(['start', 'preview', 'dev']),
    }),
    z.strictObject({
      kind: z.literal('server'),
      folder: Inside,
      program: z.literal('sh'),
      script: z.string().min(1).max(lineLimit),
    }),
  ]),
  z.strictObject({
    kind: z.literal('failed'),
    step: z.enum(['program', 'registry', 'install', 'prepare', 'build', 'page']),
    program: z.enum(['npm', 'pnpm', 'yarn', 'bun', 'sh']),
  }),
  z.strictObject({ kind: z.literal('gone') }),
]);

/** One page, as the program must write it. */
const SeenAnswer: z.ZodType<Seen> = z.strictObject({
  path: z.string().regex(/^\/[\x21-\x7e]{0,2000}$/),
  status: z.int().min(0).max(999),
  picture: z
    .string()
    .regex(/^page-\d{1,3}\.png$/)
    .nullable(),
  withheld: z.enum(['status', 'login', 'blank', 'template', 'late', 'failed', 'large']).nullable(),
  lost: z.array(z.string().max(100)).max(5),
  errors: z.int().min(0),
});

/** What one look saw, as the program must write it. */
const LookAnswer: z.ZodType<Look> = z.strictObject({
  pages: z.array(SeenAnswer).max(40),
  texts: z.record(z.string(), z.string()),
  full: z.boolean(),
  served: z.boolean(),
});

/** Redacts the key shapes EDGAR knows. */
const redact = redactor([]);

/**
 * Reads one JSON file the program left.
 * @param schema What it must be.
 * @param answer The program's answer.
 * @param name The file.
 * @returns The value, undefined when there is no such file, or why it is not the program's.
 */
function jsonOf<Value>(
  schema: z.ZodType<Value>,
  answer: SandboxAnswer,
  name: string,
): Result<Value | undefined, string> {
  const file = answer.files.find((left) => left.name === name);
  if (file === undefined) return ok(undefined);
  const read = fromThrowing(
    (): unknown => JSON.parse(new TextDecoder().decode(file.contents)),
    describeThrown,
  );
  if (!read.ok) return read;
  const parsed = schema.safeParse(read.value);
  if (parsed.success) return ok(parsed.data);
  const [issue] = parsed.error.issues;
  return err(`${name}: ${issue?.path.map(String).join('.') ?? ''} ${issue?.message ?? ''}`);
}

/**
 * Reads what the program found.
 * @param answer The program's answer.
 * @returns What it found, undefined when it left nothing, or why it is not the program's.
 */
export function foundOf(answer: SandboxAnswer): Result<Found | undefined, string> {
  return jsonOf(FoundAnswer, answer, 'found.json');
}

/**
 * Reads what a build made.
 * @param answer The program's answer.
 * @returns What it made, undefined when it left nothing, or why it is not the program's.
 */
export function builtOf(answer: SandboxAnswer): Result<Built | undefined, string> {
  return jsonOf(BuiltAnswer, answer, 'built.json');
}

/**
 * Reads what one look saw, with the pictures it may show: each must be a PNG the program named, and a page whose text holds what looks like a credential has none. A look that was stopped left pages out.
 * @param answer The program's answer.
 * @returns The look, undefined when it left nothing, or why it is not the program's.
 */
export function lookOf(answer: SandboxAnswer): Result<Looked | undefined, string> {
  const read = jsonOf(LookAnswer, answer, 'look.json');
  if (!read.ok || read.value === undefined) return read.ok ? ok(undefined) : read;
  const { pages, texts, full, served } = read.value;
  const pictures = new Map<string, Uint8Array>();
  const viewed: Viewed[] = [];
  for (const { picture, ...page } of pages) {
    const text = texts[page.path] ?? '';
    if (picture === null) {
      viewed.push(page);
      continue;
    }
    const file = answer.files.find((left) => left.name === picture);
    if (file === undefined || Buffer.compare(file.contents.subarray(0, 8), pngMark) !== 0)
      return err(`${picture} is no picture`);
    if (redact(text) !== text) viewed.push({ ...page, withheld: 'credential' });
    else {
      pictures.set(page.path, file.contents);
      viewed.push(page);
    }
  }
  const stopped = answer.timedOut || answer.exitCode === null;
  return ok({ pages: viewed, pictures, full: full || stopped, served });
}
