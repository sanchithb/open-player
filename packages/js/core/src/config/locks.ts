/**
 * Locks (§S4.2): JSON Pointers in security.lockedKeys, plus the keys locked by active compliance profiles,
 * cannot be changed by layers 8–9 (configOverrides, configure()) or by an unsigned remote layer (6). A lock on
 * an object pointer locks every key below it. /compliance/profiles, /compliance/strict and
 * /security/lockedKeys are always locked. Attempts are ignored with warning 7006 CONFIG_KEY_LOCKED.
 *
 * Filtering rule (exact): the layer is walked member by member. A member whose pointer equals or lies below a
 * lock is dropped. A member whose pointer lies above a lock is recursed into when its value is an object;
 * any other value (scalar, null or array) would replace the locked subtree and is dropped. Violations are
 * reported per leaf, like ConfigureResult.applied: a dropped object member reports every leaf below it
 * (an empty object attempts nothing and reports nothing), any other dropped value reports its own pointer.
 * A value equal to the current one is still an attempt.
 */
import { escapePointerToken, isPlainObject, pointerCovers } from "../util/json.js";

export const ALWAYS_LOCKED: readonly string[] = ["/compliance/profiles", "/compliance/strict", "/security/lockedKeys"];

export interface LockViolation {
  /** Pointer of the dropped member of the layer. */
  pointer: string;
  /** The lock that covers it. */
  lock: string;
}

export function stripLocked(
  layer: Record<string, unknown>,
  locks: readonly string[],
): { layer: Record<string, unknown>; violations: LockViolation[] } {
  const violations: LockViolation[] = [];
  const walk = (obj: Record<string, unknown>, base: string): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined) continue;
      const p = `${base}/${escapePointerToken(k)}`;
      const covering = locks.find((l) => pointerCovers(l, p));
      if (covering !== undefined) {
        const leaves = isPlainObject(v) ? leafPointers(v, p) : [p];
        for (const leaf of leaves) violations.push({ pointer: leaf, lock: covering });
        continue;
      }
      const below = locks.find((l) => pointerCovers(p, l));
      if (below !== undefined) {
        if (isPlainObject(v)) {
          const sub = walk(v, p);
          if (Object.keys(sub).length > 0 || Object.keys(v).length === 0) out[k] = sub;
        } else {
          violations.push({ pointer: p, lock: below });
        }
        continue;
      }
      out[k] = v;
    }
    return out;
  };
  const out = walk(layer, "");
  // §S1: lists built from JSON member names are in JCS member-name order (UTF-16 code units), so the 7006
  // warnings of one layer come in the same order on every platform.
  violations.sort((a, b) => (a.pointer < b.pointer ? -1 : a.pointer > b.pointer ? 1 : 0));
  return { layer: out, violations };
}

function leafPointers(obj: Record<string, unknown>, base: string): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    const p = `${base}/${escapePointerToken(k)}`;
    if (isPlainObject(v)) out.push(...leafPointers(v, p));
    else out.push(p);
  }
  return out;
}

/** Union of lock pointers, de-duplicated, in a stable order. */
export function collectLocks(...lists: ReadonlyArray<readonly unknown[] | undefined>): string[] {
  const out: string[] = [];
  for (const list of lists) {
    if (!list) continue;
    for (const p of list) if (typeof p === "string" && !out.includes(p)) out.push(p);
  }
  return out;
}
