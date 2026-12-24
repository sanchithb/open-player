---
id: "S03-playback-state-machine"
title: "S3. Playback state machine"
sidebar_label: "S3. Playback state machine"
sidebar_position: 3
slug: "/s03-playback-state-machine"
---

<!--
  GENERATED FILE: DO NOT EDIT BY HAND.
  Generated from plan.md (Part III, "S3. Playback state machine") by tools/spec-tools/extract-spec.mjs.
  Until spec 1.0-beta (G1.5) plan.md is the source of truth: edit plan.md, then run
  "node tools/spec-tools/extract-spec.mjs" from the repository root and commit both.
  At 1.0-beta the generator is retired, spec/ becomes the source and every normative
  change goes through an RFC (rfcs/README.md).
-->

# S3. Playback state machine

States: `idle`, `loading`, `ready`, `playing`, `paused`, `buffering`, `seeking`, `ended`, `stopped`, `error`, `destroyed`. A separate flag `context ∈ {content, ad}` tells whether an ad is playing, and `isStarting` is true from play intent until the first frame.

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> loading: load()
  loading --> ready: manifest + tracks ready (load() resolves)
  loading --> error: fatal
  ready --> buffering: play() / autoplay (isStarting)
  ready --> error: fatal
  buffering --> playing: frames advance
  buffering --> paused: pause()
  playing --> paused: pause()
  paused --> playing: play() (data available)
  paused --> buffering: play() (no data)
  playing --> buffering: stall ≥ debounce
  playing --> seeking: seek()
  paused --> seeking: seek()
  buffering --> seeking: seek()
  seeking --> playing: seeked (play intent)
  seeking --> paused: seeked (pause intent)
  playing --> ended: end of VOD (after post-roll)
  ended --> seeking: seek()
  ended --> buffering: play() (restart from 0)
  playing --> error: fatal
  paused --> error: fatal
  buffering --> error: fatal
  seeking --> error: fatal
  error --> loading: load() / auto-retry
  ended --> stopped: unload()
  error --> stopped: unload()
  stopped --> loading: load()
  stopped --> destroyed: destroy()
  idle --> destroyed: destroy()
```

The diagram shows the main transitions. Rules 9–14 add the transitions that apply in every state (`load()` replacing a source, `unload()`, `destroy()`), which the diagram leaves out for readability.

Normative rules:

1. **Startup vs rebuffering.** Waiting while `isStarting` is startup (counts toward startup time), never rebuffering. Waiting caused by a seek is attributed to the seek (`seek latency`), never rebuffering.
2. **Debounce.** Enter `buffering` only when the engine reports waiting **and** the position has not advanced for ≥ 200 ms. Leave it when the position advances.
3. **Stall watchdog.** In `playing`, if the position does not advance for `streaming.stallWatchdogMs` (default 2000 ms) without an engine waiting event, synthesise `buffering` (cause `rebuffer`) and run the engine's recovery ladder: (a) jump a gap ≤ 1 s; (b) nudge by +0.1 s; (c) reload the current segment; (d) reset the decoder/pipeline at the current position; (e) fatal `3005 STALL_UNRECOVERABLE` after `streaming.stallMaxRecoveries` (default 3).
4. **Paused while buffering** → `paused`; buffering continues silently; no rebuffer time is counted while paused.
5. **Ended** only for VOD when `position ≥ duration − 0.25 s` and the engine reports the end; post-rolls play first and `ended` fires after the last post-roll. Reaching the end goes `playing` → `ended` directly: the pause that media elements report just before their end-of-media event is not a `pause`.
6. **Ads.** During an ad break, `state` mirrors the ad's playback; `context = ad`; content time does not advance (CSAI) or advances on the stitched timeline but is reported as ad time (SSAI/SGAI).
7. **Errors.** Recoverable errors never change state; fatal errors move to `error` and stop the engine; `load()` from `error` is allowed.
8. **Single writer.** Only the state machine emits `statechange`; modules subscribe to it — they never infer state from engine events directly.
9. **`load()` resolves** when the state reaches `ready` (manifest parsed, tracks published, key system pre-selected). It rejects with the fatal error if loading fails, and with `9009 OPERATION_ABORTED` if a later `load()`, `unload()` or `destroy()` supersedes it. Playback then starts only if `playback.autoplay` is on or `play()` was called; otherwise the player stays in `ready`.
10. **Replacing the source.** `load()` is accepted in every state except `destroyed`. If a source is active (any state other than `idle`, `stopped`, `error`), the player first performs an implicit `unload()` (rule 11, `session_end` reason `zap` when `Source.channelId` changes, otherwise `unload`), then enters `loading` for the new source.
11. **`unload()`** is accepted in every state except `destroyed`: it stops the engine, rejects pending `load()`, `play()` and `seek()` promises with `9009`, ends the analytics session and moves to `stopped`. In `idle` and `stopped` it is a no-op that resolves immediately.
12. **`destroy()`** is accepted in every state: it performs `unload()` if needed, releases every resource and moves to `destroyed`. Calling `destroy()` again resolves immediately; any other call on a destroyed player rejects (or, for synchronous methods, throws) `9010 INVALID_STATE`.
13. **Calls before or between sources.** `play()`, `seek()` and the track setters in `idle`, `stopped` or `error` reject with `9010 INVALID_STATE`. In `loading` and `ready`, `play()` records a play intent (playback starts as soon as `ready` is reached) and `pause()` clears it; `seek(t)` records `t` as the start position (overriding `Source.startPosition`), resolves immediately and emits no `seeking`/`seeked`. `play()` resolves when the state next becomes `playing`, and rejects with `9005` (autoplay blocked), `9009` or the fatal error. A `seek()` superseded by a later `seek()` rejects with `9009`; the later one wins.
14. **Late engine events.** Every `load()` increments a generation number that the engine adapter attaches to the events it emits. Events whose generation differs from the current one, and any event after `unload()` or `destroy()`, are discarded and never reach the state machine, analytics or the UI.

Precisions (normative): with `playback.autoplay` the play intent (intent `auto`) is registered at `load()`, so `isStarting` is true from `load()`; startup ends at the engine's `firstframe`, and a position advance during startup counts as the first frame; `buffering` is left only on a position advance; `play()` while `paused` goes to `buffering` (startup if no frame has been shown yet, else rebuffer) when the engine reported waiting after the last advance, otherwise straight to `playing`; `pause()` rejects a pending `play()` with `9009`; the rule-3 ladder steps are named `gap-jump`, `nudge`, `reload-segment` and `reset-pipeline`, one step per watchdog expiry, reported as `stall:recovery {step, attempt}` and `stall:recovered {step, attempts}` (with the defaults, a stall is detected after 2 000 ms and `3005` is raised after 8 000 ms); `play()` in `ended` seeks to 0 with `buffering {cause: seek}` and emits no `seeking`/`seeked`; an engine `paused` while playing gives `pause {reason: system}`; within one transition, events describing what ended come first, then `statechange`, then events describing what began; `session_end` has reason `zap` when both sources carry a `channelId` and they differ.
