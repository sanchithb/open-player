/**
 * Loading shaka-player (5.3.10).
 *
 * Import approach (WEB-1): a dynamic `import("shaka-player")` of the compiled build, made on the first attach().
 * Bundlers (esbuild, webpack, Vite) split Shaka into its own chunk, so pages that never use this engine do not
 * download it (bundle budgets, WEB-9), and Node can load this package (the compiled build needs `self`/DOM at
 * evaluation time). The CommonJS module is normalised: Node ESM gives `{ default: module.exports }`, bundlers give
 * a namespace object whose `default` is `module.exports` and which also copies its members; either way the shaka
 * namespace is `ns.default` when that has `Player`, else `ns` itself. Polyfills are installed once.
 *
 * Applications that already load Shaka (another build, a CDN copy) pass it: shakaEngine({ shaka }).
 */
import type { ShakaNamespace } from "./shaka-types.js";

let loading: Promise<ShakaNamespace> | null = null;
let polyfilled = false;

export function normaliseShakaModule(ns: unknown): ShakaNamespace {
  const m = ns as { default?: { Player?: unknown }; Player?: unknown };
  const shaka = (m && m.default && typeof m.default.Player === "function" ? m.default : m) as unknown as ShakaNamespace;
  if (!shaka || typeof (shaka as { Player?: unknown }).Player !== "function") throw new Error("shaka-player did not load (no shaka.Player)");
  return shaka;
}

export function installPolyfills(shaka: ShakaNamespace): void {
  if (polyfilled) return;
  polyfilled = true;
  try {
    shaka.polyfill.installAll();
  } catch {
    // polyfills are best effort
  }
}

export function loadShaka(): Promise<ShakaNamespace> {
  if (!loading) {
    loading = import("shaka-player").then((ns) => {
      const shaka = normaliseShakaModule(ns);
      installPolyfills(shaka);
      return shaka;
    });
    loading.catch(() => {
      loading = null;
    });
  }
  return loading;
}
