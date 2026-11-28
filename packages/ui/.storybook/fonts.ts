const FONT_SPECS = [
  '400 13px Inter',
  '500 13px Inter',
  '600 13px Inter',
  '400 13px "JetBrains Mono"',
] as const;

/** Waits for the fonts so stories and their checks measure the real type. */
export const waitForFonts = async (): Promise<Record<string, never>> => {
  await Promise.allSettled(FONT_SPECS.map((spec) => document.fonts.load(spec)));
  await document.fonts.ready;
  return {};
};
