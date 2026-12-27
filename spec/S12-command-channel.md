---
id: "S12-command-channel"
title: "S12. Command channel (EMM-class delivery)"
sidebar_label: "S12. Command channel (EMM-class delivery)"
sidebar_position: 12
slug: "/s12-command-channel"
---

<!--
  GENERATED FILE: DO NOT EDIT BY HAND.
  Generated from plan.md (Part III, "S12. Command channel (EMM-class delivery)") by tools/spec-tools/extract-spec.mjs.
  Until spec 1.0-beta (G1.5) plan.md is the source of truth: edit plan.md, then run
  "node tools/spec-tools/extract-spec.mjs" from the repository root and commit both.
  At 1.0-beta the generator is retired, spec/ becomes the source and every normative
  change goes through an RFC (rfcs/README.md).
-->

# S12. Command channel (EMM-class delivery)

## S12.1 Transports

| `type` | Mechanics |
|---|---|
| `websocket` | `wss://`, subprotocol `openplayer.cmd.v1`. Browsers cannot set headers on WebSockets, so web authenticates with a first message `{"type":"auth","token":…,"deviceId":…,"cursor":…}` within 5 s; native clients may send `Authorization` and still send the `auth` message (without `token`). App-level `ping` every 30 s. Reconnect with backoff 1 s → 60 s ± 20 % jitter; the `auth` message carries the last processed `cursor`, and the server replays every command after it. |
| `sse` | `EventSource`/streaming GET with `Last-Event-ID` = the last processed cursor; acks via HTTP POST. |
| `mqtt` | MQTT 5 over TLS (native STBs) or over WebSocket (web). Topics `op/v1/d/{deviceIdHash}`, `op/v1/u/{userHash}`, `op/v1/g/{group}`, `op/v1/ch/{channelId}`, `op/v1/all` (hashes are `sha256` hex, [§S4.5](S04-configuration.md#s45-macros-endpoint-templating)); QoS 1; persistent session (expiry 1 day). Suited to millions of STBs. |
| `poll` | `GET url` with header `X-OpenPlayer-Cursor: <cursor>` every `intervalSec` ± 10 % → `{"commands":[…],"cursor":"<opaque>"}`; `ETag` supported. `intervalSec` applies while the app runs in the foreground (an in-process timer); in the background, delivery relies on `push` and the platform's schedulers, whose minimums apply (Android WorkManager periodic work runs at most every 15 minutes). |
| `push` | FCM / APNs / HMS Push silent message → immediate poll. |

The first transport is primary. A later `poll` entry runs alongside it from `connect()` as a safety net; the other entries are fallbacks, started when every transport has been down for more than 60 s and stopped when the primary returns. `6105` is raised once per outage.

**Cursors.** Every delivery (WebSocket message, SSE event, poll response) carries a server-assigned opaque `cursor` for that transport endpoint. The client persists the last cursor it has processed, per endpoint, and sends it when it reconnects or polls; the server then delivers everything after it. Cursors only drive delivery: duplicates and out-of-order deliveries across transports are absorbed by the per-issuer ledger ([§S12.2](#s122-envelope-and-verification) step 5), so no command runs twice.

**Transport details.** WebSocket: an acknowledgement message from the client carries a `batchId`, and the server confirms it with `{"type":"acked","batchId":…}` (until then the acks stay in the persistent queue); a missing pong 10 s after a ping means the connection is down; server error codes are `auth-timeout`, `auth-failed`, `cursor-unknown`, `message-invalid`, `rate-limited` and `server-error`. SSE: event `id` = cursor, `data` = envelope. MQTT: payload = envelope; acks are published with QoS 1 to `op/v1/acks/{deviceIdHash}`. Poll: each envelope in a response is validated on its own, and the cursor is persisted after processing. Message formats: `schemas/commands/`.

## S12.2 Envelope and verification

```jsonc
{ "v": 1, "id": "cmd-01JF…", "seq": 1234, "issuer": "sms.example.com",
  "type": "overlay.show", "issuedAt": "2026-12-18T09:59:58Z", "notBefore": null, "expiresAt": "2026-12-18T23:59:59Z",
  "target": { "all": false, "devices": ["…"], "users": [], "subscribers": [], "households": [], "groups": ["lco:LCO-4411"],
              "channels": [], "contents": [], "regions": ["IN-KA"], "platforms": [], "percent": 100 },
  "payload": { /* type-specific, e.g. an overlay command (§S7.3) */ },
  "ack": { "required": true, "levels": ["received", "executed"] },
  "sig": "<JWS compact, detached payload = JCS(envelope without sig)>" }
```

Verification order (normative):
1. **Schema** valid and `v` supported, else `6107 COMMAND_INVALID`.
2. **Signature:** JWS over `JCS(envelope without sig)`, `alg` ∈ {`EdDSA`, `ES256`}, `kid` in `security.trustedKeys` or the verified keyset and not revoked → else `6101`.
3. **Key authorisation** ([§S16.2](S16-security.md#s162-signing-keys)): the key's `op` claims list the purpose `command`, the envelope's `issuer`, the app's `tenantId`, and a type pattern that matches `type` → else `6101` with reason `key-not-authorised`. **Privileged types** — `player.*`, `device.*`, `config.*`, `logs.upload`, `diagnostics.set`, `parental.update`, `analytics.set`, and `emergency.alert` carrying `tuneTo` — match only patterns that name them explicitly (`player.tune`, `device.*`); `*` and other wildcards never grant them.
4. **Time:** `issuedAt ≤ now + maxClockSkewSec` and `expiresAt > now`, else `6102`. If `notBefore` is later than `now + maxClockSkewSec`, the command is persisted and held; it is acked `received` now and goes through steps 4–8 again when `notBefore` arrives.
5. **Ordering, per issuer:** the client keeps a durable ledger per issuer: `high`, the highest `seq` accepted so far, and the set of accepted `seq` values in `(high − 1024, high]`. A command is accepted when `seq > high − 1024` and its `seq` is not in the set; it is then recorded in the ledger **before** any side effect runs (at-most-once execution). A `seq` already in the set → `6103 COMMAND_REPLAYED`; a `seq` at or below `high − 1024` → `6102` with reason `outside-window`. There is no ID-based fallback.
6. **Target** matches the device (below), else acked `rejected` with reason `not-targeted` and dropped silently (no error event).
7. `type ∈ commands.allowedTypes`, else `6104`.
8. **Dispatch.**

A signature that is present is always verified, whatever the configuration says. A command held by `notBefore` is acked `received` once, when it is held, and enters the ledger when it is released.

**Targeting:** identity selectors (`all`, `devices`, `users`, `subscribers`, `households`, `groups`) are OR-ed; constraints (`channels`, `contents`, `regions`, `platforms`, `percent`) are AND-ed. Types `player.*`, `device.*` and `config.*` **always** require a valid signature, whatever the configuration says. Every rejection of a parseable envelope is acked with status `rejected` and the reason.

**Signature profile.** Configurations, commands and overlays are signed alike: a compact JWS with a detached, unencoded payload (RFC 7797: `b64: false`, `crit: ["b64"]`), the payload being the exact bytes (configurations) or `JCS(object without sig)` (commands, overlays). An overlay's own `sig` is ignored when it arrives inside an envelope; licence-piggyback overlays follow the in-band rule (key purpose `overlay`).

**Envelope details.** `target` and `payload` are required; `issuer` is 1–253 characters from `[A-Za-z0-9._:-]`; `seq` ≤ 2⁵³ − 1; `ack` defaults to `{required: false, levels: ["received"]}`, and negative acks are always sent for parseable envelopes. Every verification failure is acked `rejected`, including expiry on arrival (reason `expired`); status `expired` is for commands or overlays that expire after acceptance; `failed` is for handler failures, including an allowed type without a handler (reason `unsupported-type`, `6106`). The reason codes per verification step are tabulated in `schemas/commands/README.md`.

## S12.3 Command catalogue

| Type | Payload | Effect |
|---|---|---|
| `overlay.show` / `overlay.update` / `overlay.hide` / `overlay.clear` | overlay command / `{id, patch}` / `{id}` / `{layer?, kind?}` | [§S7](S07-overlays.md) |
| `message.mail` | `{id, subject, body, priority, expiresAt}` | stored in the inbox (`commands.getInbox()`, `markRead`, `delete`); badge in UI |
| `message.forced` | `{text, ackLabel, …}` | shorthand for a `forced-message` overlay |
| `emergency.alert` | `{text, severity, area, expiresAt, cap?, audio?, tuneTo?}` | emergency overlay; optional force-tune |
| `player.stop` / `player.reload` | `{reason, message?}` | stop with message / reload current source |
| `player.tune` | `{channelId \| url, force, returnAfterSec?}` | force-tune (e.g. emergency channel) |
| `device.block` / `device.unblock` | `{reason, message, until?}` | blacklisting: stop playback, persistent blocking screen until unblocked |
| `config.refresh` / `config.patch` | `{}` / `{patch (RFC 7396 merge patch), ttlSec}` | fetch remote config / temporary signed patch |
| `logs.upload` / `diagnostics.set` | `{since, until, level, ticket}` / `{logLevel, statsOverlay, durationMin}` | [§S11](S11-logging-and-diagnostics.md) |
| `markers.add` / `markers.update` / `markers.remove` / `markers.clear` | `{contentId \| channelId, markers[] \| ids[]}` | live playback-bar artifacts ([§S8](S08-timeline-markers-and-thumbnails.md)) |
| `analytics.flush` / `analytics.set` | `{}` / `{sampling…}` | flush queues / adjust sampling |
| `ads.break` | `{durationSec, vastUrl?}` | trigger a live client-side break where no SCTE-35 exists |
| `parental.update` | `{maxAllowedRating, pinReset}` | update parental policy |
| `ping` | `{}` | ack only |
| `x-<vendor>.<name>` | any | handled by `commands.registerHandler` |

An allowed type whose module a package does not have yet is acked `failed` with reason `unsupported-type` (`6106`). `message.forced` and `emergency.alert` use `payload.id` as the overlay id, else the envelope id.

Payload rules (normative; full definitions in `schemas/commands/command-payloads.schema.json`): `message.mail` — subject ≤ 128 characters, body ≤ 4 096, `lang`, priority 0–100; `message.forced` expands into a `forced-message` overlay; `emergency.alert` — `severity` uses CAP values, `area` is the CAP `areaDesc` (recorded, not drawn), `cap` holds the CAP XML (≤ 64 KiB), `audio {tone, url}`, `tuneTo {channelId | url, returnAfterSec}`; `player.tune` with `force` stops the viewer from changing channel until `returnAfterSec` has elapsed; `config.patch` is applied on top of layer 6 with the lock and guard rules of a signed remote layer and survives restarts until `ttlSec` ends; `diagnostics.set` needs at least one setting and `durationMin` ≤ 1 440; `markers.*` name exactly one of `contentId` and `channelId`, apply only while that content is loaded, and `markers.clear` removes only command-delivered markers; `ads.break` without `vastUrl` uses the `ads.schedule.breaks` entry with the same id; `overlay.update`, `overlay.hide` and `overlay.clear` reach only overlays that the same issuer sent over the command channel; `parental.update` removes the limit with `removeLimit: true`.

## S12.4 Acknowledgements

`POST commands.ackUrl` (reference backend path `/v1/acks`, BE-2) or over the WebSocket/MQTT connection, batched up to 20 as `{"acks":[…]}`, each `{"cmdId","issuer","seq","deviceId","status","reason","ts","details"}`, where `status ∈ received | executed | displayed | completed | rejected | expired | failed`. Acks are persisted and retried with the analytics backoff. An end-to-end vector sends a command through BE-2 and checks the ack arrives at `/v1/acks`. Acks go to `commands.ackUrl` when it is set, otherwise in WebSocket `ack` messages; one batch is in flight at a time, and a failed batch is retried after the larger of `min(300 s, 1 s·2ⁿ) × U(0.8, 1.2)` and `Retry-After`.
