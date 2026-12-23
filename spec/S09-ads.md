---
id: "S09-ads"
title: "S9. Ads"
sidebar_label: "S9. Ads"
sidebar_position: 9
slug: "/s09-ads"
---

<!--
  GENERATED FILE: DO NOT EDIT BY HAND.
  Generated from plan.md (Part III, "S9. Ads") by tools/spec-tools/extract-spec.mjs.
  Until spec 1.0-beta (G1.5) plan.md is the source of truth: edit plan.md, then run
  "node tools/spec-tools/extract-spec.mjs" from the repository root and commit both.
  At 1.0-beta the generator is retired, spec/ becomes the source and every normative
  change goes through an RFC (rfcs/README.md).
-->

# S9. Ads

## S9.1 Modes and the ad timeline

`ads.mode: auto` (default) decides per source: **SGAI** when the stream carries HLS interstitials (`CLASS="com.apple.hls.interstitial"`) or DASH alternative-MPD events; **SSAI** when `ads.ssai.provider` is set or a stitched stream carries SCTE-35/vendor markers; **CSAI** from `ads.schedule` otherwise. Modes can coexist (e.g. CSAI pre-roll + SSAI live mid-rolls). All sources feed one **AdTimeline**:

```ts
interface AdBreak {
  id: string; position: 'pre' | 'mid' | 'post'; time?: number; utc?: string; durationSec?: number;
  source: 'vmap' | 'schedule' | 'scte35' | 'hls-interstitial' | 'dash-alt-mpd' | 'vendor' | 'command' | 'api';
  kind: 'linear' | 'nonlinear' | 'pause' | 'squeeze' | 'overlay';
  state: 'scheduled' | 'loading' | 'ready' | 'playing' | 'played' | 'skipped' | 'failed';
  policy: { restrict?: ('skip' | 'jump')[]; resumeOffsetSec?: number; playoutLimitSec?: number; snap?: ('out' | 'in')[] };
  ads: Ad[];
}
```

Seek-bar ad markers, snapback, `context = ad` in the state machine, resume positions and ad analytics all derive from the AdTimeline.

## S9.2 Client-side insertion (CSAI)

- **Break sources:** VMAP 1.0.1 (`vmap:AdBreak@timeOffset` = `start | end | hh:mm:ss(.mmm) | n% | #n`, `breakType`, `AdSource` with `VASTAdData` or `AdTagURI`, `repeatAfter`), `ads.schedule.breaks`, command `ads.break`, API `scheduleBreak()`.
- **VAST 2.0 → 4.4.1:** Wrapper resolution up to `vast.maxWrapperDepth` (5, else VAST 302) honouring `followAdditionalWrappers`, `allowMultipleAds`, `fallbackOnNoAd`. Pods ordered by `Ad@sequence`; ads without `sequence` form the buffet that replaces failed pod ads. Parsed: `Impression`, `Error`, `Linear` (`Duration`, `MediaFiles`, `TrackingEvents`, `VideoClicks`, `skipoffset`, `Icons`), `NonLinearAds` (4.4: `Duration`, `MediaFiles`, quartiles), `CompanionAds`, `UniversalAdId`, `AdVerifications` (→ OMID), `ViewableImpression`, `Category`/`BlockedAdCategories`, `Extensions` (incl. the CTV addendum), `InteractiveCreativeFile` (SIMID 1.2: web only, skipped on TVs). The XSD accepts empty or duplicate children, so cardinality is validated in code. Timeouts: 4000 ms per request, 8000 ms per chain (VAST 301/303).
- **Media selection:** drop VPAID (`apiFramework="VPAID"`), unsupported MIME/codec and `Mezzanine`; prefer streaming delivery (HLS/DASH) when `preferStreaming`; bitrate ≤ min(`maxBitrateKbps`, 0.8 × bandwidth estimate); size closest to the player, ≤ 1.5× its size. Nothing left → VAST 403.
- **Playback:** with engine capability `multiInstance` (web desktop/mobile, Android, Apple) a second player instance is layered and the ad preloaded 5 s before the break. Single-decoder devices (Tizen, webOS, Roku, most STBs) reuse the content engine: pause, remember the position, play the ad, restore content with an accurate seek; only VAST and the ad manifest are prefetched.
- **Tracking:** `Impression`, `creativeView` and `start` at the ad's first frame; quartiles at 25/50/75 % of **played** ad time (pauses and buffering do not advance it); `complete`, `progress` offsets, `mute`, `unmute`, `pause`, `resume`, `rewind`, `skip`, `playerExpand`, `playerCollapse`, `closeLinear`, `notUsed`, `loaded`, `otherAdInteraction`; `ClickTracking`; `Error` with `[ERRORCODE]`. Beacons: GET, fire-and-forget with `keepalive`, no cookies unless `ads.tracking.withCredentials`, de-duplicated per (ad, event).
- **Macros** (IAB list): `[CACHEBUSTING]`, `[TIMESTAMP]`, `[MEDIAPLAYHEAD]`, `[ADPLAYHEAD]`, `[BREAKPOSITION]`, `[ASSETURI]`, `[CONTENTID]`, `[CONTENTURI]`, `[PODSEQUENCE]`, `[ADCOUNT]`, `[ADSERVINGID]`, `[UNIVERSALADID]`, `[PLAYERSTATE]`, `[PLAYERSIZE]`, `[PLAYERCAPABILITIES]`, `[INVENTORYSTATE]`, `[ERRORCODE]`, `[REASON]`, `[DEVICEUA]`, `[IFA]`, `[IFATYPE]`, `[LIMITADTRACKING]`, `[GDPRCONSENT]`, `[REGULATIONS]`, `[GPP_STRING]`, `[GPP_SID]`, `[APPBUNDLE]`, `[DOMAIN]`, `[PAGEURL]`, `[OMIDPARTNER]`, `[VERIFICATIONVENDORS]`, `[CLICKPOS]`, `[SERVERSIDE]`, `[TRANSACTIONID]`. Unknown values follow the VAST rule (`-1` unknown, `-2` not applicable); privacy-sensitive values (`[IFA]`, `[DEVICEIP]`, `[LATLONG]`) are filled only with advertising consent and only from host-supplied data. The same IAB macros are expanded in ad request URLs (`ads.schedule.vmapUrl`, `breaks[].vastUrl`, `pauseAds.vastUrl`), after the `${…}` macros of [§S4.5](S04-configuration.md#s45-macros-endpoint-templating); ad requests never carry the security device ID or the analytics ID ([§S17.2](S17-privacy.md#s172-identifiers)).
- **Skip and click:** `skipoffset` (`HH:MM:SS(.mmm)` or `n%`) shows the skip button. Click-through opens a new tab (web), Custom Tabs (Android) or `SFSafariViewController` (iOS); TVs show a QR code of the click-through URL instead (`ads.ctv.clickBehaviour: qr | ignore`).
- **Policies** (`ads.rules`): `noAdsForGroups`; `frequencyCap` (breaks per hour; per `UniversalAdId` per session and per day, persisted); `minContentBetweenBreaksSec`; `snapback: last` (default; seeking over unplayed mid-rolls plays the last one passed, then continues to the target) `| all | none`; `allowSeekDuringAd`; `maxPodDurationSec`; competitive separation by `Category`/advertiser inside a pod; an interrupted ad resumes on return.
- Ad failures never stop content: the ad, then the break, is skipped; errors `5xxx` ([§S13](S13-errors.md)) carry the IAB `vastCode`.

## S9.3 Server-side insertion (SSAI)

- **Break signals:** DASH `EventStream`/`emsg` with `urn:scte:scte35:2013:xml+bin`, `urn:scte:scte35:2014:xml+bin`, `urn:scte:scte35:2013:bin`; HLS `EXT-X-DATERANGE` with `SCTE35-OUT`/`SCTE35-IN`/`SCTE35-CMD`, legacy `EXT-X-CUE-OUT:DURATION=`, `EXT-X-CUE-OUT-CONT`, `EXT-X-CUE-IN`, `EXT-OATCLS-SCTE35`; SCTE 35-2 event descriptors when present; ID3 vendor tags. SCTE-35 parsing is ours on every platform (Media3 does not parse SCTE-35 in HLS).
- **Player duties:** report `context = ad` and ad progress; fire beacons client-side when `ssai.clientSideBeaconing`; enforce no-skip and snapback on the stitched timeline; map stitched ↔ content time (`contentPosition = stitchedPosition − Σ ad durations before it`) for resume, analytics `position_s` and markers.
- **Provider plugins:** `mediatailor` (session initialisation returns manifest and tracking URLs; tracking polled for avails), `google-dai` (IMA DAI SDK where available, otherwise Pod Serving), `yospace`, `broadpeak`, `generic` (SCTE-35 + tracking JSON from `ads.ssai.trackingUrl`). Vendor SDK versions are pinned in each platform's P6.

## S9.4 Server-guided insertion (SGAI)

- **HLS Interstitials** (draft-pantos-hls-rfc8216bis Appendix D): `EXT-X-DATERANGE` `CLASS="com.apple.hls.interstitial"` with exactly one of `X-ASSET-URI` / `X-ASSET-LIST` (JSON `{"ASSETS":[{"URI","DURATION"}],"SKIP-CONTROL":{…}}`), `X-RESUME-OFFSET` (absent = interstitial duration; 0 typical for live), `X-PLAYOUT-LIMIT`, `X-SNAP` (`OUT`, `IN`), `X-RESTRICT` (`SKIP` = no seeking inside, `JUMP` = cannot jump past), `X-CONTENT-MAY-VARY`, `X-TIMELINE-OCCUPIES` (`POINT`/`RANGE`), `X-TIMELINE-STYLE` (`HIGHLIGHT`/`PRIMARY`), `X-SKIP-CONTROL-OFFSET/-DURATION/-LABEL-ID`, `CUE` (`PRE`, `POST`, `ONCE`). Asset-list requests carry `_HLS_interstitial_id`, `_HLS_primary_id`, `_HLS_start_offset`. Failure rules per Appendix D: a failed asset is skipped; a failed list skips the interstitial; an empty `ASSETS` array applies only the resume offset; seeking into a break starts it from the beginning.
  - Engines: AVPlayer plays server-signalled interstitials natively (`AVPlayerInterstitialEventMonitor` to observe, `AVPlayerItemIntegratedTimeline` on iOS/tvOS 18+); Media3 `HlsInterstitialsAdsLoader` (+ `AdsMediaSourceFactory`, ad resumption states); hls.js `InterstitialsManager`; Shaka interstitials; the OpenPlayer MSE engine implements Appendix D itself. Engines without `nativeInterstitials` (Tizen AVPlay, Roku, GStreamer) → AdsManager schedules them and plays assets in the same engine.
  - Server side: AWS MediaTailor (`aws.insertionMode=GUIDED`), Google DAI SGAI, and other vendors.
- **DASH** (ISO/IEC 23009-1 6th edition): alternative-MPD replace event `urn:mpeg:dash:event:alternativeMPD:replace:2025` (the insert variant's URN is pinned from the published text in WEB-6), callback `urn:mpeg:dash:event:callback:2015`, MPD validity `urn:mpeg:dash:event:2012`. Tested against DASH-IF LiveSim2's SGAI modes.

## S9.5 CTV ad formats (IAB CTV Ad Portfolio)

| Format | Trigger | Rendering |
|---|---|---|
| Pause ad | user pause ≥ `ads.rules.pauseAds.afterSec` | NonLinear/static creative framed over the paused video; removed on resume; never above the fingerprint layer ([§S7.6](S07-overlays.md#s76-overlay-host-scopes-and-z-order)) |
| Overlay | NonLinear with `Duration` | lower third or bottom-right; QR allowed |
| Squeeze-back / L-shape / double box | VAST 4.4 NonLinear or SIMID | engine `setVideoRect` (hardware planes) or a transform of the video layer; capability `videoResize` |
| Screensaver, Menu | host app signals | host slots |
| In-scene | server side | out of player scope |

## S9.6 Ad UI and measurement

- **Ad UI:** "Ad 1 of 3 · 0:15" countdown, skip button (focusable on TV), "Learn more" (QR on TV), AdChoices icon from VAST `Icons`, companion slots via `ui.addSlot('companion:<id>')`; seeking disabled during ads unless allowed; mute and pause allowed; screen-reader labels on every control.
- **OMID:** OM SDK for Web Video (web, Tizen, webOS), OM SDK for Android and for iOS/tvOS. `AdVerifications` scripts load per vendor. Player controls and every overlay layer (including the fingerprint) are registered as friendly obstructions (`videoControls`, `notVisible`, `other`) so they do not count against viewability. The partner name (`ads.omid.partnerName`) needs IAB registration (G0.13).
- **IMA** (optional adapter, `ads.ima.enabled`): Google IMA SDK on web, Android and iOS/tvOS. IMA's ad UI cannot be customised and overlays must be registered as obstructions.

## S9.7 Loudness

Ads are normalised server-side wherever possible (SSAI/transcoding to EBU R128 −23 LUFS or ATSC A/85 −24 LKFS, `ads.loudness.targetLufs`). For CSAI creatives carrying a measured value (OpenPlayer convention `<Extension type="openplayer-loudness"><IntegratedLoudness>-21.5</IntegratedLoudness></Extension>`), the player attenuates by `target − measured` dB — attenuation only, never above the content level — via engine volume or a Web Audio `GainNode`, and records `ad_loudness_adjusted`. The "loud-ad detector" analytic ([§S10.11](S10-analytics.md#s1011-unconventional-analytics-catalogue) #6) monitors the rest.

## S9.8 Privacy in ads

Advertising identifiers (Android Advertising ID, IDFA, Roku RIDA, Samsung TIFA, Amazon and other TV-OS IDs) are supplied by the host (`host.attributes.ifa`, `ifaType`); packages never read them directly and never trigger tracking prompts. Consent strings (TCF v2.2, IAB GPP) come from the host consent state and are inserted only through the documented macros. `privacy.kidsMode` → contextual ads only, no IFA, no third-party verification scripts.
