export const EXIT_CODES = {
  /** Success: gate passed / command completed. */
  ok: 0,
  /** Gate failed: check found drift beyond the baseline. */
  newDrift: 1,
  /** Error: bad usage, or baseline missing/malformed. */
  baselineError: 2,
  /** Internal: unexpected failure. */
  internal: 3,
} as const;

export type ExitCode = (typeof EXIT_CODES)[keyof typeof EXIT_CODES];
