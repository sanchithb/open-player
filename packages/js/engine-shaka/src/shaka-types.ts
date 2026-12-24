/**
 * Types of shaka-player 5.x as seen from an ES module compiled with `moduleResolution: NodeNext`.
 *
 * shaka-player ships a compiled UMD/CommonJS build (dist/shaka-player.compiled.js, `main`) with clutz-generated
 * typings (dist/shaka-player.compiled.d.ts, `types`) that end in `export default shaka`. Under NodeNext the
 * package is CommonJS, so TypeScript models the default import as the whole `module.exports` object; the shaka
 * namespace is its `default` member at the type level, while at run time `module.exports` *is* the namespace.
 * Hence: namespace types come from `S.default.*` (type-only import), the namespace value type is
 * `typeof import("shaka-player")["default"]`, and shaka-lib.ts normalises the runtime module (see there).
 */
import type * as S from "shaka-player";

export type ShakaNamespace = (typeof import("shaka-player"))["default"];
export type ShakaPlayer = S.default.Player;
export type ShakaTrack = S.default.extern.Track;
export type ShakaAudioTrack = S.default.extern.AudioTrack;
export type ShakaTextTrack = S.default.extern.TextTrack;
export type ShakaStats = S.default.extern.Stats;
export type ShakaRequest = S.default.extern.Request;
export type ShakaResponse = S.default.extern.Response;
export type ShakaRequestContext = S.default.extern.RequestContext;
export type ShakaEmsg = S.default.extern.EmsgInfo;
export type ShakaRegion = S.default.extern.TimelineRegionInfo;
export type ShakaMetadataFrame = S.default.extern.MetadataFrame;
export type ShakaError = S.default.util.Error;
