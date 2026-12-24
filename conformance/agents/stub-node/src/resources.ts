/**
 * Loads the machine-readable contracts the reference agent works from: the JSON Schemas (config validation and
 * defaults), the error catalogue, the platform error mappings and the compliance profiles. Every file is
 * optional: a missing file is reported once on stderr and the agent degrades (no validation, built-in error
 * table, no mapping sources, no profiles) instead of failing.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import {
  CONFIG_SCHEMA_ID,
  ErrorCatalogue,
  PlatformErrorMapper,
  SchemaRegistry,
  isPlainObject,
  type ComplianceProfile,
  type ConfigValidator,
} from "@openplayer/core";

const ANNOTATIONS = ["x-apply", "x-keyed", "x-macros", "x-unit", "x-spec", "x-since", "x-deprecated", "x-enum-descriptions", "x-platforms", "x-locked-by", "x-codegen"];

export interface Resources {
  repoRoot: string;
  schemasDir: string;
  registry: SchemaRegistry;
  validator: ConfigValidator | null;
  catalogue: ErrorCatalogue;
  mapper: PlatformErrorMapper;
  profiles: Map<string, ComplianceProfile>;
  problems: string[];
}

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === "examples" || name === "node_modules") continue;
      walk(p, out);
    } else out.push(p);
  }
  return out;
}

const readJson = (p: string): unknown => JSON.parse(readFileSync(p, "utf8"));

/** Repository root: the --schemas option's parent, else three levels above this package's dist/ or src/. */
export function defaultRepoRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "../../../..");
}

export function loadResources(schemasDir: string): Resources {
  const problems: string[] = [];
  const repoRoot = path.resolve(schemasDir, "..");
  const files = walk(schemasDir).filter((f) => f.endsWith(".json"));
  const schemaDocs: Record<string, unknown>[] = [];
  for (const f of files.filter((x) => x.endsWith(".schema.json"))) {
    try {
      const d = readJson(f);
      if (isPlainObject(d) && typeof d.$id === "string") schemaDocs.push(d);
    } catch (e) {
      problems.push(`${f}: ${(e as Error).message}`);
    }
  }
  const registry = new SchemaRegistry(schemaDocs);

  let validator: ConfigValidator | null = null;
  if (registry.has(CONFIG_SCHEMA_ID)) {
    try {
      // §S1: packages validate with `format` as an annotation only (validators disagree on formats across platforms).
      const ajv = new Ajv2020({ strict: false, allErrors: false, allowUnionTypes: true, validateFormats: false });
      for (const k of ANNOTATIONS) ajv.addKeyword({ keyword: k });
      for (const d of schemaDocs) {
        try {
          ajv.addSchema(d);
        } catch (e) {
          problems.push(`schema ${String(d.$id)} not added to the validator: ${(e as Error).message}`);
        }
      }
      const v = ajv.getSchema(CONFIG_SCHEMA_ID);
      if (v) {
        validator = (doc) => {
          const ok = v(doc) as boolean;
          if (ok) return { valid: true, issues: [] };
          return { valid: false, issues: (v.errors ?? []).map((e) => ({ pointer: e.instancePath, message: `${e.message ?? "invalid"}${e.params ? ` ${JSON.stringify(e.params)}` : ""}` })) };
        };
      }
    } catch (e) {
      problems.push(`config schema does not compile, configuration layers are not validated: ${(e as Error).message}`);
    }
  } else {
    problems.push(`schemas/config.schema.json not found: layer 1 defaults are empty and configuration layers are not validated`);
  }

  const catPath = path.join(schemasDir, "errors", "catalogue.json");
  let catalogue = new ErrorCatalogue();
  if (existsSync(catPath)) catalogue = ErrorCatalogue.fromDocument(readJson(catPath));
  else problems.push(`schemas/errors/catalogue.json not found: using the built-in subset of §S13.3`);

  const mapPath = path.join(schemasDir, "errors", "platform-mappings.json");
  let mapper = new PlatformErrorMapper([], [], []);
  if (existsSync(mapPath)) mapper = PlatformErrorMapper.fromDocument(readJson(mapPath));
  else problems.push(`schemas/errors/platform-mappings.json not found: errors.map has no sources`);

  const profiles = new Map<string, ComplianceProfile>();
  const profDir = path.join(schemasDir, "profiles");
  for (const f of walk(profDir)) {
    if (!f.endsWith(".json") || f.endsWith(".schema.json")) continue;
    try {
      const d = readJson(f);
      if (isPlainObject(d) && typeof d.id === "string") profiles.set(d.id, d as unknown as ComplianceProfile);
    } catch (e) {
      problems.push(`${f}: ${(e as Error).message}`);
    }
  }
  return { repoRoot, schemasDir, registry, validator, catalogue, mapper, profiles, problems };
}
