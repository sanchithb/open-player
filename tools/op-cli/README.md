# op-cli

The OpenPlayer command-line tool (plan.md Part IV, "op-cli (tools)"): one static Go binary for Linux, macOS and Windows.

> The module path `openplayer.dev/tools/op-cli` is a placeholder until the project name and domain are cleared (G0.2). Renaming it changes only import paths.

## Build and test

Go 1.26. Dependencies: `github.com/santhosh-tekuri/jsonschema/v6` (JSON Schema 2020-12) and `golang.org/x/image/vector` (rasteriser), plus their `golang.org/x/text` and `golang.org/x/sys`, and the repository's shared module `openplayer.dev/go` ([`go/`](../../go/README.md): JCS, JOSE, keysets and the signature profiles, also used by `services/`), resolved through a `replace` directive and the root `go.work`.

```sh
cd tools/op-cli
go build -o bin/op-cli ./cmd/op-cli                 # or: task build
go build -ldflags "-X main.version=1.2.3 -X main.commit=$(git rev-parse HEAD)" ./cmd/op-cli
go test ./...                                       # or: task test
go vet ./... && gofmt -l .                          # or: task lint
go generate ./internal/schemas                      # or: task generate (after any change under schemas/)
```

`internal/schemas/data/` is a byte-exact copy of `schemas/**/*.schema.json`, compiled into the binary with `go:embed`. `go generate ./internal/schemas` refreshes it; `TestEmbeddedMatchesRepository` fails while it is stale.

Without `-ldflags`, `version` reports the module version (`go install …@vX`) or `0.0.0-dev`, and the commit recorded by the Go toolchain (`vcs.revision`, `-dirty` when modified) or `unknown`.

## Commands

Flags may appear before, between or after arguments; `--` ends flags. `op-cli help <command>` and `<command> -h` print help.

| Command | Status |
|---|---|
| `version [--json]` | implemented |
| `config validate [--schema <file\|$id>] [--schemas <dir>] [--max-bytes <n>] [--json] <file>...` | implemented |
| `config sign --key <jwk> [--out <file>] [--no-validate] <file>` | implemented |
| `config verify [--sig <file>] [--trusted <jwk>]… [--keyset <jws> \| --keyset-json <file>] [--revoked <kid>]… [--tenant <id>] [--now <time>] [--json] <file>` | implemented |
| `config lint`, `migrate`, `diff` | planned (BE-1) |
| `keys generate --kid <kid> --out <dir>` | implemented |
| `keys generate … --alg ES256` | implemented (P-256 keys) |
| `keys keyset --root <jwk> [--out <file>] [--iat <time>] <keyset.json>` | implemented |
| `icons lint [--strict] [--json] <file.svg\|dir>...` | implemented |
| `icons build --src <dir> --manifest <icons.json> --out <dir> [--targets …]` | implemented |
| `conformance run <runner arguments>` | implemented (pass-through) |
| `command sign --key <jwk> [--out <file>] [--no-validate] [--keyset <jws> --trusted <jwk>… \| --keyset-json <file>] [--tenant <id>] <file>` | implemented |
| `command verify [--trusted <jwk>]… [--keyset <jws> \| --keyset-json <file>] [--revoked <kid>]… --tenant <id> [--now <time>] [--max-skew <s>] [--require-signature] [--no-validate] [--json] <file>` | implemented |
| `command send` | planned (BE-2) |
| `overlay inject`, `marker inject`, `thumbnails build`, `streams build` | planned (BE-7) |
| `fingerprint detect` | planned (BE-4) |

Planned commands are registered (so `help` lists the whole Part IV table) and exit with code 4.

### `version`

```
$ op-cli version
op-cli 1.2.3 (commit 3f1c…, go1.26.4, linux/amd64)
$ op-cli version --json
{ "version": "1.2.3", "commit": "3f1c…", "go": "go1.26.4", "platform": "linux/amd64" }
```

### `config validate`

Checks each file as packages load it (§S4.1): strict JSON (UTF-8 without byte-order mark, no comments, no trailing commas, **no duplicate keys**), a root object, at most 256 KB (`--max-bytes`, 0 = unlimited), then JSON Schema 2020-12 against `https://openplayer.dev/schemas/config/v1.json` with format assertions (parity with `tools/schema-tools`). The `x-*` annotation keywords of `schemas/README.md` rule 10 are registered as a vocabulary whose values are checked when a schema compiles (`x-apply` ∈ hot/next-load/restart, `x-codegen` = json, `x-unit` from the README list, `x-spec` a string or array of strings, …); they never affect validation.

- Schemas come from the embedded copy, or from `--schemas <dir>` (e.g. `../../schemas` while editing a schema).
- `--schema` selects another schema: a `$id` of that set, or a schema file added to the set (replacing a schema with the same `$id`).
- A document whose `"$schema"` differs from the selected schema is validated against the selected one with a warning on stderr.

```
$ op-cli config validate schemas/examples/config/minimal.json schemas/examples/config/invalid/bad-color.json
schemas/examples/config/minimal.json: valid
schemas/examples/config/invalid/bad-color.json: invalid (1 error)
  /overlays/defaults/color: 'white' does not match pattern '^#([0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$'
```

`--json` prints `[{"file", "valid", "error"?, "issues"?: [{"pointer", "message", "keyword"}]}]`.

### `keys generate`

Creates an Ed25519 key pair (§S16.2) as JSON Web Keys (RFC 8037): `<out>/<kid>.private.jwk.json` (mode 0600, members `kty` OKP, `crv` Ed25519, `alg` EdDSA, `use` sig, `kid`, `x`, `d`) and `<out>/<kid>.public.jwk.json` (without `d`); base64url without padding. `<out>` is created when missing. **It never overwrites**: if either file exists, nothing is written and the exit code is 3. `kid`: 1–64 characters from `[A-Za-z0-9._-]`, starting with a letter or digit (safe as a file name everywhere). Prints both paths and the RFC 7638 thumbprint.

```sh
op-cli keys generate --kid test-cfg-2026 --out conformance/fixtures/keys
```

Only test keys belong in the repository (`conformance/fixtures/keys/`). Generate production root and operational keys during a key ceremony (G0.10) on an offline machine or in a KMS/HSM.

`--alg ES256` writes a P-256 key (`kty` EC, `crv` P-256, `alg` ES256, `x`, `y`, and `d` in the private file) for operators whose KMS lacks Ed25519 (§S16.2).

### Signatures (§S4.3, §S12.2, §S16.2)

Every signature is a compact JWS. Configurations, commands and overlays use a detached, unencoded payload (RFC 7797): protected header `{"alg", "kid", "b64": false, "crit": ["b64"]}`, serialised `BASE64URL(header) + ".." + BASE64URL(signature)`. `alg` is `EdDSA` (Ed25519) or `ES256` (P-256, deterministic RFC 6979 signatures, 64-byte R‖S). Times are `now`, Unix seconds or RFC 3339. Files written with `--out` get no trailing newline (they are served byte for byte); without `--out` the result goes to stdout.

### `keys keyset`

Signs the keyset of operational keys with an offline root key: an attached-payload JWS with protected header `{"alg", "kid"}` of the root key and, as payload, the canonical JSON (RFC 8785) of the keyset (`schemas/security/keyset.schema.json`). The input is a keyset document whose keys may name a JWK file (relative to the document; only the public half is used) and give `nbf`/`exp` as RFC 3339:

```json
{ "keys": [
  { "jwk": "cfg-2027-01.public.jwk.json", "nbf": "2027-01-01T00:00:00Z", "exp": "2027-04-01T00:00:00Z",
    "op": { "purposes": ["config"], "tenants": ["example-in"] } },
  { "jwk": "cmd-2027-01.public.jwk.json", "nbf": "2027-01-01T00:00:00Z", "exp": "2027-04-01T00:00:00Z",
    "op": { "purposes": ["command"], "tenants": ["example-in"], "issuers": ["sms.example.com"],
            "types": ["overlay.*", "message.*", "markers.*", "ping", "player.stop"] } } ] }
```

```
$ op-cli keys keyset --root root-2027.private.jwk.json --out keyset.jws keyset.json
keyset of 2 keys signed by root key root-2027 (EdDSA, thumbprint …), iat 2026-12-26T19:00:00Z
  cfg-2027-01 (EdDSA): 2027-01-01T00:00:00Z to 2027-04-01T00:00:00Z, purposes config, tenants example-in
  …
```

`iat` comes from `--iat`, else the document, else now. The keyset must pass the schema and §S16.2 (1–64 keys, unique `kid`, `exp` after `nbf`, `issuers` and `types` for command keys, valid type patterns). Privileged command types (`player.*`, `device.*`, `config.*`, `logs.upload`, `diagnostics.set`, `parental.update`, `analytics.set`, `emergency.alert` with `tuneTo`) are granted only by patterns naming their first segment. Exit codes: 0 signed, 1 invalid keyset, 2 usage, 3 unreadable file or key.

### `config sign` and `config verify`

`config sign` checks the document as `config validate` does (strict JSON, 256 KB, the config schema; `--no-validate` skips this) and signs its exact bytes. Serve the result in `X-OpenPlayer-Signature` or at `<url>.jws` (config-svc does both).

`config verify` checks a signature as packages do: the kid must not be `--revoked`; it names a `--trusted` root key (`security.trustedKeys`) or a key of the keyset (`--keyset`, verified with the trusted keys; `--keyset-json` trusts an unsigned keyset document, for tests); a keyset key must be valid at `--now` and grant purpose `config` for `--tenant`. The signature defaults to `<file>.jws`. Reasons: `signature-missing`, `signature-invalid`, `key-unknown`, `key-revoked`, `key-expired`, `key-not-authorised` (packages raise `7002`). Exit codes: 0 valid, 1 rejected, 2 usage, 3 unreadable file.

```
$ op-cli config sign --key test-cfg-2026.private.jwk.json --out web.json.jws web.json
$ op-cli config verify --trusted test-root-2026.public.jwk.json --keyset keyset.jws --tenant example-in web.json
web.json: valid, signed by test-cfg-2026 (keyset key)
```

### `command sign` and `command verify`

`command sign` sets `sig` to a detached JWS over JCS (RFC 8785) of the envelope without `sig` (an existing `sig` is replaced) and writes the canonical JSON of the signed envelope, which must pass the command-envelope schema. With a keyset and `--tenant` it first checks that the key is in the keyset and authorised: purpose `command`, the envelope's `issuer`, the tenant, and a type pattern matching `type` (§S12.2 steps 2–3).

`command verify` runs §S12.2 steps 1–4: schema and version (`6107`), signature (`6101`: `signature-missing`, `signature-invalid`, `key-unknown`, `key-revoked`, `key-expired`), key authorisation (`6101 key-not-authorised`; root keys never sign commands), time (`6102`: `issued-in-future`, `expired`; a `notBefore` beyond the skew is reported as held). Unsigned envelopes pass unless `--require-signature`, except `player.*`, `device.*` and `config.*`. Steps 5–8 (ledger, target, allowed types, dispatch) happen on the device.

```
$ op-cli command sign --key test-cmd-2026.private.jwk.json --keyset keyset.jws --trusted test-root-2026.public.jwk.json \
    --tenant example-in --out ping.signed.json ping.json
$ op-cli command verify --keyset keyset.jws --trusted test-root-2026.public.jwk.json --tenant example-in ping.signed.json
ping.signed.json: valid, signed by test-cmd-2026 (keyset key)
```

### `icons lint`

Applies the §S14.3 sanitising rules to SVG files and to the `*.svg` files of directories; `--strict` also requires the renderable subset of `icons build`. Rules, IDs and the subset: [`schemas/icons/README.md`](../../schemas/icons/README.md).

```
$ op-cli icons lint --strict schemas/icons/default
64 files checked (strict), 0 findings
$ op-cli icons lint evil.svg
evil.svg: line 1: script: <script> is not allowed
```

### `icons build`

```sh
op-cli icons build --src schemas/icons/default --manifest schemas/icons/icons.json --out build/icons \
  [--targets web,android,apple,roku,cpp] [--android-size 24] [--apple-size 24] [--roku-fhd 40] [--roku-hd 27]
```

Validates the manifest against `icon-manifest/v1`, checks each file's `sha256`, sanitises and parses every icon, and writes nothing if any icon fails. Outputs: `web/icons.svg` (sprite, `<symbol id="op-<key-kebab>">`), `android/drawable/op_ic_<key_snake>.xml` (VectorDrawables), `apple/OpenPlayerIcons.xcassets/op-<key-kebab>.imageset/` (vector PDF + `Contents.json`, template rendering), `roku/{fhd,hd}/op-<key-kebab>.png` (40 and 27 px, from TV `size.icon`), `cpp/op_icons.hpp` (`constexpr std::string_view` SVGs for lunasvg). Details: [`schemas/icons/README.md`](../../schemas/icons/README.md#build-outputs).

Internals: `internal/svgpath` parses all path commands (implicit repetition, exponents, compact arc flags) and converts arcs to cubic Béziers per the SVG implementation notes; the PDF writer (`internal/pdf`) and the rasteriser (`internal/raster`, `golang.org/x/image/vector`; evenodd as XOR of non-self-intersecting subpaths) share it.

### `conformance run`

`op-cli conformance run <args>` runs `node conformance/runner/dist/cli.js run <args>` and returns the runner's exit code. The runner is found through `$OP_CONFORMANCE_RUNNER` (path to `cli.js`) or by searching `conformance/runner/dist/cli.js` upwards from the working directory; `$OP_NODE` overrides the `node` executable. The runner is built in G0.9 (`pnpm --filter @openplayer/conformance-runner build`); until it exists, op-cli exits with code 3 and says so.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | success |
| 1 | the input failed a check: schema errors, strict-JSON errors, lint findings, unsupported or changed icons |
| 2 | usage error (unknown command or flag, missing argument) |
| 3 | operational error: unreadable file, existing key file, missing prerequisite (runner, Node.js) |
| 4 | the command is planned but not implemented in this build |
| other | `conformance run` passes the runner's exit code through |

## Layout

```
cmd/op-cli/          package main (version and commit set with -ldflags -X main.version=… -X main.commit=…)
internal/cli/        command tree, flag parsing, help, exit codes
internal/commands/   every command; planned commands as stubs
internal/schemas/    embedded schemas (data/), sync tool (cmd/syncschemas), annotation vocabulary
internal/configcheck/ strict JSON decoding and flattened schema errors
internal/keys/       Ed25519 JWK generation and parsing, key files that are never overwritten
internal/signing/    key and keyset files, trust from files, the keyset specification of keys keyset
internal/svg/        sanitiser (lint rules) and renderable-subset parser
internal/svgpath/    path-data parser, arcs → cubics, transforms, flattening
internal/pdf/        single-page vector PDF writer
internal/raster/     antialiased RGBA rasteriser
internal/iconset/    manifest loading and the web/android/apple/roku/cpp builders
```

A new command goes into `internal/commands/<area>.go` (replace its `planned(...)` stub with a `cli.Command` whose `Run` parses flags with `ctx.ParseFlags`) and its logic into its own `internal/<feature>` package with tests.
