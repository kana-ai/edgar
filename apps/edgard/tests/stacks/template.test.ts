import { describe, expect, test } from 'bun:test';
import { ProjectFile } from '@edgar/configuration';
import {
  portsProblem,
  slotPort,
  stackVariables,
  type StackSection,
} from '../../src/stacks/template';

/**
 * Parses a `[stack]` the way a project file does.
 * @param stack The raw table.
 * @returns The parsed section.
 */
function stackOf(stack: object): StackSection {
  const file = ProjectFile.parse({
    project: { name: 'web' },
    repositories: [{ url: 'https://example.com/acme/web' }],
    stack,
  });
  if (file.stack === undefined) throw new Error('the stack must parse');
  return file.stack;
}

describe('slotPort', () => {
  test('keeps the written port on slot 1 and moves each later slot one stride up', () => {
    expect(slotPort(3000, 1, 1000)).toBe(3000);
    expect(slotPort(3000, 2, 1000)).toBe(4000);
    expect(slotPort(5432, 4, 10)).toBe(5462);
  });
});

describe('stackVariables', () => {
  test('puts the slot number and the slot ports into every template', () => {
    const stack = stackOf({
      stride: 100,
      environment: {
        API_URL: 'http://127.0.0.1:{port:3000}/v1',
        DATABASE_URL: 'postgres://acme@127.0.0.1:{port:5432}/acme_{slot}',
        WORKER_PORTS: '{port:9000}-{port:9009}',
        PLAIN: 'acme',
      },
    });
    expect(stackVariables(stack, 1)).toEqual({
      API_URL: 'http://127.0.0.1:3000/v1',
      DATABASE_URL: 'postgres://acme@127.0.0.1:5432/acme_1',
      WORKER_PORTS: '9000-9009',
      PLAIN: 'acme',
    });
    expect(stackVariables(stack, 3)).toEqual({
      API_URL: 'http://127.0.0.1:3200/v1',
      DATABASE_URL: 'postgres://acme@127.0.0.1:5632/acme_3',
      WORKER_PORTS: '9200-9209',
      PLAIN: 'acme',
    });
  });
});

describe('portsProblem', () => {
  test('passes a pool whose every slot has ports of its own', () => {
    const stack = stackOf({
      pool: 6,
      environment: { API: '{port:3000}', RANGE: '{port:9000}-{port:9099}' },
    });
    expect(portsProblem('web', stack)).toBeUndefined();
  });

  test('refuses a stride that lets two slots meet, on a single port or inside a range', () => {
    const single = stackOf({
      pool: 2,
      stride: 10,
      environment: { A: '{port:3000}', B: '{port:3010}' },
    });
    const range = stackOf({ pool: 3, stride: 50, environment: { R: '{port:9000}-{port:9099}' } });
    expect(portsProblem('web', single)?.code).toBe('error_stack_ports_clash');
    expect(portsProblem('web', range)?.code).toBe('error_stack_ports_clash');
  });

  test('refuses a port the last slot would push past 65535, and a range written backwards', () => {
    const high = stackOf({ pool: 4, stride: 10_000, environment: { A: '{port:40000}' } });
    const backwards = stackOf({ environment: { R: '{port:9009}-{port:9000}' } });
    expect(portsProblem('web', high)?.code).toBe('error_stack_ports_clash');
    expect(portsProblem('web', backwards)?.code).toBe('error_stack_ports_clash');
  });
});
