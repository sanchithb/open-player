#!/usr/bin/env node
// Files the issue drafts in docs/project/issues/*.md on GitHub with the gh CLI.
//   node tools/scripts/file-issues.mjs            dry run: print the commands
//   node tools/scripts/file-issues.mjs --apply    create missing labels, then the issues
// Each draft starts with front matter:  ---\ntitle: "…"\nlabels: ["a", "b"]\n---
import { readdirSync, readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";

const dir = join(process.cwd(), "docs", "project", "issues");
const apply = process.argv.includes("--apply");
const drafts = readdirSync(dir).filter((f) => f.endsWith(".md") && f !== "README.md").sort();
const tmp = mkdtempSync(join(tmpdir(), "op-issues-"));
const labels = new Set();
const issues = [];
for (const file of drafts) {
  const text = readFileSync(join(dir, file), "utf8").replace(/\r\n/g, "\n");
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!m) throw new Error(`${file}: missing front matter`);
  const title = JSON.parse(/^title:\s*(.*)$/m.exec(m[1])[1]);
  const issueLabels = JSON.parse(/^labels:\s*(.*)$/m.exec(m[1])[1]);
  issueLabels.forEach((l) => labels.add(l));
  const bodyFile = join(tmp, file);
  writeFileSync(bodyFile, m[2].trim() + `\n\n_Filed from docs/project/issues/${file}._\n`);
  issues.push({ title, issueLabels, bodyFile });
}
const run = (args) => {
  console.log("gh " + args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" "));
  if (apply) execFileSync("gh", args, { stdio: "inherit" });
};
const existing = apply ? JSON.parse(execFileSync("gh", ["label", "list", "--json", "name", "--limit", "500"], { encoding: "utf8" })).map((l) => l.name) : [];
for (const l of labels) if (!existing.includes(l)) run(["label", "create", l]);
for (const i of issues) run(["issue", "create", "--title", i.title, "--body-file", i.bodyFile, ...i.issueLabels.flatMap((l) => ["--label", l])]);
if (!apply) console.log(`\n(dry run: ${issues.length} issues; add --apply to create them)`);
