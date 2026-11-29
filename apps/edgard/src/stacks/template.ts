import type { ProjectFile } from '@edgar/configuration';
import { problem, type Problem } from '@edgar/core';
import type { RunVariables } from '../cards/environments';
import { errors } from '../error';

/** A project's `[stack]`, parsed. */
export type StackSection = NonNullable<ProjectFile['stack']>;

/** The highest port a slot may use. */
const highestPort = 65_535;

/** One port of a template, or a range written as two, such as `{port:9000}-{port:9009}`. */
const portPattern = /\{port:(\d+)\}(?:-\{port:(\d+)\})?/g;

/** The ports one slot uses, from the first to the last; a single port has both the same. */
interface PortRange {
  readonly from: number;
  readonly to: number;
}

/**
 * Moves a template port to a slot: slot 1 keeps the port written, and each later slot is one stride higher.
 * @param port The port written in the template.
 * @param slot The slot, from 1.
 * @param stride How far apart two slots' ports are.
 * @returns The slot's port.
 */
export function slotPort(port: number, slot: number, stride: number): number {
  return port + (slot - 1) * stride;
}

/**
 * Builds the variables a slot's stack gives its run: each template with `{slot}` as the slot's number and each `{port:N}` moved to the slot.
 * @param stack The project's `[stack]`.
 * @param slot The slot.
 * @returns The variables.
 */
export function stackVariables(stack: StackSection, slot: number): RunVariables {
  return Object.fromEntries(
    Object.entries(stack.environment).map(([name, template]) => [
      name,
      template
        .replaceAll('{slot}', String(slot))
        .replaceAll(/\{port:(\d+)\}/g, (_written, port: string) =>
          String(slotPort(Number(port), slot, stack.stride)),
        ),
    ]),
  );
}

/**
 * Lists the ports a slot's stack uses, from every `{port:N}` and range in its templates.
 * @param stack The project's `[stack]`.
 * @param slot The slot.
 * @returns The port ranges.
 */
function portsOf(stack: StackSection, slot: number): readonly PortRange[] {
  return Object.values(stack.environment).flatMap((template) =>
    [...template.matchAll(portPattern)].map((found) => ({
      from: slotPort(Number(found[1]), slot, stack.stride),
      to: slotPort(Number(found[2] ?? found[1]), slot, stack.stride),
    })),
  );
}

/**
 * Says why two slots of a pool would share a port, or one would use a port that cannot exist.
 * @param stack The project's `[stack]`.
 * @returns The first reason, or undefined when every slot's ports are its own.
 */
function clashOf(stack: StackSection): string | undefined {
  const plans = Array.from({ length: stack.pool }, (_unused, index) => portsOf(stack, index + 1));
  for (const [index, plan] of plans.entries()) {
    const wrong = plan.find(
      (range) => range.from < 1 || range.to > highestPort || range.from > range.to,
    );
    if (wrong !== undefined)
      return `slot ${index + 1} would use ports ${wrong.from} to ${wrong.to}, outside 1 to ${highestPort}`;
    for (const [later, other] of plans.slice(index + 1).entries()) {
      const met = plan.find((range) =>
        other.some((each) => range.from <= each.to && each.from <= range.to),
      );
      if (met !== undefined)
        return `slot ${index + 1} and slot ${index + later + 2} would both use port ${met.from}`;
    }
  }
  return undefined;
}

/**
 * Checks that every slot of a project's pool gets ports of its own, each from 1 to 65535.
 * @param project The project's name.
 * @param stack The project's `[stack]`.
 * @returns `error_stack_ports_clash`, or undefined when the ports are sound.
 */
export function portsProblem(project: string, stack: StackSection): Problem | undefined {
  const reason = clashOf(stack);
  return reason === undefined
    ? undefined
    : problem(errors, 'error_stack_ports_clash', { project, reason });
}
