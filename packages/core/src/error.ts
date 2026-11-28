import type { ErrorCatalog } from './result/problem';

/** Every failure the core package returns, by code. */
export const errors = {
  error_extension_setup_invalid: {
    kind: 'invalid',
    description: '#{mount} cannot start: #{reason}',
    fix: 'Run edgar doctor and fix what it names for #{mount}.',
  },
  error_extension_state_unavailable: {
    kind: 'unavailable',
    description: '#{mount} has no state store in this host.',
    fix: 'Run #{mount} under edgard, which gives each mount its own state.',
  },
  error_extension_failures_unavailable: {
    kind: 'unavailable',
    description: "#{mount} cannot read Edgar's own failures in this host.",
    fix: 'Mount the built-in edgar-self extension under edgard, which gives only that extension its failures.',
  },
  error_extension_socket_refused: {
    kind: 'rejected',
    description: '#{mount} may not open a websocket to #{origin}: only wss to a declared host.',
    fix: 'Report it; the extension or its vendor named a host the extension does not declare.',
  },
  error_extension_socket_unavailable: {
    kind: 'unavailable',
    description: '#{mount} cannot open a websocket in this host.',
    fix: 'Run #{mount} under edgard, which gives each mount a websocket.',
  },
  error_capability_invalid: {
    kind: 'invalid',
    description: '#{mount}: its #{slot} capability does not match its port (#{reason}).',
    fix: 'Update the extension behind #{mount}, or remove the mount; this is a bug in the extension.',
  },
  error_tool_input_invalid: {
    kind: 'invalid',
    description: 'Tool #{tool} got input that does not parse: #{reason}',
    fix: 'Call #{tool} with input that matches its schema.',
  },
  error_route_input_invalid: {
    kind: 'invalid',
    description: '#{route} got input that does not parse: #{reason}',
    fix: 'Send input that matches the schema of #{route}.',
  },
  error_log_position_invalid: {
    kind: 'invalid',
    description: 'The saved position of the #{source} log feed cannot be read.',
    fix: 'Reset the feed cursor; the next poll reads the newest lines again.',
  },
  error_route_output_invalid: {
    kind: 'internal',
    description: '#{route} answered outside its output schema: #{reason}',
    fix: 'Update the extension behind #{route}; this is a bug in the extension.',
  },
} as const satisfies ErrorCatalog;
