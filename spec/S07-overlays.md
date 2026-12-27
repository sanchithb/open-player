---
id: "S07-overlays"
title: "S7. Overlays: OSD, ECM/EMM fingerprinting, sprites"
sidebar_label: "S7. Overlays: OSD, ECM/EMM fingerprinting, sprites"
sidebar_position: 7
slug: "/s07-overlays"
---

<!--
  GENERATED FILE: DO NOT EDIT BY HAND.
  Generated from plan.md (Part III, "S7. Overlays: OSD, ECM/EMM fingerprinting, sprites") by tools/spec-tools/extract-spec.mjs.
  Until spec 1.0-beta (G1.5) plan.md is the source of truth: edit plan.md, then run
  "node tools/spec-tools/extract-spec.mjs" from the repository root and commit both.
  At 1.0-beta the generator is retired, spec/ becomes the source and every normative
  change goes through an RFC (rfcs/README.md).
-->

# S7. Overlays: OSD, ECM/EMM fingerprinting, sprites

## S7.1 Overlay kinds

| `kind` | Purpose | Typical source | Dismissal |
|---|---|---|---|
| `fingerprint` | Identify the subscriber/device on screen (overt) or invisibly (covert) | ECM-class in-band event, EMM-class command, local schedule, CAS bridge | never |
| `osd` | Operator message box at a fixed or preset position | command, API | per `behavior.dismissible` |
| `ticker` | Scrolling text band ("scroll message") | command | never while running |
| `marquee` | Text scrolling inside a bounded box | command, API | per `behavior.dismissible` |
| `forced-message` | Message that must be acknowledged (payment reminder, service notice) | command | only by acknowledgement |
| `mail` | Stored inbox message; shows a badge, opened from the UI | command | user reads/deletes |
| `emergency` | Emergency/disaster alert banner, optional tone | command, in-band | at expiry |
| `sprite` | Animated sprite-sheet graphic (animated logo, goal celebration, sponsor animation) | command, API, in-band | per `behavior.dismissible` |
| `image` | Static image (channel logo/DOG, sponsor bug) | config, command | per `behavior.dismissible` |
| `qr` | QR code (call to action, or session code for anti-piracy) | command, API | per `behavior.dismissible` |
| `rating-card` | Age rating + content descriptors at programme start ([§S18](S18-compliance-profiles.md)) | automatic from `Source.rating` | after its window |
| `countdown` | Countdown to a time ("Kick-off in 04:59") | command | at zero or expiry |

## S7.2 ECM-class and EMM-class — how CAS semantics map to OpenPlayer

- In a DVB/IPTV conditional-access system, **ECMs** travel with a service and are processed by every receiver tuned to it, so an ECM-based fingerprint appears for *everyone watching that channel*. **EMMs** are addressed to a card/STB, a group or everyone, independent of what is being watched, so an EMM-based fingerprint or OSD is *targeted*.
- **ECM-class overlay** (`scope: "content"`): an overlay command carried **in-band** in the stream (DASH event, HLS `EXT-X-DATERANGE`, ID3, MPEG-TS private section) or scheduled against a channel ID. Every viewer of that content sees it at that media time. It ends when the content changes.
- **EMM-class overlay** (`scope: "global"`): an overlay command delivered **out-of-band** over the command channel ([§S12](S12-command-channel.md)) to devices, users, subscribers, households, groups, regions or everyone. It shows regardless of content and, with `persistAcrossUi`, over menus and the EPG. Remaining instances persist across restarts (like CAS EMMs stored in the STB).
- **CAS-native** (STBs with a real CAS): the CAS-bridge plugin converts the vendor's ECM/EMM fingerprint, OSD, mail and blacklist callbacks into the same overlay commands, so rendering, proof logging and compliance checks are identical.
- **Local schedule**: `overlays.fingerprint.schedule` makes the client generate a periodic fingerprint on its own (apps without backend integration). Proofs are still logged. Rules: `jitterSec` must be smaller than `intervalSec` (otherwise the layer is rejected with `7001`); `layout.mode` is `random` or `random-hop` (`hopIntervalSec` ≥ 1 for `random-hop`); `idFormat` sets the 12 characters of `${device.idShort}` — `base32` (default, [§S4.5](S04-configuration.md#s45-macros-endpoint-templating)), `hex` (upper-case hex of the digest) or `decimal` (the first 8 digest bytes as a big-endian integer modulo 10¹², with leading zeros); `covert.alpha` is 0.02–0.08; `obfuscate` has the single value `none` in 1.0.

## S7.3 Overlay command — wire format

camelCase fields, kebab-case enums; canonical form for signing is the JSON Canonicalization Scheme (JCS, RFC 8785) of the object without `sig`.

```jsonc
{
  "id": "fp-ch101-20261218-1000",            // required, unique per issuer
  "kind": "fingerprint",                      // §S7.1
  "scope": "content",                         // content = ECM-class | global = EMM-class
  "visibility": "overt",                      // overt | covert
  "target": {                                 // EMM-class only (ignored in-band)
    "all": false, "devices": [], "users": [], "subscribers": [], "households": [],
    "groups": ["lco:LCO-4411"], "channels": ["ch-101"], "contents": [], "regions": ["IN-KA"],
    "platforms": [], "percent": 100
  },
  "timing": {
    "start": "now",                           // now | utc:<ISO> | pts:<seconds> | event:<content-start|content-end|ad-break-start|ad-break-end|pause|zap>
    "durationMs": 10000,                      // 0 = until hidden or expired
    "repeat": { "count": 6, "intervalMs": 600000, "jitterMs": 60000 },
    "window": { "from": "18:00", "to": "23:30", "tz": "Asia/Kolkata", "days": ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] },
    "notBefore": null, "expiresAt": "2026-12-19T00:00:00Z",
    "reshowOnSeek": false
  },
  "content": {
    "text": "${subscriber.id} ${device.idShort}",   // macros of §S4.5 plus subscriber.*, overlay.instance
    "lang": "en", "dir": "auto",
    "spans": null,                            // rich text: [{ "text": "…", "color": "#FFFF00", "weight": 700 }]
    "image":  null,                           // { "url": "…", "width": "8%", "height": null, "fit": "contain" }
    "sprite": null,                           // { "url": "…", "frameWidth": 128, "frameHeight": 128, "frames": 24, "columns": 6, "fps": 12, "loop": true }
    "qr": null,                               // { "data": "${session.id}", "ecc": "m", "size": "10%", "quietZone": 2 }
    "ackLabel": null,                         // forced-message button text
    "covertPoints": null                      // covert dot-pattern positions computed server-side (§S7.11)
  },
  "style": {
    "font": { "family": "system-ui", "size": "3.2%", "weight": 700, "italic": false, "letterSpacing": 0 },
    "color": "#FFFFFF", "opacity": 0.9,
    "background": { "color": "#000000", "opacity": 0.4, "padding": "0.4%", "radius": 6, "fullWidth": false },
    "outline": { "color": "#000000", "width": 2 },
    "shadow": { "color": "#000000", "blur": 4, "dx": 2, "dy": 2 },
    "blink": null,                            // { "periodMs": 1000, "duty": 0.5 } — clamped by seizure safety
    "colorCycle": null,                       // { "palette": ["#FFFFFF", "#FFFF00", "#00FFFF"], "intervalMs": 3000 }
    "rotationDeg": 0
  },
  "layout": {
    "anchor": "video",                        // video (picture area, letterbox excluded) | screen
    "mode": "random",                         // fixed | preset | random | random-hop | grid
    "position": { "x": "50%", "y": "85%" },   // fixed mode: reference point
    "align": "center", "valign": "middle",    // start|center|end  /  top|middle|bottom
    "preset": null,                           // top-left | top-center | top-right | middle-left | center | middle-right | bottom-left | bottom-center | bottom-right
    "hopIntervalMs": 0,                       // random-hop
    "grid": null,                             // { "cols": 4, "rows": 4 }
    "safeArea": "graphics",                   // graphics (90 %) | action (93 %) | full
    "region": null,                           // { "x": "0%", "y": "66%", "w": "100%", "h": "34%" }
    "avoid": ["captions", "controls"],        // captions | controls | overlays
    "maxWidth": "80%"
  },
  "motion": {
    "type": "none",                           // none | scroll | marquee | bounce | fade | slide-in
    "direction": "rtl",                       // rtl | ltr | up | down
    "speedPxPerSec": 120, "loops": 3, "gapPx": 96, "fadeMs": 250
  },
  "behavior": {
    "layer": "fingerprint",                   // fingerprint | emergency | forced | osd | ticker | rating | sprite
    "priority": 90, "preempt": false,
    "dismissible": false, "requireAck": false, "modal": "player",   // modal for forced-message: player | app
    "persistAcrossContent": false, "persistAcrossUi": true,
    "showDuringAds": true, "showInPip": true,
    "pausePlayback": false, "muteAudio": false
  },
  "compliance": { "profile": "in-trai-sch3", "proof": true, "tamperAction": "pause" },
  "meta": { "issuer": "sms.example.com", "campaignId": "fp-weekly" },
  "sig": "<JWS compact, detached payload = JCS(object without sig)>"
}
```

**Attribute coverage** — every attribute the owner asked for maps to a field:

| Requested attribute | Field(s) |
|---|---|
| fixed | `layout.mode: "fixed"` or `"preset"` + `motion.type: "none"` |
| scroll | `kind: "ticker"` (`motion.type: "scroll"`) |
| marquee | `kind: "marquee"` (`motion.type: "marquee"` or `"bounce"`) |
| background colour | `style.background.color` (+ `opacity`, `padding`, `radius`, `fullWidth`) |
| position | `layout.position` / `preset` / `region` / `anchor`, or random modes |
| text colour | `style.color`, `spans[].color`, `style.colorCycle` |
| transparency | `style.opacity`, `style.background.opacity`, colour alpha `#RRGGBBAA` |
| timed | `timing.start`, `durationMs`, `repeat`, `window`, `expiresAt` |
| plus | font family/size/weight, outline, shadow, blink, rotation, sprites, images, QR, covert mode, targeting, priority, acknowledgement, persistence, compliance proofs |

## S7.4 Validation rules (normative)

1. Required: `id`, `kind`, and at least one of `content.text`, `image`, `sprite`, `qr` (a covert-only fingerprint may use `covertPoints`).
2. `fingerprint`: forced `dismissible=false`, `requireAck=false`, `layer=fingerprint`; the resolved text MUST be ≥ `overlays.fingerprint.minChars` (default 8) characters, otherwise `6006 OVERLAY_FINGERPRINT_TOO_SHORT`.
3. `forced-message`: forced `requireAck=true`.
4. `emergency`: `priority ≥ 95`, `layer=emergency`, `persistAcrossUi=true`.
5. `ticker` requires `motion.type=scroll`; `marquee` requires `motion.type ∈ {marquee, bounce}` and a bounded width (`layout.maxWidth`).
6. Flash rate `1000/periodMs` (blink or colour cycle) MUST NOT exceed `overlays.seizureSafety.maxFlashHz` (default 2, hard ceiling 3 per WCAG 2.3.1); larger values are clamped with warning `6007 OVERLAY_FLASH_CLAMPED`.
7. Limits: text ≤ 512 characters; image ≤ 2 MB; sprite sheet ≤ 4096×4096 px and ≤ 4 MB; ≤ 64 persisted EMM-class commands.
8. Expired (`expiresAt` passed) → `6002 OVERLAY_EXPIRED` (logged, not displayed). Not yet valid (`notBefore` in the future): kept and shown when it becomes valid, if `expiresAt` has not passed by then.
9. Signature: required for in-band and command-channel overlays when `overlays.inband.requireSignature` / `commands.requireSignature` are true; API-originated overlays are trusted unless `overlays.requireSignatureForApi` is true. The signing key must be authorised for the purpose (`overlay` for in-band overlays, `command` for command-channel ones), the issuer, the tenant and the overlay's command type ([§S16.2](S16-security.md#s162-signing-keys)). Failure → `6001 OVERLAY_SIGNATURE_INVALID`, `command_rejected` analytics event.
10. Active compliance profiles add constraints ([§S18](S18-compliance-profiles.md)), e.g. TRAI: tickers only in the lower part of the screen; fingerprint never disabled.

Further rules and defaults (normative; every one is encoded in `schemas/overlay/overlay-command.schema.json`):
- **Forced values.** Values that rules 2–4 force may be omitted and are then set; an explicit conflicting value is invalid (`6004`). An emergency without a priority gets 95. `visibility: covert` is allowed only for `fingerprint`, and `covertPoints` only on a covert fingerprint; the `fingerprint` and `emergency` layers are only for their own kinds. Modes `preset`, `grid` and `random-hop` need `preset`, `grid` and `hopIntervalMs > 0` respectively. `repeat.jitterMs` must not exceed `repeat.intervalMs` (else `6004`). Text limits count Unicode code points, both as delivered and after macro substitution.
- **Scope when absent:** `content` for in-band, licence, API and local-schedule overlays; `global` for the command channel; the CAS bridge sets it per event ([§S6.10](S06-drm.md#s610-cas-bridge-operator-stbs)).
- **Timing.** `repeat.count` is the total number of instances, the first included. `timing.window` allows starts in [from, to); when `to` ≤ `from` the window crosses midnight and `days` names the opening day; `tz` defaults to the device time zone and `days` to all seven. In in-band carriage, `now` means the carriage time; `event:<name>` means the next occurrence of that event.
- **Targeting.** An overlay's own `target` is evaluated when each instance is due (`percent` buckets on the overlay id) and is ignored in-band and for the local schedule; an envelope's `target` ([§S12.2](S12-command-channel.md#s122-envelope-and-verification)) is evaluated on receipt, `channels` and `contents` included.
- **Content.** Several elements share one box, laid out image, sprite, QR, then text in the reading direction. `spans` are drawn instead of `text`, and `text` stays required as their plain-text equivalent. QR: `qr.colors {dark, light}`, defaults `ecc: m`, `size: 10%` of `R.h`, `quietZone: 4` (2–10). Images: `width` is a percentage of `R.w`, `height` of `R.h`, `fit` is `contain` \| `cover` \| `fill`; with neither set, the intrinsic size at one reference pixel per image pixel. A sprite frame is drawn at `frameWidth × frameHeight` reference pixels; `fps` ≤ 60. A `countdown` overlay carries `content.countdown {to: <UTC>, format: auto | hours | minutes | seconds}`, and its text may use `${overlay.remaining}`, re-evaluated every second.
- **Covert points.** `covertPoints` is `[{x, y, bit}]` in fractions of the anchor box, at most 1 024 points; the server encodes the BCH codeword bits, and bit 1 draws a light dot, bit 0 a dark one.
- **Defaults.** Layout: `anchor: video`, `mode: fixed`, `position: 50%/50%`, `align: center`, `valign: middle`, `avoid: [captions, controls]`. Motion: `gapPx: 96`, `fadeMs: 250`, `loops: 0` (no limit). Behaviour: `priority` 50 on a 0–100 scale, `dismissible: false`, `persistAcrossUi: false`, `showDuringAds: true`, `showInPip: true`, `compliance.proof: true` (always on for fingerprint, emergency and forced-message). Layer by kind: fingerprint → fingerprint, emergency → emergency, forced-message → forced, ticker → ticker, rating-card → rating, sprite and image → sprite, every other kind → osd. Style: `rotationDeg` −180…180 clockwise about the box centre, `letterSpacing` ≥ 0 px, font weight 100–900 in steps of 100, padding as a percentage of `R.h`. "No background box" is `style.background {opacity: 0, padding: 0}`.
- **Profile guards and expiry.** Overlay guards of active profiles ([§S18.0](S18-compliance-profiles.md#s180-profile-model), target `overlay`) are evaluated on the placed instance; a failure raises `6004` and rejects the instance only under `compliance.strict`. `overlays.show()` of an expired overlay rejects with `6002`.

## S7.5 Delivery channels

| Channel | Carriage | Timing source | Notes |
|---|---|---|---|
| DASH in-band | `EventStream` (MPD) or `InbandEventStream` (`emsg` v0/v1), `schemeIdUri="https://openplayer.dev/scheme/overlay/v1"`, `value="json"` or `"cbor"`, `message_data` = overlay object | event presentation time → `pts:` | event `id` de-duplicates |
| HLS in-band | `#EXT-X-DATERANGE:ID="…",CLASS="dev.openplayer.overlay",START-DATE="…",DURATION=10,X-OP-PAYLOAD="<base64url JSON>"` | `START-DATE` mapped through `EXT-X-PROGRAM-DATE-TIME` | client attributes `X-…` per the HLS spec |
| ID3 timed metadata | `TXXX` (description `dev.openplayer.overlay`, value JSON) or `PRIV` (owner `dev.openplayer.overlay`, CBOR) | PES PTS / `emsg` time | works in HLS TS and fMP4 |
| MPEG-TS (multicast IPTV) | private sections on a PMT-declared PID, registration descriptor `format_identifier='OPOV'`, payload CBOR | PTS of carrying PES, or immediate for sections | register `OPOV` with the SMPTE Registration Authority in G0 |
| SCTE-35 | `private_command()` with identifier `OPOV` | splice time | optional, for SCTE-only workflows |
| Command channel (EMM-class) | `overlay.show` / `overlay.update` / `overlay.hide` / `overlay.clear` envelopes ([§S12](S12-command-channel.md)) | `timing.start` | acks `received`, `displayed`, `completed` |
| License piggyback | JSON-wrapped license response field `overlaysPath` (e.g. `op.overlays`) | `timing.start` | for DRM vendors that can echo operator data |
| API | `player.overlays.show(cmd)` | `timing.start` | trusted unless configured otherwise |
| Local schedule | `overlays.fingerprint.schedule` | interval ± jitter | fallback fingerprinting |
| CAS bridge | vendor callbacks → commands | immediate | STB builds only |

`op-cli overlay inject` (tools) writes the DASH, HLS, ID3 and TS forms into packaged streams so operators and tests can produce ECM-class overlays without vendor tools.

## S7.6 Overlay host scopes and z-order

| Scope | Where it draws | Use |
|---|---|---|
| `player` | inside the player view, above video and controls | non-operator apps |
| `app` (default) | a top-level host above **all** app UI (menus, EPG, settings, other screens of the app), surviving in-app navigation | TRAI "fingerprint on all screens" inside an app |
| `system` | above other apps and system UI | operator STBs and privileged builds only (Android system overlay window, Linux compositor top plane); falls back to `app` with `9004 OVERLAY_SCOPE_DOWNGRADED`. When an active profile requires `system` scope (`in-trai-sch3`, `in-trai-sch10` on STB builds), the fallback is a guard failure instead ([§S4.2](S04-configuration.md#s42-precedence-lowest--highest)): fatal at `create()` under `strict`, and every proof records `scope_achieved` so lost coverage is visible. Privileged rendering is verified per firmware in the device lab and recorded in the compat tables ([§S19.6](S19-conformance-suite.md#s196-compatibility-tables-device-workarounds)). |

If the requested scope is unavailable, the host uses the widest offered scope below it and raises `9004` (browsers offer `player` and `app`).

Layer order, top → bottom: **fingerprint › emergency › forced › osd › ticker › rating › player UI controls › ad overlays/SIMID › captions › sprite/image/logo › video**. Within a layer, higher `priority` is on top; ties go to the most recent. The fingerprint is never covered: if another overlay would overlap it, the other overlay stays where it is and the fingerprint (if random) re-places itself; a fixed fingerprint simply stays on top.

## S7.7 Scheduler

1. One queue per layer. Concurrency limits: fingerprint 2 (one ECM-class + one EMM-class), emergency 1, forced 1, osd 2, ticker 1, rating 1, sprite 4.
2. A new item for a full layer: if its `priority` is higher than the lowest active item and `preempt` is true, the lowest is **suspended** (resumes later if still valid); otherwise the new item waits, ordered by priority then arrival. Ties for the lowest active item go to the most recently started; waiting and suspended items start by priority, then arrival; a resumed instance runs its remaining time as a new display interval with its own proof record.
3. `timing.start`: `now`; `utc:` uses the wall clock corrected by the server clock offset ([§S10.8](S10-analytics.md#s108-clock-synchronisation)); `pts:` uses the presentation timeline (ECM-class); `event:` uses OpenPlayer lifecycle events. `pts:` instances are due while the position is in [pts, pts + durationMs).
4. Repeats: next instance at `previousStart + intervalMs + round((2·rand() − 1) · jitterMs)`, `count` times; each instance gets a fresh random position and its own proof record (`instance` = 1…n). The largest gap between two starts is therefore `intervalMs + jitterMs`.
5. Daily windows: instances falling outside `timing.window` are skipped (not shifted). Skipped instances keep their number and still draw the jitter.
6. Once started, an instance runs on the wall clock for its full `durationMs` even if playback pauses (regulations forbid altering a fingerprint's time, location, duration or frequency).
7. Content change (zap/unload) ends ECM-class instances; EMM-class instances continue when `persistAcrossContent` is true (default for `scope: global`).
8. Seeking back over an already shown ECM-class event does not re-show it (de-duplicated by `id` + instance) unless `reshowOnSeek` is true.
9. EMM-class commands with remaining instances are persisted, encrypted at rest ([§S16.5](S16-security.md#s165-secure-storage)), and restored on the next start. Persisted items keep wall-clock due times.
10. App in background (scopes `player` and `app`): instances pause their display (nothing is visible) and record `hidden_reason: app-background`; on return, unfinished instances resume for their remaining duration. A `system`-scope host is not tied to the app's foreground and keeps displaying. Instances that fall due in the background start on return.
11. **Local schedule start.** The clock of `overlays.fingerprint.schedule` starts when the overlay host attaches: at `create()` for scopes `app` and `system`, and at the first frame of each content for scope `player` (restarting on every content change). The first instance starts `schedule.initialDelaySec` (default 0) after that; later instances follow rule 4 with `intervalMs = intervalSec × 1000` and `jitterMs = jitterSec × 1000`, without a count limit.
12. **Draw order** (makes seeded runs identical on every platform, [§S1](S01-conventions.md)). When an instance starts, the scheduler first draws its layout ([§S7.8](#s78-layout-algorithm-normative)), then the jitter for the next instance of the same schedule. Instances due at the same moment start in layer order, top first ([§S7.6](#s76-overlay-host-scopes-and-z-order)), then by `id` in code-point order.

## S7.8 Layout algorithm (normative)

```
place(box, ctx):
  R ← anchor == video ? ctx.videoContentRect : ctx.screenRect     // videoContentRect excludes letterbox/pillarbox bars
  R ← shrink(R, safeArea)                                          // graphics 90 %, action 93 %, full 100 %
  if layout.region: R ← intersect(R, resolve(region, R))
  A ← union(captionsRect if visible and 'captions' ∈ avoid,
            controlsRect if visible and 'controls' ∈ avoid,
            rects of lower-layer overlays if 'overlays' ∈ avoid,
            overlays.protectedRegions unless kind == fingerprint)
  case mode:
    fixed:   p ← resolve(position, R); return clampInto(alignBox(p, box, align, valign), R)
    preset:  return presetRect(preset, R, box)                     // 9-point grid inside R
    random, random-hop:
      repeat 32 times:
        x ← R.x + rand() · (R.w − box.w);  y ← R.y + rand() · (R.h − box.h)
        if not intersects(box@(x,y), A): return (x,y)
      return gridFallback(4, 4)
    grid:    pick a random cell of grid.cols × grid.rows where box fits and avoids A; centre the box in it
  gridFallback(c, r): random valid cell of a c×r grid; else top-left of R with the box scaled down (≥ 60 %), warning 6008
random-hop: re-run place() every hopIntervalMs; the new centre MUST be ≥ 25 % of R's diagonal away from the previous one (≤ 16 retries).
```

- Percent font sizes are relative to `R.h` before the safe-area shrink. Layout is recomputed on resize, orientation change, video-size change, caption-box change and controls show/hide.
- `videoContentRect` is computed from the video's natural size, the view size and the scaling mode (contain/cover/fill), so fingerprints stay on the picture and survive a pirate cropping the black bars.
- `rand()` draws from the player's generator ([§S1](S01-conventions.md)): the platform CSPRNG in production, the reference test generator when a seed is injected.

Definitions (normative; all coordinates are logical pixels of the view, origin top-left):
- **`videoContentRect`:** for a view `W×H` and a video of natural size `w×h`: `contain` → `s = min(W/w, H/h)`, content `w·s × h·s` centred in the view; `cover` → `s = max(W/w, H/h)`, the centred content intersected with the view; `fill` → the view. Before the first frame (no natural size) it equals the view.
- **`shrink(R, f)`** keeps the centre: `R.x + R.w·(1−f)/2`, `R.y + R.h·(1−f)/2`, `R.w·f`, `R.h·f` with `f` = 0.90 (`graphics`), 0.93 (`action`), 1.0 (`full`).
- **Lengths** inside `region` and `position` resolve against `R`: `%` of `R.w` (x, w) or `R.h` (y, h), measured from `R`'s origin; pixels are scaled per [§S1](S01-conventions.md).
- **`intersects(a, b)`** is true when `a.x < b.x + b.w`, `b.x < a.x + a.w`, `a.y < b.y + b.h` and `b.y < a.y + a.h` (touching edges do not intersect).
- **`fixed`:** `align` start/center/end puts `box.x` at `p.x`, `p.x − box.w/2` or `p.x − box.w` (likewise `valign` top/middle/bottom for y); `clampInto` then moves the box the least distance needed to lie inside `R`.
- **`preset`:** the box is placed at the left/centre/right and top/middle/bottom of `R` (`R.x`, `R.x + (R.w − box.w)/2`, `R.x + R.w − box.w`; likewise for y).
- **Random draws:** each attempt draws `x` first, then `y`. **`grid`** and **`gridFallback`** enumerate the cells row-major from the top-left; a cell is valid when the box fits inside it and, centred in it, does not intersect `A`; the chosen cell is the valid cell with index `floor(rand() · n)`, `n` being the number of valid cells (no draw when `n` is 0). If the box fits no cell, it is scaled down (at most to 60 %) until it fits; if it still does not fit, it is placed at the top-left of `R` with warning `6008`.
- **`random-hop`:** each hop runs `place()` again; when the new centre is closer than 25 % of `R`'s diagonal to the previous one, `place()` runs again, at most 16 times, and the last result is kept.
- **Reported rectangles** (proof `rect`, harness `overlay.rects`) are normalised to the anchor box before the safe-area shrink (`videoContentRect` or the screen).
- **Further rules.** `round(v)` is `floor(v + 0.5)`. The jitter of the next instance is drawn after the layout even when `jitterMs` is 0 (no draw follows the last instance). Instances due at the same instant start by layer, then `id`, then creation order. The local schedule's overlay has id `schedule.fingerprint`, `source: schedule`, proof scope `content` for a `player`-scope host and `global` otherwise, style `overlays.defaults`, and layout `{anchor: video, avoid: [], maxWidth: 80%}`. A relayout (resize, video-size change) re-runs `place()` for every visible instance in layer, `id`, instance order, consumes draws and emits `overlay:moved`. Padding percentages refer to the anchor box height before the shrink and `maxWidth` to `R.w`; fixed text metrics ignore `letterSpacing` and wrap greedily at U+0020. In `grid`, the scale is `s = min(cellW/w, cellH/h)`, computed once and allowed when ≥ 0.6; the `6008` fallback scale is `max(0.6, min(1, R.w/w, R.h/h))`; `clampInto` sets `x = max(R.x, min(x, R.x + R.w − w))` (likewise for y). The scaling mode comes from the platform view; conformance agents set `harness.view.scaling`.

## S7.9 Motion

| Type | Behaviour |
|---|---|
| `scroll` (ticker) | Band spans `R`'s width (or `region`); height = line height + 2 × padding. Text starts at `x₀ = R.right` and moves `x(t) = x₀ − v·t` (v = `speedPxPerSec` × scale). A loop ends when `x + textWidth < R.left`; the next loop starts after `gapPx / v`. Ends after `loops` or `durationMs`, whichever comes first (`durationMs: 0` = loops only). `ltr` mirrors; `up`/`down` crawl vertically. |
| `marquee` | Clipped box of width `maxWidth`; if the text fits, it is static and centred; otherwise it scrolls inside the box like a ticker. |
| `bounce` | Like marquee but ping-pongs between the box edges. |
| `fade` | Opacity 0 → target over `fadeMs` at start and back at the end. |
| `slide-in` | Enters from the nearest screen edge over `fadeMs`. |

Implementation rules: positions are a function of elapsed monotonic time (never frame counts); driven by the platform frame clock (`requestAnimationFrame`, `Choreographer`, `CADisplayLink`, Wayland frame callbacks, Roku animations); use compositor transforms (CSS `translate3d`, `View.translationX`, `CALayer.position`) and never re-lay out text per frame. **Reduced motion:** when the system asks for reduced motion and the overlay is not compliance-locked, a ticker becomes paginated static text (page every 4 s) and a marquee becomes static with an ellipsis; compliance-locked overlays keep moving at no more than the configured speed.

## S7.10 Rendering rules per kind

- **Text:** native shaping (HarfBuzz on Linux); outline = stroke, then fill; shadow; background box with padding and radius; `style.opacity` multiplies text alpha; `background.opacity` multiplies background alpha.
- **Image:** decoded once, cached; `fit: contain`; PNG/JPEG/WebP everywhere, SVG on web only.
- **Sprite:** frames are row-major from the top-left; frame index `i = floor(elapsedMs · fps / 1000) mod frames` (or `min(…, frames−1)` when `loop=false`); source rect `(i mod columns)·frameWidth, floor(i / columns)·frameHeight`. The sheet is preloaded; if not ready at start, wait up to 1 s, then skip with `6005 OVERLAY_ASSET_TIMEOUT`.
- **QR:** generated locally (ISO/IEC 18004, ECC L/M/Q/H, quiet zone ≥ 2 modules), black on white unless `qr.colors` is set.
- **Rating card:** rating symbol + descriptors from `Source.rating`, styled by the active profile ([§S18](S18-compliance-profiles.md)). It is shown when `Source.rating` is present and both `parental.ratingCards` and `overlays.ratingCard.enabled` are true. The automatic card is overlay `schedule.rating-card` (kind `rating-card`, scope `content`, source `schedule`, layer `rating`, preset at `overlays.ratingCard.position`), shown at each content's first frame for `durationSec` and again every `repeatEveryMin`; a rating listed in `continuousRatings` stays for the whole programme (trigger `continuous`, `duration_ms` 0); the `kr-circle` style draws nothing for `All`.
- **Emergency:** full-width high-contrast banner (top or bottom per profile), optional tone, assertive screen-reader announcement; captions are moved clear of the banner while it shows (they never overlap, [§S18.6](S18-compliance-profiles.md#s186-south-korea-kr-broadcast-kr-ott)).
- **Forced message:** centred box with a focusable acknowledgement button (TV focus); blocks the player controls (`modal: player`) or the whole app (`modal: app`); may pause playback.

## S7.11 Covert fingerprinting (client-side)

| Method | How | Detection |
|---|---|---|
| `low-alpha-text` | Fingerprint text at alpha 0.02–0.05, random position, re-hopping | contrast-stretch captured frames |
| `dot-pattern` | Payload = 48-bit device-id hash + 16-bit time slot, protected with BCH(127,64); bits drawn as 2–3 px luminance-neutral dots at alpha 0.04–0.08, at **positions computed server-side** per session and delivered in `content.covertPoints`, repeated ≥ 3× per frame | `op-cli fingerprint detect` averages frames, high-pass filters, correlates the expected positions, decodes BCH |
| `vendor` | Plugin for commercial client-side watermarking SDKs | vendor tooling |

The client never holds the position-derivation key, so publishing the algorithm does not reveal where the dots are. Client-side covert marks are deterrents; studio-grade traceability needs server-side A/B watermarking ([§S6](S06-drm.md)) or in-TEE vendor embedding.

## S7.12 Tamper detection

While any overt instance is visible, every 500 ms and on every host mutation:

1. The overlay node/view/layer exists, is attached and its host is attached to the window/document.
2. It is topmost within its scope — web: `document.elementsFromPoint()` at 5 sample points of the box returns the overlay host first; Android: the host is the last child of the decor view / its overlay window token is valid; Apple: the overlay `UIWindow` is visible with `windowLevel` ≥ the configured level; Linux: the overlay surface keeps the top z-order.
3. Effective opacity ≥ 90 % of the configured value; non-zero size; inside the viewport; not transformed away.

On failure: re-create immediately and increment `tamper_count`; if the failure persists beyond `tamperPolicy.graceMs`, apply `tamperAction` — `log`, `pause`, `stop`, or `blackout` (opaque layer over the video with a message) — and emit the critical analytics event `overlay_tamper` plus `6003 OVERLAY_TAMPER_DETECTED`. On web the host is a **closed** shadow root, removals are watched with `MutationObserver` on the host's parent and `document.body`, and internal objects are frozen. Checks run every 500 ms while an overt instance is visible, and at once when the host or the attributes of its ancestors change; the action applies at the first failing check that comes at least `graceMs` after the first failure of a consecutive run.

## S7.13 Proof-of-display record

One record per instance, sent to the `compliance` sink (critical: persisted and retried until the server acknowledges):

```json
{
  "event": "overlay_displayed", "overlay_id": "fp-ch101-20261218-1000", "instance": 3,
  "kind": "fingerprint", "scope": "content", "visibility": "overt",
  "source": "command", "shown_at": "2026-12-18T10:00:00.120Z", "hidden_at": "2026-12-18T10:00:10.131Z",
  "duration_ms": 10011, "hidden_reason": "expired",
  "rect": { "x": 0.61, "y": 0.22, "w": 0.18, "h": 0.04, "anchor": "video" },
  "text_sha256": "…", "style_sha256": "…",
  "verification": { "samples": 20, "failed": 0, "topmost": true },
  "content_id": "…", "channel_id": "ch-101", "media_time_start": 1234.5,
  "device_id": "…", "subscriber_id_hash": "…", "app_screen": "player",
  "issuer": "sms.example.com", "command_seq": 1234, "sig_kid": "cmd-2026-1", "profile": "in-trai-sch3", "scope_achieved": "system"
}
```

`source` ∈ `inband-dash | inband-hls | inband-id3 | inband-ts | inband-scte35 | command | license | api | schedule | cas`. `hidden_reason` ∈ `expired | replaced | preempted | content-change | tamper | app-background | unrenderable-surface | dismissed | acknowledged | removed | error`; `source: schedule` also covers automatic rating cards. `text_sha256` is the SHA-256 of the rendered UTF-8 text (null without text); `style_sha256` is the SHA-256 of `JCS(style as received)`, `{}` when absent; `duration_ms` is measured on the monotonic clock; an `app-background` interruption yields one record per displayed interval; `rect` is null for a covert dot pattern; `verification.topmost` is null when no check ran. `app_screen` (player, menu, epg, settings, other) is supplied by the host through `player.overlays.setAppScreen(name)` so audits can show fingerprints appeared on every screen. `verification` is `{samples: 0, failed: 0, topmost: null}` when no check ran.

## S7.14 Accessibility of overlays

Fingerprints are hidden from assistive technology (they are identifiers). Emergency alerts are announced assertively; forced messages move focus to their button; OSD and tickers are announced politely only when `overlays.announce = all`.

## S7.15 Surfaces where overlays cannot be drawn

Some presentation surfaces bypass the app's view tree: iPhone Safari native fullscreen (`webkitEnterFullscreen`, the only fullscreen on iPhone), system video Picture-in-Picture windows, AirPlay/Cast/DLNA receivers, and hardware video planes mirrored to external displays. `overlays.unrenderableSurface` decides what happens while a compliance overlay (fingerprint, emergency, forced message) is active or scheduled:

| Value | Behaviour |
|---|---|
| `prevent` (default whenever a compliance profile is active) | Use pseudo-fullscreen (a fixed full-viewport container with `playsinline`) instead of native fullscreen; disable system PiP and remote playback while compliance overlays are scheduled; allow casting only to OpenPlayer receivers (see `receiver`). Exception: Document Picture-in-Picture (Chromium and Firefox desktop) carries the overlay host into the PiP window, so it stays allowed. |
| `text-track` | Mirror the overlay text as a forced subtitle cue (WebVTT `line`/`position` from the layout) so native renderers draw it; styling is limited to the platform caption renderer. |
| `receiver` | The OpenPlayer receiver app (TVWEB Chromecast receiver, AirPlay is not possible) runs the OverlayEngine; commands are relayed over the Cast custom namespace `urn:x-cast:dev.openplayer`. |
| `allow` | Proceed; log `6009 OVERLAY_UNRENDERABLE_SURFACE`; proofs record `hidden_reason: unrenderable-surface`. |

Whatever the mode, entering such a surface while compliance overlays are present raises `6009` and hides the instances (`hidden_reason: unrenderable-surface`) until the surface ends.
