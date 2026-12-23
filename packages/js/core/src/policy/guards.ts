/**
 * Guard language interpreter (§S18.0 "Guard language", Appendix C5).
 *
 * A guard is { id, target, rule, when?, platforms?, message }. `target` selects the document the rule reads:
 *   config  — the merged configuration;
 *   runtime — { config, platform, family, formFactor, overlayScope, capabilities, plugins };
 *   overlay — { command, placed } for one overlay instance after placement.
 * Expressions are JSON: literals (numbers, strings, booleans, null, arrays of literals); {"ptr": p} reads the
 * target document (missing → undefined); {"exists": p}; arithmetic add, sub, mul, min, max over arrays of
 * numbers; comparisons eq, ne (deep JSON equality) and lt, lte, gt, gte (numbers only); logic and, or (arrays)
 * and not (one operand); sets in ([value, array]), contains ([array, value]), subset ([array, array]); count
 * ([array] → length). Any operand that is undefined or of the wrong type makes a comparison false, so a guard
 * over a missing or mistyped value fails closed.
 *
 * Exact evaluation rules chosen here (the spec leaves them implicit):
 *  - an operator object has exactly one member, the operator name; anything else is an evaluation error;
 *  - arithmetic yields undefined when any operand is not a number; sub is a left fold (a − b − c …);
 *    add/mul/min/max need at least one operand;
 *  - and/or/not accept only booleans: a non-boolean operand makes the result false (and short-circuits);
 *  - in/contains/subset/count yield false/undefined on wrong operand types;
 *  - a rule passes only when it evaluates to the boolean true; an evaluation error fails the guard.
 */
import { deepEqual, getAtPointer, isPlainObject } from "../util/json.js";

export type GuardTarget = "config" | "runtime" | "overlay";

export interface Guard {
  id: string;
  target: GuardTarget;
  rule: unknown;
  when?: unknown;
  platforms?: string[];
  message?: string;
}

export class GuardEvaluationError extends Error {}

const OPERATORS = new Set([
  "ptr", "exists", "add", "sub", "mul", "min", "max", "eq", "ne", "lt", "lte", "gt", "gte",
  "and", "or", "not", "in", "contains", "subset", "count",
]);

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Evaluates an expression against a target document. */
export function evaluateExpression(expr: unknown, doc: unknown): unknown {
  if (expr === null || typeof expr === "number" || typeof expr === "string" || typeof expr === "boolean") return expr;
  if (Array.isArray(expr)) return expr.map((e) => evaluateExpression(e, doc));
  if (!isPlainObject(expr)) throw new GuardEvaluationError("unsupported expression");
  const keys = Object.keys(expr);
  if (keys.length !== 1 || !OPERATORS.has(keys[0]!)) throw new GuardEvaluationError(`unknown operator object {${keys.join(",")}}`);
  const op = keys[0]!;
  const arg = expr[op];
  const list = (): unknown[] => {
    if (!Array.isArray(arg)) throw new GuardEvaluationError(`operator ${op} needs an array operand`);
    return arg.map((a) => evaluateExpression(a, doc));
  };
  switch (op) {
    case "ptr":
      if (typeof arg !== "string") throw new GuardEvaluationError("ptr needs a JSON Pointer string");
      return getAtPointer(doc, arg);
    case "exists":
      if (typeof arg !== "string") throw new GuardEvaluationError("exists needs a JSON Pointer string");
      return getAtPointer(doc, arg) !== undefined;
    case "add": case "sub": case "mul": case "min": case "max": {
      const v = list();
      if (v.length === 0 || !v.every(isNum)) return undefined;
      const nums = v as number[];
      if (op === "add") return nums.reduce((a, b) => a + b, 0);
      if (op === "mul") return nums.reduce((a, b) => a * b, 1);
      if (op === "sub") return nums.slice(1).reduce((a, b) => a - b, nums[0]!);
      return op === "min" ? Math.min(...nums) : Math.max(...nums);
    }
    case "eq": case "ne": {
      const [a, b] = pair(list(), op);
      if (a === undefined || b === undefined) return false;
      return op === "eq" ? deepEqual(a, b) : !deepEqual(a, b);
    }
    case "lt": case "lte": case "gt": case "gte": {
      const [a, b] = pair(list(), op);
      if (!isNum(a) || !isNum(b)) return false;
      return op === "lt" ? a < b : op === "lte" ? a <= b : op === "gt" ? a > b : a >= b;
    }
    case "and": case "or": {
      if (!Array.isArray(arg)) throw new GuardEvaluationError(`${op} needs an array operand`);
      for (const a of arg) {
        const v = evaluateExpression(a, doc);
        if (typeof v !== "boolean") return false;
        if (op === "and" && !v) return false;
        if (op === "or" && v) return true;
      }
      return op === "and";
    }
    case "not": {
      const v = evaluateExpression(Array.isArray(arg) && arg.length === 1 ? arg[0] : arg, doc);
      return typeof v === "boolean" ? !v : false;
    }
    case "in": {
      const [value, arr] = pair(list(), op);
      return value !== undefined && Array.isArray(arr) && arr.some((x) => deepEqual(x, value));
    }
    case "contains": {
      const [arr, value] = pair(list(), op);
      return value !== undefined && Array.isArray(arr) && arr.some((x) => deepEqual(x, value));
    }
    case "subset": {
      const [a, b] = pair(list(), op);
      return Array.isArray(a) && Array.isArray(b) && a.every((x) => b.some((y) => deepEqual(x, y)));
    }
    case "count": {
      const v = list();
      if (v.length !== 1) throw new GuardEvaluationError("count needs exactly one operand");
      return Array.isArray(v[0]) ? v[0].length : undefined;
    }
  }
  throw new GuardEvaluationError(`unknown operator ${op}`);
}

function pair(v: unknown[], op: string): [unknown, unknown] {
  if (v.length !== 2) throw new GuardEvaluationError(`${op} needs exactly two operands`);
  return [v[0], v[1]];
}

export interface GuardResult {
  guardId: string;
  profileId: string;
  target: GuardTarget;
  /** false when the guard does not apply (platforms or when). */
  applies: boolean;
  passed: boolean;
  message: string;
  error?: string;
}

/** Evaluates one guard. A guard that does not apply passes. */
export function evaluateGuard(guard: Guard, profileId: string, doc: unknown, platform: string): GuardResult {
  const base = { guardId: guard.id, profileId, target: guard.target, message: guard.message ?? guard.id };
  if (Array.isArray(guard.platforms) && guard.platforms.length > 0 && !guard.platforms.includes(platform)) {
    return { ...base, applies: false, passed: true };
  }
  try {
    if (guard.when !== undefined) {
      if (evaluateExpression(guard.when, doc) !== true) return { ...base, applies: false, passed: true };
    }
    return { ...base, applies: true, passed: evaluateExpression(guard.rule, doc) === true };
  } catch (e) {
    return { ...base, applies: true, passed: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** A compliance profile as far as the config and policy modules need it (§S18.0). */
export interface ComplianceProfile {
  id: string;
  version?: string;
  platforms?: string[];
  preset?: Record<string, unknown>;
  locks?: string[];
  guards?: Guard[];
}

/** Evaluates every guard of `target` of every profile, in profile order then guard order. */
export function evaluateProfileGuards(
  profiles: readonly ComplianceProfile[],
  target: GuardTarget,
  doc: unknown,
  platform: string,
): GuardResult[] {
  const out: GuardResult[] = [];
  for (const p of profiles) for (const g of p.guards ?? []) if (g.target === target) out.push(evaluateGuard(g, p.id, doc, platform));
  return out;
}
