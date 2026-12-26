// Shared test helpers (not a test file: node --test runs test/**/*.test.mjs only).
import path from "node:path";
import { generate } from "../generate.mjs";
import { DEFAULT_STREAMS_DIR, REPO_ROOT, hasTool } from "../lib/util.mjs";
import { startServer } from "../server.mjs";

/**
 * Output root of the FFmpeg suites: OP_TEST_STREAMS_DIR when set (for example a scratch folder while the default root
 * is being served to a device), else the generator's default, conformance/streams/generated.
 */
export const STREAMS_DIR = process.env.OP_TEST_STREAMS_DIR ? path.resolve(process.env.OP_TEST_STREAMS_DIR) : DEFAULT_STREAMS_DIR;
export const HAVE_FFMPEG = (await hasTool("ffmpeg")) && (await hasTool("ffprobe"));
/** node:test skip value for suites that need FFmpeg. */
export const SKIP_WITHOUT_FFMPEG = HAVE_FFMPEG ? false : "ffmpeg/ffprobe not on PATH";
/** Generation can take a minute on a cold machine. */
export const GENERATE_TIMEOUT = 15 * 60 * 1000;

let generated;
/** Generates the streams once per process (skips what is up to date; parallel processes wait on a lock). */
export function ensureGenerated() {
  generated ??= (async () => {
    const lines = [];
    const manifest = await generate({ outDir: STREAMS_DIR, log: (l) => lines.push(l) });
    return { manifest, lines };
  })();
  return generated;
}

export const streamDir = (id) => path.join(STREAMS_DIR, id);

/** Runs fn({origin, …}) against a server on a free port (serving STREAMS_DIR unless options.root is given), then closes it. */
export async function withServer(options, fn) {
  const srv = await startServer({ port: 0, root: STREAMS_DIR, ...options });
  try {
    return await fn(srv);
  } finally {
    await srv.close();
  }
}

/** schema-tools' Ajv with every OpenPlayer schema loaded, or null when schema-tools is not installed. */
export async function loadValidator() {
  try {
    const { createAjv } = await import("../../schema-tools/src/ajv.mjs");
    const { loadSchemaSet } = await import("../../schema-tools/src/schema-set.mjs");
    const set = await loadSchemaSet(path.join(REPO_ROOT, "schemas"), REPO_ROOT);
    const ajv = createAjv();
    for (const s of set.schemas) ajv.addSchema(s.doc);
    return { ajv, validate: (id, data) => ({ ok: ajv.getSchema(id)(data), errors: ajv.getSchema(id).errors }) };
  } catch {
    return null;
  }
}
