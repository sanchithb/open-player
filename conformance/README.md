# conformance/

The OpenPlayer conformance suite (plan.md §S19): vectors, the runner, the harness protocol, the Node reference agent, base configurations, capability matrices and the reference stream catalogue. Every package proves it implements Part III by running these vectors through its own conformance agent.

```
conformance/
├─ vectors/<area>/<id>.json      vectors (schema: schemas/conformance/conformance-vector.schema.json)
├─ configs/                      base configurations referenced by vectors ($ref)
├─ profiles/                     test-only compliance profiles injected with harness.profiles
├─ capabilities/<name>.json      capability matrices (schemas/conformance/capability-matrix.schema.json)
├─ streams.json                  reference streams (schemas/conformance/streams-catalogue.schema.json)
├─ expected/<platform>/<id>/     golden screenshots (none yet)
├─ runner/                       @openplayer/conformance-runner (op-conformance)
├─ agents/stub-node/             @openplayer/conformance-agent-stub (Node reference agent)
├─ agents/web/                   @openplayer/conformance-agent-web (browser agent for @openplayer/web, Playwright driver)
├─ scripts/e2e.mjs               runner + reference agent over every vector
├─ scripts/e2e-web.mjs           runner + media server + web agent in Chromium, Firefox and WebKit
├─ scripts/derive.mjs            prints the PRNG draws, layout arithmetic and buckets used by vectors
├─ Taskfile.yml                  build, test, e2e, run, agent, derive
└─ reports/                      run output (git-ignored)
```

The harness protocol is `schemas/conformance/harness-protocol.schema.json`; this README explains how the pieces fit and states every rule a vector author or an agent implementer needs.

## Running

Requirements: Node 22, pnpm 9.15.4, `pnpm install` at the root.

```sh
task -d conformance build        # tsc: packages/js/core, runner, stub agent
task -d conformance test         # unit tests (vitest)
task -d conformance e2e          # every vector against the Node reference agent
task -d conformance e2e:web      # every vector in Chromium, Firefox and WebKit through the web agent (see "Running the web agent")
task android:e2e:jvm             # every vector against the JVM reference agent (Kotlin port)
task apple:e2e                   # every vector against the Swift reference agent (Swift port, needs a Swift toolchain)
task apple:e2e:avfoundation      # every vector against the AVFoundation agent with real media (macOS; see "The AVFoundation agent")
node conformance/scripts/e2e.mjs --build --only overlay.layout.preset.001   # one vector, building first
```

Against any agent (a browser, an emulator, a TV in the lab):

```sh
node conformance/runner/dist/cli.js run --vectors "conformance/vectors/**/*.json" --port 7700 \
     --report conformance/reports/run.json --junit conformance/reports/run.junit.xml
# then start the agent with ws://<runner host>:7700/agent, for example:
node conformance/agents/stub-node/dist/main.js --runner ws://localhost:7700/agent
```

`op-conformance run` options: `--vectors <glob>` (repeatable), `--port 7700`, `--host 0.0.0.0`, `--tls-cert <pem> --tls-key <pem>` (serves `wss://`), `--agent-timeout <ms>` (wait for an agent, default 60000), `--rpc-timeout <ms>` (one request, default 30000), `--retries <n>` (re-runs of a vector that ended in `error`, default 1), `--only <id,id>`, `--report <json>`, `--junit <xml>`, `--matrix <file>` (force a capability matrix), `--repo <dir>`, `--quiet`, and for real media (§S19.3): `--media-origin <url>` (base URL of the local media server for `local:` URLs, default `http://127.0.0.1:8700`; it may end with a fault prefix `/fault/<spec>` that then applies to every vector), `--start-media-server` (runs `tools/test-streams/server.mjs` inside the runner at the host and port of `--media-origin`; port 0 picks a free port), `--media-root <dir>` (what that server serves at `/streams/`, default `conformance/streams/generated`). Exit code 0 only when every applicable vector passed; 1 when one failed or ended in error; 2 for usage or start-up problems.

## Verdicts and the pass rate (§S19.1)

| Verdict | When |
|---|---|
| `passed` | every step succeeded and every expectation held |
| `failed` | a step failed (unexpected rejection, timeout of a `waitFor`, failed `assert`) or an expectation did not hold; also when the agent lacks a capability that its matrix marks required, or one the matrix does not list |
| `not-applicable` | the agent lacks a capability its matrix marks optional for the vector's engine and active profiles, or the vector's `platforms` excludes the agent's platform |
| `error` | the vector is invalid (schema, `$ref`, unknown stream) or the harness failed (agent disconnected, RPC timeout); vectors ending in `error` are run again (`--retries`) |

Pass rate = `passed / (total − not-applicable)`. Without a capability matrix for the agent, missing capabilities are failures and the report says so. The JSON report lists, per vector, the verdict, reason, duration, attempts, failures (location, message, JSON-Pointer path, expected, actual) and skipped checks; the JUnit file maps `failed` → `<failure>`, `error` → `<error>`, `not-applicable` → `<skipped>`, one `<testsuite>` per area.

**Capability matrices.** `capabilities/<name>.json` lists, per engine and per compliance profile (`default` plus the profile IDs), the capabilities that are `required` and `optional`. The runner picks the matrix whose `platform` equals the agent's `platform` and whose `package` equals its `package`; otherwise the matrix of that platform without `package`. For a vector it uses the engine `harness.engine` (else the agent's first engine) and the lists of `default` plus every profile in the vector's `compliance.profiles`. `stub-node.json` is the matrix of the Node reference agent; `web.json` is a draft for `@openplayer/web`.

## How an agent connects (§S19.2)

1. The runner listens on `ws(s)://<host>:7700/agent`; the agent connects as a WebSocket client and then answers JSON-RPC 2.0 requests from the runner (one message per text frame, no batches).
2. The runner calls `agent.hello`; the result identifies the agent: `kind` (`product` or `reference`), `package`, `version`, `specVersion`, `platform` (a `PlatformId`), `family`, `formFactor`, `model`, `engines`, `capabilities`.
3. For each vector the runner calls `reset`, `events.subscribe {types: ["*"]}`, opens the vector's space on the command server, runs leading `mock`, `command` and `commandServer` steps, `player.create` (unless the first player step is a `create` step), the steps, then `capture.state`, `overlay.rects`, `capture.analytics`, `capture.requests`, `capture.acks` (capability `ackCapture`), `overlay.host` (capability `overlayDom`), and finally `player.destroy`.
4. The agent sends `event` notifications for every player event and `call.settled` for `player.call` requests sent with `await: false`. **An agent must send the notifications caused by a request before its response.**
5. Error codes: `-32601` method not found (also for optional methods the agent does not implement), `-32602` invalid params, `-32603` internal, `-32000` the API call or `create()` rejected (`data` = the error object of §S13.1), `-32001` no player, `-32002` player exists, `-32003` capability missing (`data.capability`), `-32004` not a public API method, `-32005` part of the API but not supported by this agent, `-32006` agent-side timeout.

**Capability names.** Harness: `scriptedEngine`, `virtualClock`, `seededRandom`, `fixedTextMetrics`, `netMock`, `screenshot`, `overlayRects`, `inputKeys`, `viewResize`, `netProfile`, `analyticsCapture`, `logCapture`, `ackCapture`, `stateCapture`, `tokenProviders`, `platformDefaults`, `profileInjection`, `errorMapping:<source>` (one per source of `schemas/errors/platform-mappings.json`), `realMedia` (the agent's real engines play the reference streams of the local media server in real time). Product: the §S5 engine flags (`managedStreaming`, `inbandEvents` …), `keySystem:<name>` (the key system plays the `cenc` reference streams), `encryptionScheme:<keySystem>.<scheme>` (it also decrypts that scheme, e.g. `encryptionScheme:clearkey.cbcs`), `overlayScope:<scope>`, `format:<format>` (the default engine choice, `playback.engine` `auto`, plays this delivery format of the reference streams: `dash`, `hls`, `progressive`), `engineFormat:<engine>.<format>` (that engine plays the format when `playback.engine` or `Source.engine` names it, e.g. `engineFormat:native.hls`). Reference agents list the real-media names as optional, so real-playback vectors are not-applicable there.

**Harness hooks** (`player.create.harness`): `seed`, `clock` (`virtual`/`real`), `now`, `deviceId`, `view {width, height, scaling}`, `fixedTextMetrics`, `engine: "scripted"`, `platformDefaults` (replaces layer 2), `tokenProviders` (`{name: {value | error, delayMs}}`), `profiles` (extra compliance profiles; test profiles use IDs starting with `test-`).

**Virtual clock.** With `clock: "virtual"` every timer of the player (state machine, overlay scheduler, token providers, mocked network delays, request timeouts) runs on a clock that moves only with `clock.advance`. Work that becomes due at the current instant — an overlay shown by the API, the first fingerprint instance at the first frame — runs during the next `clock.advance`, so vectors use `{"advanceMs": 0}` to let it happen. `clock.advance` fires due timers in time order, ties in scheduling order, and answers after the resulting events were sent. `harness.now` is the virtual wall-clock start.

**Scripted engine.** With `harness.engine: "scripted"` the engine adapter only records the commands it receives (load, play, pause, seek, recover, unload) and emits what `engine.emit` injects (`HarnessEngineEvent`: the normalised events of §S5 tagged by `type`). Each injected event carries the generation of the current `load()` unless it names one (§S3 rule 14). Rules used by the reference agent: `loading → ready` needs both `manifestloaded` and `tracks`; the natural video size for `videoContentRect` is `variantchange.to.width × height` once the first frame was shown; a `drm` event of kind `challenge` makes the player build and send a license request from `drm.keySystems.<keySystem>` (§S6.4).

**Real media (§S19.3).** A `local:/<path>` string anywhere in a vector's `source`, `config`, `configOverrides`, `host`, call arguments, create overrides, steps and expectations (not `notes`) is resolved by the runner to `<media base URL><path>` with `resolveCatalogueUrl` of `tools/test-streams/lib/catalogue.mjs`; `source: "stream:<id>"` gives such a URL for the catalogue's available streams. Faults of the media server are selected in the path: `local:/fault/status=404/streams/dash-clear-vod/manifest.mpd` (the server keeps the prefix for every URL the manifest references, so `match=` and `times=` pick the requests that fail). Each vector gets its own URL space: the runner puts every resolved `local:` URL under `/fault/id=<vector id>`, merging any fault prefix of the base or the path into that one prefix (`…/fault/id=<vector id>;status=404/streams/…`), so no browser cache serves one vector's media to the next; `id` alone applies no fault (`faultApplied: false`). Write `urlPattern`s that match the end of the path. Before each vector the runner clears the server's request log and fault counters (`DELETE /_log`); after it, the `requests` captures are the agent's `capture.requests` (requests through the player's network service) plus the server's log (`GET /_log`, every request the device sent to the media server, engine segment requests included; a request both report counts once). Log entries carry the absolute URL, the headers, the body, `status` (0 for a connection reset, null while unfinished), `purpose` (manifest, init, segment, media, license, key, thumbnail, other, from the path), `mono` (ms since the vector started, runner clock), `fault`, `faultApplied` and `via: "media-server"`. An applicable vector with `local:` URLs ends in `error` when the media server is not reachable.

**Network mock.** `net.mock {routes}` appends routes `{match: {method?, url | urlPattern}, respond: {status, headers, body | json | bodyBase64, delayMs, networkError}, times?}`; the first route that matches and has uses left answers; a request no route answers fails with a network error. `capture.requests` returns what the player sent (method, URL, headers, body, purpose, time, status); requests stopped by 7004/7009 are not sent and therefore not captured.

## Writing a vector

```json
{
  "$schema": "https://openplayer.dev/schemas/conformance-vector/v1.json",
  "id": "playback.lifecycle.autoplay-off.001",
  "title": "playback.autoplay off: load() resolves at ready and the player stays in ready",
  "spec": ["S3"], "specVersion": "1.0", "tiers": [1, 2], "platforms": "all",
  "requires": ["scriptedEngine", "virtualClock", "stateCapture"],
  "clock": "virtual",
  "harness": { "engine": "scripted", "now": "2026-12-18T10:00:00.000Z" },
  "config": { "$ref": "configs/base.json", "playback": { "autoplay": false } },
  "source": { "url": "https://media.example.com/vod/bbb/manifest.mpd", "type": "dash", "contentId": "bbb" },
  "steps": [
    { "call": "load", "await": false, "saveAs": "load1" },
    { "emit": [{ "type": "manifestloaded", "durationSec": 596.48 }, { "type": "tracks" }] },
    { "waitFor": { "call": "load1" } },
    { "advanceMs": 5000 }
  ],
  "expect": {
    "results": [{ "pointer": "/load1/status", "match": "fulfilled" }],
    "state": { "state": "ready", "isStarting": false },
    "errors": []
  },
  "notes": ["Derivation of every expected value …"]
}
```

Rules:

- **File and id.** `vectors/<area>/<id>.json`; `id` is `<area>.<topic>[.<sub>].<nnn>` and its first segment is the folder. Areas: those of §S19.1 plus `config` (configuration layering and macros). IDs are never reused.
- **Expected values are derived from the spec**, not copied from an implementation: `notes` shows the derivation (draws of the reference generator, layout arithmetic, bucket values, layer precedence). `node conformance/scripts/derive.mjs` recomputes the seeded and bucketed values from the spec formulas without `@openplayer/core`.
- **Seeds.** Any vector that depends on random values sets `seed` (and `fixedTextMetrics` for text boxes); without a seed the agent uses its CSPRNG.
- **Config.** `config.$ref` names `configs/<file>.json` (resolved recursively, relative to `conformance/`); the other members of `config` are merged over it with the §S4.2 rules (objects deep-merge; scalars, `null` and arrays replace; keyed arrays merge by `id` with `{"id": x, "$delete": true}`). The runner does not validate the result: invalid configurations are legitimate input. `configOverrides` is layer 8; `host` is the `HostContext`.
- **Source.** `"stream:<id>"` (from `streams.json`; a planned stream is usable only with the scripted engine, which receives a placeholder URL) or an inline `Source`. `{"call": "load"}` without `args` loads it.
- **Keep vectors independent of a platform's own defaults**: use keys platform defaults do not set, inject layer 2 with `harness.platformDefaults` when a vector is about layer 2, and match platform-specific values (`device.platform`, `device.model`) with patterns.

### Steps

Each step is an object whose naming member selects the kind; every step may carry `comment`.

| Step | Members | Effect |
|---|---|---|
| `call` | `call`, `args`, `await` (default true), `saveAs`, `expectError` (code or `true`), `timeoutMs` (10000) | `player.call`. With `await: false` the call continues in the background: its outcome is saved when `call.settled` arrives, `waitFor {call}` waits for it, and `expectError` is checked then; without `expectError` a deferred rejection is only saved. With `await: true` an unexpected rejection fails the vector. In `args`, an object `{"$result": "<JSON Pointer>"}` (that member only) is replaced by the value at the pointer in the results map, e.g. `{"$result": "/tt/value/0/id"}` after `{"call": "getTextTracks", "saveAs": "tt"}` (track IDs are assigned by engines); a pointer that does not resolve fails the step. |
| `waitFor` | `waitFor {event, match}` / `{state}` / `{analytics, match, data}` / `{call}` / `{ack, source?, count?}`, `timeoutMs` (5000) | Waits in real time. `event` consumes the next matching event after the one consumed by the previous `waitFor` (earlier events of the vector count). `state` polls `capture.state`; `analytics` polls `capture.analytics` every 50 ms; `call` waits for a deferred call; `ack` waits until `count` (default 1) acknowledgements matching the matcher reached the command server (`source: server`, default) or were captured by the agent (`source: agent`, `capture.acks`). The virtual clock does not move while waiting. |
| `advanceMs` | number | `clock.advance` (virtual clock only). |
| `sleepMs` | integer | Real-time pause in the runner. |
| `screenshot` | `screenshot` (name), `region` (`video`/`screen`) | Captures a PNG into `reports/artifacts/<id>/` (or the `artifactsDir` given to `run()`; `e2e-web.mjs` uses one folder per browser); skipped and reported as skipped without the `screenshot` capability, and when the agent answers `-32005` because it cannot capture this view (a browser agent running the scripted engine has no rendered video region); the comparison in `expect.screenshots` is then skipped too and rectangles are what is checked (§S19.4). |
| `key` | `HarnessKey` | `input.key`. |
| `resize` | `{width, height}` | `view.resize`; layout is recomputed. |
| `emit` | engine event or list | `engine.emit` (scripted engine). |
| `mock` | routes | `net.mock`; leading `mock` steps run before `player.create`. |
| `configure` | patch, `saveAs` | `config.configure(patch)`; the `ConfigureResult` is saved. |
| `assert` | expectations | Evaluates expectations now (events so far, current captures). |
| `create` | `{config?, configOverrides?, host?}`, `saveAs`, `expectError` | Explicit `player.create`; replaces the automatic one when it is the first player step. |
| `destroy` | `true` | `player.destroy` (harness). |
| `reset` | `true` | `reset`, then the runner subscribes again. |
| `mapError` | `HarnessErrorsMapParams`, `saveAs` | `errors.map`; `{error, via, rule}` is saved. |
| `command` | `command` (envelope members) or `raw` (text), `via` (`websocket`/`sse`/`poll`), `sign`, `omit`, `saveAs` | Pushes one command through the command server (below). |
| `commandServer` | `{disconnect?, refuse?, error?, acks?, ackConfirm?, pong?}` | Changes the command server's behaviour from now on. |
| `background` | boolean | `app.lifecycle`: the app goes to the background (`true`) or returns (§S7.7 rule 10). |
| `tamper` | `{action}` | `overlay.tamper` (§S7.12, capability `overlayTamper`). |
| `overlayInput` | `{id, action, input?}`, `saveAs` | `overlay.input`: a viewer acknowledges or dismisses an overlay; `{applied}` is saved. |
| `surface` | `{surface, on}` | `overlay.surface`: playback enters or leaves system PiP, native fullscreen or a remote-playback receiver (§S7.15). |

The results map holds `{<saveAs>: {status: "fulfilled" | "rejected" | "pending", value?, error?}}`.

### Expectations

| Member | Checks |
|---|---|
| `events` | One or more `{mode, items, types?, absent?}`. The observed events are filtered to the types of `items` (or `types`). `exact`: same length, item *i* matches event *i*. `subsequence`: items match in order, not necessarily adjacent (earliest match). `set`: same multiset, any order. `absent`: no observed event matches. Items are a type name or `{type, match}`. |
| `analytics` | `[{event, match?, data?, sink?, count?}]` against the captured records: `match` applies to the whole `AnalyticsEvent`, `data` to its `data` member (for `overlay_displayed`: the proof of §S7.13). `count` is exact; without it at least one record must match. |
| `requests` | `[{method?, url | urlPattern, headers?, body?, count?, absent?}]`; header names are case-insensitive, `null` means the header must be absent. |
| `results` | `[{pointer, match} | {pointer, absent: true}]`, JSON Pointers into the results map. |
| `state` | matcher for `capture.state` (`state`, `context`, `isStarting`, `position`, `generation`). |
| `rects` | `{tol (0.01), mode (exact / contains), items}` against `overlay.rects` (layer order, then id, then instance); plain numbers for x, y, w, h use `tol` (1 % of the reference box, §S19.4). |
| `errors` | the codes of all `error` and `warning` events: an array is the exact multiset (`[]` = none); `{includes, excludes}` otherwise. Rejected API calls are not events — check them with `expectError`/`results`. |
| `acks` | `[{match, source?, count?, absent?, order?}]`: acknowledgements (§S12.4) captured by the agent (`source: agent`, default; `capture.acks`, in queue order) or received by the command server (`source: server`, in arrival order, each with `via` `http` or `websocket` and the `batchId`). `count` is exact, `absent` forbids a match, `order` lists the statuses of the matching acks in order (`status` or `status:reason`). |
| `overlayHost` | matcher for the `overlay.host` description (capability `overlayDom`, below). |
| `screenshots` | `{name: {ssimMin}}`: SSIM of the luma channel against `expected/<platform>/<id>/<name>.png`. |

Every captured analytics event of the overlay and command catalogue (`overlay_displayed`, `overlay_hidden`, `overlay_ack`, `overlay_tamper`, `command_received`, `command_rejected`, `command_executed`, `rating_card_shown`, `device_blocked`) must also validate against `AnalyticsEvent` of `schemas/analytics/analytics-batch.schema.json`; a record that does not fails the vector.

### Command server and test signing

The runner serves one URL space per vector on its own port (`runner/src/commands.ts`), so command vectors run end to end on every agent that reaches the runner:

| Placeholder | Endpoint | Behaviour |
|---|---|---|
| `cmd:ws` | `ws://<runner>/cmd/<vector id>/ws` | WebSocket, subprotocol `openplayer.cmd.v1` (§S12.1): expects `auth` within 5 s (else `error auth-timeout`), replays the commands after its `cursor` (`cursor-unknown` for a cursor it never issued), answers `ping` with `pong` and `ack` batches with `acked`. |
| `cmd:sse` | `…/sse` | `text/event-stream`; event `command` with `id` = cursor; `Last-Event-ID` resumes. |
| `cmd:poll` | `…/poll` | `{commands, cursor}` after `X-OpenPlayer-Cursor`; `ETag` `"c<n>"`, `304` for `If-None-Match` without news. |
| `cmd:acks` | `…/acks` | `POST {acks}`; answers 200 unless `commandServer.acks` lists other answers (`{status, retryAfterSec?, times?}`, the last repeats). |
| `cmd:keyset` | `…/keyset.jws` | The vector's keyset (`commandServer.keyset`: `{keys: [{kid, op, nbf?, exp?}], iat?, signedBy?}`), signed by the test root key; default: `test-cmd-2026` for commands of issuer `sms.test` (every type, privileged included) and `test-ovl-2026` for overlays, both for tenant `conformance`. |

The strings `cmd:ws`, `cmd:sse`, `cmd:poll`, `cmd:acks` and `cmd:keyset` are replaced anywhere in the vector (`configs/commands.json` uses them). Cursors are `c<n>`, `n` counting the vector's `command` steps; a transport delivers only the commands pushed on it (`via`; default: the type of the first `commands.transports` entry). A `command` step fills absent envelope members — `v` 1, `id` `cmd-<n>`, `seq` 1000 + n, `issuer` `sms.test`, `issuedAt` `harness.now`, `expiresAt` + 24 h, `target {all: true}`, `payload {}`, `ack {required: true, levels: [received, executed, displayed, completed]}` —, removes the members in `omit`, and signs JCS(envelope without `sig`) as a detached, unencoded JWS (§S12.2) with `sign` (a test kid, default `test-cmd-2026`; `false`: unsigned; `{kid, corrupt: true}`: a signature that does not verify). `raw` sends text as it is. `command` and `commandServer` steps before the first player step run before `player.create`. The server logs every request and WebSocket message (method `WS`, body the message); the log joins `capture.requests` for the `requests` expectation.

Values in `emit` payloads, `call` arguments and `command` envelopes may use transforms, applied innermost first: `{"$signed": <object>, "kid": "test-ovl-2026", "corrupt"?: true}` (the object plus `sig`), `{"$base64": v}` (UTF-8 text of a string, or of v's JSON), `{"$base64url": v}`, `{"$json": v}` (JSON text, e.g. an ID3 TXXX value) and `{"$cbor64": v}` (base64 of v's CBOR encoding). The test keys are the published ones of `fixtures/keys/` (TEST ONLY); `configs/commands.json` (command channel over poll, ackUrl, keyset, trusted root) and `configs/inband.json` (keyset and trusted root for in-band signatures) are the base configurations.

### Overlay methods and capabilities

| Method | Capability | Agent behaviour |
|---|---|---|
| `capture.acks` | `ackCapture` | Every acknowledgement the player queued (`PlayerHooks.onAck`), in order. |
| `overlay.host` | `overlayDom` | The DOM overlay host's `describe()`: `{scope, attached, parent, shadow, position, zIndex, allInitial, blackout, pseudoFullscreen, pipDisabled, remotePlaybackDisabled, reducedMotion, instances}`, instances by z (bottom first) with `{key, id, instance, kind, layer, z, rect, clientRect, text, lines, color, textAlpha, backgroundAlpha, fontPx, outline, shadow, image, sprite, qr, button, dismiss, modal, motion, visible, ariaHidden, role, ariaLive, ratingStyle}`. |
| `overlay.input` | `overlayInput` | The viewer acknowledges (`requireAck`, forced messages) or dismisses (`dismissible`) the newest visible instance; `{applied}`. |
| `overlay.tamper` | `overlayTamper` | Web agent: `remove-host` and `hide-host` (`display: none` on the host element), which the host repairs at the next check; `hide-ancestor` (`display: none`), `transparent-ancestor` (opacity 0.05) and `shrink-ancestor` (`transform: scale(0.3)`) on the host's parent, and `cover` (a full-viewport element at z-index 2147483647), which last until `clear`. A mutation of the host or its ancestors' attributes triggers a check at once; other changes (a new element in body) are seen at the next 500 ms check. |
| `overlay.surface` | `overlaySurface` | Reports entering or leaving an unrenderable surface to the player (§S7.15), as the page's video events would. |
| `app.lifecycle` | `appLifecycle` | The app goes to the background or returns (the page's `visibilitychange`). |

Product capabilities: `overlayScheduler` (overlay model, validation and scheduler), `inbandOverlays` (in-band overlays from engine metadata), `commandChannel` (§S12 and the keyset of §S16.2) and `commandTransport:<websocket|sse|poll>`. All of these are optional in every capability matrix: the JVM and Android agents report the overlay and command vectors not-applicable. The test plugin `test-command-handlers` (`options: {echo: [types], fail: [types]}`) registers vendor handlers (`x-<vendor>.<name>`) that answer `{echo: payload}` or throw.

### Matching (`ConformanceMatcher`)

1. `"*"` matches any present value, `null` included (`{"$exact": "*"}` is the literal).
2. `{"approx": n, "tol": t}` matches a number within `t`.
3. An object whose members all start with `$` is an operator object; all operators must hold: `$regex` (ECMAScript, search semantics), `$absent` (`true`: the member is missing), `$type` (`string`, `number`, `integer`, `boolean`, `null`, `array`, `object`), `$gt`/`$gte`/`$lt`/`$lte`, `$len` (a matcher for the length), `$oneOf`, `$not`, `$contains` (an array element matches), `$exact` (deep equality, no subset rule), `$sameAs` (a JSON Pointer into the saved results, the document `expect.results` pointers address: the actual value must deeply equal the value there — for values that differ per run, such as session IDs).
4. Any other object matches with subset semantics: listed members must match, others are ignored.
5. Arrays match element by element and must have the same length.
6. Strings, booleans and `null` match by equality, numbers by numeric equality.

Failures report the JSON Pointer of the first mismatching value, the expected and the actual value.

## Running the web agent

`agents/web` (`@openplayer/conformance-agent-web`) is the conformance agent of `@openplayer/web` (§S19.2 "Per platform": Playwright drives it in Chromium, Firefox and WebKit). It is a page, bundled with esbuild into `agents/web/dist/` (`agent.js`, `index.html`), that embeds the product package with its two engines (`@openplayer/engine-shaka` first, then `@openplayer/engine-native`), connects to the runner as `?runner=ws://<runner>:<port>/agent` and answers the harness protocol with players built by `@openplayer/web/harness` (the package's own services, bundled resources and page behaviour, plus the harness hooks). `agent.hello` reports kind `product`, package `@openplayer/web`, platform `web`, form factor from the user agent, model `<browser> <version>` (the Playwright browser name when a driver opened the page), engines `["shaka", "native", "scripted"]`, and capabilities measured in the page: every harness capability below, `errorMapping:<source>` for the bundled mapping table, `screenshot` when the driver is attached, `realMedia`, `format:*` and `engineFormat:*` from `MediaSource.isTypeSupported()` (Shaka) and `canPlayType()` (native) for H.264/AAC, `keySystem:clearkey`, `encryptionScheme:clearkey.cbcs` (a second EME request with `encryptionScheme: "cbcs"`, counted only when `getConfiguration()` confirms the scheme) and `keySystem:hls-aes-128` (EME and the local key fixture), `testPlugins` (the agent registers the test plugins `test-drm-filters`, which the scripted DRM-filter vectors configure through `plugins` with the options `types`, `requestHeaders`, `responseBodyBase64` and `responseHeaders`, and `test-command-handlers`; the Node and JVM agents register `test-drm-filters` too), the overlay and command capabilities, and the §S5 flags of the Shaka engine. The runner selects `capabilities/web.json`.

```sh
task conformance:web:browsers                       # once: Playwright's chromium, firefox and webkit (CI adds --with-deps)
task conformance:e2e:web                            # build, bundle, then every vector in the three browsers (BROWSERS=chromium,firefox)
node conformance/scripts/e2e-web.mjs --browsers firefox --only playback.seek.dash-vod.001 --verbose   # one vector, built already
```

`scripts/e2e-web.mjs [--build] [--browsers chromium,firefox,webkit] [--vectors <glob>] [--only <id,id>] [--reports <dir>] [--headed] [--channel chrome] [--verbose] [--no-generate]` generates the reference streams when `streams/generated/manifest.json` is missing (FFmpeg with libx264), then per browser, one after another: starts the runner with the media server embedded (free ports), starts the driver, and writes `<reports>/web-<browser>.json`, `.junit.xml` and screenshots under `artifacts-<browser>/`, plus `web-summary.json`. It also checks a capability floor per browser (Chromium and Firefox must report `format:dash` and `format:hls`, every browser `realMedia`, `format:progressive`, `screenshot` and the overlay and command capabilities), because `web.json` keeps the MSE formats optional for WebKit builds without MediaSource. Exit code 0 only when every applicable vector passed in every browser.

By hand, against a runner that waits for any agent (a browser on another machine, real Safari, Edge):

```sh
task conformance:web:build                                                # packages, runner and the agent bundle
node tools/test-streams/server.mjs --host 0.0.0.0 --port 8700             # media server, reachable from the LAN
node conformance/runner/dist/cli.js run --port 7700 --media-origin http://<LAN address>:8700 --report conformance/reports/run.json
node conformance/agents/web/driver.mjs --runner ws://127.0.0.1:7700/agent --browser webkit --media-origin http://<LAN address>:8700 [--headed]
# or serve conformance/agents/web/dist and open index.html?runner=ws://<runner>:7700/agent&media=http://<LAN address>:8700 in that browser
```

On one machine `--start-media-server` (runner) replaces the separate server; the default origin `http://127.0.0.1:8700` then suits a local browser.

`driver.mjs` serves `dist/` on 127.0.0.1, launches one browser headless (Chromium with `--autoplay-policy=no-user-gesture-required`, Firefox with autoplay allowed; vectors use `playback.muted: true` anyway), opens the page, exposes `__opScreenshot(region)` (Playwright screenshot of `#player` for `video`, of the page for `screen`) and exits 0 when the runner ends the session it opened (1: page error, crash, timeout; 2: no bundle or browser).

Agent behaviour:

- `player.create`: `harness.engine: "scripted"` gives the shared ScriptedEngine with a settable display (no media element), exactly as in the Node reference agent, so every G0 vector also runs in browsers; the DOM overlay host of `@openplayer/web` still draws in `#player` (sized to `harness.view`, and resized by `view.resize`), so overlays are rendered, tamper-checked and described by `overlay.host`. The driver's viewport is 1920×1200, so every scripted view up to that size lies inside it (the host's viewport check, §S7.12). Otherwise the player gets the real engines and a `<video>` in `#player`, sized by `harness.view` (default 640×360; `view.scaling` sets `object-fit`). Every other hook (`seed`, `clock`, `now`, `deviceId`, `fixedTextMetrics`, `platformDefaults`, `tokenProviders`, `profiles`) is passed to `createHarnessPlayer`. With a virtual clock, media still plays in real time (§S19.2).
- The players' network service answers `net.mock` routes; a request no route answers goes to the real network only when its origin is the media server (`?media=`, set by the driver) or it is a request for the runner's command server (a loopback `/cmd/…` URL), otherwise it fails with a network error as in the reference agent. Command transports use the browser's `WebSocket` and streaming `fetch` (the `auth` message carries the token; browsers cannot set WebSocket headers). Engine requests (Shaka's networking engine, the media element) bypass this service: the runner sees them in the media server's log.
- `view.resize` resizes `#player` for real media (the package's ResizeObserver reports it), the settable display otherwise. `reset` destroys the player, clears captures, mocks and the package's storage (IndexedDB `openplayer`, Web Storage). `screenshot {region: video}` answers `-32005` without a rendered player view (scripted engine). `capture.acks`, `overlay.host`, `overlay.input`, `overlay.tamper`, `overlay.surface` and `app.lifecycle` are described in "Overlay methods and capabilities"; `input.key` and `net.profile` answer `-32601`.
- `errors.map` runs the bundled `platform-mappings.json` (every source).

## The Node reference agent

`agents/stub-node` (`@openplayer/conformance-agent-stub`) is a `kind: "reference"` agent: it reports platform `web`, family `web`, form factor `desktop`, model `node-stub`, engines `["scripted"]`, and is matched to `capabilities/stub-node.json` by its package name. It drives the core player facade (`createPlayer` from `@openplayer/core`, with the shared `ScriptedEngine` of `@openplayer/core/testing`) on Node services: SHA-256, random bytes and signature checks from `node:crypto`, Ajv for configuration validation (`format` is an annotation, §S1 "Schema validation"), the mocked network service (`MockHttp`), and the virtual or real clock. What stays in the agent is the harness: mapping `player.call` names onto the API, `engine.emit`, `clock.advance`, captures and the JSON-RPC layer. It loads `schemas/config.schema.json` (layer 1 and `x-apply`), `schemas/profiles/*.json`, `schemas/errors/catalogue.json` and `schemas/errors/platform-mappings.json`; a missing file degrades the agent with a warning on stderr instead of failing.

Implemented: configuration layers 1–9 with `extends` (`https://` through the network mock, `bundle://` from `conformance/bundle/`) and remote configuration (§S4.3; the agent holds no trusted keys, so a remote document is applied only with `remote.signature.required: false`, as an unsigned layer), locks, guards (config and runtime targets), `configure()`, macros in remote-config and license requests, the state machine of §S3, the overlay scheduler (§S7.3–§S7.8, proofs of §S7.13; there is no drawing host, so tamper checks never run and proofs report `verification {samples: 0, failed: 0, topmost: null}`), in-band overlays from `engine.emit` metadata, the command channel over the runner's command server (WebSocket through `ws`, SSE and polling through `fetch`; requests to loopback `/cmd/…` URLs bypass the network mock), `capture.acks`, `overlay.input`, `overlay.surface`, `app.lifecycle`, error objects and `errors.map`. Storage is shared by the players of one vector and cleared by `reset`, so persisted acks, overlays and device blocks reach the next player. Not implemented (answered `-32601`/`-32005`): screenshots, key input, network shaping, `overlay.host` and `overlay.tamper` (no DOM), analytics sinks other than the capture sink, real media.

**Player events emitted** (payloads): `statechange {from, to}`, `loadstart {source}`, `loaded {durationSec, isLive, tracks}`, `play {intent}`, `firstframe {startupMs}`, `buffering {cause}`, `bufferingend {durationMs, cause}`, `playing`, `pause {reason}`, `seeking {from, to, method}`, `seeked {position, latencyMs}`, `timeupdate {position}`, `ended`, `unloaded`, `destroyed`, `error` / `warning` (the error object of §S13.1), `stall:recovery {step, attempt}`, `stall:recovered {step, attempts}`, `config:updated {applied, deferred}`, `config:error {code, reason, rejected}`, `overlay:shown {id, instance, kind, layer, source, rect}`, `overlay:moved` (same payload), `overlay:hidden {id, instance, kind, reason}`, `overlay:ack {id, instance, input, responseMs}`, `overlay:tamper {id, instance, kind, check, action, tamperCount}`, `command:received {id, issuer, seq, type, transport}`, `command:rejected {reason, code, id, issuer, seq, type, transport}`, `drm:licenserequest {keySystem}`, `drm:licenseresponse {latencyMs, status}`, `resize {width, height}`.

**Event order for one transition**: first the events describing what ended (`firstframe`, `bufferingend`, `seeked`, `stall:recovered`), then `statechange`, then the events describing what began (`loadstart`, `loaded`, `buffering`, `playing`, `pause`, `seeking`, `ended`, `unloaded`, `destroyed`, `error`). `play {intent}` is emitted when a play intent is registered (a `play()` call, or autoplay at `load()`).

## The JVM reference agent

`packages/android/conformance-agent-jvm` (`dev.openplayer:conformance-agent-jvm`, JDK 17) is the `kind: "reference"` agent of the Kotlin port: a plain-JVM application on `packages/android/core` (`dev.openplayer.core`, no Android dependencies), which ports the reference modules of `@openplayer/core` (configuration layers and locks, macros, overrides and experiments, guards, the §S3 state machine, overlay layout and scheduler, errors and mapping, the §S1 test generator). It reports platform `android`, family `android`, form factor `mobile`, model `jvm-reference`, engines `["scripted"]`, and is matched to `capabilities/jvm-reference.json`, where real media and the formats are optional, so real-playback vectors are `not-applicable`. It reports `android` rather than `androidtv` because the `in-trai-sch3` profile adds a runtime guard on Android TV that needs the `system` overlay scope, which a reference agent cannot obtain.

```sh
node conformance/scripts/e2e-jvm.mjs                          # every vector; rebuilds the agent incrementally (Gradle skips unchanged sources)
node conformance/scripts/e2e-jvm.mjs --only errors.api.rejection-session.001 --verbose
task android:e2e:jvm                                          # the same through go-task; task android:test runs the Kotlin unit tests
```

The script writes `conformance/reports/jvm.json` and exits with the runner's code. `--build` also rebuilds the runner; `--no-build` uses what is built and fails when something is missing. The agent connects with `java.net.http` WebSockets (`--runner ws://host:port/agent`, `--schemas <dir>`, `--once`, `--verbose`) and reconnects with backoff. Its harness logic lives in `:conformance-harness`, shared with the Android agent below; the JVM agent adds only the `java.net.http` transport and a JVM `AgentPlatform`. It mirrors the Node agent's behaviour, including JavaScript's ordering: each player runs on a single-threaded event loop, state-machine calls return `Deferred`s that settle like promises, and coroutines start undispatched so they run synchronously up to their first suspension. It drives the Kotlin player facade (`dev.openplayer.core.player`, a port of the TypeScript facade); over the vectors both agents run, its harness messages match the Node agent's apart from `device.platform` and the retry-timing jitter of licence retries. Not implemented yet: configuration schema validation (the `ConfigValidator` hook exists; no vector depends on it), real media (the Android agent has it), screenshots, key input, network shaping, the WEB-3 overlay scheduler rules and the command channel (their vectors are not-applicable: the capabilities are optional in `jvm-reference.json` and `android-media3.json`).

## The Swift reference agent

`packages/apple` (SwiftPM; Swift 6.2 or later) holds the `kind: "reference"` agent of the Swift port: the executable `openplayer-conformance-agent` runs `OpenPlayerCore` (the Swift port of `@openplayer/core`, without AVFoundation) with the scripted engine through the harness target `OpenPlayerConformanceHarness`. It reports platform `ios`, family `apple`, form factor `mobile`, model `swift-reference`, engines `["scripted"]`, and is matched to `capabilities/swift-reference.json`, which makes the same capabilities optional as `jvm-reference.json`. It connects with Foundation's `URLSessionWebSocketTask` and runs on Windows, Linux and macOS; over the vectors it shares with the JVM agent, its harness messages match apart from `device.platform` and the licence-retry jitter.

```sh
task apple:e2e                                                # builds the agent (SwiftPM skips unchanged sources), runs every vector
node conformance/scripts/e2e-swift.mjs --only errors.api.rejection-session.001 --verbose
task apple:test                                               # the Swift unit tests
```

The script needs `swift` on PATH; on Windows it also finds the per-user install of the swift.org toolchain (`%LOCALAPPDATA%\Programs\Swift`) and sets `PATH` and `SDKROOT` for it. `task apple:e2e` writes `conformance/reports/swift.json` and `swift.junit.xml`; options: `--vectors <glob>`, `--only <id,id>`, `--report <json>`, `--junit <xml>`, `--port <n>` (runner port, default a free one), `--configuration debug|release`, `--swift <path>` (or `SWIFT`), `--build` (also rebuilds the runner), `--no-build`, `--verbose`. The product agent with the AVPlayer engine is described next.

## The AVFoundation agent

`packages/apple` also holds the conformance agent of the Apple product package (`OpenPlayerKit`: `OpenPlayerCore` with the AVPlayer engine of `OpenPlayerAVFoundation`, APPLE-1): the executable `openplayer-conformance-agent-avfoundation`, macOS only. It shares the harness target with the Swift reference agent and adds the AVPlayer engine, an AppKit window and the media origin. It reports kind `product`, package `OpenPlayer/OpenPlayerKit`, platform `macos`, family `apple`, form factor `desktop`, the Mac's `hw.model` as model (`VirtualMac2,1` on GitHub's runners), engines `["avplayer", "scripted"]`, and is matched to `capabilities/apple-avfoundation.json`.

```sh
task apple:e2e:avfoundation                                   # builds the agent, generates missing streams, runs every vector with real media
node conformance/scripts/e2e-avfoundation.mjs --only playback.startup.hls-vod.001 --verbose
```

`scripts/e2e-avfoundation.mjs [--build | --no-build] [--no-generate] [--vectors <glob>] [--only <id,id>] [--port <n>] [--media-port <n>] [--report <file>] [--junit <file>] [--diagnostics <file>] [--configuration debug|release] [--swift <path>] [--agent-timeout <ms>] [--verbose]` runs `swift build --product openplayer-conformance-agent-avfoundation` in `packages/apple` (and builds the runner when its output is missing, or always with `--build`; `--no-build` builds nothing and fails when an output is missing), generates the reference streams when `streams/generated/manifest.json` is missing (FFmpeg with libx264; `--no-generate` fails instead), starts the runner with the media server embedded on free ports, and starts the agent with `--runner`, `--media` (the media server's base URL), `--repo`, `--once` and `--verbose`. An agent that exits abnormally during the run is started again, up to three times; the vector it was running ends in `error` and is repeated. The agent's output (events, log records and the AVPlayer engine's trace, lines starting with `[avplayer]`) is assigned to the vector that was running; for every failed vector, `--diagnostics` (default `conformance/reports/avfoundation.diagnostics.txt`) receives the failures and that output. When `GITHUB_ACTIONS` is set, the script also writes annotations (an `::error` per failed vector with its failures and the engine trace, a `::warning` per failed vector with the agent's output, a `::notice` with the totals and the passed vectors) and a job summary. Reports: `conformance/reports/avfoundation.json` and `avfoundation.junit.xml`. Exit code: the runner's, 2 for set-up problems. The `apple` workflow runs it in its macOS job, with FFmpeg from Homebrew.

Agent behaviour:

- It is an accessory AppKit application (no Dock icon) with one window; it holds a user-initiated, latency-critical activity so that App Nap does not throttle it while real media plays in real time.
- `player.create` without `harness.engine` gives a real-media player: the AVPlayer engine and a `PlayerLayerView` (a layer-hosting `NSView` whose layer is the `AVPlayerLayer`) of the harness view size in the window, with the video gravity of `view.scaling` (`contain` → `resizeAspect`, `cover` → `resizeAspectFill`, `fill` → `resize`); `view.resize` resizes that view. `harness.engine: "scripted"` gives the scripted engine and the harness display, exactly as in the Swift reference agent.
- The players' network service answers `net.mock` routes; a request no route answers goes to the real network only when it is for the media server (`--media`), otherwise it fails with a network error. AVPlayer loads playlists, segments and files itself, so the runner sees those requests in the media server's log.
- `screenshot`, `input.key` and `net.profile` answer `-32601`.

Not applicable, with the reasons in `capabilities/apple-avfoundation.json`: DASH and W3C ClearKey (`format:dash`, `keySystem:clearkey`, `encryptionScheme:clearkey.cbcs`; the sample-buffer engine of APPLE-8), HLS AES-128 keys through the licence pipeline (`keySystem:hls-aes-128`; AVPlayer fetches keys itself, and routing them through a custom-scheme resource loader is APPLE-2), `networkHooks` and `requestTimings` (AVPlayer has neither), screenshots and key input, and the WEB-3 overlay and command capabilities.

## The Android agent

`packages/android/conformance-agent-android` is the conformance agent of the Android product package (`dev.openplayer:openplayer-android`, ANDROID-1): an app that runs the Kotlin facade with the Media3 engine (`:engine-media3`) and the scripted engine, matched to `capabilities/android-media3.json`. It shares the harness logic with the JVM agent through `:conformance-harness` (`HarnessAgent`, `HarnessPlayer`, `PlayerCalls`, `AgentResources`); each agent keeps only its WebSocket transport and an `AgentPlatform` (java.net.http on the JVM, OkHttp on Android). The schemas ship as APK assets; real-media players draw into a `SurfaceView`; requests to the media server that no mock route answers go to the real network. The harness view size is in dp; a view larger than the screen (the default 1920×1080) is laid out scaled down to fit it, keeping its aspect ratio, while the player keeps reporting the harness size.

```sh
emulator -avd <an API 36 x86_64 AVD> -no-window -gpu host     # or attach a device (adb devices)
node conformance/scripts/e2e-android.mjs                       # every vector; builds the APK incrementally (Gradle skips unchanged sources)
node conformance/scripts/e2e-android.mjs --only playback.seek.dash-vod.001 --verbose --logcat conformance/reports/android.logcat.txt
task android:e2e:android                                       # the same through go-task (options after --)
```

`scripts/e2e-android.mjs [--build | --no-build] [--serial <adb serial>] [--vectors <glob>] [--only <id,id>] [--port <n>] [--media-port <n>] [--report <file>] [--junit <file>] [--agent-timeout <ms>] [--logcat <file>] [--verbose] [--no-generate]` runs `gradlew :conformance-agent-android:assembleDebug` in `packages/android` (and builds the runner when its output is missing, or always with `--build`; `--no-build` builds nothing and fails when an output is missing), generates the reference streams when `streams/generated/manifest.json` is missing (FFmpeg with libx264; `--no-generate` fails instead), picks the device (`--serial`, else `ANDROID_SERIAL`, else the only attached device; adb from `ADB`, the SDK's `platform-tools` or `PATH`) and waits for its boot, installs the APK, starts the runner with the media server embedded on free ports (`--port`, `--media-port` fix them), maps both ports into the device with `adb reverse` — the same number on both sides, so `local:` URLs resolve to `http://127.0.0.1:<media port>` in the runner and in the app — starts `AgentActivity` with the `runner` and `media` extras and waits for the report (`conformance/reports/android.json` and `android.junit.xml` by default). Afterwards it force-stops the app, which would otherwise keep reconnecting, and removes the port mappings. `--logcat <file>` saves the device log of the run (cleared first); `--verbose` makes the agent log every event and log record (tag `OpenPlayerAgent`, printed by the script) and attach Media3's `EventLogger` (tag `EventLogger`: player states, renderer readiness, `droppedFrames`, `audioTrackUnderrun`). Exit code: the runner's (0 only when every applicable vector passed), 2 for set-up problems.

The steps by hand: `node conformance/runner/dist/cli.js run --vectors "conformance/vectors/**/*.json" --port 7700 --start-media-server --media-origin http://127.0.0.1:8700 --report conformance/reports/android.json`, then `task -d packages/android agent:android` (adb reverse 7700 and 8700, install, start with `runner=ws://127.0.0.1:7700/agent`). Without `adb reverse`, the app's defaults reach the host through the emulator's alias: runner `ws://10.0.2.2:7700/agent`, media `http://10.0.2.2:8700` (pass `--media-origin http://10.0.2.2:8700` to the runner). Intent extras: `runner`, `media`, `verbose`. The Android modules build only when an SDK is found (`local.properties` `sdk.dir`, `ANDROID_HOME` or `ANDROID_SDK_ROOT`; `-Popenplayer.android=false` leaves them out), so JVM-only machines still build `:core` and the JVM agent.

**Emulators.** The real-media vectors measure playback in real time (a first frame, positions a few seconds later, no `buffering {cause: rebuffer}`), so the device must decode, render and play the 720p H.264 reference streams at full speed. On an emulator use an x86_64 image with hardware acceleration (WHPX, HVF or KVM), host GPU rendering (`-gpu host`; SwiftShader composes the video in software on the host's CPU) and a host without other heavy work: an emulator that falls behind shows `droppedFrames` and `audioTrackUnderrun` lines in the `--verbose` log, and ExoPlayer then really rebuffers (`STATE_BUFFERING` when a renderer runs dry), which the vectors report as `buffering {cause: rebuffer}` or as positions not reached in time. A fresh boot is busy for a few minutes (Play services updates and jobs); wait before a timing-sensitive run.

## Rules made exact in G0 (summary)

The vectors rely on these readings of the spec; each is proposed for plan.md in the G0.9 report.

- **State machine (§S3).** Autoplay registers the play intent at `load()` (intent `auto`), so `isStarting` is true from `load()`; `loading → ready` needs `manifestloaded` and `tracks`; startup ends at the engine's `firstframe` (a position advance during startup counts as the first frame); leaving `buffering` needs a position advance; `pause()` while a `play()` is pending rejects it with 9009; stall ladder steps `gap-jump`, `nudge`, `reload-segment`, `reset-pipeline`, one per watchdog expiry, reported as `stall:recovery`/`stall:recovered`, fatal 3005 at the expiry after `stallMaxRecoveries` steps; `play()` in `ended` restarts from 0 with `buffering {cause: seek}`; API rejections (9009, 9010) are not `error`/`warning` events.
- **Configuration (§S4.2).** Layer 1 is what a validator that fills defaults derives from `{}` (only properties with their own `default` are created); active profiles are read from layers 1, 2 and 4–7; presets merge in profile order and cannot set `/compliance`, `/overrides` or `/experiments`; validation runs on the merge after the main document (failure: fatal 7001) and after every later layer (failure: that layer rejected); locks are reported per leaf, a non-object value above a lock counts as an attempt on it; non-strict guard failures are warnings 7001 (severity recoverable); `config.get()` returns the configuration including deferred values.
- **Macros (§S4.5).** The fallback is the rest of the body after the first non-filter segment and is inserted verbatim; a missing value without fallback is 7004 but an empty value is resolved; inside URLs the final value is encoded once unless `raw` or an explicit `urlencode`; identifier macros are rejected in URLs whether or not a value exists; `subscriber.*` and `overlay.*` resolve only in overlay text, `challenge.*` only in DRM templates; generators always use the CSPRNG; token providers are called once per request with `ctx.url` = the URL with every non-token macro expanded; a failing provider is 7009 (fallback unused).
- **Overlays (§S7.7, §S7.8).** The jitter of the next instance is drawn after the layout, even when `jitterSec` is 0; `round(v) = floor(v + 0.5)`; instances due at the same instant start in layer order, then by id; the local schedule's id is `schedule.fingerprint`; `repeat.count` is the total number of instances; relayout re-runs `place()` (and draws) in layer, id, instance order; padding percentages, like font sizes, refer to the anchor box height before the shrink, `maxWidth` to R's width; the 6008 fallback scale is `max(0.6, min(1, R.w/box.w, R.h/box.h))`; the video scaling mode is a harness option (`view.scaling`).
- **Experiments (§S4.4).** Variants are taken in member order (config.schema.json `ConfigExperiment`).

## Rules made exact in WEB-3 (summary)

The overlay and command vectors rely on these readings (proposed for plan.md as Appendix C row C34):

- **Scheduler (§S7.7).** A full layer preempts its lowest-priority active instance (ties: the most recently started); waiting instances start by priority, then arrival; a suspended instance resumes its remaining time as a new display interval with its own proof. `pts:` instances run in [pts, pts + durationMs); instances skipped by `timing.window` or `target` keep their instance number and still draw the jitter. In the background, displayed instances end their interval (`app-background`) and resume their remaining time; instances due meanwhile wait. Command-channel (EMM-class) items are persisted at `destroy()` with wall-clock due times and restored by the next player.
- **Validation (§S7.4).** Schema failures and rule failures are `6004` (forced values, flash limits as warning `6007`, 512 code points); an expired overlay is `6002` and an API call rejects with it; overlay guards of active profiles raise `6004` and reject the instance only under `compliance.strict`.
- **Commands (§S12).** A present signature is always verified; `player.*`, `device.*` and `config.*` without one fail at step 2 (`signature-missing`). The first transport is primary, a later `poll` entry runs alongside it, other entries are fallbacks after 60 s with every transport down (`6105` once per outage). Acks go to `commands.ackUrl` when set (else WebSocket `ack` messages), at most 20 per batch, one batch in flight, retried after max(backoff, `Retry-After`) and persisted; a command held by `notBefore` is acked `received` once, when held. Allowed types without a module yet (`markers.*`, `ads.break`, `diagnostics.set`, `analytics.*`, `parental.update`, `config.patch`, `player.tune`) are acked `failed` `unsupported-type` (`6106`).
- **In-band (§S7.5).** `now` (or no start) means `pts:<carriage time>`; an event is used once per content (carriage, scheme, value and id); the overlay's own `target` is ignored; signatures need a key with purpose `overlay` and the app's tenant.
- **Analytics (§S10.3).** `command_rejected.reason` maps §S12.2 reasons onto the catalogue (`signature-*`, `key-unknown`, `key-revoked`, `key-expired` → `signature-invalid`; schema failures → `invalid`; type-specific failures → `payload-invalid`); for API and in-band overlays `channel` is `api`/`inband` and `command_id` is the overlay id.
