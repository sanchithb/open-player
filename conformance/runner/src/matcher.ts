/**
 * Expected-value matching (conformance-vector.schema.json ConformanceMatcher, §S19.1 "Matching rules").
 *
 *  1. "*" matches any present value (null included); {"$exact": "*"} is the literal.
 *  2. An object with exactly the members approx and tol (approx alone: tol 0) matches a number n with
 *     |n − approx| ≤ tol.
 *  3. An object whose members all start with $ is an operator object: $regex, $absent, $type, $gt, $gte,
 *     $lt, $lte, $len, $oneOf, $not, $contains, $exact, $sameAs; every operator must hold. $sameAs takes a JSON
 *     Pointer into the vector's saved results (the document expect.results pointers address) and holds when the
 *     actual value deeply equals the value there; evaluate() supplies that document through withReferences().
 *  4. Any other object: subset semantics (every listed member must match, others are ignored).
 *  5. An array: same length, element by element.
 *  6. Strings, booleans, null: equality; numbers: numeric equality.
 * Every mismatch is reported with the JSON Pointer of the actual value, the expected and the actual value.
 */

export interface Mismatch {
  path: string;
  expected: unknown;
  actual: unknown;
  reason: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const esc = (k: string): string => k.replace(/~/g, "~0").replace(/\//g, "~1");

const OPERATORS = new Set(["$regex", "$absent", "$type", "$gt", "$gte", "$lt", "$lte", "$len", "$oneOf", "$not", "$contains", "$exact", "$sameAs"]);

/** The saved results that $sameAs pointers address, for the duration of one withReferences() call. */
let references: unknown = undefined;

/** Runs fn with `doc` as the document that $sameAs pointers resolve against. */
export function withReferences<T>(doc: unknown, fn: () => T): T {
  const previous = references;
  references = doc;
  try {
    return fn();
  } finally {
    references = previous;
  }
}

function resolve(doc: unknown, pointer: string): { found: boolean; value: unknown } {
  if (pointer === "") return { found: doc !== undefined, value: doc };
  if (!pointer.startsWith("/")) return { found: false, value: undefined };
  let cur: unknown = doc;
  for (const raw of pointer.slice(1).split("/")) {
    const k = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(cur) && /^(0|[1-9][0-9]*)$/.test(k) && Number(k) < cur.length) cur = cur[Number(k)];
    else if (isObj(cur) && Object.prototype.hasOwnProperty.call(cur, k) && cur[k] !== undefined) cur = cur[k];
    else return { found: false, value: undefined };
  }
  return { found: true, value: cur };
}

export function isApprox(e: unknown): e is { approx: number; tol?: number } {
  if (!isObj(e)) return false;
  const k = Object.keys(e);
  return typeof e.approx === "number" && k.every((x) => x === "approx" || x === "tol") && (e.tol === undefined || typeof e.tol === "number");
}

export function isOperatorObject(e: unknown): e is Record<string, unknown> {
  if (!isObj(e)) return false;
  const k = Object.keys(e);
  return k.length > 0 && k.every((x) => x.startsWith("$"));
}

function typeName(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
  return typeof v;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (isObj(a)) {
    if (!isObj(b)) return false;
    const ka = Object.keys(a).filter((k) => a[k] !== undefined);
    const kb = Object.keys(b).filter((k) => b[k] !== undefined);
    return ka.length === kb.length && ka.every((k) => deepEqual(a[k], b[k]));
  }
  return false;
}

/** Matches `actual` against `expected`; returns [] when it matches. `present` tells whether the member exists. */
export function match(expected: unknown, actual: unknown, path = "", present = actual !== undefined): Mismatch[] {
  const fail = (reason: string): Mismatch[] => [{ path: path || "/", expected, actual, reason }];
  if (expected === "*") return present ? [] : fail("value is missing");
  if (isApprox(expected)) {
    const tol = expected.tol ?? 0;
    if (typeof actual !== "number") return fail("not a number");
    return Math.abs(actual - expected.approx) <= tol ? [] : fail(`|${actual} − ${expected.approx}| > ${tol}`);
  }
  if (isOperatorObject(expected)) {
    const out: Mismatch[] = [];
    for (const [op, arg] of Object.entries(expected)) {
      if (!OPERATORS.has(op)) {
        out.push(...fail(`unknown operator ${op}`));
        continue;
      }
      out.push(...operator(op, arg, actual, path, present));
    }
    return out;
  }
  if (!present) return fail("value is missing");
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return fail("not an array");
    if (actual.length !== expected.length) return fail(`array length ${actual.length} ≠ ${expected.length}`);
    return expected.flatMap((e, i) => match(e, actual[i], `${path}/${i}`));
  }
  if (isObj(expected)) {
    if (!isObj(actual)) return fail("not an object");
    const out: Mismatch[] = [];
    for (const [k, e] of Object.entries(expected)) {
      const has = Object.prototype.hasOwnProperty.call(actual, k) && actual[k] !== undefined;
      out.push(...match(e, has ? actual[k] : undefined, `${path}/${esc(k)}`, has));
    }
    return out;
  }
  if (typeof expected === "number") return typeof actual === "number" && actual === expected ? [] : fail("numbers differ");
  return actual === expected ? [] : fail("values differ");
}

function operator(op: string, arg: unknown, actual: unknown, path: string, present: boolean): Mismatch[] {
  const fail = (reason: string): Mismatch[] => [{ path: path || "/", expected: { [op]: arg }, actual, reason }];
  switch (op) {
    case "$absent":
      return (arg === true ? !present : present) ? [] : fail(arg === true ? "member must be absent" : "member must be present");
    case "$exact":
      return present && deepEqual(arg, actual) ? [] : fail("not deeply equal");
    case "$regex": {
      if (typeof actual !== "string") return fail("not a string");
      try {
        return new RegExp(String(arg)).test(actual) ? [] : fail(`does not match /${String(arg)}/`);
      } catch (e) {
        return fail(`invalid regex: ${(e as Error).message}`);
      }
    }
    case "$type": {
      const t = typeName(actual);
      if (!present) return fail("value is missing");
      const ok = arg === t || (arg === "number" && t === "integer");
      return ok ? [] : fail(`type ${t} ≠ ${String(arg)}`);
    }
    case "$gt": case "$gte": case "$lt": case "$lte": {
      if (typeof actual !== "number" || typeof arg !== "number") return fail("not a number");
      const ok = op === "$gt" ? actual > arg : op === "$gte" ? actual >= arg : op === "$lt" ? actual < arg : actual <= arg;
      return ok ? [] : fail(`${actual} ${op.slice(1)} ${arg} does not hold`);
    }
    case "$len": {
      if (typeof actual !== "string" && !Array.isArray(actual)) return fail("no length");
      const n = Array.isArray(actual) ? actual.length : [...actual].length;
      return match(arg, n, `${path}/$len`);
    }
    case "$oneOf": {
      if (!Array.isArray(arg)) return fail("$oneOf needs an array");
      return arg.some((m) => match(m, actual, path, present).length === 0) ? [] : fail("no alternative matches");
    }
    case "$not":
      return match(arg, actual, path, present).length === 0 ? fail("matches but must not") : [];
    case "$contains": {
      if (!Array.isArray(actual)) return fail("not an array");
      return actual.some((x, i) => match(arg, x, `${path}/${i}`).length === 0) ? [] : fail("no element matches");
    }
    case "$sameAs": {
      if (typeof arg !== "string") return fail("$sameAs needs a JSON Pointer string");
      const ref = resolve(references, arg);
      if (!ref.found) return fail(`${arg} is not among the saved results`);
      return present && deepEqual(ref.value, actual) ? [] : fail(`differs from ${arg} (${JSON.stringify(ref.value)})`);
    }
  }
  return fail(`unknown operator ${op}`);
}

/** Formats mismatches for reports. */
export function describe(m: Mismatch): string {
  return `${m.path}: ${m.reason} (expected ${JSON.stringify(m.expected)}, actual ${m.actual === undefined ? "missing" : JSON.stringify(m.actual)})`;
}
