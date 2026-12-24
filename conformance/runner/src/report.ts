/**
 * Run reports: JSON (per vector: verdict, duration, failures with JSON-Pointer paths and expected vs actual)
 * and JUnit XML. Pass rate (§S19.1) = passed / (total − not-applicable).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { HelloResult, VectorResult } from "./executor.js";

export interface RunReport {
  runner: { name: string; version: string; specVersion: string };
  agent: HelloResult | null;
  matrix: string | null;
  /** Media base URL for local: URLs and whether the media server was reachable (runs with real media only). */
  media?: { base: string; reachable: boolean };
  startedAt: string;
  durationMs: number;
  summary: { total: number; passed: number; failed: number; "not-applicable": number; error: number; passRate: number | null };
  problems: string[];
  vectors: VectorResult[];
}

export function summarise(vectors: VectorResult[]): RunReport["summary"] {
  const count = (v: string): number => vectors.filter((x) => x.verdict === v).length;
  const total = vectors.length;
  const passed = count("passed");
  const na = count("not-applicable");
  return { total, passed, failed: count("failed"), "not-applicable": na, error: count("error"), passRate: total - na > 0 ? passed / (total - na) : null };
}

const xml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");

export function junit(report: RunReport): string {
  const s = report.summary;
  const lines = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<testsuites name="openplayer-conformance" tests="${s.total}" failures="${s.failed}" errors="${s.error}" skipped="${s["not-applicable"]}" time="${(report.durationMs / 1000).toFixed(3)}">`,
  ];
  const byArea = new Map<string, VectorResult[]>();
  for (const v of report.vectors) {
    const area = v.id.split(".")[0] ?? "vectors";
    if (!byArea.has(area)) byArea.set(area, []);
    byArea.get(area)!.push(v);
  }
  for (const [area, list] of byArea) {
    const f = list.filter((v) => v.verdict === "failed").length;
    const e = list.filter((v) => v.verdict === "error").length;
    const sk = list.filter((v) => v.verdict === "not-applicable").length;
    const t = list.reduce((a, v) => a + v.durationMs, 0) / 1000;
    lines.push(`  <testsuite name="${xml(area)}" tests="${list.length}" failures="${f}" errors="${e}" skipped="${sk}" time="${t.toFixed(3)}">`);
    for (const v of list) {
      lines.push(`    <testcase classname="conformance.${xml(area)}" name="${xml(v.id)}" file="${xml(v.file)}" time="${(v.durationMs / 1000).toFixed(3)}">`);
      const detail = v.failures.map((x) => `${x.where}: ${x.message}`).join("\n");
      if (v.verdict === "failed") lines.push(`      <failure message="${xml(v.reason ?? v.failures[0]?.message ?? "failed")}">${xml(detail)}</failure>`);
      if (v.verdict === "error") lines.push(`      <error message="${xml(v.reason ?? "error")}">${xml(detail)}</error>`);
      if (v.verdict === "not-applicable") lines.push(`      <skipped message="${xml(v.reason ?? "not applicable")}"/>`);
      if (v.skipped.length) lines.push(`      <system-out>${xml(v.skipped.join("\n"))}</system-out>`);
      lines.push(`    </testcase>`);
    }
    lines.push(`  </testsuite>`);
  }
  lines.push(`</testsuites>`, "");
  return lines.join("\n");
}

export function writeReports(report: RunReport, jsonPath?: string, junitPath?: string): void {
  if (jsonPath) {
    mkdirSync(path.dirname(path.resolve(jsonPath)), { recursive: true });
    writeFileSync(jsonPath, JSON.stringify(report, null, 2) + "\n");
  }
  if (junitPath) {
    mkdirSync(path.dirname(path.resolve(junitPath)), { recursive: true });
    writeFileSync(junitPath, junit(report));
  }
}
