import type { CheckStatus, DoctorReport } from './check';

const labels = { pass: 'pass', fail: 'FAIL', skip: 'skip', warn: 'WARN' } as const satisfies Record<
  CheckStatus,
  string
>;

/**
 * Formats a report for a terminal, one aligned line per check and its fix below it.
 * @param doctor The report.
 * @returns The text to print.
 */
export function formatReport(doctor: DoctorReport): string {
  const width = Math.max(0, ...doctor.checks.map((check) => check.name.length));
  const lines = [`Edgar doctor: ${doctor.root}`, ''];
  for (const check of doctor.checks) {
    lines.push(`  ${labels[check.status]}  ${check.name.padEnd(width)}  ${check.detail}`);
    const indent = `  ${' '.repeat(4)}  ${' '.repeat(width)}  `;
    if (check.fix !== undefined) lines.push(`${indent}fix: ${check.fix}`);
    if (check.code !== undefined) lines.push(`${indent}code: ${check.code}`);
  }
  const failed = doctor.checks.filter((check) => check.status === 'fail').length;
  lines.push(
    '',
    failed === 0 ? 'All checks passed.' : `${failed} check${failed === 1 ? '' : 's'} failed.`,
  );
  return lines.join('\n');
}
