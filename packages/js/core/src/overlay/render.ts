/**
 * The contract between the overlay scheduler (core) and a platform's overlay host (§S7.6, §S7.10, §S7.12):
 * the scheduler decides what is visible, where and for how long; the host draws it (web: a closed shadow root, see
 * @openplayer/web overlay/dom-host.ts), runs the tamper checks and reports viewer actions back.
 *
 * Coordinates are logical pixels of the player view, origin top-left (§S7.8). A host whose scope is wider than the
 * player view (app scope) maps them into its own space.
 */
import type { OverlayHostScope } from "../platform/services.js";
import type { Clock } from "../clock/virtual-clock.js";
import type { Rect, Size } from "./geometry.js";
import type { OverlayKind, OverlayLayer, OverlaySpan, ResolvedBehavior, ResolvedMotion, ResolvedStyle } from "./model.js";

export interface RenderFont {
  family: string;
  sizePx: number;
  weight: number;
  italic: boolean;
  letterSpacingPx: number;
}

/** One visible overlay instance as the host draws it. */
export interface RenderedInstance {
  /** `${id}#${instance}`; stable for the instance's life. */
  key: string;
  id: string;
  instance: number;
  kind: OverlayKind;
  layer: OverlayLayer;
  priority: number;
  /** Stacking rank among visible instances, higher on top: layer (§S7.6), then priority, then the most recent. */
  z: number;
  visibility: "overt" | "covert";
  /** Rendered plain text (macros resolved), or null. */
  text: string | null;
  spans: OverlaySpan[] | null;
  /** Text lines after wrapping (fixed or platform metrics). */
  lines: string[];
  lang: string | null;
  dir: "auto" | "ltr" | "rtl";
  image: { url: string; wPx: number; hPx: number; fit: "contain" | "cover" | "fill" } | null;
  sprite: { url: string; frameWidth: number; frameHeight: number; frames: number; columns: number; fps: number; loop: boolean; wPx: number; hPx: number } | null;
  qr: { data: string; ecc: "l" | "m" | "q" | "h"; sizePx: number; quietZone: number; colors: { dark: string; light: string } } | null;
  covertPoints: Array<{ x: number; y: number; bit: number }> | null;
  /** Alpha of covert marks (overlays.fingerprint.covert.alpha, clamped per method). */
  covertAlpha: number;
  /** Placed box (rotation-bounding box), the anchor box and the placement rectangle R, in view pixels. */
  rect: Rect;
  anchorRect: Rect;
  placementRect: Rect;
  view: Size;
  font: RenderFont;
  lineHeightPx: number;
  paddingPx: number;
  radiusPx: number;
  /** Width of the text on one line (tickers and marquees scroll it). */
  textWidthPx: number;
  style: ResolvedStyle;
  /** Motion with speeds and gaps scaled to view pixels (§S1). */
  motion: ResolvedMotion & { speedPx: number; gapPxScaled: number };
  behavior: ResolvedBehavior;
  ackLabel: string | null;
  /** Monotonic ms when the instance was first displayed: motion, sprites, blink and colour cycles run from it. */
  startedAtMono: number;
  /** Total display time of the instance (0: until hidden). */
  durationMs: number;
  /** The overlay names an active compliance profile: reduced motion keeps it moving (§S7.9). */
  complianceLocked: boolean;
  /** tamperPolicy and the action of this instance (§S7.12). */
  tamper: { action: "log" | "pause" | "stop" | "blackout"; graceMs: number };
}

export interface TamperCheckResult {
  ok: boolean;
  /** detached | not-topmost | opacity | size | viewport | transform (§S7.12); "ok" when ok. */
  check: string;
  /** Whether the overlay was topmost at every sample point. */
  topmost: boolean;
}

/** What the scheduler gives a host when it attaches. */
export interface OverlayHostContext {
  scope: OverlayHostScope;
  clock: Clock;
  /** The viewer activated the acknowledgement button of a forced message (input: key, mouse, touch, remote). */
  acknowledge(key: string, input: string): void;
  dismiss(key: string, input: string): void;
  /** One tamper check of a visible overt instance (every 500 ms and on host mutations, §S7.12). */
  check(key: string, result: TamperCheckResult): void;
  /** An asset could not be used: 6004 (over the size limits) or 6005 (not ready 1 s after start). */
  assetError(key: string, code: number, message: string): void;
  log(level: "debug" | "info" | "warn", message: string, data?: Record<string, unknown>): void;
}

export interface OverlayRenderer {
  /** Host scopes the platform offers (§S7.6). */
  readonly scopes: readonly OverlayHostScope[];
  attach(ctx: OverlayHostContext): void;
  show(v: RenderedInstance): void;
  update(v: RenderedInstance): void;
  hide(key: string): void;
  /** Re-creates a visible instance from scratch (§S7.12 "re-create immediately"). */
  recreate(key: string): void;
  /** The tamper action blackout: an opaque layer over the video with a message (§S7.12). */
  blackout(on: boolean, message: string | null): void;
  /** Platform text metrics; null: the scheduler uses the fixed metrics of §S19.2. */
  measureText?(text: string, font: RenderFont, maxWidthPx: number): { lines: string[]; width: number; lineHeight: number } | null;
  /** Intrinsic size of a decoded image (cached), when known. */
  imageSize?(url: string): Size | null;
  /** Starts loading an asset (images and sprite sheets are decoded once and cached, §S7.10). */
  preload?(url: string): void;
  /** Debug description of the host (conformance harness `overlay.host`). */
  describe?(): Record<string, unknown>;
  detach(): void;
}
