/**
 * Harness helpers shared by the conformance agents (§S19.2): token providers from `harness.tokenProviders`,
 * a settable display for `view.resize`, and the reference agents' device facts.
 */
import type { Clock } from "../clock/virtual-clock.js";
import type { TokenProvider } from "../config/macros.js";
import type { DisplayService, OverlayHostScope } from "../platform/services.js";

/** harness.tokenProviders: `{name: {value | error, delayMs}}` → providers that answer on the player clock. */
export function harnessTokenProviders(defs: Readonly<Record<string, { value?: string; error?: string; delayMs?: number }>> | undefined, clock: () => Clock): Record<string, TokenProvider> {
  const out: Record<string, TokenProvider> = {};
  for (const [name, def] of Object.entries(defs ?? {})) {
    out[name] = () =>
      new Promise<string>((resolve, reject) => {
        const done = (): void => (def.error !== undefined ? reject(new Error(def.error)) : resolve(def.value ?? ""));
        if (def.delayMs && def.delayMs > 0) clock().setTimer(done, def.delayMs);
        else done();
      });
  }
  return out;
}

/** A DisplayService whose size the harness sets (`view.resize`); it has no media view (scripted engine). */
export class HarnessDisplay implements DisplayService {
  private size: { width: number; height: number };
  private readonly listeners = new Set<(s: { width: number; height: number }) => void>();
  constructor(
    width = 1920,
    height = 1080,
    readonly overlayScopes: readonly OverlayHostScope[] = ["player", "app"],
    private readonly view: unknown = null,
  ) {
    this.size = { width, height };
  }
  mediaView(): unknown {
    return this.view;
  }
  viewSize(): { width: number; height: number } {
    return { ...this.size };
  }
  onViewResize(cb: (s: { width: number; height: number }) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }
  /** view.resize: sets the size and notifies the player (which emits `resize` and relayouts overlays). */
  resize(width: number, height: number): void {
    this.size = { width, height };
    for (const cb of [...this.listeners]) cb({ width, height });
  }
}
