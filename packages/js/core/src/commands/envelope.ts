/**
 * Command envelopes (§S12.2, schemas/commands/command-envelope.schema.json and command-payloads.schema.json):
 * the "parseable" test and the step-1 checks, written out by hand so every platform reaches the same verdict.
 *
 * Exact rules chosen here (proposed spec text in the WEB-3 report):
 *  - Parseable = a JSON object whose id is an IssuerScopedId, issuer matches [A-Za-z0-9._:-]{1,253} and seq is an
 *    integer in 0…2^53 − 1; only parseable envelopes are acked.
 *  - `v` other than 1 (a number) → reason unsupported-version; every other schema failure → schema-invalid. The
 *    schema's "player.*, device.* and config.* require sig" is left to step 2, which reports the more precise
 *    signature-missing (6101), as the verification table of schemas/commands/README.md does.
 *  - An overlay.show payload is checked with the overlay schema checks (overlay/validate.ts, level schema); its
 *    runtime rules fail later, at dispatch (ack failed, overlay-invalid).
 */
import { checkTarget, JsonChecker, UTC_RE, validateOverlay, ID_RE, JWS_RE, LANG_RE } from "../overlay/validate.js";
import { isPlainObject } from "../util/json.js";

const ISSUER_RE = /^[A-Za-z0-9._:-]{1,253}$/;
const TYPE_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*(\.[a-z][a-z0-9]*(-[a-z0-9]+)*)*$/;
const LOG_LEVELS = ["trace", "debug", "info", "warn", "error", "fatal"];
const UUID7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const LAYERS = ["fingerprint", "emergency", "forced", "osd", "ticker", "rating", "sprite"];
const KINDS = ["fingerprint", "osd", "ticker", "marquee", "forced-message", "mail", "emergency", "sprite", "image", "qr", "rating-card", "countdown"];
const MAX_SEQ = 9007199254740991;

export interface EnvelopeHeader {
  id: string;
  issuer: string;
  seq: number;
}

/** §S12.2: an envelope is acked only when it is parseable. */
export function parseableHeader(v: unknown): EnvelopeHeader | null {
  if (!isPlainObject(v)) return null;
  if (typeof v.id !== "string" || !ID_RE.test(v.id)) return null;
  if (typeof v.issuer !== "string" || !ISSUER_RE.test(v.issuer)) return null;
  if (typeof v.seq !== "number" || !Number.isInteger(v.seq) || v.seq < 0 || v.seq > MAX_SEQ) return null;
  return { id: v.id, issuer: v.issuer, seq: v.seq };
}

export type StepOneResult = { ok: true } | { ok: false; reason: "schema-invalid" | "unsupported-version"; message: string };

/** Step 1 of §S12.2: schema and version. */
export function checkEnvelope(env: unknown, overlaysConfig: Record<string, unknown>): StepOneResult {
  if (!isPlainObject(env)) return { ok: false, reason: "schema-invalid", message: "the envelope is not an object" };
  if (typeof env.v === "number" && env.v !== 1) return { ok: false, reason: "unsupported-version", message: `envelope version ${env.v} is not supported (1)` };
  const c = new JsonChecker();
  const e = c.object(env, "", ["v", "id", "seq", "issuer", "type", "issuedAt", "notBefore", "expiresAt", "target", "payload", "ack", "sig"], ["v", "id", "seq", "issuer", "type", "issuedAt", "expiresAt", "target", "payload"]);
  if (e) {
    if (e.v !== undefined && e.v !== 1) c.fail("/v", "must be 1");
    if (e.id !== undefined) c.string(e.id, "/id", { re: ID_RE });
    if (e.seq !== undefined) c.integer(e.seq, "/seq", { min: 0, max: MAX_SEQ });
    if (e.issuer !== undefined) c.string(e.issuer, "/issuer", { re: ISSUER_RE });
    if (e.type !== undefined) c.string(e.type, "/type", { re: TYPE_RE, max: 64 });
    for (const k of ["issuedAt", "expiresAt"]) if (e[k] !== undefined) c.string(e[k], `/${k}`, { re: UTC_RE });
    if (e.notBefore !== undefined && e.notBefore !== null) c.string(e.notBefore, "/notBefore", { re: UTC_RE });
    if (e.target !== undefined) checkTarget(c, e.target, "/target");
    if (e.sig !== undefined) c.string(e.sig, "/sig", { re: JWS_RE });
    if (e.ack !== undefined) {
      const a = c.object(e.ack, "/ack", ["required", "levels"]);
      if (a?.required !== undefined) c.boolean(a.required, "/ack/required");
      if (a?.levels !== undefined && c.array(a.levels, "/ack/levels", { min: 1, unique: true })) (a.levels as unknown[]).forEach((l, i) => c.string(l, `/ack/levels/${i}`, { enum: ["received", "executed", "displayed", "completed"] }));
    }
    if (e.payload !== undefined && c.object(e.payload, "/payload", null) && typeof e.type === "string") checkPayload(c, e.type, e.payload as Record<string, unknown>, overlaysConfig);
  }
  if (c.errors.length) return { ok: false, reason: "schema-invalid", message: `envelope invalid: ${c.errors.join("; ")}` };
  return { ok: true };
}

function oneOf(c: JsonChecker, p: Record<string, unknown>, a: string, b: string): void {
  if ((p[a] === undefined) === (p[b] === undefined)) c.fail("/payload", `needs exactly one of ${a} and ${b}`);
}

/** Payload checks of the built-in types (command-payloads.schema.json); vendor types carry any object. */
function checkPayload(c: JsonChecker, type: string, p: Record<string, unknown>, overlaysConfig: Record<string, unknown>): void {
  const P = "/payload";
  const obj = (allowed: string[], required: string[] = []): boolean => c.object(p, P, allowed, required) !== null;
  const reasonMsg = (): void => {
    if (p.reason !== undefined) c.string(p.reason, `${P}/reason`, { min: 1, max: 128 });
    if (p.message !== undefined) c.string(p.message, `${P}/message`, { min: 1, max: 512 });
    if (p.lang !== undefined) c.string(p.lang, `${P}/lang`, { re: LANG_RE });
  };
  switch (type) {
    case "overlay.show": {
      const v = validateOverlay(p, { defaultScope: "global", overlaysConfig });
      if (!v.ok && v.level === "schema") c.fail(P, v.message);
      return;
    }
    case "overlay.update":
      if (obj(["id", "patch"], ["id", "patch"])) {
        if (p.id !== undefined) c.string(p.id, `${P}/id`, { re: ID_RE });
        if (p.patch !== undefined) {
          const pa = c.object(p.patch, `${P}/patch`, null);
          if (pa && Object.keys(pa).length === 0) c.fail(`${P}/patch`, "must have at least one member");
          if (pa && ("id" in pa || "kind" in pa)) c.fail(`${P}/patch`, "must not change id or kind");
        }
      }
      return;
    case "overlay.hide":
      if (obj(["id"], ["id"]) && p.id !== undefined) c.string(p.id, `${P}/id`, { re: ID_RE });
      return;
    case "overlay.clear":
      if (obj(["layer", "kind"])) {
        if (p.layer !== undefined) c.string(p.layer, `${P}/layer`, { enum: LAYERS });
        if (p.kind !== undefined) c.string(p.kind, `${P}/kind`, { enum: KINDS });
      }
      return;
    case "message.mail":
      if (obj(["id", "subject", "body", "lang", "priority", "expiresAt"], ["id", "subject", "body"])) {
        if (p.id !== undefined) c.string(p.id, `${P}/id`, { re: ID_RE });
        if (p.subject !== undefined) c.string(p.subject, `${P}/subject`, { min: 1, max: 128 });
        if (p.body !== undefined) c.string(p.body, `${P}/body`, { min: 1, max: 4096 });
        if (p.lang !== undefined) c.string(p.lang, `${P}/lang`, { re: LANG_RE });
        if (p.priority !== undefined) c.integer(p.priority, `${P}/priority`, { min: 0, max: 100 });
        if (p.expiresAt !== undefined && p.expiresAt !== null) c.string(p.expiresAt, `${P}/expiresAt`, { re: UTC_RE });
      }
      return;
    case "message.forced":
      if (obj(["id", "text", "lang", "dir", "ackLabel", "modal", "pausePlayback", "expiresAt"], ["text"])) {
        if (p.id !== undefined) c.string(p.id, `${P}/id`, { re: ID_RE });
        if (p.text !== undefined) c.string(p.text, `${P}/text`, { min: 1, max: 512 });
        if (p.lang !== undefined) c.string(p.lang, `${P}/lang`, { re: LANG_RE });
        if (p.dir !== undefined) c.string(p.dir, `${P}/dir`, { enum: ["auto", "ltr", "rtl"] });
        if (p.ackLabel !== undefined) c.string(p.ackLabel, `${P}/ackLabel`, { min: 1, max: 64 });
        if (p.modal !== undefined) c.string(p.modal, `${P}/modal`, { enum: ["player", "app"] });
        if (p.pausePlayback !== undefined) c.boolean(p.pausePlayback, `${P}/pausePlayback`);
        if (p.expiresAt !== undefined && p.expiresAt !== null) c.string(p.expiresAt, `${P}/expiresAt`, { re: UTC_RE });
      }
      return;
    case "emergency.alert":
      if (obj(["id", "text", "lang", "severity", "area", "expiresAt", "cap", "audio", "tuneTo"], ["text", "severity", "area", "expiresAt"])) {
        if (p.id !== undefined) c.string(p.id, `${P}/id`, { re: ID_RE });
        if (p.text !== undefined) c.string(p.text, `${P}/text`, { min: 1, max: 512 });
        if (p.lang !== undefined) c.string(p.lang, `${P}/lang`, { re: LANG_RE });
        if (p.severity !== undefined) c.string(p.severity, `${P}/severity`, { enum: ["extreme", "severe", "moderate", "minor", "unknown"] });
        if (p.area !== undefined) c.string(p.area, `${P}/area`, { min: 1, max: 256 });
        if (p.expiresAt !== undefined) c.string(p.expiresAt, `${P}/expiresAt`, { re: UTC_RE });
        if (p.cap !== undefined) c.string(p.cap, `${P}/cap`, { min: 1, max: 65536 });
        if (p.audio !== undefined) {
          const a = c.object(p.audio, `${P}/audio`, ["tone", "url"]);
          if (a?.tone !== undefined) c.boolean(a.tone, `${P}/audio/tone`);
          if (a?.url !== undefined) c.string(a.url, `${P}/audio/url`, { re: /^(https|bundle):\/\/\S+$/ });
        }
        if (p.tuneTo !== undefined) {
          const t = c.object(p.tuneTo, `${P}/tuneTo`, ["channelId", "url", "returnAfterSec"]);
          if (t) {
            if ((t.channelId === undefined) === (t.url === undefined)) c.fail(`${P}/tuneTo`, "needs exactly one of channelId and url");
            if (t.channelId !== undefined) c.string(t.channelId, `${P}/tuneTo/channelId`, { min: 1 });
            if (t.url !== undefined) c.string(t.url, `${P}/tuneTo/url`, { re: /^[A-Za-z][A-Za-z0-9+.-]*:\S+$/ });
            if (t.returnAfterSec !== undefined) c.integer(t.returnAfterSec, `${P}/tuneTo/returnAfterSec`, { min: 1 });
          }
        }
      }
      return;
    case "player.stop":
    case "player.reload":
      if (obj(["reason", "message", "lang"], ["reason"])) reasonMsg();
      return;
    case "player.tune":
      if (obj(["channelId", "url", "force", "returnAfterSec"])) {
        oneOf(c, p, "channelId", "url");
        if (p.channelId !== undefined) c.string(p.channelId, `${P}/channelId`, { min: 1 });
        if (p.url !== undefined) c.string(p.url, `${P}/url`, { re: /^[A-Za-z][A-Za-z0-9+.-]*:\S+$/ });
        if (p.force !== undefined) c.boolean(p.force, `${P}/force`);
        if (p.returnAfterSec !== undefined) c.integer(p.returnAfterSec, `${P}/returnAfterSec`, { min: 1 });
      }
      return;
    case "device.block":
      if (obj(["reason", "message", "lang", "until"], ["reason", "message"])) {
        reasonMsg();
        if (p.until !== undefined && p.until !== null) c.string(p.until, `${P}/until`, { re: UTC_RE });
      }
      return;
    case "device.unblock":
      if (obj(["reason", "message", "lang"], ["reason"])) reasonMsg();
      return;
    case "config.refresh":
    case "analytics.flush":
    case "ping":
      obj([]);
      return;
    case "config.patch":
      if (obj(["patch", "ttlSec"], ["patch", "ttlSec"])) {
        const pa = c.object(p.patch, `${P}/patch`, null);
        if (pa && Object.keys(pa).length === 0) c.fail(`${P}/patch`, "must have at least one member");
        if (p.ttlSec !== undefined) c.integer(p.ttlSec, `${P}/ttlSec`, { min: 1 });
      }
      return;
    case "logs.upload":
      if (obj(["since", "until", "level", "ticket"])) {
        for (const k of ["since", "until"]) if (p[k] !== undefined) c.string(p[k], `${P}/${k}`, { re: UTC_RE });
        if (p.level !== undefined) c.string(p.level, `${P}/level`, { enum: LOG_LEVELS });
        if (p.ticket !== undefined) c.string(p.ticket, `${P}/ticket`, { min: 1, max: 64 });
      }
      return;
    case "diagnostics.set":
      if (obj(["logLevel", "statsOverlay", "durationMin", "sessionIds", "auditMode"], ["durationMin"])) {
        if (p.logLevel !== undefined) c.string(p.logLevel, `${P}/logLevel`, { enum: LOG_LEVELS });
        if (p.statsOverlay !== undefined) c.boolean(p.statsOverlay, `${P}/statsOverlay`);
        if (p.auditMode !== undefined) c.boolean(p.auditMode, `${P}/auditMode`);
        if (p.durationMin !== undefined) c.integer(p.durationMin, `${P}/durationMin`, { min: 1, max: 1440 });
        if (p.sessionIds !== undefined && c.array(p.sessionIds, `${P}/sessionIds`, { min: 1, unique: true })) (p.sessionIds as unknown[]).forEach((s, i) => c.string(s, `${P}/sessionIds/${i}`, { re: UUID7_RE }));
        if (p.logLevel === undefined && p.statsOverlay === undefined && p.auditMode === undefined) c.fail(P, "needs logLevel, statsOverlay or auditMode");
      }
      return;
    case "markers.add":
    case "markers.update":
      if (obj(["contentId", "channelId", "markers"], ["markers"])) {
        oneOf(c, p, "contentId", "channelId");
        if (c.array(p.markers, `${P}/markers`, { min: 1 })) (p.markers as unknown[]).forEach((m, i) => c.object(m, `${P}/markers/${i}`, null));
      }
      return;
    case "markers.remove":
      if (obj(["contentId", "channelId", "ids"], ["ids"])) {
        oneOf(c, p, "contentId", "channelId");
        if (c.array(p.ids, `${P}/ids`, { min: 1 })) (p.ids as unknown[]).forEach((x, i) => c.string(x, `${P}/ids/${i}`, { min: 1 }));
      }
      return;
    case "markers.clear":
      if (obj(["contentId", "channelId"])) oneOf(c, p, "contentId", "channelId");
      return;
    case "analytics.set":
      if (obj(["sampling", "durationMin"], ["sampling"])) {
        const s = c.object(p.sampling, `${P}/sampling`, ["sessions", "events"]);
        if (s && Object.keys(s).length === 0) c.fail(`${P}/sampling`, "must set sessions or events");
        if (p.durationMin !== undefined) c.integer(p.durationMin, `${P}/durationMin`, { min: 1 });
      }
      return;
    case "ads.break":
      if (obj(["id", "durationSec", "vastUrl"], ["durationSec"])) {
        if (p.id !== undefined) c.string(p.id, `${P}/id`, { re: ID_RE });
        if (p.durationSec !== undefined) c.number(p.durationSec, `${P}/durationSec`, { exMin: 0 });
        if (p.vastUrl !== undefined) c.string(p.vastUrl, `${P}/vastUrl`, { re: /^(https|wss|http|ws|mqtts|mqtt|bundle):\/\// });
      }
      return;
    case "parental.update":
      if (obj(["maxAllowedRating", "removeLimit", "pinReset"])) {
        if (Object.keys(p).length === 0) c.fail(P, "must have at least one member");
        if (p.maxAllowedRating !== undefined) c.string(p.maxAllowedRating, `${P}/maxAllowedRating`, { min: 1, max: 32 });
        if (p.removeLimit !== undefined) c.boolean(p.removeLimit, `${P}/removeLimit`);
        if (p.pinReset !== undefined) c.boolean(p.pinReset, `${P}/pinReset`);
        if (p.maxAllowedRating !== undefined && p.removeLimit !== undefined) c.fail(P, "must not set both maxAllowedRating and removeLimit");
      }
      return;
    default:
      // Vendor types (x-<vendor>.<name>) and types of later minor versions carry any object.
      return;
  }
}
