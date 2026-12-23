/**
 * Version comparison for device conditions (§S4.4, Appendix C3; schemas/compat/compat-entry.schema.json
 * DeviceConditionVersion): dot-separated decimal components compared numerically from the left, missing
 * components counting as 0 ("5" = "5.0.0"). A version is read up to its first character that is neither a
 * digit nor a dot ("6.0.1-beta" → 6.0.1, an empty component counts as 0); a version that does not start with
 * a digit cannot be compared, which makes every comparison false.
 */

/** Components of a version, or null when it does not start with a digit. */
export function versionComponents(version: string): number[] | null {
  const m = /^[0-9][0-9.]*/.exec(version.trim());
  if (!m) return null;
  return m[0].split(".").map((part) => (part === "" ? 0 : Number(part)));
}

/** Returns -1, 0 or 1; NaN when either version cannot be compared. */
export function compareVersions(a: string, b: string): number {
  const x = versionComponents(a);
  const y = versionComponents(b);
  if (!x || !y) return NaN;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

export type VersionOperator = "lt" | "lte" | "gt" | "gte" | "eq";
export const VERSION_OPERATORS: readonly VersionOperator[] = ["lt", "lte", "gt", "gte", "eq"];

/** Every operator present in `cond` must hold (a range such as {gte: "4.0", lt: "5.0"} is an AND). */
export function versionMatches(actual: string, cond: Partial<Record<VersionOperator, string>>): boolean {
  let any = false;
  for (const op of VERSION_OPERATORS) {
    const ref = cond[op];
    if (ref === undefined) continue;
    any = true;
    const c = compareVersions(actual, ref);
    if (Number.isNaN(c)) return false;
    const ok = op === "lt" ? c < 0 : op === "lte" ? c <= 0 : op === "gt" ? c > 0 : op === "gte" ? c >= 0 : c === 0;
    if (!ok) return false;
  }
  return any;
}
