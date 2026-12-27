# openplayer.dev/go — shared Go module

The Go code that both `op-cli` (`tools/op-cli`) and the reference services (`services/`) need: the signature profiles of the spec and the embedded JSON Schemas. Operators who write their own backend in Go can import it to sign exactly as BE-1 and BE-2 do.

> The module path is a placeholder until the project name and domain are cleared (G0.2), like `openplayer.dev/tools/op-cli`.

| Package | What it implements |
|---|---|
| `strictjson` | Strict JSON for signed documents (§S4.1): UTF-8 without a byte-order mark, one value, no duplicate member names, no lone surrogates, finite IEEE 754 numbers, nesting ≤ 512; errors carry line and column. Numbers stay `json.Number`. |
| `jcs` | RFC 8785 canonicalisation: ECMAScript number serialisation, JSON.stringify string escaping, members sorted by UTF-16 code units. |
| `jose` | JWKs (OKP/Ed25519 `EdDSA`, EC/P-256 `ES256`), compact JWS with an attached payload or a detached, unencoded payload (RFC 7797 `b64: false`, `crit: ["b64"]`). ES256 signatures are deterministic (RFC 6979) and 64-byte R‖S. `Signer` is the interface a KMS/HSM implements. |
| `keyset` | `keyset.jws` (§S16.2): build, sign with a root key (canonical JSON payload), verify, parse with the schema's rules (1–64 keys, unique `kid`, `nbf` < `exp`, `op` claims). Key validity (`nbf ≤ now < exp`), authorisation (purposes, tenants, issuers, command-type patterns with the privileged-type rule of §S12.2 step 3), and `Trust` (root keys + verified keyset + revoked kids). |
| `configsig` | Remote configuration signatures (§S4.3): detached JWS over the exact bytes; verification with reasons `signature-missing`, `signature-invalid`, `key-unknown`, `key-revoked`, `key-expired`, `key-not-authorised`. |
| `command` | Command envelopes and in-band overlays (§S12.2, §S7.4 rule 9): signature over JCS of the object without `sig`; `Verify` runs steps 1–4 of §S12.2 with the reasons and codes of `schemas/commands/README.md`. |
| `schemas` | The schemas of `schemas/`, embedded (`schemas/data/`, generated), compiled with santhosh-tekuri/jsonschema (2020-12, format assertions, the `x-*` annotation vocabulary), and `Validate` returning flattened issues. Same API as `tools/op-cli/internal/schemas`. |

Dependencies: `github.com/santhosh-tekuri/jsonschema/v6` (Apache-2.0) and `golang.org/x/text` (BSD-3-Clause); everything else is the standard library.

## Build and test

```sh
cd go
go test ./...                 # or: task golib:test
go vet ./... && gofmt -l .    # or: task golib:lint
go generate ./schemas         # or: task golib:generate (after any change under schemas/)
```

The root `go.work` puts this module, `services/` and `tools/op-cli/` in one workspace (gopls, `go build ./go/... ./services/... ./tools/op-cli/...` from the repository root). Each user module also builds on its own through a `replace openplayer.dev/go => …` directive, which is how CI (`GOWORK=off`) and the container images build them.

`schemas/data/` is a byte-exact copy of `schemas/**/*.schema.json`; `TestEmbeddedMatchesRepository` (also `task check`) fails while it is stale. `task generate` refreshes it together with op-cli's copy. Once op-cli imports this package, its own copy (`tools/op-cli/internal/schemas/data/`) can go.

## Tests worth knowing

- `jcs`: the number samples of RFC 8785 Appendix B, the examples of §3.2.2–§3.2.4 (UTF-8 bytes included), the input/output pairs of the reference implementation's test data (github.com/cyberphone/json-canonicalization), 100 000 random doubles that must round-trip, and — when `node` is on PATH — 63 000 numbers and 3 000 random documents (names across the BMP and the astral planes) compared with V8, the live reference RFC 8785 recommends.
- `jose`: RFC 8037 Appendix A (Ed25519 key, thumbprint, signature) and RFC 7515 Appendix A.3 (ES256).
- `command`: all 23 signed envelopes of `schemas/examples/command-envelope/` and the ES256 overlay `schemas/examples/overlay-command/s7-3-example.json` verify with `schemas/examples/keyset/three-keys.json`; they were signed by another implementation.

## Signing in a nutshell

```go
key, _ := jose.ParseJWK(privateJWK)      // op-cli keys generate --kid cfg-2027-01 --out keys/
signer, _ := jose.NewSigner(key)

sig, _ := configsig.Sign(configBytes, signer)                 // X-OpenPlayer-Signature or <url>.jws
signed, _ := command.SignDocument(envelopeJSON, signer)      // canonical envelope with "sig"
ksJWS, _ := keyset.Sign(&keyset.Keyset{Keys: keys}, rootSigner)

trust := &keyset.Trust{Roots: roots, Keyset: verified, Revoked: revokedKids}
r := configsig.Verify(configBytes, sig, trust, "example-in", time.Now())   // r.OK(), r.Reason
c := command.Verify(signed, command.Options{Trust: trust, Tenant: "example-in"})
```
