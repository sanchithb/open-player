# schemas/commands/

Contracts of the command channel (EMM-class delivery, [plan.md](../../plan.md) §S12). Field names are camelCase, enum values kebab-case (§S1).

| Schema | Title | What it is |
|---|---|---|
| [`command-envelope`](command-envelope.schema.json) | `CommandEnvelope` | One command: header, target, payload, ack request, signature (§S12.2) |
| [`command-payloads`](command-payloads.schema.json) | `CommandPayloads` | One payload type per built-in command type (§S12.3); not sent on the wire |
| [`command-ack-batch`](command-ack-batch.schema.json) | `CommandAckBatch` | Body of `POST commands.ackUrl` (§S12.4) |
| [`command-poll-response`](command-poll-response.schema.json) | `CommandPollResponse` | Body of a poll response (§S12.1) |
| [`command-ws-message`](command-ws-message.schema.json) | `CommandWsMessage` | WebSocket messages in both directions (§S12.1) |

Related: the overlay command ([`../overlay/overlay-command.schema.json`](../overlay/overlay-command.schema.json)) is the `overlay.show` payload; the signing keys and their authorisation claims are in [`../security/keyset.schema.json`](../security/keyset.schema.json).

## Signatures

`sig` is a JWS compact serialisation (RFC 7515) with a **detached, unencoded payload** (RFC 7797):

- protected header: `{"alg": "EdDSA" | "ES256", "kid": "<key id>", "b64": false, "crit": ["b64"]}`;
- payload: the UTF-8 bytes of JCS (RFC 8785) of the envelope **without** its `sig` member;
- signing input: `ASCII(BASE64URL(UTF-8(header))) || "." || payload`;
- serialisation: `BASE64URL(header) + ".." + BASE64URL(signature)` (empty middle segment). Ed25519 signatures and ES256 signatures (r‖s, IEEE P1363) are 64 bytes.

Overlay commands carried in-band or in a license response use the same profile over JCS of the overlay command without its `sig` (§S7.3); inside an envelope the overlay's own `sig` is ignored because the envelope signature covers it.

The signed examples under `schemas/examples/command-envelope/` and `schemas/examples/overlay-command/s7-3-example.json` carry real signatures made with throwaway keys whose public halves are in [`../examples/keyset/three-keys.json`](../examples/keyset/three-keys.json) (`cmd-2026-1`, `ovl-2026-1`); the private halves are not kept in the repository. They verify cryptographically, but only some are *authorised* by that keyset: `cmd-2026-1` may sign `overlay.*`, `message.*`, `markers.*` and `ping` for issuer `sms.example.com` (the example of §S16.2), so for instance `player-stop.json` fails step 3 with `key-not-authorised`, as the privileged-type rule requires.

## Verification order (normative, §S12.2)

A client runs these steps for every envelope it receives, whatever the transport. An envelope is **parseable** when it is a JSON object whose `id`, `issuer` and `seq` have the types of this schema; every parseable envelope that fails a step is acked `rejected` with the reason shown (whatever its `ack` request says). An unparseable message is logged and counted, and cannot be acked.

| Step | Check | On failure: error | Ack status | `reason` |
|---|---|---|---|---|
| 1 | The envelope validates against `command-envelope` (including the payload type of its `type`) | `6107 COMMAND_INVALID` | `rejected` | `schema-invalid` |
| 1 | `v` is supported (1) | `6107` | `rejected` | `unsupported-version` |
| 2 | `sig` present when `commands.requireSignature` is true, and always for `player.*`, `device.*`, `config.*` | `6101 COMMAND_SIGNATURE_INVALID` | `rejected` | `signature-missing` |
| 2 | JWS well-formed per the profile above, `alg` ∈ {`EdDSA`, `ES256`}, signature verifies | `6101` | `rejected` | `signature-invalid` |
| 2 | `kid` is in `security.trustedKeys` or the verified keyset | `6101` | `rejected` | `key-unknown` |
| 2 | `kid` is not in `security.revokedKids` | `6101` | `rejected` | `key-revoked` |
| 2 | the key is valid now (`nbf` ≤ now < `exp`) | `6101` | `rejected` | `key-expired` |
| 3 | the key's `op` claims list purpose `command`, the envelope `issuer`, the app `tenantId` and a type pattern matching `type` (privileged rule below) | `6101` | `rejected` | `key-not-authorised` |
| 4 | `issuedAt` ≤ now + `commands.maxClockSkewSec` | `6102 COMMAND_EXPIRED` | `rejected` | `issued-in-future` |
| 4 | `expiresAt` > now | `6102` | `rejected` | `expired` |
| 4 | `notBefore` later than now + `maxClockSkewSec`: the command is **persisted and held**, acked `received` now, and runs steps 4–8 again when `notBefore` arrives | — | `received` | — |
| 5 | per-issuer ledger: `seq` not already accepted | `6103 COMMAND_REPLAYED` | `rejected` | `replayed` |
| 5 | per-issuer ledger: `seq` > `high` − 1024 | `6102` | `rejected` | `outside-window` |
| 6 | `target` matches the device | none (dropped silently) | `rejected` | `not-targeted` |
| 7 | `type` ∈ `commands.allowedTypes` | `6104 COMMAND_TYPE_NOT_ALLOWED` | `rejected` | `type-not-allowed` |
| 8 | dispatch: a handler exists for `type` | `6106 COMMAND_HANDLER_FAILED` | `failed` | `unsupported-type` |
| 8 | dispatch: the handler succeeds | `6106`, or the handler's own code | `failed` | `handler-failed`, or a type-specific reason (below) |

Step 5 keeps, per issuer, `high` (the highest accepted `seq`) and the set of accepted values in (`high` − 1024, `high`]; an accepted `seq` is recorded durably **before** any side effect (at-most-once execution). There is no ID-based fallback.

Type-specific failure reasons (status `failed` unless noted): `overlay-invalid` (6004), `fingerprint-too-short` (6006), `overlay-not-found` (`overlay.update`, `overlay.hide`), `config-invalid` (7001, `config.patch`), `no-source` (`player.reload` with nothing loaded), `no-ad-source` (`ads.break`). A command that passed verification but expired before it could take effect — held past `expiresAt`, or an overlay whose `timing.expiresAt` passed before display (6002) — is acked `expired` with reason `expired`.

### Targeting (step 6)

Identity selectors (`all`, `devices`, `users`, `subscribers`, `households`, `groups`) are OR-ed; constraints (`channels`, `contents`, `regions`, `platforms`, `percent`) are AND-ed with the result; an empty list does not constrain (common `Target`). `percent` uses the stable bucket of `sha256(deviceId + ":" + id)`. The envelope target is evaluated **on receipt**, `channels` and `contents` included; to make an overlay wait for a channel, put the constraint in the overlay command's own `target`, which is evaluated when each instance is due.

### Privileged types (step 3)

`player.*`, `device.*`, `config.*`, `logs.upload`, `diagnostics.set`, `parental.update`, `analytics.set`, and `emergency.alert` when its payload carries `tuneTo`, are matched only by a type pattern whose **first segment is literally the type's own** (`player.tune`, `device.*`, `logs.upload`, `emergency.alert`); `*` and any pattern starting with `*` never grant them. Patterns: `*` matches exactly one dot-separated segment; a final `*` matches one or more remaining segments; `*` alone matches every non-privileged type (`CommandTypePattern` in the keyset schema). Independently of keys, `player.*`, `device.*` and `config.*` always require a signature (step 2).

## Payload typing

`CommandEnvelope.payload` is generated as raw JSON (`x-codegen: json`); the envelope schema validates it with one `if`/`then` per built-in type, and implementations decode it with the generated payload type:

| `type` | Payload type | Privileged | Always signed | Positive ack levels |
|---|---|---|---|---|
| `overlay.show` | `OverlayCommand` | | | `received`, `displayed`, `completed` |
| `overlay.update` / `overlay.hide` / `overlay.clear` | `OverlayUpdatePayload` / `OverlayHidePayload` / `OverlayClearPayload` | | | `received`, `executed` |
| `message.mail` | `MessageMailPayload` | | | `received`, `executed` (stored), `displayed` (opened) |
| `message.forced` | `MessageForcedPayload` | | | `received`, `displayed`, `completed` (acknowledged) |
| `emergency.alert` | `EmergencyAlertPayload` | with `tuneTo` | | `received`, `displayed`, `completed` |
| `player.stop` / `player.reload` / `player.tune` | `PlayerStopPayload` / `PlayerReloadPayload` / `PlayerTunePayload` | yes | yes | `received`, `executed` |
| `device.block` / `device.unblock` | `DeviceBlockPayload` / `DeviceUnblockPayload` | yes | yes | `received`, `executed` |
| `config.refresh` / `config.patch` | `ConfigRefreshPayload` / `ConfigPatchPayload` | yes | yes | `received`, `executed` |
| `logs.upload` / `diagnostics.set` | `LogsUploadPayload` / `DiagnosticsSetPayload` | yes | | `received`, `executed` |
| `markers.add` / `.update` / `.remove` / `.clear` | `MarkersAddPayload` … `MarkersClearPayload` | | | `received`, `executed` |
| `analytics.flush` / `analytics.set` | `AnalyticsFlushPayload` / `AnalyticsSetPayload` | `analytics.set` | | `received`, `executed` |
| `ads.break` | `AdsBreakPayload` | | | `received`, `executed` |
| `parental.update` | `ParentalUpdatePayload` | yes | | `received`, `executed` |
| `ping` | `PingPayload` | | | `received` |
| `x-<vendor>.<name>` | any object, handled by `commands.registerHandler()` | per vendor | | per handler |

A type that matches `commands.allowedTypes` but has no handler (for example a type added by a later minor version) is acked `failed` with reason `unsupported-type`. Overlays created by `overlay.show`, `message.forced` and `emergency.alert` are addressed by (`issuer`, overlay `id`): `overlay.update`, `overlay.hide` and `overlay.clear` reach only overlays the same issuer delivered over the command channel.

## Cursors (§S12.1)

Cursors drive delivery only; `seq` drives ordering and replay protection. The client stores the last processed cursor **per transport endpoint** and persists it after the command(s) it covers have been processed.

| Transport | Cursor carriage | Payload |
|---|---|---|
| `websocket` | client sends it in `auth.cursor`; each server `command` message carries its own `cursor` | `CommandWsMessage` |
| `sse` | event `id` = cursor; the client reconnects with `Last-Event-ID` | each event (`event: command`) has `data` = one `CommandEnvelope` |
| `poll` | request header `X-OpenPlayer-Cursor`; response `cursor` covers every command of the response; `ETag`/`304` supported | `CommandPollResponse` |
| `mqtt` | none: MQTT 5 persistent session (expiry 1 day), QoS 1 | each message = one `CommandEnvelope` on `op/v1/d/{deviceIdHash}`, `op/v1/u/{userHash}`, `op/v1/g/{group}`, `op/v1/ch/{channelId}`, `op/v1/all` |
| `push` | none: a silent FCM/APNs/HMS message triggers an immediate poll | — |

A WebSocket `error` with code `cursor-unknown` makes the client delete its stored cursor and reconnect without one; the server then replays every command it retains, and the per-issuer ledger absorbs the duplicates, as it does for duplicates across transports.

## Acknowledgements (§S12.4)

- Acks are batched, at most 20 per batch (`CommandAckBatch`), persisted, and retried with the analytics backoff (`min(300 s, 1 s · 2ⁿ) × U(0.8, 1.2)`, honouring `Retry-After`) until the server accepts them.
- **HTTP:** `POST commands.ackUrl` (reference backend `/v1/acks`) with the batch; a `2xx` response accepts it.
- **WebSocket:** a `CommandWsAck` message with a `batchId` (UUIDv7); the server answers `acked` with the same `batchId`. A resent batch keeps its `batchId`.
- **MQTT:** the batch is published with QoS 1 to `op/v1/acks/{deviceIdHash}`; the PUBACK accepts it.
- Positive levels (`received`, `executed`, `displayed`, `completed`) are sent only when the envelope's `ack.required` is true and the level is in `ack.levels` (default `["received"]`). Negative statuses (`rejected`, `expired`, `failed`) are always sent for parseable envelopes. `displayed` and `completed` acks of repeating overlays carry `details.instance`.
- Every ack is also recorded as compliance evidence through the analytics events `command_received`, `command_rejected` and `command_executed` (§S10.3), which go only to compliance sinks.
