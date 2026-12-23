---
id: "S08-timeline-markers-and-thumbnails"
title: "S8. Timeline markers and thumbnails"
sidebar_label: "S8. Timeline markers and thumbnails"
sidebar_position: 8
slug: "/s08-timeline-markers-and-thumbnails"
---

<!--
  GENERATED FILE: DO NOT EDIT BY HAND.
  Generated from plan.md (Part III, "S8. Timeline markers and thumbnails") by tools/spec-tools/extract-spec.mjs.
  Until spec 1.0-beta (G1.5) plan.md is the source of truth: edit plan.md, then run
  "node tools/spec-tools/extract-spec.mjs" from the repository root and commit both.
  At 1.0-beta the generator is retired, spec/ becomes the source and every normative
  change goes through an RFC (rfcs/README.md).
-->

# S8. Timeline markers and thumbnails

## S8.1 Marker object

```jsonc
{ "id": "goal-1", "type": "goal",
  "time": 2712.4,                 // media time, or use "utc" for live
  "utc": null, "endTime": null,   // endTime makes a range marker (key moment, intro, recap)
  "label": "GOAL! 45'", "icon": "builtin:football", "color": "#00E676",
  "thumbnail": null, "data": { "team": "ARG", "score": "1-0" },
  "seekOffsetSec": -5, "spoiler": true, "priority": 10, "clickable": true }
```

Defaults for `icon`, `color` and localised `label` come from `markers.types[type]`. `endUtc` ends a range marker positioned with `utc`; when both `time` and `utc` are set, `time` wins; `priority` is 0–100 (default 0); `data` values are scalars. Built-in icons: `football, cricket, basketball, tennis, hockey, goal-net, card-yellow, card-red, trophy, star, flag, clock, chapter, ad, info, warning, live, replay, highlight`. A type may declare a `celebration` overlay (e.g. a sprite) shown when a live marker arrives.

## S8.2 Marker sources

| Source | Format |
|---|---|
| HLS manifest | `#EXT-X-DATERANGE:ID="goal-1",CLASS="dev.openplayer.marker",START-DATE="…",X-OP-TYPE="goal",X-OP-LABEL="GOAL! 45'",X-OP-ICON="builtin:football",X-OP-DATA="<base64url JSON>"` |
| DASH manifest | `EventStream schemeIdUri="https://openplayer.dev/scheme/marker/v1"` with a JSON marker per `Event` |
| Sidecar JSON | `{"version":1,"markers":[…]}` at `markers.sources[].url`, polled every `refreshSec` for live with `If-None-Match` |
| WebVTT chapters | `kind="chapters"` track |
| Command channel | `markers.add`, `markers.update`, `markers.remove`, `markers.clear` ([§S12](S12-command-channel.md)) — this is how a goal icon appears on the bar seconds after the goal |
| API | `player.timeline.addMarker(m)` |

Live mapping: `utc` → media time through `EXT-X-PROGRAM-DATE-TIME` (HLS) or `availabilityStartTime + Period@start + presentation time` (DASH). Markers outside the seekable range are hidden and kept in memory for 2× the DVR window.

## S8.3 Rendering on the playback bar

- Position `x = (t − rangeStart) / (rangeEnd − rangeStart) × barWidth`; icon size token `size.marker` (16 px, TV 24 px).
- Markers closer than `markers.clusterMinPx` merge into a cluster showing the highest-priority icon and a count badge.
- Hover/focus shows a tooltip: label + thumbnail (marker thumbnail or `ThumbnailManager` at `t`). Click/OK seeks to `time + seekOffsetSec` with method `marker`.
- Range markers draw as highlighted segments; chapters split the bar with 2 px gaps and show the chapter title while scrubbing.
- Ad markers (token `color.progress.ad`) come from `AdsManager`.
- **Heatmap** ("most replayed"): 100 bins normalised 0–1 from `ui.progressBar.heatmap.url` (`{"version":1,"bins":[…]}`) drawn as an area above the bar; computed by the backend from watched ranges (BE-5). Bin *i* covers [i/100, (i+1)/100) of the duration; 1 marks the most replayed bin.
- **Spoiler-free mode** hides `spoiler: true` markers and replaces labels with "Key moment"; toggled in settings or via `setSpoilerFree`.
- **TV navigation:** with the bar focused, LEFT/RIGHT scrub with acceleration (`ui.tv.seekAcceleration`); UP opens a "Key moments" row listing markers; a dedicated key (configurable) jumps to the next/previous marker.
- Events: `marker_reached` when the playhead crosses a marker (once per pass), `marker_clicked`.

## S8.4 Thumbnails ("sprite control" for scrubbing)

| Source | Parsing rule |
|---|---|
| DASH image AdaptationSet | `contentType="image"`, `mimeType` jpeg/png/webp, `EssentialProperty schemeIdUri="http://dashif.org/thumbnail_tile" value="<cols>x<rows>"`; each segment image covers its segment duration split into cols×rows tiles, row-major |
| HLS image playlists | `#EXT-X-IMAGE-STREAM-INF` in the multivariant playlist; media playlist with `#EXT-X-IMAGES-ONLY` and `#EXT-X-TILES:RESOLUTION=…,LAYOUT=<cols>x<rows>,DURATION=…` |
| WebVTT thumbnails | cue payload `sprite.jpg#xywh=x,y,w,h` (relative to the VTT URL) |
| Roku BIF | magic `89 42 49 46 0D 0A 1A 0A`, version, image count, interval (ms), index of (timestamp, offset) pairs, then JPEGs |
| JSON sprite map | `{"version":1,"interval":10,"sprites":[{"url":"…","cols":10,"rows":10,"width":1600,"height":900,"start":0}]}` |
| I-frame / trick-mode tracks | decode-based previews; only on desktop/web with WebCodecs; disabled on TVs |

`get(t)` binary-searches the tile covering `t` and returns `{url, x, y, w, h}`; the UI crops it (CSS `background-position`, `BitmapRegionDecoder`, `CGImage.cropping(to:)`, a clipped Roku `Group`). Cache: LRU by URL, capped at `thumbnails.maxCacheMB`; tiles within `preloadWindowSec` of the playhead are prefetched, and during scrubbing prefetch follows the scrub direction. In a JSON sprite map, a sprite `url` may be relative to the map's URL; tile *j* covers [start + j·interval, start + (j+1)·interval) at ((j mod cols)·w, floor(j / cols)·h) with w = width / cols and h = height / rows, and `get(t)` uses the last sprite whose `start` ≤ t.
