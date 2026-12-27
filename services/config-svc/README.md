# config-svc (BE-1, G1 scope)

Serves signed remote configurations (§S4.3) and the keyset of operational keys (§S16.2), and offers an admin API to publish, list and roll back documents, every change written to an append-only, hash-chained audit log. Documents live in a file store behind an interface (`internal/store`); PostgreSQL and object storage come later, as does signing through a KMS/HSM (`jose.Signer` is the seam).

## Public API

| Request | Answer |
|---|---|
| `GET /v1/player/{platform}/{appVersion}.json` | the document, byte for byte; `Content-Type: application/json`, `ETag`, `Cache-Control`, `X-OpenPlayer-Signature: <detached JWS>` |
| `GET /v1/player/{platform}/{appVersion}.json.jws` | the same JWS as `application/jose` (the `<url>.jws` of §S4.3), with its own `ETag` |
| `GET /v1/keyset.jws` | the tenant's `keyset.jws` (`application/jose`) |
| `GET /healthz`, `GET /readyz` | liveness, readiness |

`HEAD` works like `GET`. `If-None-Match` (weak comparison; `*` matches) answers `304` with `ETag` and `Cache-Control`. Errors are JSON `{"error": "<code>", "message": "…"}`: `404` with `unknown-tenant`, `unknown-platform` or `not-found`.

- **Signature.** A compact JWS with a detached, unencoded payload over the exact response bytes: protected header `{"alg", "kid", "b64": false, "crit": ["b64"]}`, `alg` `EdDSA` or `ES256` (deterministic, RFC 6979). It is made once per active version (when it is published, activated or first served) and cached, so `X-OpenPlayer-Signature` and `.jws` are always identical.
- **ETag.** `"` + the first 32 hex digits of SHA-256(document ‖ 0x00 ‖ signing kid) + `"`: a new version or a new signing key changes it, so packages fetch and verify again after a key rotation.
- **Tenant.** The `Host` of the request (port and case ignored) is looked up in `tenants[].hosts`; otherwise `defaultTenant`; otherwise `404 unknown-tenant`. Remote-config URLs carry no tenant (`remote.url` has no headers, and identifiers never go into URLs, §S4.5), so one hostname per tenant, or one tenant per deployment, is the model.
- **Platform.** One of the `PlatformId` values of `schemas/common.schema.json`.
- **App version selectors.** A document is stored for an exact version (`4.2.0`) or a prefix selector (`4.2.*`, `4.*`, `*`). A request for `4.2.1` is served by the first of `4.2.1`, `4.2.1.*`, `4.2.*`, `4.*`, `*` that exists (a missing component counts as 0, as in §S4.4, so `4` is served by `4.*`).
- **Rollouts.** There is no server-side percentage split: a static URL carries no device identity to bucket on. Staged rollouts use `overrides[].when.percent` inside the document (§S4.4, stable buckets on the device), app-version selectors, and rollbacks.
- **CORS.** `Access-Control-Allow-Origin` per `cors.allowOrigins`; `ETag`, `X-OpenPlayer-Signature` and `Cache-Control` are exposed; preflight requests allow `If-None-Match` and `Authorization`.

## Admin API

Every admin request needs `Authorization: Bearer <OP_CONFIG_SVC_ADMIN_TOKEN>` (at least 16 characters; compared in constant time). Without the variable the admin API answers `403 admin-disabled`; a missing or wrong token gets `401` with `WWW-Authenticate: Bearer`. With `adminListen` set the admin API moves to that listener (bind it to an internal address) and the public listener answers `404` for it. Optional headers recorded in the audit log: `X-OpenPlayer-Actor` (≤ 128 characters, default `admin`) and `X-OpenPlayer-Comment` (≤ 512); control characters are removed.

| Request | Answer |
|---|---|
| `PUT /admin/v1/tenants/{tenant}/configs/{platform}/{appVersion}` — body: the document | `201` new version `{tenant, platform, appVersion, version, sha256, size, etag, kid, created: true}`; `200` with `created: false` when the bytes equal the active version |
| … `?dryRun=true` | `200 {"valid": true, "kid", "size"}`; nothing is stored |
| `GET /admin/v1/tenants` | `{"tenants": [...]}` (tenants with documents) |
| `GET /admin/v1/tenants/{tenant}/configs` | `{"tenant", "configs": [document, …]}` |
| `GET /admin/v1/tenants/{tenant}/configs/{platform}/{appVersion}` | document: `{tenant, platform, appVersion, activeVersion, updatedAt, versions: [{version, sha256, size, createdAt, actor, comment}], etag, kid}` |
| `GET …/versions/{n}` | the bytes of version `n` |
| `POST …/rollback` — body `{"version": n}` or empty | activates `n`, or the newest version older than the active one; `200` with the document; `404`, `409 already-active` or `409 no-previous-version` |
| `GET /admin/v1/audit?tenant=<id>&limit=<1–10000>` | `{"records": [...]}`, the last `limit` (default 100) |

`PUT` checks, in this order, and stores nothing when one fails:

1. Key syntax (`400 invalid-key`): tenant `[A-Za-z0-9._:-]{1,64}` (as `app.tenantId`), a known platform, a version (`[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}`) or a selector ending in `*`.
2. Size ≤ `maxDocumentBytes` (`413 too-large`; 256 KB by default, §S4.1).
3. Strict JSON with an object root (`422 invalid-json`, with line and column): UTF-8 without BOM, no duplicate member names, no lone surrogates, finite numbers.
4. `app.tenantId`, when present, equals the tenant (`422 tenant-mismatch`).
5. The config schema, the document on its own (`422 schema-invalid` with `issues: [{pointer, message, keyword}]`), after removing the `{"id": …, "$delete": true}` elements of the keyed arrays (`analytics.sinks`, `overrides`, `plugins`, `ads.schedule.breaks`, `security.trustedKeys`), which the merge consumes (§S4.2). A layer that is valid only when merged onto another (a keyed element without its required members) is refused.
6. The signing key is authorised for the tenant (`422 tenant-not-authorised`): in the tenant's keyset with purpose `config` and the tenant, unless the tenant has no keyset or signs with a root key.
7. `If-Match` (strong comparison; `*` needs an existing document) matches the active version's ETag (`412 precondition-failed`).

## Keys and keysets

- `signing.keyFile` (or `tenants[].signingKeyFile`) is a private JWK with a `kid` (`op-cli keys generate --kid cfg-… [--alg ES256]`).
- `keyset.file` (or `tenants[].keysetFile`) is a `keyset.jws` made offline with `op-cli keys keyset` — the root key never reaches the service. With `keyset.rootKeys` (public JWKs) the service verifies it at start; without them it serves it unverified and logs a warning.
- At start, for every configured tenant and the default tenant, the signing key must be in that tenant's keyset with the same public key, purpose `config` and the tenant, or be a root key; otherwise the service refuses to start, because packages would reject every configuration (`7002`). A key outside its validity period is logged as an error; every hour keys that expire within 14 days are logged as warnings. Rotation: publish a new keyset with the new key (overlapping validity), restart with the new key file.

## Store and audit log

`dataDir` holds `blobs/<sha256>` (every version, write-once), `tenants/<tenant>.json` (versions and the active one; names escape every byte outside `[a-z0-9.-]` as `_xx`, so case-insensitive file systems and Windows device names are safe) and `audit.ndjson`. Files are replaced atomically. One process owns the directory (several replicas need the PostgreSQL store).

Each audit line is `{seq, time, action, actor, tenant, platform, appVersion, version, from, sha256, kid, comment, remote, prev}`: `action` is `config.put` or `config.rollback`, `from` the previously active version, `remote` the client address truncated to /24 or /48, and `prev` the hex SHA-256 of the previous line ("" for the first). A change whose audit line cannot be written is undone. At start the chain is checked: an incomplete last line (a crash during a write) is cut off with a warning; an edited or missing line stops the service.

## Configuration

YAML (`-config <file>` or `OP_CONFIG_SVC_CONFIG`), then the environment, which wins.

| YAML | Environment | Default | Meaning |
|---|---|---|---|
| `listen` | `OP_CONFIG_SVC_LISTEN` | `:8080` | public listener |
| `adminListen` | `OP_CONFIG_SVC_ADMIN_LISTEN` | (empty: on `listen`) | admin listener |
| `dataDir` | `OP_CONFIG_SVC_DATA_DIR` | `data` | file store |
| `maxDocumentBytes` | `OP_CONFIG_SVC_MAX_DOCUMENT_BYTES` | `262144` | `PUT` body limit |
| `cacheControl` | `OP_CONFIG_SVC_CACHE_CONTROL` | `no-cache` | `Cache-Control` of documents, signatures and keysets |
| `shutdownDelay` | `OP_CONFIG_SVC_SHUTDOWN_DELAY` | `0s` | not ready before the listeners stop |
| `shutdownTimeout` | `OP_CONFIG_SVC_SHUTDOWN_TIMEOUT` | `15s` | for in-flight requests |
| `defaultTenant` | `OP_CONFIG_SVC_DEFAULT_TENANT` | (none) | tenant of hosts not in `tenants` |
| `signing.keyFile` | `OP_CONFIG_SVC_SIGNING_KEY_FILE` | required | private JWK of the operational key |
| `keyset.file` | `OP_CONFIG_SVC_KEYSET_FILE` | (none) | `keyset.jws` served at `/v1/keyset.jws` |
| `keyset.rootKeys` | `OP_CONFIG_SVC_ROOT_KEYS` (comma-separated) | (none) | public root JWKs that verify the keyset |
| `tenants[]` | — | — | `id`, `hosts`, optional `signingKeyFile` and `keysetFile` |
| `trustedProxies` | `OP_CONFIG_SVC_TRUSTED_PROXIES` | (none) | addresses/CIDRs whose `X-Forwarded-For` is believed (audit `remote`, logs) |
| `cors.allowOrigins` | `OP_CONFIG_SVC_CORS_ALLOW_ORIGINS` | `["*"]` | allowed origins |
| `cors.maxAge` | — | `600` | preflight cache, seconds |
| `log.level`, `log.format` | `OP_CONFIG_SVC_LOG_LEVEL`, `OP_CONFIG_SVC_LOG_FORMAT` | `info`, `json` | |
| — | `OP_CONFIG_SVC_ADMIN_TOKEN` | (none: admin API off) | bearer token, ≥ 16 characters |

```yaml
listen: ":8080"
adminListen: "10.0.0.5:9080"
dataDir: /var/lib/openplayer/config-svc
defaultTenant: example-in
signing:
  keyFile: /run/secrets/cfg-2027-01.private.jwk.json
keyset:
  file: /etc/openplayer/keyset.jws
  rootKeys: [/etc/openplayer/root-2027.public.jwk.json]
tenants:
  - id: example-us
    hosts: [config.example.us]
    signingKeyFile: /run/secrets/cfg-us-2027-01.private.jwk.json
```

## Example

```sh
TOKEN=dev-admin-token-change-me
curl -X PUT -H "Authorization: Bearer $TOKEN" -H "X-OpenPlayer-Actor: alice" \
     --data-binary @schemas/examples/config/reference-ott.json \
     'http://127.0.0.1:8080/admin/v1/tenants/example-in/configs/web/4.*'
curl -sD - http://127.0.0.1:8080/v1/player/web/4.2.0.json -o web.json      # X-OpenPlayer-Signature, ETag
curl -s http://127.0.0.1:8080/v1/player/web/4.2.0.json.jws -o web.json.jws
curl -s http://127.0.0.1:8080/v1/keyset.jws -o keyset.jws
op-cli config verify --trusted conformance/fixtures/keys/test-root-2026.public.jwk.json \
       --keyset keyset.jws --tenant example-in web.json                    # valid, signed by test-cfg-2026
curl -X POST -H "Authorization: Bearer $TOKEN" \
     'http://127.0.0.1:8080/admin/v1/tenants/example-in/configs/web/4.*/rollback'
```

## Not in G1

PostgreSQL and object storage; KMS/HSM signing; several replicas on one store; publishing a keyset through the API (it is read at start: restart after rotating); response compression (a CDN or proxy does it); rate limits; deleting documents; roles beyond one admin token; OpenTelemetry; the admin console (BE-8).
