import { z } from 'zod';
import { errors } from '../error';
import { problem, type Problem } from '../result/problem';
import { err, ok, type Result } from '../result/value';

/** The least member role that may see a screen or call a route. */
export type Role = 'viewer' | 'operator' | 'admin';

/** What a tool may know of one call: the signal that aborts when the call is cancelled or out of time. */
export interface ToolCallContext {
  readonly signal: AbortSignal;
}

/** A tool an extension gives agents; the host exposes it as `<mountId>__<name>` and parses its input first. `reads` states that a call changes nothing anywhere, so a tool that writes cannot be declared. */
export interface ToolDefinition<Context = unknown> {
  readonly name: string;
  readonly description: string;
  readonly reads: true;
  readonly input: z.ZodObject;
  run(
    input: z.output<z.ZodObject>,
    context: Context,
    call: ToolCallContext,
  ): Promise<Result<unknown, Problem>>;
}

/** A skill an extension ships: its name and its folder, relative to the extension package. */
export interface SkillEntry {
  readonly name: string;
  readonly path: string;
}

/** A screen an extension adds to the sidebar, at `/x/<mountId>/<id>`. */
export interface ScreenDefinition {
  readonly id: string;
  readonly label: string;
  readonly icon: string;
  readonly role: Role;
}

/** Who calls an extension route: a member, or the local principal on the service socket, which has no member id. */
export interface RouteCaller {
  readonly memberId: string | undefined;
  readonly name: string;
  readonly role: Role;
}

/** The most characters a writing run's prompt may hold, once trimmed; EDGAR refuses a longer one before it starts the run. */
export const writePromptLimit = 100_000;

/** A run that writes one document: the project whose checkout it reads, a key that makes a repeat start return the same run, the title Runs shows, the prompt, and the writer agent: `writer`, or a variant such as `writer-opus` the workspace ships, each with its own model. */
export interface WriteOrder {
  readonly project: string;
  readonly key: string;
  readonly title: string;
  readonly prompt: string;
  readonly agent?: string | undefined;
}

/** Where a writing run stands: its state as Runs names it, its cost in cents when the caller may see costs, the text once written, why it failed, and when it started and finished. */
export interface Writing {
  readonly runId: string;
  readonly state:
    | 'pending'
    | 'claimed'
    | 'running'
    | 'waiting'
    | 'succeeded'
    | 'failed'
    | 'cancelled'
    | 'parked';
  readonly costCents: number | null;
  readonly text: string | null;
  readonly failure: string | null;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
}

/** What an extension route may do on its caller's behalf, each with the caller's own rights. */
export interface RouteRequest {
  readonly caller: RouteCaller;
  /** Calls one of EDGAR's routes by name, such as `releasesList` or `runsCancel`, as the caller; its output is unknown here and parsed by the extension. */
  call(route: string, input: Readonly<Record<string, unknown>>): Promise<Result<unknown, Problem>>;
  /** Starts a run that writes a document, or finds the one its key already started. */
  write(
    order: WriteOrder,
  ): Promise<Result<{ readonly runId: string; readonly started: boolean }, Problem>>;
  /** Reads a writing run this mount started. */
  writing(runId: string): Promise<Result<Writing, Problem>>;
  /** Publishes a text at a public link; refused when the text holds one of the workspace's secrets. */
  share(text: string): Promise<Result<{ readonly token: string; readonly url: string }, Problem>>;
  /** Stops a public link this mount made; its page then answers not found. */
  unshare(token: string): Promise<Result<undefined, Problem>>;
}

/** A route that feeds an extension's own screens; edgard mounts it under `/v1/x/<mountId>/`. */
export interface ExtensionRoute<Context = unknown> {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly role: Role;
  readonly input: z.ZodObject;
  readonly output: z.ZodType;
  handle(
    input: z.output<z.ZodObject>,
    context: Context,
    request: RouteRequest,
  ): Promise<Result<unknown, Problem>>;
}

/** A tool bound to its mount: namespaced, with the JSON schema of its input, and parsing its input before it runs. */
export interface MountedTool {
  readonly name: string;
  readonly description: string;
  readonly input: z.ZodObject;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly run: (input: unknown, call: ToolCallContext) => Promise<Result<unknown, Problem>>;
}

/** A route bound to its mount: parsing its input before it runs and its output before it answers. */
export interface MountedRoute {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly role: Role;
  readonly input: z.ZodObject;
  readonly output: z.ZodType;
  readonly handle: (input: unknown, request: RouteRequest) => Promise<Result<unknown, Problem>>;
}

/**
 * Describes why a value does not parse, naming paths, never values.
 * @param error The schema error.
 * @returns One line per issue, joined.
 */
export function reasonOf(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.map(String).join('.') || '(value)'}: ${issue.message}`)
    .join('; ');
}

/**
 * Binds a tool to its mount and capability context.
 * @param mountId The mount, which namespaces the tool.
 * @param tool The extension's tool.
 * @param context The mount's capability context.
 * @returns The tool as the host exposes it.
 */
export function mountTool<Context>(
  mountId: string,
  tool: ToolDefinition<Context>,
  context: Context,
): MountedTool {
  const name = `${mountId}__${tool.name}`;
  return Object.freeze({
    name,
    description: tool.description,
    input: tool.input,
    inputSchema: z.toJSONSchema(tool.input, { io: 'input', unrepresentable: 'any' }),
    run: async (input: unknown, call: ToolCallContext) => {
      const parsed = tool.input.safeParse(input);
      if (!parsed.success) {
        return err(
          problem(errors, 'error_tool_input_invalid', {
            tool: name,
            reason: reasonOf(parsed.error),
          }),
        );
      }
      return tool.run(parsed.data, context, call);
    },
  });
}

/**
 * Binds a route to its mount and capability context.
 * @param mountId The mount, for problems.
 * @param route The extension's route.
 * @param context The mount's capability context.
 * @returns The route as edgard mounts it.
 */
export function mountRoute<Context>(
  mountId: string,
  route: ExtensionRoute<Context>,
  context: Context,
): MountedRoute {
  const where = `${route.method} /v1/x/${mountId}${route.path}`;
  const handle = async (
    input: unknown,
    request: RouteRequest,
  ): Promise<Result<unknown, Problem>> => {
    const parsed = route.input.safeParse(input);
    if (!parsed.success) {
      return err(
        problem(errors, 'error_route_input_invalid', {
          route: where,
          reason: reasonOf(parsed.error),
        }),
      );
    }
    const answered = await route.handle(parsed.data, context, request);
    if (!answered.ok) return answered;
    const output = route.output.safeParse(answered.value);
    return output.success
      ? ok(output.data)
      : err(
          problem(errors, 'error_route_output_invalid', {
            route: where,
            reason: reasonOf(output.error),
          }),
        );
  };
  const { method, path, role, input, output } = route;
  return Object.freeze({ method, path, role, input, output, handle });
}
