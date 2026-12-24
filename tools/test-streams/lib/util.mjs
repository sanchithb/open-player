// Shared helpers of @openplayer/test-streams: paths, child processes, ffprobe, hashing, encodings.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PACKAGE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const REPO_ROOT = path.resolve(PACKAGE_DIR, "../..");
/** Output of generate.mjs and root of the media server (git-ignored). */
export const DEFAULT_STREAMS_DIR = path.join(REPO_ROOT, "conformance", "streams", "generated");
/** Test-only key fixture shared by the generator and the licence endpoint. */
export const DEFAULT_KEYS_FILE = path.join(PACKAGE_DIR, "fixtures", "keys.json");
/** Prefix of catalogue URLs that live on the local media server (see lib/catalogue.mjs). */
export const LOCAL_URL_PREFIX = "local:";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs a program without a shell. Resolves {code, stdout, stderr}; rejects when the program cannot
 * start, or (unless allowFailure) when it exits with a non-zero code.
 */
export function run(cmd, args, { cwd, allowFailure = false, input, encoding = "utf8" } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(cmd, args, { cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    } catch (e) {
      reject(e);
      return;
    }
    const out = [];
    const err = [];
    child.stdout.on("data", (d) => out.push(d));
    child.stderr.on("data", (d) => err.push(d));
    child.on("error", reject);
    child.on("close", (code) => {
      const stdout = encoding ? Buffer.concat(out).toString(encoding) : Buffer.concat(out);
      const stderr = Buffer.concat(err).toString("utf8");
      if (code !== 0 && !allowFailure) {
        const tail = stderr.trim().split(/\r?\n/).slice(-12).join("\n");
        reject(new Error(`${cmd} exited with code ${code}\n  args: ${args.join(" ")}\n${tail}`));
      } else resolve({ code, stdout, stderr });
    });
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

/** True when `cmd -version` runs. */
export async function hasTool(cmd) {
  try {
    const r = await run(cmd, ["-hide_banner", "-version"], { allowFailure: true });
    return r.code === 0;
  } catch {
    return false;
  }
}

/** First line of `ffmpeg -version`, e.g. "9.0.2-full_build-www.gyan.dev". */
export async function ffmpegVersion() {
  const r = await run("ffmpeg", ["-hide_banner", "-version"]);
  const m = /ffmpeg version (\S+)/.exec(r.stdout);
  return m ? m[1] : "unknown";
}

/** ffprobe -show_format -show_streams as JSON. `decryptionKey` (hex) decrypts CENC input. */
export async function ffprobe(file, { decryptionKey, cwd } = {}) {
  const args = ["-v", "error"];
  if (decryptionKey) args.push("-decryption_key", decryptionKey);
  args.push("-show_format", "-show_streams", "-of", "json", file);
  const r = await run("ffprobe", args, { cwd });
  return JSON.parse(r.stdout);
}

/** "30/1" → 30, "30000/1001" → 29.97 (3 decimals). */
export function parseRate(s) {
  if (!s || typeof s !== "string") return null;
  const [n, d] = s.split("/").map(Number);
  if (!d) return Number.isFinite(n) ? n : null;
  return Math.round((n / d) * 1000) / 1000;
}

export const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** Hash of a JSON-serialisable value with sorted object keys. */
export function hashJson(value) {
  const canon = (v) =>
    Array.isArray(v)
      ? v.map(canon)
      : v && typeof v === "object"
        ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])]))
        : v;
  return sha256(JSON.stringify(canon(value)));
}

export const toB64url = (buf) => Buffer.from(buf).toString("base64url");

/** Decodes base64url (or tolerated standard base64, with or without padding). Returns null if invalid. */
export function fromB64url(s) {
  if (typeof s !== "string" || !/^[A-Za-z0-9_\-+/]*={0,2}$/.test(s)) return null;
  return Buffer.from(s.replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_"), "base64url");
}

/** 32 hex digits → 8-4-4-4-12 UUID form (lower case). */
export function hexToUuid(hex) {
  const h = hex.toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export async function exists(p) {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/** Every file below dir (relative paths with forward slashes), sorted; dot-entries skipped. */
export async function listFiles(dir) {
  const out = [];
  const walk = async (d, rel) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(path.join(d, e.name), r);
      else out.push(r);
    }
  };
  await walk(dir, "");
  return out.sort();
}

export const readJson = async (p) => JSON.parse(await readFile(p, "utf8"));

/** Seconds → "HH:MM:SS.mmm" (WebVTT timestamp). */
export function vttTime(sec) {
  const ms = Math.round(sec * 1000);
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const f = ms % 1000;
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${p(h)}:${p(m)}:${p(s)}.${p(f, 3)}`;
}
