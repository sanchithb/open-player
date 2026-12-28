# tools/test-streams

`@openplayer/test-streams`: the minimal G1 version of BE-7 (plan.md Part IV, "packaging and test streams") plus the ClearKey part of BE-6. It lets conformance vectors play real media in browsers and on devices:

- **`generate.mjs`** encodes 30 s of synthetic, licence-free content and packages it as DASH, HLS (fMP4 and MPEG-TS), progressive MP4, DASH ClearKey `cenc` and `cbcs`, HLS AES-128, DASH and HLS streams carrying in-band overlay commands, and a WebVTT thumbnail track, into `conformance/streams/generated/` (git-ignored), with the measured facts in `manifest.json`.
- **`lib/overlay-events.mjs`** writes the in-band overlay commands (§S7.5) of `dash-overlay-events` and `hls-overlay-daterange`: signed overlay objects, MPD `EventStream`, `emsg` boxes (JSON, CBOR, ID3 `TXXX` and `PRIV`) and `EXT-X-DATERANGE` ([In-band overlay events](#in-band-overlay-events)).
- **`lib/cenc.mjs`** is the Common Encryption packager of the ClearKey streams: FFmpeg only writes clear CMAF, so the protected streams do not depend on the FFmpeg version ([lib/cenc.mjs](#libcencmjs-common-encryption)).
- **`server.mjs`** serves them with correct MIME types, CORS, byte ranges and no caching. It also injects faults, logs every request, and is the ClearKey licence endpoint and HLS AES-128 key server.
- **`conformance/streams.json`** lists the streams as `available` with `local:` URLs ([Catalogue URLs](#catalogue-urls-local)).

Only Node built-ins and the `ffmpeg`/`ffprobe` command-line tools are used; the package has no dependencies.

## Quick start

```sh
node tools/test-streams/generate.mjs               # about 30 s the first time; later runs skip what is up to date
node tools/test-streams/server.mjs --port 8700     # prints "test-streams server ready: http://127.0.0.1:8700 (streams: …)"
node --test "tools/test-streams/test/**/*.test.mjs"

# the same through go-task (standalone, or as an included Taskfile):
task -d tools/test-streams generate        # -- --force | -- --only dash-clear-vod,thumbnails
task -d tools/test-streams serve           # STREAMS_PORT=8700 STREAMS_HOST=127.0.0.1 by default
task -d tools/test-streams test
```

Then open, for example, `http://127.0.0.1:8700/streams/dash-clear-vod/manifest.mpd` in a player. `GET /` lists the generated streams.

**Requirements.**
- Node 22.
- FFmpeg 6 or later, with `libx264`, the `dash`, `hls` and `mp4` muxers, and `ffprobe`, all on `PATH`. This tool was developed with FFmpeg 9.0.2. FFmpeg's own encryption options are not used: FFmpeg 8.0.1 (Ubuntu's package, used in CI) writes CENC video whose subsample sizes do not add up to the sample size, which Chromium rejects (`Incorrect CENC subsample size`) and Firefox fails on from the second segment.
- A TrueType font for the burned-in overlay. The generator finds Consolas or Arial on Windows, Menlo or Arial on macOS, and DejaVu Sans Mono, Liberation Mono or FreeMono on Linux. Set `OP_TEST_STREAMS_FONT=<file>` to choose another one. Without a font, or with an FFmpeg built without the `drawtext` filter (libfreetype; Homebrew's `ffmpeg` formula, used by the macOS CI job), the overlay is skipped and only testsrc2's own small timestamp is visible.

All six playable streams of G1 were checked in Chromium 156 with Shaka Player 5.3.10:
- They load, play and seek.
- The ClearKey licence is fetched from the URL in the MPD.
- Audio language variants and forced subtitle tracks are recognised.
- Cue timing and thumbnail tiles are correct.

`dash-clearkey-cenc` and `dash-clearkey-cbcs`, encrypted by `lib/cenc.mjs`, play and seek in Chromium 161 and Firefox 162 through the web conformance agent (`conformance/vectors/drm/drm.clearkey.*`); FFmpeg decrypts both to the frames of `dash-clear-vod`.

## Content

| Property | Value |
|---|---|
| Video source | FFmpeg `testsrc2` 1280×720, with three burned-in overlays: the rendition label at top right (`720p  2500 kb/s`), and the presentation timecode `HH:MM:SS.mmm` with `frame NNNN` in the centre |
| Duration, frame rate | 30 s, 30 fps (900 frames) |
| Video coding | H.264 CBR with filler data (`nal-hrd=cbr`), closed 2 s GOPs (`keyint=min-keyint=60`, no scene cuts), **no B-frames**, so PTS = DTS and the video timeline starts at 0 |
| Ladder | 1280×720 High@3.1 2.5 Mbit/s (`avc1.64001f`) · 854×480 Main@3.1 1.2 Mbit/s (`avc1.4d401f`, sample aspect ratio 1280:1281 so the display aspect ratio is exactly 16:9) · 640×360 Constrained Baseline@3.0 0.6 Mbit/s (`avc1.42c01e`) |
| Audio | AAC-LC 128 kbit/s, 48 kHz stereo (`mp4a.40.2`). `en` is a 440 Hz tone with a 1760 Hz beep every second; `hi` is a 660 Hz tone with a 1980 Hz beep. Audio ends one AAC frame (21 ms) before the video, so the encoder's priming frame does not create a 16th, 21 ms segment |
| Segments | 2 s, aligned across renditions and formats (15 per rendition) |
| Text | `subtitles-en`: 15 cues, cue *k* covers [2k, 2k+2) s and reads `English subtitle k+1 (MM:SS to MM:SS)`. `forced-en` and `forced-hi` (Devanagari): forced-narrative cues at 4–6, 14–16 and 24–26 s |
| Licence | CC0-1.0: generated from FFmpeg test sources, no third-party content |

## Streams

Every stream is in `conformance/streams/generated/<id>/` and is served at `/streams/<id>/…`.

| id | Entry | What it is | Typical vectors |
|---|---|---|---|
| `dash-clear-vod` | `manifest.mpd` | DASH CMAF (`cmfc` brand), static MPD, `SegmentTemplate` with `$Number$` and `@duration` (no timeline), 3-rung ladder, one audio AdaptationSet per language (`lang` en/hi, `Label`, `Role` main/dub). WebVTT sidecars as `text/vtt` AdaptationSets with `BaseURL`: `subtitles-en.vtt` (Role `subtitle`), `forced-en.vtt` and `forced-hi.vtt` (Role `forced-subtitle`) | playback, ABR, audio switching, captions, forced-narrative selection (§S15.1) |
| `hls-clear-vod` | `master.m3u8` | HLS fMP4 (version 7) with the same ladder. Audio group `aac`: en is `DEFAULT=YES`, hi is not. Subtitle group `subs`: `English`, `English (forced)` and `Hindi (forced)`, the last two `FORCED=YES`, all `AUTOSELECT=YES`. WebVTT is segmented per 2 s with `X-TIMESTAMP-MAP=MPEGTS:0,LOCAL:00:00:00.000`. `BANDWIDTH` is the peak segment bit rate of video plus the highest audio peak; `AVERAGE-BANDWIDTH` is the average of the same | the same as DASH, for HLS engines |
| `hls-ts-vod` | `master.m3u8` | HLS MPEG-TS (version 3): 720p and 360p, AAC en muxed into each segment | TS demuxing / transmuxing |
| `progressive-mp4` | `progressive.mp4` | One MP4 with `moov` before `mdat` (faststart): 720p and AAC en | progressive playback, range requests |
| `dash-clearkey-cenc` | `manifest.mpd` | DASH CMAF encrypted by `lib/cenc.mjs` with `cenc` (AES-CTR, 8-byte per-sample IVs, video subsample encryption, whole-sample audio), one key for audio and video (`openplayer-kid01`), 3-rung ladder and AAC en. Each AdaptationSet carries `urn:mpeg:dash:mp4protection:2011` (`value="cenc"`) with `cenc:default_KID`; DASH-IF ClearKey `urn:uuid:e2719d58-a985-b3c9-781a-b030af78d30e` (`value="ClearKey1.0"`) with `<dashif:Laurl Lic_type="EME-1.0">{{server}}/license/clearkey</dashif:Laurl>`; and the W3C common PSSH `urn:uuid:1077efec-c0b2-4d02-ace3-3c1e52e2fb4b` with `cenc:pssh`. Every init segment also carries that `pssh` box | DRM: key-system selection, licence exchange, retries and faults on the licence, tokens (§S6.3, §S6.4) |
| `dash-clearkey-cbcs` | `manifest.mpd` | The same media and descriptors (`value="cbcs"`), encrypted with `cbcs`: AES-CBC with a 16-byte constant IV (`tenc` version 1), video pattern 1:9 over the same subsamples, audio pattern 0:0 (whole blocks of each sample, no `senc`/`saiz`/`saio`). Its own key, `openplayer-kid02`, so its licence requests are told apart from `dash-clearkey-cenc`'s | `cbcs` playback (§S6.2); its vectors require `encryptionScheme:clearkey.cbcs`, because ClearKey on Android decrypts `cenc` only |
| `hls-aes128` | `master.m3u8` | `hls-ts-vod` with `#EXT-X-KEY:METHOD=AES-128,URI="../../../keys/hls-aes128.key"`. There is **no IV attribute**, so the IV is the media sequence number (RFC 8216 §5.2), and whole segments are AES-128-CBC with PKCS#7 padding. The relative key URI resolves to `/keys/hls-aes128.key`, keeping any fault prefix | `hls-aes-128` protection (§S6.1), key fetch failures |
| `dash-overlay-events` | `manifest.mpd` | DASH CMAF like `dash-clear-vod` with only 640×360 (`avc1.42c01e`) and AAC `en`, no text, plus in-band overlay commands: one MPD `EventStream` event and six `emsg` v1 boxes in the video segments (JSON, CBOR, ID3 `TXXX`, ID3 `PRIV`, an unsigned overlay, a foreign scheme). The video AdaptationSet declares an `InbandEventStream` for each emsg scheme. Event table: [In-band overlay events](#in-band-overlay-events) | in-band overlays from DASH events, `emsg` and ID3 (§S7.5), signature checks (§S7.4 rule 9) |
| `hls-overlay-daterange` | `master.m3u8` | HLS fMP4 like `hls-clear-vod` with only 640×360 and the `en` audio group, no subtitles. Every media playlist starts at `#EXT-X-PROGRAM-DATE-TIME:2026-12-18T10:00:00.000Z`; the video playlist carries three `EXT-X-DATERANGE` tags with `X-OP-PAYLOAD` (an overlay, a foreign `CLASS`, an unsigned overlay) | in-band overlays from HLS date ranges (§S7.5) |
| `thumbnails` | `thumbnails.vtt` | Thumbnails of `dash-clear-vod`: `sprite.jpg` is 800×270, 5×3 tiles of 160×90. Tile *j* is the frame at exactly 2j s (its burned-in timecode equals its cue start). `thumbnails.vtt` has cues `sprite.jpg#xywh=x,y,160,90`; `thumbnails.json` is the same sprite as a JSON sprite map (§S8.4, `thumbnail-map` schema) | thumbnails (§S8.4) |

`manifest.json` holds what was measured on the output with `ffprobe` and an ISO-BMFF reader:
- per stream: `url`, `entry`, `durationSec`, `files` and `bytes`;
- per representation or rendition: codec string (from `avcC`/`esds`), profile and level, size, sample aspect ratio, frame rate, sample rate and channels, MPD `bandwidth`, average and peak bit rate, duration and segment count;
- for encrypted streams: the scheme, `tenc` KID, IV size, pattern and constant IV, whether video uses subsamples, `pssh` boxes and licence or key URLs;
- the test KIDs.

## generate.mjs

```
node tools/test-streams/generate.mjs [--force] [--only <id>[,<id>…]] [--out <dir>] [--quiet]
```

| Option | Effect |
|---|---|
| `--force` | Rebuilds the selected streams and the mezzanine even when they are up to date |
| `--only a,b` | Builds only these streams. The others keep their last facts in `manifest.json`; facts of streams that are out of date are marked `"stale": true` |
| `--out <dir>` | Output root (default `conformance/streams/generated`) |
| `--quiet` | Prints only the final line |

Exit codes: 0 success; 1 generation failed; 2 usage error or missing `ffmpeg`, `ffprobe` or `libx264`. The same function is exported as `generate({outDir, force, only, keysFile, log})`, which resolves to the manifest.

**How it works.**
1. A single FFmpeg run encodes the mezzanine (`.work/mezzanine/`: one MP4 per rendition and language).
2. Every stream is packaged from the mezzanine with stream copy, so all formats carry identical samples. Decrypting `hls-aes128` gives byte-identical copies of the `hls-ts-vod` segments, and decrypting a sample of `dash-clearkey-cenc` or `dash-clearkey-cbcs` gives the bytes of the same sample of `dash-clear-vod` (representations 0–3). The ClearKey streams are packaged clear by FFmpeg and then encrypted in place by `lib/cenc.mjs` (init segments, then every media segment of each representation; one IV seed per representation).
3. Each stream is built in `.work/tmp-<id>/` and then moved into place, with a `.stamp.json` holding its recipe hash, facts and file sizes.

**Idempotency.** A stream is up to date when its stamp hash matches and every listed file exists with its recorded size. The hash covers:
- `RECIPE_VERSION`
- the content parameters
- the FFmpeg version
- the overlay font
- the sources of `generate.mjs` and `lib/` (`mp4.mjs`, `util.mjs`, `keys.mjs`, `cenc.mjs`, `overlay-events.mjs`)
- `fixtures/keys.json`
- the overlay signing key `conformance/fixtures/keys/test-ovl-2026.private.jwk.json`

Editing any of these regenerates everything. `--only <id>` after such an edit re-encodes the mezzanine and packages only `<id>`; the other streams keep the samples of the previous encode (marked stale) until they are regenerated, and two encodes of the mezzanine are not guaranteed to be byte-identical, so comparisons between streams (the tests below) need a full run. Concurrent runs, for example test files running in parallel, wait for each other on the lock directory `.work/lock`. A lock whose process is gone is removed.

Packaging details that are not obvious:
- FFmpeg's DASH muxer has no text support, so the generator adds the text AdaptationSets itself.
- The generator removes FFmpeg's `bitstreamSwitching="true"`: the renditions have different SPS/PPS.
- The generator maps the audio `lang` attributes to BCP 47 (`eng` → `en`).
- FFmpeg runs without encryption options; for a protected stream `lib/cenc.mjs` encrypts the clear output in place and adds the W3C common `pssh` to every init segment (so EME `encrypted` events carry the KID). The MPD's `ContentProtection` descriptors are written by the generator.

## In-band overlay events

`lib/overlay-events.mjs` writes the in-band overlay commands of §S7.5 into `dash-overlay-events` and `hls-overlay-daterange`. Every carried overlay is this object, with the id, text and preset of the table below:

```json
{"id": "<id>", "kind": "osd", "timing": {"durationMs": 3000}, "content": {"text": "<text>"},
 "layout": {"mode": "preset", "preset": "<preset>"}, "meta": {"issuer": "packager.test"}, "sig": "<JWS>"}
```

**Signature** (§S7.3 `sig`, the signature profile of §S12.2): a JWS compact serialisation with a detached, unencoded payload (RFC 7797). The protected header is `{"alg":"EdDSA","kid":"test-ovl-2026","b64":false,"crit":["b64"]}`, the payload is the UTF-8 of JCS (RFC 8785) of the overlay without `sig`, the signing input is `BASE64URL(header) || "." || payload`, and the value is `BASE64URL(header) + ".." + BASE64URL(signature)`. The key is the test overlay key `conformance/fixtures/keys/test-ovl-2026` (Ed25519, TEST ONLY). Ed25519 is deterministic, so the signatures are the same on every run. Unsigned overlays have no `sig` member. A player that checks the signature needs a keyset in which `test-ovl-2026` holds purpose `overlay` and the app's tenant (§S16.2).

**`dash-overlay-events`.** Times are on the presentation timeline (the video starts at 0); segment *k* (file `seg-0-<k+1>.m4s`) covers [2k, 2k + 2) s.

| Carriage | id | Scheme / value | Time | Duration | Message data | Overlay id | Text | Preset | Signed |
|---|---|---|---|---|---|---|---|---|---|
| MPD `EventStream` (`timescale="1000"`) | 101 | `https://openplayer.dev/scheme/overlay/v1` / `json` | 2.0 s | 3 s | element text: the JSON | `ib-dash-mpd` | MPD EVENT | top-left | yes |
| `emsg` v1, segment 3 | 102 | overlay/v1 / `json` | 6.5 s | 3 s | UTF-8 JSON | `ib-dash-emsg` | EMSG JSON | top-right | yes |
| `emsg` v1, segment 5 | 103 | overlay/v1 / `cbor` | 10.5 s | 3 s | CBOR | `ib-dash-cbor` | EMSG CBOR | bottom-left | yes |
| `emsg` v1, segment 7 | 104 | `https://aomedia.org/emsg/ID3` / `""` | 14.5 s | `0xFFFFFFFF` (none) | ID3v2.4 tag, one `TXXX`: description `dev.openplayer.overlay`, value the JSON | `ib-id3-txxx` | ID3 TXXX | bottom-right | yes |
| `emsg` v1, segment 9 | 105 | ID3 scheme / `""` | 18.5 s | `0xFFFFFFFF` | ID3v2.4 tag, one `PRIV`: owner `dev.openplayer.overlay`, data the CBOR | `ib-id3-priv` | ID3 PRIV | center | yes |
| `emsg` v1, segment 11 | 106 | overlay/v1 / `json` | 22.5 s | 3 s | UTF-8 JSON | `ib-dash-unsigned` | UNSIGNED | top-center | **no** |
| `emsg` v1, segment 12 | 107 | `urn:example:other` / `1` | 24.5 s | 1 s | UTF-8 `not an overlay` | — | — | — | — |

- The MPD `EventStream` is the first child of the `Period`; the Event's text is the JSON with only `&`, `<` and `>` escaped (the JSON has none of them, so the text is the JSON itself). Shaka reports it at manifest parse time as `timelineregionadded`, with the `Event` node as `eventNode` (its text in `eventNode.children`).
- The video `AdaptationSet` declares `<InbandEventStream>` for `overlay/v1` with `json` and with `cbor`, for `https://aomedia.org/emsg/ID3` (value `""`) and for `urn:example:other` (value `1`), before its `Representation`: Shaka 5.3.10 dispatches only `emsg` boxes whose scheme a stream declares (`media_source_engine.js` `parseEMSG_`). The audio segments carry no `emsg`.
- Each `emsg` is a version 1 box (timescale 1000, 64-bit `presentation_time`, `event_duration`, `id`, `scheme_id_uri`, `value`, `message_data`) placed immediately before the first `moof` of its segment: `styp`, `sidx`, `emsg`, `moof`, `mdat`. FFmpeg's `sidx` (one reference, `first_offset` 0) indexes from the byte after it, so its `referenced_size` grows by the `emsg` size and still reaches the end of the segment.
- CBOR (RFC 8949): definite lengths, shortest heads, text strings for strings and map keys, integers as major types 0 and 1, map members in the JSON member order. ID3: version 2.4.0, no flags, syncsafe tag and frame sizes, frame flags 0; `TXXX` uses text encoding 0x03 (UTF-8) and has no terminator after the value; the `PRIV` owner is ISO-8859-1 followed by 0x00.

**`hls-overlay-daterange`.** Every media playlist has `#EXT-X-PROGRAM-DATE-TIME:2026-12-18T10:00:00.000Z` right before its first `#EXTINF` (after `#EXT-X-MAP`), so position 0 is that time; the audio playlist gets it too because Shaka syncs HLS renditions by program date time and reports a rendition without it. Both media playlists (`360p/index.m3u8` and `audio-en/index.m3u8`) carry the same date ranges, each right before the `#EXTINF` of the segment its `START-DATE` falls in (RFC 8216bis: every media playlist of a presentation carries its date ranges; Shaka 5.3.10 loads media playlists lazily and reads date ranges only from a playlist parsed after the program date time is known — the second one it loads):

| `ID` | `CLASS` | `START-DATE` (position) | `DURATION` | `X-OP-PAYLOAD` | Text | Preset | Signed |
|---|---|---|---|---|---|---|---|
| `101` | `dev.openplayer.overlay` | 2026-12-18T10:00:02.000Z (2 s) | 3.000 | `ib-hls-dr` | HLS DATERANGE | top-left | yes |
| `102` | `com.example.other` | 10:00:06.000Z (6 s) | 3.000 | `ib-hls-other` | OTHER CLASS | top-right | yes (not an overlay class) |
| `103` | `dev.openplayer.overlay` | 10:00:10.000Z (10 s) | 3.000 | `ib-hls-unsigned` | UNSIGNED | bottom-left | **no** |

`X-OP-PAYLOAD` is base64url without padding of the UTF-8 JSON (a client attribute of RFC 8216 §4.3.2.7). Shaka 5.3.10 reads date ranges from audio and video playlists only, needs a program date time, and reports each one at playlist parse time as `timelineregionadded` (`schemeIdUri` = `CLASS`, `values` = the attributes other than `CLASS`, `START-DATE`, `END-DATE`, `DURATION` and `END-ON-NEXT`); it also fires one `metadata` event per attribute except `ID` when the playhead enters the range, with `metadataType` = `CLASS`.

`manifest.json` lists the events of both streams (`events`: carriage, id, scheme, value, time, duration, overlay id, text, preset, signed, segment and the files or playlists that carry them).

## lib/cenc.mjs (Common Encryption)

ISO/IEC 23001-7 encryption of clear fragmented MP4 (CMAF) for H.264 (`avc1`, `avc3`) and AAC (`mp4a`), with `node:crypto` only. It is written for FFmpeg's DASH/CMAF output (one track per file, `styp`, `sidx`, `moof` with `default-base-is-moof`, `mdat`) but also handles several fragments per segment and several track fragments per fragment.

```js
import { encryptInit, encryptSegment } from "./lib/cenc.mjs";
const { data: init, tracks } = encryptInit(clearInit, { scheme: "cenc", kid, pssh: [buildPssh([kid])] }); // scheme "cbcs"; constantIv optional
const { data: segment, samples } = encryptSegment(clearSegment, { tracks, key, ivSeed: "dash-clearkey-cenc/0" });
```

| Scheme | Cipher and IVs | Video (H.264) | Audio (AAC) | `tenc` |
|---|---|---|---|---|
| `cenc` | AES-128-CTR; 8-byte per-sample IV, counter block = IV ‖ 64-bit block counter from 0; the protected ranges of a sample form one key stream | subsample encryption | whole sample | version 0, `Per_Sample_IV_Size` 8 |
| `cbcs` | AES-128-CBC; 16-byte constant IV (default derived from the KID), the CBC chain restarting with it at every subsample or sample; a trailing partial block stays clear | the same subsamples, pattern 1:9 (in each protected range the first of every ten blocks is encrypted, the chain running across the encrypted blocks) | pattern 0:0: every complete block from the first byte (whole-block full-sample encryption); no sample auxiliary information, as Shaka Packager writes it | version 1, pattern, `Per_Sample_IV_Size` 0, constant IV |

**Subsamples** (video, both schemes), computed per NAL unit with the length size of `avcC` (`lengthSizeMinusOne` + 1 bytes):
- In a VCL NAL unit (`nal_unit_type` 1–5) the length prefix, the NAL header byte and the first (payload length mod 16) payload bytes are clear and the rest is protected, so every protected range is a whole number of 16-byte blocks. A slice shorter than one block after its header stays clear.
- Every other NAL unit (SEI, SPS, PPS, AUD, filler data …) is clear and joins the clear part of the next entry.
- `BytesOfClearData` is 16 bits: a longer clear run is split into `{65535, 0}` entries. The entries of a sample always add up to its size.

**Boxes.**
- Init segment: each sample entry becomes `encv`/`enca` with a `sinf` appended after its other children: `frma` (the original format), `schm` (`cenc` or `cbcs`, version 0x00010000), `schi`/`tenc` (default KID, IV size, pattern and constant IV for `cbcs`). Every other box is kept byte for byte; the `pssh` boxes given are appended to `moov`. Parent sizes are recomputed.
- Media segment, per `traf`: sample sizes come from `trun`, else `tfhd`, else the init segment's `trex`; sample positions from the `trun` data offsets (relative to the `moof`). The samples are encrypted in place in the `mdat`. After the original children the encryptor appends `senc` (per sample: the IV for `cenc`, the subsample entries for video; flag 0x2 when subsamples are used), `saiz` (one default size when all are equal, else a table) and `saio` (one offset: the first `senc` entry, relative to the `moof`, the base of `default-base-is-moof`). `cbcs` audio has none of the three.
- Offsets: every `trun` data offset grows by the growth of its `moof`; every `sidx` reference (and `first_offset`) grows by the growth of the `moof` boxes inside it. Other top-level boxes (`styp`, `emsg`, `prft`, `free` …) are copied.
- IVs (`cenc`): the first 8 bytes of SHA-256 of (IV seed, track_ID, `tfdt` decode time, sample index), so the output is reproducible and IVs are unique per representation as long as each representation that shares the key has its own seed (the generator uses `<stream>/<representation>`).

**Errors instead of silent output:** an unknown scheme or a KID/key of the wrong length; sample entries other than `avc1`, `avc3`, `mp4a` (including already encrypted `encv`/`enca`), input that already has `senc`/`saiz`/`saio`; `tfhd` `base-data-offset-present`, a second `traf` without `default-base-is-moof`, a `trun` without data offset at the start of a `traf`; `ssix` and `mfra` boxes; a NAL unit that overruns its sample; a sample whose auxiliary information exceeds 255 bytes (`saiz` sizes are 8 bits: 40 subsample entries with `cenc`). Not supported: HEVC and other codecs, `cens`/`cbc1`, key rotation (`sgpd`/`sbgp` `seig`), clear lead, multiple keys per track.

## server.mjs

```
node tools/test-streams/server.mjs [--port 8700] [--host 127.0.0.1] [--root <dir>] [--keys <file>]
     [--require-token <token>] [--tls-cert <pem> --tls-key <pem>] [--log]
```

| Option | Effect |
|---|---|
| `--port` (8700), `--host` (127.0.0.1) | Listening address. Use `--host 0.0.0.0` for devices on the lab LAN. `--port 0` picks a free port |
| `--root` | Folder served at `/streams/` (default `conformance/streams/generated`) |
| `--keys` | Key fixture (default `tools/test-streams/fixtures/keys.json`) |
| `--require-token <t>` | Every licence and key request must carry `Authorization: Bearer <t>` |
| `--tls-cert`, `--tls-key` | Serve HTTPS (needed when the page under test is served over HTTPS: mixed content is blocked) |
| `--log` | Print one line per request |

When the server is ready it prints `test-streams server ready: <origin> (streams: <root>)`. It stops on SIGINT or SIGTERM.

**Programmatic use** (test harnesses):

```js
import { startServer } from "../../tools/test-streams/server.mjs"; // or "@openplayer/test-streams/server"
const media = await startServer({ port: 0 }); // also: host, root, keysFile, requireToken, tls {cert, key}, logLimit, onRequest
// media.origin → "http://127.0.0.1:53121"; media.getLog(); media.clearLog(); await media.close();
```

### Routes

| Route | Behaviour |
|---|---|
| `GET`/`HEAD /streams/<path>` | A file under the root. Paths with an empty segment, a segment starting with `.`, or a `\` or `:` are refused with 404 (no traversal, no `.work`, no stamps). Byte ranges: a single `bytes=a-b`, `a-` or `-n` range gets 206 with `Content-Range`; unsatisfiable ranges get 416 with `Content-Range: bytes */<size>`; multiple ranges are ignored (200). In `.mpd` and `.m3u8` files, `{{server}}` is replaced by the base URL the client used: `http://<Host header>`, plus `/fault/<spec>` when the file was requested under a fault prefix |
| `POST /license/clearkey` | [ClearKey licence](#clearkey-licence-endpoint) |
| `GET /keys/<name>.key` | The 16-byte HLS AES-128 key `<name>` from the fixture (`application/octet-stream`). Unknown names get 404. `?requireToken=<t>` and `--require-token` work as for the licence |
| `GET /_log` | The request log: a JSON array of `{method, url, headers, ts, status, fault?, faultApplied?, body?, aborted?}`. `ts` is epoch ms. `url` is the request target as sent, including any fault prefix and query. `body` is the UTF-8 request body (up to 64 KiB) when there is one. `status` is 0 for a connection reset by a fault. The log keeps the last 10,000 entries and does not record `/_log` itself |
| `DELETE /_log` | Clears the log **and the fault counters** (`times=`). Call it between vectors |
| `GET /` | JSON index: generated streams and routes |
| `OPTIONS *` | CORS preflight: 204, `Access-Control-Allow-Methods`, the requested headers echoed in `Access-Control-Allow-Headers` (the `*` wildcard does not cover `Authorization`), `Access-Control-Max-Age: 600`. Preflights are never faulted |

Every response carries:
- `Access-Control-Allow-Origin: *`
- `Access-Control-Expose-Headers: Content-Length, Content-Range, Content-Type, Retry-After, WWW-Authenticate`
- `Timing-Allow-Origin: *`
- `Cache-Control: no-store`

MIME types:

| Extension | Type |
|---|---|
| `.mpd` | `application/dash+xml` |
| `.m3u8` | `application/vnd.apple.mpegurl` |
| `.m4s` | `video/iso.segment` |
| `.mp4`, `.m4v`, `.cmfv` | `video/mp4` |
| `.m4a`, `.cmfa` | `audio/mp4` |
| `.ts` | `video/mp2t` |
| `.vtt` | `text/vtt; charset=utf-8` |
| `.jpg` | `image/jpeg` |
| `.png` | `image/png` |
| `.webp` | `image/webp` |
| `.json` | `application/json; charset=utf-8` |
| `.key` | `application/octet-stream` |
| `.html`, `.js`, `.css` | Text types, for harness pages |
| anything else | `application/octet-stream` |

### Fault injection

Put `/fault/<spec>` in front of any route: `/fault/<spec>/streams/…`, `/fault/<spec>/license/clearkey`, `/fault/<spec>/keys/…`. `<spec>` is a `;`-separated list of `key=value` items (percent-encoding allowed). The faults apply to **every request under the prefix**. Because manifests and playlists use relative URLs, and `{{server}}` keeps the prefix, segments, key URIs and the manifest's licence URL all stay under the prefix. Use `match` to pick which requests fail.

| Key | Effect |
|---|---|
| `status=<code>` | Answer with this status and a short text body instead of the resource (404, 410, 429, 500, 503 …) |
| `retry-after=<s>` | Add `Retry-After: <s>` (with `status=429` or `503`) |
| `delay=<ms>` | Wait before answering (applies with any other key) |
| `stall=<ms>` | Send half of the body, pause, then send the rest |
| `truncate=<bytes>` | Announce the full `Content-Length`, send only this many bytes, then close the connection (the client sees a premature end of body) |
| `rate=<kbit/s>` | Throttle the body (one chunk every 50 ms) |
| `reset` | Close the connection without any response (after `delay`, if given) |
| `token=<t>` | Answer 401 with `WWW-Authenticate: Bearer` unless the request has `Authorization: Bearer <t>` |
| `match=<substring>` | Apply only to requests whose path after the prefix contains the substring; others pass through untouched |
| `times=<n>` | Apply only to the first *n* matching requests with this exact spec; later ones pass through. Counters are reset by `DELETE /_log` |
| `id=<label>` | No effect; makes a spec unique, so its `times` counter is its own |
| `no-laurl` | MPD responses lose their licence URLs (`dashif:Laurl`, `ms:laurl`, `clearkey:Laurl`), so a player has no licence URL unless its configuration gives one (§S6.2, `4009`) |

Order: `delay`, then `reset`, `token`, `status`, then the real response (with `no-laurl` applied to MPDs) with `stall`, `rate` and `truncate`. An unknown key or a bad value answers 400 (`invalid fault spec: …`), so typos are never silent. `delay` and `stall` are limited to 600000 ms.

Examples:

```
/fault/status=404/streams/dash-clear-vod/manifest.mpd                     manifest not found
/fault/status=503;match=seg-0-00003/streams/dash-clear-vod/manifest.mpd   one 720p segment fails, the rest plays
/fault/delay=1500;match=.m4s/streams/hls-clear-vod/master.m3u8            every fMP4 segment is 1.5 s late
/fault/stall=2000;match=seg-/streams/dash-clear-vod/manifest.mpd          every segment pauses 2 s mid-body
/fault/truncate=1000;match=seg-0-00002/streams/dash-clear-vod/manifest.mpd one truncated segment
/fault/status=503;retry-after=2;times=1/license/clearkey                  licence: 503 once, then the key (retry test, §S6.4 step 5)
/fault/status=503;times=1;match=license/streams/dash-clearkey-cenc/manifest.mpd   the same via the manifest's Laurl
/fault/status=404;match=.key/streams/hls-aes128/master.m3u8               the AES-128 key fetch fails
/fault/rate=800/streams/progressive-mp4/progressive.mp4                   0.8 Mbit/s download
```

### ClearKey licence endpoint

`POST /license/clearkey` implements the W3C Clear Key licence exchange (§S6.4 step 3). The body is the CDM's message, read as UTF-8 JSON whatever the `Content-Type`.

```
request:  {"kids":["b3BlbnBsYXllci1raWQwMQ"],"type":"temporary"}
response: {"keys":[{"kty":"oct","kid":"b3BlbnBsYXllci1raWQwMQ","k":"b3BlbnBsYXllci1rZXkwMQ"}],"type":"temporary"}
```

KIDs and keys are base64url without padding. Padded or standard base64 KIDs are accepted.

| Case | Answer |
|---|---|
| Every requested KID is known | 200 with the keys in request order (duplicates removed). `type` is echoed; it defaults to `temporary`, and `persistent-license` is accepted |
| Some KIDs are unknown | 200 with the known keys only |
| No KID is known | 403 `{"error":"unknown-kid","kids":[…]}` |
| Invalid JSON, `kids` missing or empty, a KID that is not 16 bytes, an unsupported `type` | 400 `{"error":"invalid-json" \| "invalid-request" \| "invalid-kid", …}` |
| Method other than POST (or OPTIONS) | 405 |
| Token required (`?requireToken=<t>` on the URL, else `--require-token`) and missing | 401 `{"error":"missing-token"}` with `WWW-Authenticate: Bearer realm="openplayer-test-streams"` |
| Token required and wrong | 401 `{"error":"invalid-token"}` with `error="invalid_token"` in the challenge |

A configured licence URL (`Source.drm` or `drm.keySystems.clearkey.licenseUrl`) takes precedence over the MPD's `dashif:Laurl` (§S6.2). Vectors therefore point it at a fault or token URL, such as `<origin>/fault/status=401;times=1/license/clearkey` or `<origin>/license/clearkey?requireToken=abc`, without touching the stream.

### Test keys (and why publishing them is safe)

`fixtures/keys.json` is **TEST ONLY**:

| Use | KID / name | Key | As text |
|---|---|---|---|
| ClearKey (`dash-clearkey-cenc`) | `6f70656e706c617965722d6b69643031` = `6f70656e-706c-6179-6572-2d6b69643031` = `b3BlbnBsYXllci1raWQwMQ` | `6f70656e706c617965722d6b65793031` = `b3BlbnBsYXllci1rZXkwMQ` | `openplayer-kid01` / `openplayer-key01` |
| ClearKey (`dash-clearkey-cbcs`) | `6f70656e706c617965722d6b69643032` = `6f70656e-706c-6179-6572-2d6b69643032` = `b3BlbnBsYXllci1raWQwMg` | `6f70656e706c617965722d6b65793032` = `b3BlbnBsYXllci1rZXkwMg` | `openplayer-kid02` / `openplayer-key02` |
| HLS AES-128 (`hls-aes128`) | `hls-aes128` (`/keys/hls-aes128.key`) | `6f70656e706c617965722d6165733031` | `openplayer-aes01` |

Publishing them is safe because:
- They protect nothing but synthetic test patterns that anyone can regenerate with this tool. There is no content to leak.
- The keys are ASCII text, so they are recognisable at a glance in logs and captures.
- Clear Key and AES-128 offer no robustness anyway: the key travels in the clear to the client by design.

Never use these keys for real content, never load them into a production licence service, and never accept them in a production configuration. The repository's other test keys follow the same rule (`conformance/fixtures/keys/README.md`).

## Catalogue URLs (`local:`)

`conformance/streams.json` cannot carry a fixed origin, because the server's address differs per machine, port and lab. Its `url` and `drm[].licenseUrl` values therefore use **`local:/<path>`**, a URL on the local media server: `local:/streams/dash-clear-vod/manifest.mpd`, `local:/license/clearkey`. The schema (`schemas/conformance/streams-catalogue.schema.json`) allows `local:/` next to `http(s)://`, `udp://`, `rtp://` and `rtsp://`.

A runner resolves a `local:` URL by appending `<path>` to the server's base URL. The base URL is the server's origin (default `http://127.0.0.1:8700`), optionally followed by a fault prefix:

```js
import { resolveCatalogueUrl, resolveCatalogueEntry } from "../../tools/test-streams/lib/catalogue.mjs";
resolveCatalogueUrl("local:/streams/hls-clear-vod/master.m3u8", "http://192.168.1.20:8700");
// → "http://192.168.1.20:8700/streams/hls-clear-vod/master.m3u8"
resolveCatalogueUrl("local:/license/clearkey", "http://127.0.0.1:8700/fault/status=503;times=1");
// → "http://127.0.0.1:8700/fault/status=503;times=1/license/clearkey"
```

Other URLs are returned unchanged. `thumbnails` has no catalogue entry, because it is a sidecar of `dash-clear-vod`, not a stream. Its URLs are given in that entry's `notes` and in `manifest.json`.

## Tests

`node --test "tools/test-streams/test/**/*.test.mjs"` (69 tests, about a minute once the streams exist). The FFmpeg suites use `conformance/streams/generated`, or the folder named by `OP_TEST_STREAMS_DIR` (for example a scratch folder while the default one is being served to a device: they regenerate every stream that is out of date):

| File | Covers | Needs FFmpeg |
|---|---|---|
| `server.test.mjs` | MIME types, CORS, `no-store`, ranges (206, suffix, open, 416, multi), HEAD, traversal and dot-file refusal over raw HTTP, `{{server}}` templating, preflights, every fault key, `times`/`match` counters, the request log and its reset | no |
| `license.test.mjs` | Key fixture forms; licence happy path; padded KIDs; `persistent-license`; unknown and mixed KIDs; 400/405 cases; `?requireToken=` and `--require-token`; licence faults with `Retry-After`; AES-128 key endpoint; `local:` URL resolution | no |
| `cenc.test.mjs` | `lib/cenc.mjs` on synthetic init and media segments built in the test (both schemes; NAL length sizes 1, 2 and 4; SEI, IDR and P slices, AUD, filler over 64 KiB, slices shorter than a block; two tracks per `moof`, two fragments and a `sidx` per segment; sample sizes from `trun`, `tfhd` and `trex`). For every sample: subsample sizes add up to the sample size, NAL lengths, headers and non-VCL NAL units are clear, protected ranges are whole blocks, `senc` equals the bytes `saiz`/`saio` point at, `trun` offsets point into the `mdat`, and an independent decryptor (`test/_cenc-reader.mjs`, `node:crypto`) gives the clear bytes back; `cbcs` leaves exactly the skip blocks clear; `cenc` IVs are unique; `sidx` sizes, `encv`/`enca`, `sinf`, `tenc`, `pssh` and the untouched boxes; determinism; every documented error | no |
| `generate.test.mjs` | Every stream re-probed with `ffprobe` against `manifest.json` (codecs, sizes, bit rates, durations, segment counts). DASH languages, roles and sidecars. For `dash-clearkey-cenc` and `dash-clearkey-cbcs`: `tenc`/`schm`/`pssh` and the MPD descriptors carry the stream's KID and scheme; every sample of every segment of every representation has subsamples that add up to its size and keep NAL headers clear, auxiliary information that agrees between `senc` and `saiz`/`saio`, and decrypts to the same sample of `dash-clear-vod`; `cenc` IVs are unique across representations; `sidx` sizes. HLS master groups and `BANDWIDTH`. AES-128 segments decrypt to the clear TS byte for byte. Faststart. Thumbnail grid and JSON map (validated against the `thumbnail-map` schema). Idempotency. `streams.json` agrees with `manifest.json` and validates against its schema | yes (skipped without) |
| `overlay-events.test.mjs` | `lib/overlay-events.mjs`: JCS member order and numbers, CBOR heads and a round trip through an independent decoder, ID3v2.4 `TXXX`/`PRIV` layout and syncsafe sizes, `emsg` v1 fields, `emsg` insertion before the first `moof` with `sidx` (versions 0 and 1) kept correct, signatures. On the streams (FFmpeg): the MPD `EventStream` and `InbandEventStream` descriptors; for every segment of both representations, the `emsg` boxes (only where the table says), their fields, their place before the `moof` and the `sidx` size; message data decoded as JSON, CBOR or ID3 with independent readers (`test/_overlay-reader.mjs`); every signature verifies with the public key over the canonical JSON without `sig` and fails for a changed overlay; unsigned overlays have no `sig`; the HLS master, program date times, date range attributes, placement and payloads; `manifest.json` events | partly |
| `decrypt.test.mjs` | End to end through the server, for `cenc` and `cbcs`. The MPD's KID and `dashif:Laurl` lead to the licence, and the licence key lets FFmpeg (a decryptor independent of `lib/cenc.mjs`) decode exactly the frames of the clear stream (the three video representations and the audio); a wrong key does not. The playlist's key URI, under a fault prefix, leads to the AES key that decrypts a segment into valid MPEG-TS | yes |

The FFmpeg suites generate missing streams first.

## Limits (G1) and what BE-7 adds later

- **Common Encryption is minimal:** `cenc` and `cbcs` for H.264 and AAC, one key per stream. Multi-key, key rotation, clear lead, `cens`/`cbc1` and HEVC need Shaka Packager or GPAC MP4Box, which are the BE-7 recipe tools. No Widevine, PlayReady or FairPlay signalling (those use lab licence services, §S6.12).
- **`cbcs` vectors are gated:** they require the capability `encryptionScheme:clearkey.cbcs` (§S6.2), which the capability matrices list as optional and no agent reports yet, so they are not-applicable until the web agent measures it (ClearKey on Android decrypts `cenc` only).
- In-band overlays only in DASH `EventStream`/`emsg` (with ID3 in `emsg`) and HLS `EXT-X-DATERANGE`: no MPEG-TS private sections, no ID3 PES in TS segments, no SCTE-35 `private_command()` yet (§S7.5).
- Synthetic content only; the Blender films of §S19.3 come with the BE-7 recipes. No LL-DASH, LL-HLS, multi-period, SegmentTimeline, I-frame playlists, IMSC, CEA-608, HDR, HEVC or AV1 yet. No B-frames.
- HTTP/1.1 only. Shaping is limited to `rate=`; trace replay belongs to `op-netem` (§S19.5).
