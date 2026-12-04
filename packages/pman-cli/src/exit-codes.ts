export const EXIT_CODES = {
  /** Success. */
  ok: 0,
  /** Context miss: current directory is not registered. */
  contextMiss: 1,
  /** Error: bad usage, not a git repository, or invalid input. */
  error: 2,
  /** Internal: unexpected failure. */
  internal: 3,
} as const;

export type ExitCode = (typeof EXIT_CODES)[keyof typeof EXIT_CODES];
