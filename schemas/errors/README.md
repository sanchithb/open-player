# schemas/errors/

Machine-readable form of plan.md §S13 (errors). Packages generate their error tables from these files; the conformance harness method `errors.map` (§S19.2) and the error-mapping vectors evaluate `platform-mappings.json` exactly as described below.

| File | Schema (`$id`) | Content |
|---|---|---|
| [`error-object.schema.json`](error-object.schema.json) | `https://openplayer.dev/schemas/error-object/v1.json` | `OpenPlayerErrorObject`, the API error object (§S13.1), camelCase |
| [`error-catalogue.schema.json`](error-catalogue.schema.json) | `…/error-catalogue/v1.json` | `ErrorCatalogue` |
| [`catalogue.json`](catalogue.json) | data | every code of §S13.3 (99 codes, including 6107, 9009 and 9010) |
| [`error-messages.schema.json`](error-messages.schema.json) | `…/error-messages/v1.json` | `ErrorMessages`, one locale |
| [`messages.en.json`](messages.en.json) | data | the §S13.5 keys with their English texts |
| [`platform-error-mappings.schema.json`](platform-error-mappings.schema.json) | `…/platform-error-mappings/v1.json` | `PlatformErrorMappings` |
| [`platform-mappings.json`](platform-mappings.json) | data | every example of §S13.2 plus the rules that decide its alternatives |
| [`check-errors.mjs`](check-errors.mjs) | — | consistency checks against plan.md (below) |

The analytics `error` event carries the same facts in snake_case (`analytics-batch` `$defs/ErrorData`).

## Catalogue entries

| Member | Meaning |
|---|---|
| `code`, `name`, `category` | As in §S13.3. Category by range: 1xxx `network`, 2xxx `manifest`, 3xxx `media`, 4xxx `drm`, 5xxx `ads`, 60xx `overlay`, 61xx `command`, 7001–7007 `config`, 7008 `platform`, 7009–7013 `security`, 8001–8003 `analytics`, 8004–8006 `storage`, 9xxx `platform`. |
| `severity` | Primary severity: the one an occurrence carries unless `escalation` selects another. |
| `severities` | Every severity an error object with this code may carry. |
| `escalation` | Present exactly when `severities` has more than one value: the rule that selects the severity of an occurrence (timeouts, request type, configured action). |
| `specSeverity`, `raisedWhen`, `recovery` | The §S13.3 cells, verbatim. Tables without a column (ads: Raised when and Recovery; 6xxx–9xxx: Recovery) have texts written from the referenced sections. |
| `retryable` | The value of `OpenPlayerErrorObject.retryable` for the code: repeating the failed operation can succeed without changing the content, the configuration or the viewer's entitlement (the cause is transient, or one the viewer removes on the spot: connectivity, display connection, another active stream). The error screen shows **Retry** for fatal errors with `retryable: true` (§S13.5). |
| `autoRetry` | `playback.autoRetry` reloads the source once the code is fatal: exactly 1001, 1002, 1003, 1007, 2004, 3005, 4003, 4021 (§S13.4). |
| `userMessageKey` | §S13.5 key; texts in `messages.<locale>.json`. |
| `vastCodes` | 5xxx only, ascending; empty for 5009. |
| `spec`, `since`, `retired`, `notes` | Sections (§S13.3 first), introducing spec version, retirement flag (codes are never reused, §S20), G0 clarifications. |

**Severity semantics** (§S13.1): `fatal` moves the state machine to `error` and stops the engine; `recoverable` is handled internally and emitted as a `warning` event; `warning` is informational. Every occurrence writes one log record (§S11) at level **`fatal`** for fatal, **`error`** for recoverable and **`warn`** for warning errors. Exception: when 8001 drops critical events (`dropped_critical_events`), its log record is written at level `error` (that is what §S10.7 rule 4 means by "severity error"; the error object stays `warning`).

## Error object rules

- `sessionId` is `null` when no analytics session exists (errors of `create()`, calls on an idle player).
- `supportCode` = `OP-<code>-<suffix>`. The suffix is the first 4 characters of the RFC 4648 base32 encoding (alphabet `A–Z2–7`, upper case, no padding) of SHA-256 over the session ID in lower case (UTF-8). Without a session the player ID is hashed instead; errors raised before the player exists have no suffix (`OP-7001`). The digest is used because the first characters of a UUIDv7 encode its timestamp and would be identical for every session of the same three days.
- `attempts` counts attempts of the failed operation, the first included (HTTP retries count, §S13.4 reloads do not); 0 when no operation was attempted.
- `cause` is another error object or `{ "message": "…" }`.
- `platformCode` is always `<namespace>:<code>`. Namespaces and exact formats are listed per source in `platform-mappings.json` (`sources[].codeFormat`):

| Namespace | Source | Format | Example |
|---|---|---|---|
| `mediaerror` | web-mediaerror | `MediaError.code` | `mediaerror:3` |
| `mse`, `eme` | web-mse-eme | `<method>/<DOMException name>` | `mse:appendBuffer/QuotaExceededError` |
| `media3` | media3 | `PlaybackException.errorCode` | `media3:6004` |
| `coremedia`, `avfoundation` | avfoundation | signed NSError code by domain | `coremedia:-12938` |
| `winrt`, `hresult` | winrt | `MediaPlayerError` name; `0x` + 8 upper-case hex digits | `winrt:NetworkError`, `hresult:0x80070005` |
| `gst` | gstreamer | `<domain>/<code>`, lower case, `_` → `-`, `GST_<DOMAIN>_ERROR_` removed | `gst:stream/decrypt-nokey` |
| `avplay` | tizen-avplay | `onerror` value; `drm/<name>` for DRM events | `avplay:PLAYER_ERROR_CONNECTION_FAILED` |
| `roku` | roku | `errorInfo.category`, lower case | `roku:drm` |
| `ohos` | harmony | `BusinessError.code` | `ohos:5400106` |
| `cas` | CAS bridge (§S6.10) | `<vendor>/<vendor code>` | `cas:nagra/0x0103` |

## Platform mappings

`platform-mappings.json` has three arrays:

- `sources` — the nine sources of §S13.2 with their namespaces, `codeFormat`, platforms and `fallbackCode`;
- `common` — rules from §S13.3 that apply to every source: HTTP 451 → 1008, HTTP 403 with `X-OpenPlayer-Reason: geo` → 1008, a manifest answering 404 or 410 → 2009;
- `rows` — per-source rows: `platformCode` (exact, or a prefix ending in `*`; `*` alone matches any code of the source), optional `conditions`, resulting `code` (`null` = the native error is ignored), `normative`.

### Condition language

A condition object holds one or more members; **all** must hold (AND). There is no OR, no negation and no other operator: alternatives are separate rows.

| Member | Holds when |
|---|---|
| `httpStatus: [int, …]` | the HTTP status of the failed request is one of the values |
| `httpStatusRange: {min, max}` | the status lies in the inclusive range |
| `requestType: [type, …]` | the failed request is one of these types: `manifest` (manifests and media playlists), `init`, `segment`, `license`, `certificate`, `key`, `provisioning` (provisioning and individualisation), `thumbnail`, `other` (§S5 `request` event, §S6.4) |
| `fatal: bool` | the platform reported the error as fatal / non-fatal (engine `error` event `fatal`, §S5) |
| `online: bool` | the OS reported connectivity / no connectivity when the error occurred |
| `codecSupported: bool` | every codec of the content is / is not reported decodable by the platform probe |
| `reasonHeader: string` | the response carried `X-OpenPlayer-Reason` with this value (case-insensitive) |

A member whose input is **unknown** (not supplied) does not hold, so the row is skipped. Inputs are never guessed.

### Evaluation (normative)

Given `source`, `platformCode`, `httpStatus` (optional) and a context `{requestType?, fatal?, online?, codecSupported?, reasonHeader?}`:

1. Evaluate `common` in array order; the first rule whose conditions all hold gives the code.
2. Otherwise evaluate the `rows` of `source` in array order; the first row whose `platformCode` matches and whose conditions all hold gives the code.
3. Otherwise the code is the source's `fallbackCode` (3003 for every source; each platform's P1 table should make this unreachable).
4. A result of `null` means no error is raised.

The error object is then completed from the catalogue (`name`, `category`, `retryable`, `userMessageKey`); its `severity` is the catalogue `severity`, or the one `escalation` selects from the same inputs (for 1002–1004: `fatal` when `requestType` is `manifest`). `errors.map {source, platformCode, httpStatus?, context?}` (§S19.2) passes exactly these inputs.

**Normative rows.** `normative: true` marks rows that restate a §S13.2 example, including the row that decides an alternative the table leaves open ("1001/1002" by `online`, "2002 or 3002" by `codecSupported`, "4003 or 4004" and "4004/4005" by HTTP status, "2009 for a manifest 404" and "1002/2009" by `requestType`, "4004/4007" by `requestType`). Rows with `normative: false` are derived from other sections or fill gaps for completeness; their `notes` say why. Error-mapping vectors are generated from normative rows and common rules only: for each, the vector supplies the row's own conditions and nothing else, which by the rule above cannot trigger an earlier row.

## Messages

`messages.en.json` holds the English texts of §S13.5; other locales use the same schema (`messages.<locale>.json`, locales of §S14.7) and must contain every key. Texts are ICU MessageFormat without arguments. `error.blocked` normally shows the message of the `device.block` command; the file's text is used only when the command carries none (for example a CAS blacklist event).

## Checks

```sh
node schemas/errors/check-errors.mjs          # from the repository root
node tools/schema-tools/src/validate.mjs      # JSON Schema validation of the files and examples
```

`check-errors.mjs` (plain Node, no dependencies) fails when: a code or name is duplicated or out of order; a §S13.3 code is missing, or its name, Severity, Raised-when, Recovery or `vastCode` cells differ; a catalogue code is not in §S13.3; categories leave their range; `severities`/`escalation`/`vastCodes` are inconsistent; the `autoRetry` set differs from §S13.4; a `userMessageKey` differs from §S13.5 or has no text; `messages.en.json` differs from the §S13.5 texts; a mapping row uses an unknown source, undeclared namespace or unknown code, or can never match; a code that §S13.2 names has no normative row.

## Changing the catalogue

1. Add the row to plan.md §S13.3 (and §S13.5 if it needs its own message).
2. Add the entry to `catalogue.json` in code order with `since` set to the spec version that introduces it; copy the table cells verbatim.
3. Add mapping rows if a platform error maps to it.
4. Run both checks. A removed code is never deleted: it keeps its entry with `"retired": true`.
