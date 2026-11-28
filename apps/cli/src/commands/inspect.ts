import { toolListings } from '@edgar/contracts';
import { exitCodes, type Output } from './terminal';

/**
 * Prints the exact tool schemas the API serves on `/mcp`, so a change to them shows in a diff.
 * @param output Where to write.
 * @returns The exit code.
 */
export function inspectTools(output: Output): number {
  output.print(JSON.stringify(toolListings, null, 2));
  return exitCodes.ok;
}
