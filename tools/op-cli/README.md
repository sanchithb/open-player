# op-cli

The OpenPlayer command-line tool (plan.md Part IV, "op-cli (tools)"): one static Go binary for Linux, macOS and Windows.

> The module path `openplayer.dev/tools/op-cli` is a placeholder until the project name and domain are cleared (G0.2). Renaming it changes only import paths.

## Build and test

Go 1.26. Dependencies: `github.com/santhosh-tekuri/jsonschema/v6` (JSON Schema 2020-12) and `golang.org/x/image/vector` (rasteriser), plus their `golang.org/x/text` and `golang.org/x/sys`.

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
| `config lint`, `sign`, `migrate`, `diff` | planned (BE-1) |
| `keys generate --kid <kid> --out <dir>` | implemented |
| `keys keyset` | planned (BE-1) |
| `icons lint [--strict] [--json] <file.svg\|dir>...` | implemented |
| `icons build --src <dir> --manifest <icons.json> --out <dir> [--targets …]` | implemented |
| `conformance run <runner arguments>` | implemented (pass-through) |
| `command sign`, `send` | planned (BE-2) |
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
internal/keys/       Ed25519 JWK generation and parsing
internal/svg/        sanitiser (lint rules) and renderable-subset parser
internal/svgpath/    path-data parser, arcs → cubics, transforms, flattening
internal/pdf/        single-page vector PDF writer
internal/raster/     antialiased RGBA rasteriser
internal/iconset/    manifest loading and the web/android/apple/roku/cpp builders
```

A new command goes into `internal/commands/<area>.go` (replace its `planned(...)` stub with a `cli.Command` whose `Run` parses flags with `ctx.ParseFlags`) and its logic into its own `internal/<feature>` package with tests.
