/**
 * Overlay command model (§S7.1–§S7.3): kinds, layers, sources and the normalised form the scheduler works with.
 * A command arrives as JSON (schemas/overlay/overlay-command.schema.json); validate.ts checks it and produces a
 * {@link NormalisedOverlay} with every default of §S7.4 "Defaults" applied and the values rules 2–4 force set.
 */
import type { JsonObject } from "../types.js";
import type { Length, SafeArea } from "./geometry.js";
import type { LayoutMode, Preset } from "./layout.js";

export const OVERLAY_KINDS = [
  "fingerprint", "osd", "ticker", "marquee", "forced-message", "mail", "emergency", "sprite", "image", "qr", "rating-card", "countdown",
] as const;
export type OverlayKind = (typeof OVERLAY_KINDS)[number];

export type OverlayLayer = "fingerprint" | "emergency" | "forced" | "osd" | "ticker" | "rating" | "sprite";
/** Layer order, top → bottom (§S7.6). */
export const LAYER_ORDER: readonly OverlayLayer[] = ["fingerprint", "emergency", "forced", "osd", "ticker", "rating", "sprite"];
/** Concurrency per layer (§S7.7 rule 1); the fingerprint layer holds one ECM-class and one EMM-class instance. */
export const LAYER_LIMITS: Readonly<Record<OverlayLayer, number>> = { fingerprint: 2, emergency: 1, forced: 1, osd: 2, ticker: 1, rating: 1, sprite: 4 };

export const layerRank = (l: OverlayLayer): number => LAYER_ORDER.indexOf(l);

/** Default layer of each overlay kind (§S7.4 "Defaults"). */
export function layerOfKind(kind: string): OverlayLayer {
  switch (kind) {
    case "fingerprint": return "fingerprint";
    case "emergency": return "emergency";
    case "forced-message": return "forced";
    case "ticker": return "ticker";
    case "rating-card": return "rating";
    case "sprite": case "image": return "sprite";
    default: return "osd";
  }
}

/** Delivery channel of an overlay (§S7.13 source). */
export type OverlaySource = "inband-dash" | "inband-hls" | "inband-id3" | "inband-ts" | "inband-scte35" | "command" | "license" | "api" | "schedule" | "cas";
export type OverlayScope = "content" | "global";
export type HiddenReason =
  | "expired" | "replaced" | "preempted" | "content-change" | "tamper" | "app-background" | "unrenderable-surface" | "error"
  | "dismissed" | "acknowledged" | "removed";

/** timing.start (§S7.7 rule 3). */
export type OverlayStart =
  | { kind: "now" }
  | { kind: "utc"; ms: number }
  | { kind: "pts"; sec: number }
  | { kind: "event"; name: "content-start" | "content-end" | "ad-break-start" | "ad-break-end" | "pause" | "zap" };

export interface OverlayWindow {
  /** Minutes after local midnight. */
  from: number;
  to: number;
  tz: string | null;
  /** 0 = Monday … 6 = Sunday. */
  days: number[];
}

export interface OverlayTarget {
  all: boolean;
  devices: string[];
  users: string[];
  subscribers: string[];
  households: string[];
  groups: string[];
  channels: string[];
  contents: string[];
  regions: string[];
  platforms: string[];
  percent: number;
}

export interface OverlaySpan {
  text: string;
  color?: string;
  weight?: number;
  italic?: boolean;
}

export interface OverlayImage {
  url: string;
  width: Length | null;
  height: Length | null;
  fit: "contain" | "cover" | "fill";
}

export interface OverlaySprite {
  url: string;
  frameWidth: number;
  frameHeight: number;
  frames: number;
  columns: number;
  fps: number;
  loop: boolean;
}

export interface OverlayQr {
  data: string;
  ecc: "l" | "m" | "q" | "h";
  size: Length;
  quietZone: number;
  colors: { dark: string; light: string };
}

export interface OverlayContent {
  text: string | null;
  lang: string | null;
  dir: "auto" | "ltr" | "rtl";
  spans: OverlaySpan[] | null;
  image: OverlayImage | null;
  sprite: OverlaySprite | null;
  qr: OverlayQr | null;
  countdown: { to: number; format: "auto" | "hours" | "minutes" | "seconds" } | null;
  ackLabel: string | null;
  covertPoints: Array<{ x: number; y: number; bit: number }> | null;
}

/** Style with overlays.defaults applied (§S7.3 style, §S4.7 overlays.defaults). */
export interface ResolvedStyle {
  font: { family: string; size: Length; weight: number; italic: boolean; letterSpacing: number };
  color: string;
  opacity: number;
  background: { color: string; opacity: number; padding: Length; radius: Length; fullWidth: boolean };
  outline: { color: string; width: number } | null;
  shadow: { color: string; blur: number; dx: number; dy: number } | null;
  /** Clamped to seizure safety (§S7.4 rule 6). */
  blink: { periodMs: number; duty: number } | null;
  colorCycle: { palette: string[]; intervalMs: number } | null;
  rotationDeg: number;
}

export interface ResolvedLayout {
  anchor: "video" | "screen";
  mode: LayoutMode;
  position: { x: Length; y: Length };
  align: "start" | "center" | "end";
  valign: "top" | "middle" | "bottom";
  preset: Preset | null;
  hopIntervalMs: number;
  grid: { cols: number; rows: number } | null;
  safeArea: SafeArea;
  region: { x: Length; y: Length; w: Length; h: Length } | null;
  avoid: Array<"captions" | "controls" | "overlays">;
  /** null: the placement rectangle's width (§S7.3 layout.maxWidth). */
  maxWidth: Length | null;
}

export interface ResolvedMotion {
  type: "none" | "scroll" | "marquee" | "bounce" | "fade" | "slide-in";
  direction: "rtl" | "ltr" | "up" | "down";
  /** Reference pixels per second (overlays.ticker.speedPxPerSec when the command gives none). */
  speedPxPerSec: number;
  /** 0 = no loop limit. */
  loops: number;
  gapPx: number;
  fadeMs: number;
}

export interface ResolvedBehavior {
  layer: OverlayLayer;
  priority: number;
  preempt: boolean;
  dismissible: boolean;
  requireAck: boolean;
  modal: "player" | "app";
  persistAcrossContent: boolean;
  persistAcrossUi: boolean;
  showDuringAds: boolean;
  showInPip: boolean;
  pausePlayback: boolean;
  muteAudio: boolean;
}

/** An overlay command after validation: every default applied, forced values set (§S7.4). */
export interface NormalisedOverlay {
  id: string;
  kind: OverlayKind;
  scope: OverlayScope;
  visibility: "overt" | "covert";
  /** null: no restriction (and always null for in-band carriage and the local schedule). */
  target: OverlayTarget | null;
  timing: {
    start: OverlayStart;
    durationMs: number;
    repeat: { count: number; intervalMs: number; jitterMs: number } | null;
    window: OverlayWindow | null;
    notBefore: number | null;
    expiresAt: number | null;
    reshowOnSeek: boolean;
  };
  content: OverlayContent;
  style: ResolvedStyle;
  /** The style object as received ({} when absent), hashed into proofs (§S7.13 style_sha256). */
  styleAsReceived: JsonObject;
  layout: ResolvedLayout;
  motion: ResolvedMotion;
  behavior: ResolvedBehavior;
  compliance: { profile: string | null; proof: boolean; tamperAction: "log" | "pause" | "stop" | "blackout" | null };
  meta: JsonObject;
  /** The command as received without `sig` (overlay.update merges its patch into this). */
  raw: JsonObject;
  /** `sig` as received (signature checks), or null. */
  sig: string | null;
}

/** A warning produced while accepting an overlay (6007 flash clamp …). */
export interface OverlayWarning {
  code: number;
  message: string;
  reason?: string;
}
