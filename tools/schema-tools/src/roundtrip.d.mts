export interface RoundTripCase {
  /** Absolute path of the JSON file. */
  readonly file: string;
  /** Path relative to the repository root, with forward slashes. */
  readonly rel: string;
  /** $id of the schema the document must match. */
  readonly schemaId: string;
  /** File content (UTF-8). */
  readonly text: string;
}

export interface RoundTripInputs {
  /** Valid examples and data files. */
  readonly cases: readonly RoundTripCase[];
  /** Invalid examples (examples/<name>/invalid/*.json). */
  readonly invalid: readonly RoundTripCase[];
  /** Ajv validation; returns the error messages (empty when valid). */
  validate(schemaId: string, data: unknown): string[];
}

export function loadRoundTripCases(schemasDir: string, repoRoot: string): Promise<RoundTripInputs>;

/** Null when equal under the round-trip rule, else the JSON pointer of the first difference. */
export function firstDifference(expected: unknown, actual: unknown, path?: string): string | null;
