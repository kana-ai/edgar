import { describe, expect, it } from 'bun:test';
import { z } from 'zod';
import { routes } from '../../src/routes/table';

const entries = Object.entries(routes);
const segment = /^([a-z]+|:[a-z]+Id)$/;

describe('route table', () => {
  it('uses /v1/ and lowercase nouns or :resourceId parameters only', () => {
    for (const [, route] of entries) {
      const [first, ...rest] = route.path.split('/').slice(1);
      expect(first).toBe('v1');
      for (const part of rest) expect(part).toMatch(segment);
    }
  });

  it('gives every tool a unique snake case name', () => {
    const names = entries.flatMap(([, route]) => (route.mcp === false ? [] : [route.mcp.name]));
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^[a-z]+(_[a-z]+)*$/);
  });

  it('keeps admin routes off the tool list', () => {
    for (const [, route] of entries) {
      if (route.role === 'admin') expect(route.mcp).toBe(false);
    }
  });

  it('takes a strict object as every input', () => {
    for (const [, route] of entries) {
      expect(route.input).toBeInstanceOf(z.ZodObject);
      expect(route.input.def.catchall).toBeInstanceOf(z.ZodNever);
    }
  });

  it('names every path parameter in the input', () => {
    for (const [, route] of entries) {
      const parameters = route.path.split('/').filter((part) => part.startsWith(':'));
      for (const parameter of parameters)
        expect(Object.keys(route.input.shape)).toContain(parameter.slice(1));
    }
  });

  it('gives every command a unique word list', () => {
    const commands = entries.flatMap(([, route]) =>
      route.cli === false ? [] : [route.cli.command.join(' ')],
    );
    expect(new Set(commands).size).toBe(commands.length);
  });

  it('reads every secret field from stdin and keeps those routes, the credential, token and connection routes off the tool list', () => {
    for (const [name, route] of entries) {
      const stdin = route.cli !== false && 'stdin' in route.cli ? route.cli.stdin : undefined;
      if (stdin !== undefined) expect(Object.keys(route.input.shape)).toContain(stdin);
      if (
        stdin !== undefined ||
        name.startsWith('credentials') ||
        name.startsWith('tokens') ||
        name.startsWith('connections')
      )
        expect(route.mcp).toBe(false);
    }
    expect(routes.credentialsAdd.cli.stdin).toBe('value');
    expect(['tokensList', 'tokensCreate', 'tokensRevoke'].every((name) => name in routes)).toBe(
      true,
    );
  });
});
