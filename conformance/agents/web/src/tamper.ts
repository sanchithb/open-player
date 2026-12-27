/**
 * overlay.tamper (§S7.12, harness capability overlayTamper): what a hostile page could do to the DOM overlay host
 * (the light-DOM element [data-openplayer-overlay-host] of @openplayer/web; its shadow root is closed).
 *
 *   remove-host           the host element is removed from the document (the host re-creates itself)
 *   hide-host             display: none !important on the host element (the host restores its style)
 *   hide-ancestor         display: none !important on the host's parent element
 *   transparent-ancestor  opacity: 0.05 !important on the host's parent element
 *   shrink-ancestor       transform: scale(0.3) !important on the host's parent element
 *   cover                 a full-viewport element above every z-index (2147483647) appended to body
 *   clear                 every tamper undone
 *
 * The first two are repaired by the host at the next check; the others persist until clear, as the host cannot undo
 * changes outside its own element.
 */
export type TamperAction = "remove-host" | "hide-host" | "hide-ancestor" | "transparent-ancestor" | "shrink-ancestor" | "cover" | "clear";

export const TAMPER_ACTIONS: ReadonlySet<string> = new Set<TamperAction>(["remove-host", "hide-host", "hide-ancestor", "transparent-ancestor", "shrink-ancestor", "cover", "clear"]);

const HOST_SELECTOR = "[data-openplayer-overlay-host]";
const ANCESTOR_STYLE: Partial<Record<TamperAction, [string, string]>> = {
  "hide-ancestor": ["display", "none"],
  "transparent-ancestor": ["opacity", "0.05"],
  "shrink-ancestor": ["transform", "scale(0.3)"],
};

export class Tamperer {
  private cover: HTMLElement | null = null;
  /** Inline declarations of ancestors changed by a tamper, to restore on clear. */
  private readonly saved: Array<{ el: HTMLElement; prop: string; value: string; priority: string }> = [];

  constructor(private readonly doc: Document) {}

  /** The host element: the given one while connected, else the last one in the document. */
  host(preferred: HTMLElement | null): HTMLElement | null {
    if (preferred && preferred.isConnected) return preferred;
    const all = this.doc.querySelectorAll<HTMLElement>(HOST_SELECTOR);
    return all.length ? all[all.length - 1]! : preferred;
  }

  apply(action: TamperAction, preferred: HTMLElement | null): void {
    const host = this.host(preferred);
    switch (action) {
      case "clear":
        this.clear();
        return;
      case "remove-host":
        host?.remove();
        return;
      case "hide-host":
        host?.style.setProperty("display", "none", "important");
        return;
      case "cover": {
        if (this.cover?.isConnected) return;
        const c = this.doc.createElement("div");
        c.setAttribute("data-op-tamper-cover", "");
        c.setAttribute("style", "position:fixed!important;left:0!important;top:0!important;width:100vw!important;height:100vh!important;z-index:2147483647!important;background:rgba(0,0,0,0.01)!important;pointer-events:auto!important;margin:0!important");
        this.doc.body.appendChild(c);
        this.cover = c;
        return;
      }
      default: {
        const decl = ANCESTOR_STYLE[action];
        const parent = host?.parentElement ?? null;
        if (!decl || !parent) return;
        const [prop, value] = decl;
        this.saved.push({ el: parent, prop, value: parent.style.getPropertyValue(prop), priority: parent.style.getPropertyPriority(prop) });
        if (prop === "transform") {
          this.saved.push({ el: parent, prop: "transform-origin", value: parent.style.getPropertyValue("transform-origin"), priority: parent.style.getPropertyPriority("transform-origin") });
          parent.style.setProperty("transform-origin", "0 0", "important");
        }
        parent.style.setProperty(prop, value, "important");
      }
    }
  }

  clear(): void {
    this.cover?.remove();
    this.cover = null;
    for (const s of this.saved.splice(0).reverse()) {
      if (s.value) s.el.style.setProperty(s.prop, s.value, s.priority);
      else s.el.style.removeProperty(s.prop);
    }
  }
}
