// The "local:" URL convention of conformance/streams.json (schemas/conformance/streams-catalogue.schema.json).
//
// A catalogue url (or drm[].licenseUrl) of the form "local:/<path>" names a resource of the local media
// server (tools/test-streams/server.mjs). A runner resolves it by appending <path> to the server's base
// URL, which is its origin (default http://127.0.0.1:8700) optionally followed by a fault prefix
// "/fault/<spec>". Every other value is returned unchanged.
import { LOCAL_URL_PREFIX } from "./util.mjs";

export const DEFAULT_MEDIA_ORIGIN = "http://127.0.0.1:8700";

export const isLocalUrl = (url) => typeof url === "string" && url.startsWith(`${LOCAL_URL_PREFIX}/`) && !url.startsWith(`${LOCAL_URL_PREFIX}//`);

/**
 * resolveCatalogueUrl("local:/streams/dash-clear-vod/manifest.mpd", "http://127.0.0.1:8700")
 *   → "http://127.0.0.1:8700/streams/dash-clear-vod/manifest.mpd"
 * resolveCatalogueUrl("local:/license/clearkey", "http://10.0.0.5:8700/fault/status=503;times=1")
 *   → "http://10.0.0.5:8700/fault/status=503;times=1/license/clearkey"
 */
export function resolveCatalogueUrl(url, base = DEFAULT_MEDIA_ORIGIN) {
  if (!isLocalUrl(url)) return url;
  return base.replace(/\/+$/, "") + url.slice(LOCAL_URL_PREFIX.length);
}

/** A copy of a catalogue entry with url and drm[].licenseUrl resolved against base. */
export function resolveCatalogueEntry(entry, base = DEFAULT_MEDIA_ORIGIN) {
  return {
    ...entry,
    url: resolveCatalogueUrl(entry.url, base),
    drm: (entry.drm ?? []).map((d) => ({ ...d, ...(d.licenseUrl !== undefined ? { licenseUrl: resolveCatalogueUrl(d.licenseUrl, base) } : {}) })),
  };
}
