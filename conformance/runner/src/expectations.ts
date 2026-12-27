/**
 * Evaluation of ConformanceExpectations against the captures of one vector run (§S19.1).
 */
import { describe, isApprox, isOperatorObject, match, withReferences } from "./matcher.js";

export interface CapturedEvent {
  type: string;
  data: Record<string, unknown>;
  seq: number;
  mono: number;
}

export interface Captures {
  events: CapturedEvent[];
  analytics: Array<{ sink: string; purpose: string; event: Record<string, unknown> }>;
  requests: Array<Record<string, unknown>>;
  state: Record<string, unknown> | null;
  rects: Array<Record<string, unknown>>;
  results: Record<string, unknown>;
  /** capture.acks of the agent (§S12.4), in queue order. */
  acks?: Array<Record<string, unknown>>;
  /** Acks the runner's command server received, in arrival order (with via and batchId). */
  serverAcks?: Array<Record<string, unknown>>;
  /** overlay.host result (capability overlayDom); undefined when not captured. */
  overlayHost?: unknown;
}

export interface Failure {
  where: string;
  message: string;
  path?: string;
  expected?: unknown;
  actual?: unknown;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

type EventItem = string | { type: string; match?: unknown };

function itemType(i: EventItem): string {
  return typeof i === "string" ? i : i.type;
}

function itemMatches(i: EventItem, e: CapturedEvent): boolean {
  if (itemType(i) !== e.type) return false;
  if (typeof i === "string" || i.match === undefined) return true;
  return match(i.match, e.data).length === 0;
}

const brief = (e: CapturedEvent): string => `${e.type}${Object.keys(e.data).length ? " " + JSON.stringify(e.data) : ""}`;

function evaluateEvents(spec: Record<string, unknown>, events: CapturedEvent[], where: string): Failure[] {
  const items = (Array.isArray(spec.items) ? spec.items : []) as EventItem[];
  const absent = (Array.isArray(spec.absent) ? spec.absent : []) as EventItem[];
  const types = new Set(Array.isArray(spec.types) ? (spec.types as string[]) : items.map(itemType));
  const filtered = events.filter((e) => types.has(e.type));
  const out: Failure[] = [];
  const observed = filtered.map(brief);
  switch (spec.mode) {
    case "exact": {
      if (filtered.length !== items.length) {
        out.push({ where, message: `exact: ${filtered.length} events of types [${[...types].join(", ")}] observed, ${items.length} expected`, expected: items, actual: observed });
        break;
      }
      items.forEach((it, i) => {
        if (!itemMatches(it, filtered[i]!)) {
          const mm = typeof it !== "string" && it.match !== undefined && itemType(it) === filtered[i]!.type ? match(it.match, filtered[i]!.data) : [];
          out.push({ where: `${where}.items[${i}]`, message: `exact: event ${i} is ${brief(filtered[i]!)}${mm.length ? ` (${mm.map(describe).join("; ")})` : ""}`, expected: it, actual: filtered[i] });
        }
      });
      break;
    }
    case "subsequence": {
      let j = 0;
      for (let i = 0; i < items.length; i++) {
        while (j < filtered.length && !itemMatches(items[i]!, filtered[j]!)) j++;
        if (j >= filtered.length) {
          out.push({ where: `${where}.items[${i}]`, message: `subsequence: no event matches item ${i} after the previous match`, expected: items[i], actual: observed });
          break;
        }
        j++;
      }
      break;
    }
    case "set": {
      const used = new Set<number>();
      items.forEach((it, i) => {
        const k = filtered.findIndex((e, idx) => !used.has(idx) && itemMatches(it, e));
        if (k < 0) out.push({ where: `${where}.items[${i}]`, message: "set: no unmatched event matches this item", expected: it, actual: observed });
        else used.add(k);
      });
      if (used.size !== filtered.length && out.length === 0) out.push({ where, message: `set: ${filtered.length - used.size} observed event(s) not expected`, expected: items, actual: observed });
      break;
    }
    default:
      out.push({ where, message: `unknown mode ${String(spec.mode)}` });
  }
  absent.forEach((it, i) => {
    const hit = events.find((e) => itemMatches(it, e));
    if (hit) out.push({ where: `${where}.absent[${i}]`, message: `event must not occur: ${brief(hit)}`, expected: it, actual: hit });
  });
  return out;
}

export function errorCodes(events: CapturedEvent[]): number[] {
  return events.filter((e) => (e.type === "error" || e.type === "warning") && typeof e.data.code === "number").map((e) => e.data.code as number);
}

function sameMultiset(a: number[], b: number[]): boolean {
  const x = [...a].sort((p, q) => p - q);
  const y = [...b].sort((p, q) => p - q);
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

/** RFC 6901 JSON Pointer lookup. */
export function getPointer(doc: unknown, pointer: string): { found: boolean; value: unknown } {
  let cur: unknown = doc;
  for (const raw of pointer.split("/").slice(1)) {
    const t = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(cur) && /^(0|[1-9][0-9]*)$/.test(t) && Number(t) < cur.length) cur = cur[Number(t)];
    else if (isObj(cur) && Object.prototype.hasOwnProperty.call(cur, t)) cur = cur[t];
    else return { found: false, value: undefined };
  }
  return { found: true, value: cur };
}

function headerValue(headers: unknown, name: string): string | undefined {
  if (!isObj(headers)) return undefined;
  const k = Object.keys(headers).find((h) => h.toLowerCase() === name.toLowerCase());
  return k === undefined ? undefined : String(headers[k]);
}

function requestMatches(spec: Record<string, unknown>, r: Record<string, unknown>): boolean {
  if (typeof spec.method === "string" && spec.method !== r.method) return false;
  if (typeof spec.url === "string" && spec.url !== r.url) return false;
  if (typeof spec.urlPattern === "string" && !new RegExp(spec.urlPattern).test(String(r.url))) return false;
  if (isObj(spec.headers)) {
    for (const [name, exp] of Object.entries(spec.headers)) {
      const v = headerValue(r.headers, name);
      if (exp === null) {
        if (v !== undefined) return false;
      } else if (match(exp, v).length) return false;
    }
  }
  if (spec.body !== undefined) {
    const text = typeof r.body === "string" ? r.body : undefined;
    let actual: unknown = text;
    if (text !== undefined && (isObj(spec.body) && !isApprox(spec.body) && !isOperatorObject(spec.body))) {
      try {
        actual = JSON.parse(text);
      } catch {
        actual = text;
      }
    }
    if (match(spec.body, actual).length) return false;
  }
  return true;
}

function evaluateRects(spec: Record<string, unknown>, rects: Array<Record<string, unknown>>, where: string): Failure[] {
  const tol = typeof spec.tol === "number" ? spec.tol : 0.01;
  const items = (Array.isArray(spec.items) ? spec.items : []) as Array<Record<string, unknown>>;
  const toMatcher = (it: Record<string, unknown>): Record<string, unknown> => {
    const m: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(it)) m[k] = typeof v === "number" && ["x", "y", "w", "h"].includes(k) ? { approx: v, tol } : v;
    return m;
  };
  const out: Failure[] = [];
  if ((spec.mode ?? "exact") === "exact") {
    if (rects.length !== items.length) out.push({ where, message: `${rects.length} visible rectangle(s), ${items.length} expected`, expected: items, actual: rects });
    items.forEach((it, i) => {
      if (i >= rects.length) return;
      const mm = match(toMatcher(it), rects[i]);
      if (mm.length) out.push({ where: `${where}.items[${i}]`, message: mm.map(describe).join("; "), expected: it, actual: rects[i] });
    });
  } else {
    const used = new Set<number>();
    items.forEach((it, i) => {
      const k = rects.findIndex((r, idx) => !used.has(idx) && match(toMatcher(it), r).length === 0);
      if (k < 0) out.push({ where: `${where}.items[${i}]`, message: "no visible rectangle matches", expected: it, actual: rects });
      else used.add(k);
    });
  }
  return out;
}

/** Evaluates every member of `expect`; `where` prefixes failure locations (expect or step N (assert)). */
export function evaluate(expect: Record<string, unknown>, c: Captures, where = "expect"): Failure[] {
  // $sameAs pointers address the saved results, like expect.results pointers do.
  return withReferences(c.results, () => evaluateAll(expect, c, where));
}

function evaluateAll(expect: Record<string, unknown>, c: Captures, where: string): Failure[] {
  const out: Failure[] = [];
  if (expect.events !== undefined) {
    const list = Array.isArray(expect.events) ? expect.events : [expect.events];
    list.forEach((e, i) => out.push(...evaluateEvents(e as Record<string, unknown>, c.events, `${where}.events${Array.isArray(expect.events) ? `[${i}]` : ""}`)));
  }
  if (Array.isArray(expect.analytics)) {
    expect.analytics.forEach((spec: Record<string, unknown>, i: number) => {
      const hits = c.analytics.filter((r) => {
        if (r.event.event !== spec.event) return false;
        if (typeof spec.sink === "string" && r.sink !== spec.sink) return false;
        if (spec.match !== undefined && match(spec.match, r.event).length) return false;
        if (spec.data !== undefined && match(spec.data, r.event.data).length) return false;
        return true;
      });
      const ok = typeof spec.count === "number" ? hits.length === spec.count : hits.length > 0;
      if (!ok) {
        const named = c.analytics.filter((r) => r.event.event === spec.event);
        const detail = named.length && spec.data !== undefined ? ` — closest: ${match(spec.data, named[0]!.event.data).map(describe).join("; ")}` : "";
        out.push({ where: `${where}.analytics[${i}]`, message: `${hits.length} matching ${String(spec.event)} record(s)${typeof spec.count === "number" ? `, ${spec.count} expected` : ", at least 1 expected"} (${named.length} ${String(spec.event)} captured)${detail}`, expected: spec, actual: named.map((r) => r.event.data) });
      }
    });
  }
  if (Array.isArray(expect.requests)) {
    expect.requests.forEach((spec: Record<string, unknown>, i: number) => {
      const hits = c.requests.filter((r) => requestMatches(spec, r));
      const brief = c.requests.map((r) => `${String(r.method)} ${String(r.url)}`);
      if (spec.absent === true) {
        if (hits.length) out.push({ where: `${where}.requests[${i}]`, message: `request must not be sent: ${String(hits[0]!.method)} ${String(hits[0]!.url)}`, expected: spec, actual: hits });
      } else if (typeof spec.count === "number" ? hits.length !== spec.count : hits.length === 0) {
        out.push({ where: `${where}.requests[${i}]`, message: `${hits.length} matching request(s)${typeof spec.count === "number" ? `, ${spec.count} expected` : ", at least 1 expected"}`, expected: spec, actual: c.requests.length ? c.requests : brief });
      }
    });
  }
  if (Array.isArray(expect.results)) {
    expect.results.forEach((spec: Record<string, unknown>, i: number) => {
      const p = String(spec.pointer);
      const r = getPointer(c.results, p);
      if (spec.absent === true) {
        if (r.found) out.push({ where: `${where}.results[${i}]`, message: `${p} must not exist`, path: p, actual: r.value });
        return;
      }
      if (!r.found) {
        out.push({ where: `${where}.results[${i}]`, message: `${p} not found`, path: p, expected: spec.match });
        return;
      }
      const mm = match(spec.match, r.value);
      if (mm.length) out.push({ where: `${where}.results[${i}]`, message: `${p}: ${mm.map(describe).join("; ")}`, path: p, expected: spec.match, actual: r.value });
    });
  }
  if (expect.state !== undefined) {
    const mm = match(expect.state, c.state ?? undefined);
    if (mm.length) out.push({ where: `${where}.state`, message: mm.map(describe).join("; "), expected: expect.state, actual: c.state });
  }
  if (isObj(expect.rects)) out.push(...evaluateRects(expect.rects, c.rects, `${where}.rects`));
  if (Array.isArray(expect.acks)) {
    expect.acks.forEach((spec: Record<string, unknown>, i: number) => {
      const list = spec.source === "server" ? c.serverAcks ?? [] : c.acks ?? [];
      const hits = list.filter((a) => match(spec.match, a).length === 0);
      const brief = list.map((a) => `${String(a.cmdId)}:${String(a.status)}${a.reason ? `:${String(a.reason)}` : ""}`);
      const w = `${where}.acks[${i}]`;
      if (spec.absent === true) {
        if (hits.length) out.push({ where: w, message: `ack must not occur: ${JSON.stringify(hits[0])}`, expected: spec, actual: brief });
        return;
      }
      if (typeof spec.count === "number" ? hits.length !== spec.count : hits.length === 0) {
        out.push({ where: w, message: `${hits.length} matching ack(s)${typeof spec.count === "number" ? `, ${spec.count} expected` : ", at least 1 expected"} (${spec.source === "server" ? "server" : "agent"}: ${brief.join(", ") || "none"})`, expected: spec, actual: brief });
        return;
      }
      if (Array.isArray(spec.order)) {
        const got = hits.map((a) => (a.reason ? `${String(a.status)}:${String(a.reason)}` : String(a.status)));
        const want = spec.order.map(String);
        const ok = got.length === want.length && got.every((g, k) => g === want[k] || String(hits[k]!.status) === want[k]);
        if (!ok) out.push({ where: `${w}.order`, message: `statuses [${got.join(", ")}], expected [${want.join(", ")}]`, expected: want, actual: got });
      }
    });
  }
  if (expect.overlayHost !== undefined) {
    if (c.overlayHost === undefined) out.push({ where: `${where}.overlayHost`, message: "the agent did not report overlay.host (capability overlayDom)" });
    else {
      const mm = match(expect.overlayHost, c.overlayHost);
      if (mm.length) out.push({ where: `${where}.overlayHost`, message: mm.map(describe).join("; "), expected: expect.overlayHost, actual: c.overlayHost });
    }
  }
  if (expect.errors !== undefined) {
    const codes = errorCodes(c.events);
    if (Array.isArray(expect.errors)) {
      if (!sameMultiset(codes, expect.errors as number[])) out.push({ where: `${where}.errors`, message: `error/warning codes [${codes.join(", ")}], expected [${(expect.errors as number[]).join(", ")}]`, expected: expect.errors, actual: codes });
    } else if (isObj(expect.errors)) {
      const inc = Array.isArray(expect.errors.includes) ? (expect.errors.includes as number[]) : [];
      const exc = Array.isArray(expect.errors.excludes) ? (expect.errors.excludes as number[]) : [];
      const pool = [...codes];
      for (const x of inc) {
        const k = pool.indexOf(x);
        if (k < 0) out.push({ where: `${where}.errors.includes`, message: `code ${x} not observed (observed [${codes.join(", ")}])`, expected: x, actual: codes });
        else pool.splice(k, 1);
      }
      for (const x of exc) if (codes.includes(x)) out.push({ where: `${where}.errors.excludes`, message: `code ${x} must not occur`, expected: x, actual: codes });
    }
  }
  return out;
}
