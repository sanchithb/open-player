# schemas/profiles/

Compliance profiles (plan.md §S18): one regulation or specification per file, `<id>.json`, validated against [`compliance-profile.schema.json`](compliance-profile.schema.json) (`$id` `https://openplayer.dev/schemas/compliance-profile/v1.json`). A configuration activates profiles with `compliance.profiles` (§S4.7).

A profile bundles:

| Member | Meaning |
|---|---|
| `id`, `version`, `title` | Kebab-case ID equal to the file name; version `YEAR.REVISION`, bumped whenever the preset, locks, guards or tests change (G4.1). |
| `binds` | Who carries the legal duty: `dpo`, `cas`, `drm`, `stb`, `publisher`, `broadcaster`, `app`. |
| `platforms` | Platform IDs (§S1) where the profile is meaningful and achievable. |
| `preset` | Configuration values applied as precedence layer 3 (§S4.2). |
| `locks` | JSON Pointers that layers 8–9 (`configOverrides`, `configure()`) and unsigned remote layers cannot change (§S4.2). |
| `guards` | Rules over the merged configuration, the runtime state or each placed overlay (below). |
| `tests` | Conformance vectors that prove the profile (`conformance/vectors/compliance/<id>/*`). |
| `evidence` | What an audit collects: `proofs`, `schedule-report`, `config-dump`, `screenshots`, `render-log`, `audit-log`, `acr`, `a11y-usage-report`, `consent-log`, `conformance-report`, `drm-report`, `loudness-report`, `sbom`, `vex`. |
| `notes` | Obligations that configuration cannot express (server-side duties, packaging, process, legal interpretation) and the project choices the profile makes. |

## How profiles combine (§S4.2, §S18.0)

1. **Presets** form layer 3: above the schema defaults (layer 1) and platform defaults (layer 2), below `extends`, the main document and every later layer. Presets of several profiles merge in `compliance.profiles` order; when two presets set the same key to different values, the **stricter** value wins and the conflict is listed in `capability_report`.
2. **Locks** of all active profiles are added to `security.lockedKeys`. A lock on an object pointer locks every key below it. Profiles never relax each other's locks. A change to a locked key from layers 8–9 or an unsigned remote layer is ignored with warning `7006 CONFIG_KEY_LOCKED`. Locks do not stop the main document, `extends` documents or signed remote layers: those are bounded by the guards.
3. **Guards** of all active profiles bind every layer: after each change the merged configuration is checked. With `compliance.strict: true` (the default), a failure at `create()` is fatal (`7001 CONFIG_INVALID`, the player is not created) and a later change that would fail is rejected as a whole (`config:error` with `7001`); with `strict: false` failures are warnings. Every key a profile locks is covered by one of its guards; a locked key without a guard keeps the profile's preset value.
4. Every profile carries three common guards: `no-playready-150` (PlayReady level 150 is development-only, §S6.3), `no-inline-clearkey` (inline `drm.keySystems.clearkey.keys` fail under any profile, §S6.9) and `no-insecure-transport` (`security.allowInsecure` is rejected, §S16.3).

## Guard language (§S18.0, normative)

A guard is `{ "id", "target", "rule", "when"?, "platforms"?, "message" }`; it passes only when `rule` evaluates to the boolean `true`.

| `target` | Document the rule reads | When it is checked | On failure |
|---|---|---|---|
| `config` | the merged configuration | at `create()` and after every configuration change | `7001` (fatal or rejected under `strict`, else warning) |
| `runtime` | `{ "config", "platform", "family", "formFactor", "overlayScope", "capabilities", "plugins" }` | at `create()` after the capability probe, and whenever one of these values changes | as `config` |
| `overlay` | `{ "command": <overlay command>, "placed": {x, y, w, h, anchor} }` (normalised as in §S7.8) | for every overlay instance after placement, only when `when` is true | the instance is rejected with `6004 OVERLAY_INVALID` (reason = guard id) under `strict`, else a warning |

`platforms` limits a guard to some platforms (all when absent); `when` exists only for `overlay` guards.

Expressions are JSON. Literals are numbers, strings, booleans, `null` and arrays of those; object literals do not exist, so every object is an operator with exactly one member:

| Operator | Form | Result |
|---|---|---|
| `ptr` | `{"ptr": "/a/b"}` | the value at that JSON Pointer of the target document, or *undefined* |
| `exists` | `{"exists": "/a/b"}` | `true` when the pointer resolves to any value, `null` included |
| `add`, `mul`, `min`, `max` | `{"add": [e1, e2, …]}` | sum, product, minimum, maximum of numbers |
| `sub` | `{"sub": [a, b]}` | `a − b` |
| `eq`, `ne` | `{"eq": [a, b]}` | deep JSON equality (numbers by value, member order ignored) |
| `lt`, `lte`, `gt`, `gte` | `{"lte": [a, b]}` | numeric comparison |
| `and`, `or` | `{"and": [e1, e2, …]}` | all / at least one operand is `true` |
| `not` | `{"not": e}` | inverts a boolean (one operand, not wrapped in a list) |
| `in` | `{"in": [value, array]}` | `true` when an element deep-equals `value` |
| `contains` | `{"contains": [array, value]}` | same, operands reversed |
| `subset` | `{"subset": [array, array]}` | `true` when every element of the first deep-equals an element of the second |
| `count` | `{"count": [x]}` | number of elements of an array or members of an object |

**Fail closed.** An operand that is *undefined* or of the wrong type makes `eq`, `ne`, `lt`, `lte`, `gt`, `gte`, `in`, `contains`, `subset` and `not` evaluate to `false`, and `add`, `sub`, `mul`, `min`, `max` and `count` evaluate to *undefined*; `and` fails on such operands and `or` ignores them. A guard over a missing or mistyped value therefore fails, unless it says explicitly what absence means (`{"not": {"exists": …}}` inside an `or`). Implementations evaluate the language with a small interpreter; no other syntax exists.

Examples:

```jsonc
// The largest gap between fingerprints is at most 600 s (in-trai-sch3).
{ "lte": [{ "add": [{ "ptr": "/overlays/fingerprint/schedule/intervalSec" }, { "ptr": "/overlays/fingerprint/schedule/jitterSec" }] }, 600] }
// No inline ClearKey keys: the map is absent or empty (every profile).
{ "or": [{ "not": { "exists": "/drm/keySystems/clearkey/keys" } }, { "eq": [{ "count": [{ "ptr": "/drm/keySystems/clearkey/keys" }] }, 0] }] }
// Runtime: A/B watermarking or a client watermark plugin (in-trai-sch10, movielabs-ecp).
{ "or": [{ "eq": [{ "ptr": "/config/streaming/watermarkAB/enabled" }, true] }, { "contains": [{ "ptr": "/plugins" }, "client-watermark"] }] }
// Overlay: tickers and marquees start in the lower third (in-trai-sch3), applied only when
//   "when": { "in": [{ "ptr": "/command/kind" }, ["ticker", "marquee"]] }
{ "gte": [{ "ptr": "/placed/y" }, 0.66] }
```

**Plugin-ID convention.** A `ClientWatermarkProvider` plugin (§S6.11) registers under the plugin ID `client-watermark`, so runtime guards can test for it with `contains`; the guard language has no prefix matching, and a player runs at most one client watermark provider.

## Adding or changing a profile

1. Copy the closest profile to `schemas/profiles/<new-id>.json`; the ID is kebab-case `<region or body>-<instrument>` and equals the file name. Operators that need different values fork a profile under a new ID instead of editing it.
2. Set `binds` and `platforms` from the regulation: who carries the duty, and where it is achievable.
3. Put only real configuration keys in `preset` (it must validate when merged over the defaults). Lock the keys that end users or runtime patches must never change, and cover every lock with a guard. Write each guard `message` in English with the clause it implements.
4. Keep the three common guards. Put everything configuration cannot express in `notes`; never invent configuration keys in a profile.
5. Add vectors under `conformance/vectors/compliance/<id>/` and list the evidence the audit needs.
6. Run `node tools/schema-tools/src/validate.mjs` and `node schemas/profiles/check-profiles.mjs`. The second script checks that every preset validates against `config.schema.json`, that every lock and guard pointer names a configuration key, that every lock is covered by a guard, and that the example configurations under `schemas/examples/config/` pass the guards of the profiles they activate (its evaluator is a test aid; the production interpreter lives in `packages/js/core`).
7. Bump `version` (`YEAR.REVISION`) on every change and record it in [`../CHANGELOG.md`](../CHANGELOG.md).

## Profiles

All profiles are version `2026.1`. "Locks" lists the locked JSON Pointers (an object pointer covers its children); the common guards are not repeated.

| ID | Binds | Platforms | Locks | Guards (besides the common three) |
|---|---|---|---|---|
| `in-trai-sch3` | dpo, cas, stb | linux, rdk, androidtv | `/overlays/fingerprint/enabled`, `/overlays/fingerprint/schedule`, `/overlays/fingerprint/minChars`, `/overlays/fingerprint/tamperPolicy/action`, `/overlays/host/scope`, `/overlays/unrenderableSurface`, `/overlays/proofLog/enabled`, `/security/screenCapture`, `/analytics/enabled` | fingerprint enabled; interval + jitter ≤ 600 s; minChars ≥ 8; tamper action blackout or stop; host scope system (STB, config) and achieved scope system (STB, runtime); unrenderableSurface prevent; screen capture block; proofs and analytics enabled; tickers and marquees at y ≥ 0.66 (overlay) |
| `in-trai-sch10` | dpo, drm, stb | linux, rdk, androidtv | as `in-trai-sch3`, plus `/drm/sessionPool/reuseAcrossChannels`, `/ads/enabled`, `/security/allowedHosts`, `/streaming/watermarkAB` | as `in-trai-sch3`, plus fresh license per channel, ads disabled, allowedHosts set, forensic watermark (runtime: A/B or `client-watermark` plugin) |
| `in-it-rules-2021` | publisher | all | `/parental/ratingSystem`, `/parental/ratingCards`, `/parental/ageVerification`, `/overlays/ratingCard/enabled` | rating system `in-itr-2021`; rating cards on; age verification by the host |
| `in-mib-ott-a11y-2026` | publisher | all | `/accessibility/signLanguage/enabled` | captions, audio-description and sign-language controls not hidden; sign-language window enabled |
| `in-dpdp` | publisher, dpo | all | `/analytics/consent/required`, `/analytics/consent/default`, `/analytics/consent/categories`, `/privacy/sendIp`, `/identity/hash` | consent required, default denied, analytics and advertising need consent; no IP in payloads; identifiers hashed (preset: kids threshold 18, not guarded) |
| `kr-broadcast` | broadcaster, dpo, stb | linux, rdk, androidtv, tizen, webos | `/overlays/ratingCard`, `/parental/ratingCards`, `/overlays/emergency/enabled`, `/accessibility/signLanguage/enabled` | rating card on, style `kr-circle`, upper corner, ≥ 30 s, repeated every ≤ 10 min, after ad breaks, 19 continuous, ≥ 1/20 of the diagonal; emergency alerts on; smart KSL window |
| `kr-ott` | publisher | all | `/overlays/ratingCard/enabled`, `/parental/ratingCards`, `/parental/ageVerification` | rating cards on; age verification by the host |
| `jp-arib` | broadcaster, stb | linux, rdk, androidtv, tizen, webos | `/overlays/emergency/enabled`, `/analytics/consent/required` | emergency alerts on; viewing-history consent |
| `jp-iptvfj` | dpo, drm, stb | linux, rdk, androidtv, tizen, webos | `/overlays/emergency/enabled`, `/analytics/consent/required` | as `jp-arib` (preset: Marlin first in `drm.preferred`) |
| `cn-nrta-iptv` | dpo, stb | linux, rdk, androidtv, harmony | `/ads/rules/noBootPreroll` | no boot ads (preset: `liveTv.bootToLive` true, user-changeable) |
| `cn-ott-licensee` | publisher, dpo | android, androidtv, harmony, linux, ios, ipados | `/security/allowedHosts`, `/app/tenantId` | allowedHosts set; licensee ID (`app.tenantId`) set |
| `cn-minor-mode` | publisher, app | android, androidtv, harmony, ios, ipados, web | `/privacy/kidsMode`, `/parental/enabled` | kids mode on; parental control on |
| `us-fcc-captions` | publisher, dpo, stb, app | all | `/accessibility/captions/persistUserStyle` | captions control not hidden; caption style persists |
| `us-cvaa-ui` | app, stb, dpo | all | — | captions and audio-description controls not hidden |
| `us-eas` | dpo, stb | linux, rdk, androidtv, fireos, tizen, webos, roku, tvos | `/overlays/emergency/enabled`, `/overlays/emergency/audioTone`, `/overlays/announce`, `/commands/enabled` | emergency alerts with tone, announced; command channel enabled with a transport; `emergency.alert` allowed |
| `us-calm` | dpo, broadcaster, publisher | all | `/ads/loudness` | ad loudness normalised to −24 LKFS |
| `us-vppa` | publisher | all | `/privacy/vppa` | VPPA protection on |
| `us-coppa` | publisher, app | all | `/privacy/kidsAgeThreshold`, `/privacy/sendIp`, `/analytics/consent/required` | kids threshold ≥ 13; no IP in payloads; consent required |
| `us-ada-508` | publisher, app | all | `/ui/keyboard/enabled` | captions and audio-description controls not hidden; keyboard operable (web, windows, macos, linux) |
| `eu-eaa` | publisher, dpo, app, stb | all | `/accessibility/captions/persistUserStyle` | captions and audio-description controls not hidden; caption style persists |
| `eu-avmsd` | publisher, broadcaster | all | `/parental/ratingCards`, `/overlays/ratingCard/enabled` | rating cards on; captions and audio-description controls not hidden |
| `eu-gdpr` | publisher, app, dpo | all | `/analytics/consent/required`, `/analytics/consent/default`, `/analytics/consent/categories`, `/privacy/sendIp`, `/identity/hash` | consent required, default denied, all four categories need consent; no IP in payloads; identifiers pseudonymised |
| `eu-cra` | app, stb | all | `/remote/signature/required`, `/commands/requireSignature`, `/overlays/inband/requireSignature` | signed remote config, commands and in-band overlays |
| `uk-ofcom` | publisher, broadcaster | all | `/accessibility/signLanguage/enabled` | captions and audio-description controls not hidden; signing window enabled |
| `movielabs-ecp` | publisher, drm, stb | 16 platforms with hardware DRM (see file) | `/drm/outputPolicy`, `/drm/audioProtection`, `/drm/keySystems/widevine/robustness`, `/drm/keySystems/playready/robustness`, `/streaming/watermarkAB`, `/security/attestation` | software and unknown security ≤ 1080 lines; HDCP 2.2+ rule for 2160; Widevine hardware robustness only; PlayReady SL3000 only; encrypted audio; attestation (Android and Apple); forensic watermark (runtime) |
| `hbbtv` | broadcaster, stb, app | hbbtv, opapp | — | — (technical conformance profile) |
| `br-tv3` | broadcaster, stb | androidtv, linux, tizen, webos | — | — (capability profile; full support in G6) |

"all" means every platform ID of §S1.
