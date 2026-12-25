/**
 * EME for the native engine (WEB-2, §S6.3–§S6.6): the media element's `encrypted` events drive OpenPlayer's
 * selection and license pipeline directly, without a player library in between.
 *
 *  - `encrypted {initDataType, initData}` → signals (pssh system IDs and KIDs for cenc, the skd:// URI for FairPlay
 *    HLS) → DrmBridge.selectKeySystem (§S6.3 probe: the MediaKeySystemAccess comes back in the selection) →
 *    MediaKeys (reused across loads per key-system string unless drm.compat.recreateMediaKeysOnLoad) → server
 *    certificate (DrmBridge.getServerCertificate → setServerCertificate; mandatory for FairPlay) → setMediaKeys →
 *    one session per distinct init data → generateRequest → `message` events → DrmBridge.exchange (kind from the
 *    messageType: license-request, license-renewal, license-release, individualization-request) → update().
 *  - `keystatuseschange` → `drm` keystatus engine events (the player hands them to the DrmManager).
 *  - Key rotation (§S6.6): a session for new init data starts; older sessions close drm.rotationGraceSec later.
 *  - Release: unload closes every session (close errors ignored; drm.compat.ignoreCloseErrors only silences the log).
 *  - FairPlay: standard EME `com.apple.fps` with init data type `skd` (the key URI as UTF-16, its host as the content
 *    ID), or legacy `WebKitMediaKeys` (`com.apple.fps.1_0`, `webkitneedkey`, the init data concatenated with the
 *    content ID and the certificate) on Safari versions without standard EME. FairPlay cannot be exercised in this
 *    repository's test environment (no FairPlay credentials, §S6.12): it is covered by unit tests with fakes only.
 * Errors become fatal engine errors with the bridge's code (4xxx, 7004/7009), or 4006 (session or generateRequest
 * failed), 4005 (update rejected), 4002 (setServerCertificate rejected), 4012 (setMediaKeys or MediaKeys failed).
 */
import type { ContentProtectionSignal, DrmBridge, KeySystemSelection } from "@openplayer/core";
import { base64, parsePssh, toHex } from "@openplayer/core";

export interface EmeHost {
  /** The current DrmBridge (null: protected content cannot play). */
  bridge(): DrmBridge | null;
  /** drm configuration of the load (compat flags, rotationGraceSec). */
  drm(): Readonly<Record<string, unknown>>;
  /** Content types the selection probes with (from the source). */
  media(): { videoTypes: string[]; audioTypes: string[] };
  keyStatus(kid: string, status: string, keySystem: string): void;
  /** A fatal DRM error for the current load. */
  fail(code: number, message: string, httpStatus?: number): void;
  log(level: "debug" | "info" | "warn", message: string, data?: Record<string, unknown>): void;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(h: unknown): void;
}

type Video = HTMLMediaElement & {
  webkitSetMediaKeys?: (k: unknown) => void;
  webkitKeys?: unknown;
};

interface SessionEntry {
  session: MediaKeySession;
  key: string;
  closeTimer: unknown;
  cleanup: () => void;
}

/** A copy backed by a plain ArrayBuffer (DOM BufferSource). */
const buf = (b: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(b);

/** UTF-16LE bytes of a string (FairPlay skd init data). */
function utf16(s: string): Uint8Array {
  const out = new Uint8Array(s.length * 2);
  for (let i = 0; i < s.length; i++) {
    out[i * 2] = s.charCodeAt(i) & 0xff;
    out[i * 2 + 1] = s.charCodeAt(i) >> 8;
  }
  return out;
}

/** The skd:// URI inside FairPlay init data (UTF-16LE or UTF-8, possibly length-prefixed). */
export function skdUri(initData: Uint8Array): string | null {
  const tryDecode = (label: string): string => {
    try {
      return new TextDecoder(label).decode(initData);
    } catch {
      return "";
    }
  };
  for (const text of [tryDecode("utf-16le"), tryDecode("utf-8")]) {
    const m = /skd:\/\/[^\s\u0000"']*/.exec(text);
    if (m) return m[0];
  }
  return null;
}

/** Signals (§S6.2) of one `encrypted` event. */
export function signalsOf(initDataType: string, initData: Uint8Array): ContentProtectionSignal[] {
  if (initDataType === "skd" || initDataType === "sinf") {
    const uri = skdUri(initData);
    const s: ContentProtectionSignal = { keyFormat: "com.apple.streamingkeydelivery", initDataType, initData };
    if (uri) s.licenseUrl = uri;
    return [s];
  }
  if (initDataType === "keyids") {
    try {
      const doc = JSON.parse(new TextDecoder().decode(initData)) as { kids?: string[] };
      return [{ keySystem: "clearkey", initDataType, initData, kids: (doc.kids ?? []).map((k) => toHex(Uint8Array.from(atob(k.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)))) }];
    } catch {
      return [{ keySystem: "clearkey", initDataType, initData }];
    }
  }
  if (initDataType === "webm") return [{ systemId: "urn:mpeg:dash:mp4protection:2011", initDataType, initData, kids: [toHex(initData)] }];
  const boxes = parsePssh(initData);
  if (!boxes.length) return [{ systemId: "urn:mpeg:dash:mp4protection:2011", scheme: "cenc", initDataType, initData }];
  return boxes.map((b) => ({ systemId: b.systemId, initDataType, initData, kids: b.kids, scheme: "cenc" }));
}

/** Legacy FairPlay init data: [len(initData)] initData [len(id)] id(UTF-16) [len(cert)] cert, lengths 32-bit LE. */
export function legacyFairPlayInitData(initData: Uint8Array, contentId: string, cert: Uint8Array): Uint8Array {
  const id = utf16(contentId);
  const out = new Uint8Array(4 + initData.length + 4 + id.length + 4 + cert.length);
  const dv = new DataView(out.buffer);
  let o = 0;
  dv.setUint32(o, initData.length, true);
  out.set(initData, (o += 4));
  dv.setUint32((o += initData.length), id.length, true);
  out.set(id, (o += 4));
  dv.setUint32((o += id.length), cert.length, true);
  out.set(cert, (o += 4));
  return out;
}

const KEYS = new Map<string, Promise<MediaKeys>>();

export class EmeSession {
  private video: Video | null = null;
  private selection: Promise<KeySystemSelection | null> | null = null;
  private mediaKeys: MediaKeys | null = null;
  private readonly sessions: SessionEntry[] = [];
  private readonly seen = new Set<string>();
  private active = false;
  private legacy: { keys: { createSession(type: string, init: Uint8Array): EventTarget & { update(d: Uint8Array): void; close?: () => void } } } | null = null;

  constructor(private readonly host: EmeHost) {}

  attach(video: HTMLMediaElement): () => void {
    this.video = video as Video;
    const onEncrypted = (e: Event): void => {
      const ev = e as MediaEncryptedEvent;
      if (ev.initData) void this.onInitData(ev.initDataType, new Uint8Array(ev.initData));
    };
    const onNeedKey = (e: Event): void => {
      const ev = e as Event & { initData?: Uint8Array };
      if (ev.initData) void this.onLegacyNeedKey(new Uint8Array(ev.initData));
    };
    video.addEventListener("encrypted", onEncrypted);
    video.addEventListener("webkitneedkey", onNeedKey);
    return () => {
      video.removeEventListener("encrypted", onEncrypted);
      video.removeEventListener("webkitneedkey", onNeedKey);
    };
  }

  /** A new load: protected content may arrive. */
  begin(): void {
    this.active = true;
    this.selection = null;
    this.seen.clear();
  }

  private compat(): Record<string, unknown> {
    const c = this.host.drm().compat;
    return c && typeof c === "object" ? (c as Record<string, unknown>) : {};
  }

  private async onInitData(initDataType: string, initData: Uint8Array): Promise<void> {
    if (!this.active) return;
    const key = `${initDataType}:${base64(initData)}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    const bridge = this.host.bridge();
    if (!bridge) {
      this.host.fail(4001, "protected content and no DRM bridge");
      return;
    }
    try {
      const m = this.host.media();
      const sigs = signalsOf(initDataType, initData);
      this.selection ??= bridge.selectKeySystem(sigs, { videoTypes: m.videoTypes, audioTypes: m.audioTypes, initDataTypes: [initDataType] });
      const sel = await this.selection;
      if (!sel || !this.active) return;
      const mk = await this.keysFor(sel, bridge);
      if (!mk || !this.active) return;
      await this.openSession(mk, sel, bridge, initDataType, initData, key, sigs);
    } catch (e) {
      this.failWith(e, 4006);
    }
  }

  private failWith(e: unknown, fallback: number): void {
    const code = typeof (e as { code?: unknown }).code === "number" ? (e as { code: number }).code : fallback;
    if (code === 9009 || !this.active) return;
    const status = (e as { httpStatus?: unknown }).httpStatus;
    this.host.fail(code, e instanceof Error ? e.message : String(e), typeof status === "number" ? status : undefined);
  }

  private async keysFor(sel: KeySystemSelection, bridge: DrmBridge): Promise<MediaKeys | null> {
    const v = this.video;
    if (!v) return null;
    const access = sel.access as MediaKeySystemAccess | undefined;
    if (!access || typeof access.createMediaKeys !== "function") {
      this.host.fail(4001, `no MediaKeySystemAccess for ${sel.cdmId}`);
      return null;
    }
    const recreate = this.compat().recreateMediaKeysOnLoad === true;
    let p = recreate ? undefined : KEYS.get(sel.cdmId);
    if (!p) {
      p = access.createMediaKeys();
      if (!recreate) KEYS.set(sel.cdmId, p);
      p.catch(() => KEYS.delete(sel.cdmId));
    }
    let mk: MediaKeys;
    try {
      mk = await p;
    } catch (e) {
      this.host.fail(4012, `createMediaKeys failed: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
    const cert = await bridge.getServerCertificate(sel.keySystem);
    if (cert && cert.length) {
      try {
        await mk.setServerCertificate(buf(cert));
      } catch (e) {
        this.host.fail(4002, `setServerCertificate rejected: ${e instanceof Error ? e.message : String(e)}`);
        return null;
      }
    }
    if (v.mediaKeys !== mk) {
      try {
        await v.setMediaKeys(mk);
      } catch (e) {
        this.host.fail(4012, `setMediaKeys failed: ${e instanceof Error ? e.message : String(e)}`);
        return null;
      }
    }
    this.mediaKeys = mk;
    return mk;
  }

  private async openSession(mk: MediaKeys, sel: KeySystemSelection, bridge: DrmBridge, initDataType: string, initData: Uint8Array, key: string, sigs: ContentProtectionSignal[]): Promise<void> {
    const session = mk.createSession(sel.sessionType === "persistent-license" ? "persistent-license" : "temporary");
    const kids = [...new Set(sigs.flatMap((s) => s.kids ?? []))];
    const contentId = sigs.find((s) => s.licenseUrl?.startsWith("skd://"))?.licenseUrl;
    const onMessage = (e: Event): void => {
      const ev = e as MediaKeyMessageEvent;
      const kind = ev.messageType === "license-renewal" ? "renewal" : ev.messageType === "license-release" ? "release" : ev.messageType === "individualization-request" ? "individualization" : "license";
      const msg: Parameters<DrmBridge["exchange"]>[0] = { kind, keySystem: sel.keySystem, message: new Uint8Array(ev.message), sessionId: session.sessionId };
      if (kids.length) msg.kids = kids;
      if (contentId) msg.contentId = contentId;
      const url = sigs.find((s) => s.licenseUrl && !s.licenseUrl.startsWith("skd://"))?.licenseUrl;
      if (url) msg.url = url;
      bridge.exchange(msg).then(
        (license) => session.update(buf(license)).catch((err: unknown) => this.failWith(Object.assign(new Error(`update() rejected the license: ${err instanceof Error ? err.message : String(err)}`), { code: 4005 }), 4005)),
        (err: unknown) => this.failWith(err, 4003),
      );
    };
    const onStatuses = (): void => {
      session.keyStatuses.forEach((status, kid) => {
        const bytes = kid instanceof ArrayBuffer ? new Uint8Array(kid) : new Uint8Array((kid as ArrayBufferView).buffer, (kid as ArrayBufferView).byteOffset, (kid as ArrayBufferView).byteLength);
        this.host.keyStatus(toHex(bytes), status, sel.keySystem);
      });
    };
    session.addEventListener("message", onMessage);
    session.addEventListener("keystatuseschange", onStatuses);
    const entry: SessionEntry = { session, key, closeTimer: null, cleanup: () => {
      session.removeEventListener("message", onMessage);
      session.removeEventListener("keystatuseschange", onStatuses);
    } };
    // Key rotation (§S6.6): older sessions close after drm.rotationGraceSec.
    const grace = typeof this.host.drm().rotationGraceSec === "number" ? (this.host.drm().rotationGraceSec as number) : 30;
    for (const old of this.sessions) if (old.closeTimer === null) old.closeTimer = this.host.setTimer(() => void this.close(old), grace * 1000);
    this.sessions.push(entry);
    let init = initData;
    let type = initDataType;
    if (initDataType === "skd" && contentId) {
      init = utf16(contentId);
      type = "skd";
    }
    try {
      await session.generateRequest(type, buf(init));
    } catch (e) {
      this.host.fail(4006, `generateRequest failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private async onLegacyNeedKey(initData: Uint8Array): Promise<void> {
    if (!this.active || !this.video) return;
    const bridge = this.host.bridge();
    const W = (globalThis as unknown as { WebKitMediaKeys?: new (ks: string) => unknown }).WebKitMediaKeys;
    if (!bridge || !W) return;
    try {
      const contentUri = skdUri(initData);
      const sigs: ContentProtectionSignal[] = [{ keyFormat: "com.apple.streamingkeydelivery", initDataType: "skd", initData, ...(contentUri ? { licenseUrl: contentUri } : {}) }];
      this.selection ??= bridge.selectKeySystem(sigs, { initDataTypes: ["skd"] });
      const sel = await this.selection;
      if (!sel) return;
      const cert = (await bridge.getServerCertificate(sel.keySystem)) ?? new Uint8Array();
      if (!this.legacy) {
        const keys = new W(sel.cdmId.startsWith("com.apple.fps") ? "com.apple.fps.1_0" : sel.cdmId) as NonNullable<EmeSession["legacy"]>["keys"];
        this.video.webkitSetMediaKeys?.(keys);
        this.legacy = { keys };
      }
      const contentId = contentUri ? contentUri.replace(/^skd:\/\//, "") : "";
      const session = this.legacy.keys.createSession("video/mp4", legacyFairPlayInitData(initData, contentId, cert));
      session.addEventListener("webkitkeymessage", (e: Event) => {
        const m = (e as Event & { message: Uint8Array }).message;
        const msg: Parameters<DrmBridge["exchange"]>[0] = { kind: "license", keySystem: sel.keySystem, message: new Uint8Array(m) };
        if (contentUri) msg.contentId = contentUri;
        bridge.exchange(msg).then((ckc) => session.update(ckc), (err: unknown) => this.failWith(err, 4003));
      });
      session.addEventListener("webkitkeyerror", () => this.host.fail(4005, "WebKitMediaKeySession reported a key error"));
    } catch (e) {
      this.failWith(e, 4006);
    }
  }

  private async close(entry: SessionEntry): Promise<void> {
    const i = this.sessions.indexOf(entry);
    if (i >= 0) this.sessions.splice(i, 1);
    if (entry.closeTimer !== null) this.host.clearTimer(entry.closeTimer);
    entry.cleanup();
    try {
      await entry.session.close();
    } catch (e) {
      if (this.compat().ignoreCloseErrors !== true) this.host.log("warn", `session close failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** unload: sessions are released (§S6.6); MediaKeys stay for the next load. */
  async end(): Promise<void> {
    this.active = false;
    this.selection = null;
    this.seen.clear();
    await Promise.all([...this.sessions].map((s) => this.close(s)));
    if (this.compat().recreateMediaKeysOnLoad === true && this.video && this.mediaKeys) {
      await this.video.setMediaKeys(null).catch(() => undefined);
      this.mediaKeys = null;
    }
  }
}

/** For tests: drops the MediaKeys reused across loads. */
export function clearReusedMediaKeys(): void {
  KEYS.clear();
}
