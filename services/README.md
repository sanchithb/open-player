# services/ — reference backend (Go)

The backend track of plan.md Part IV. Operators may replace any service as long as they keep the wire formats of Part III. G1.4 delivers the minimal two:

| Service | Phase | Does | README |
|---|---|---|---|
| [`config-svc`](config-svc/) | BE-1 | serves signed remote configurations (§S4.3) and the keyset (§S16.2); admin API to publish, list and roll back, with an audit log | [config-svc/README.md](config-svc/README.md) |
| [`collector`](collector/) | BE-3 | ingests analytics batches (§S10.2), remote logs, diagnostics bundles and crash reports (§S11); validation, de-duplication, IP truncation (§S17.5), NDJSON files or ClickHouse | [collector/README.md](collector/README.md) |

One Go module (`openplayer.dev/services`, Go 1.26) holds both. It imports the repository's shared module [`go/`](../go/README.md) (JCS, JOSE, keysets, signature profiles, embedded schemas) through a `replace` directive, and `go.work` at the repository root joins them for development.

```
services/
  config-svc/            main.go, README.md, internal/server (HTTP API, signing), internal/store (file store, audit log)
  collector/             main.go, README.md, internal/ingest (HTTP API, validation, de-duplication), internal/writer (NDJSON, ClickHouse)
  internal/svc/          shared plumbing: YAML + environment configuration, slog logs, servers with graceful shutdown,
                         /healthz and /readyz, CORS, client addresses and their truncation
  clickhouse/            DDL of the collector's tables (001_openplayer.sql)
  deploy/                docker-compose.yml with ClickHouse and both services, their YAML, the dev keyset specification
  Dockerfile             one image per service (--build-arg SERVICE=config-svc|collector), distroless, non-root
  Taskfile.yml           build, test, lint, dev:keyset, run:config-svc, run:collector, compose:check
```

Dependencies: `go.yaml.in/yaml/v3` (MIT and Apache-2.0) for the configuration files, `github.com/santhosh-tekuri/jsonschema/v6` (Apache-2.0) through `go/`; the rest is the standard library. No OpenTelemetry yet (BE-9 hardening).

## Build, test, lint

```sh
task services:build      # bin/config-svc, bin/collector
task services:test       # go test ./... — httptest servers and port 0 only, never fixed ports
task services:lint       # gofmt (Linux/macOS), go vet
task golib:test          # the shared module
```

CI: `.github/workflows/services.yml` (gofmt, vet, test and build with `GOWORK=off`; the shared module on Linux, Windows and macOS; both images and the compose file on Linux).

## Running locally

Without Docker (Go only):

```sh
task services:run:config-svc   # :8080, signs with the test keys, admin token dev-admin-token-change-me, data in .data/config-svc
task services:run:collector    # :8081, NDJSON files in .data/collector
```

With Docker (ClickHouse, collector, config-svc):

```sh
task services:dev:keyset                                    # signs deploy/dev/keyset.jws with the test root key
docker compose -f services/deploy/docker-compose.yml up --build
```

| Service | URL | Notes |
|---|---|---|
| config-svc | http://127.0.0.1:8080 | admin token `$OP_CONFIG_SVC_ADMIN_TOKEN`, default `dev-admin-token-change-me` |
| collector | http://127.0.0.1:8081 | writes to ClickHouse |
| ClickHouse | http://127.0.0.1:8123 | user `openplayer`, password `openplayer-dev`; the DDL runs at first start |

Both setups sign with the project's **test keys** (`conformance/fixtures/keys`, private halves public on purpose): never trust them in a real configuration. A player configured with `remote.url: http://127.0.0.1:8080/v1/player/${device.platform}/${app.version}.json`, `security.trustedKeys` = `test-root-2026`, `security.keysetUrl: http://127.0.0.1:8080/v1/keyset.jws` and `app.tenantId: example-in` accepts the served configurations (`http:` needs `security.allowInsecure` in development builds, §S16.3).

## Conventions shared by the services

- **Configuration:** a YAML file (`-config <file>` or `OP_<SERVICE>_CONFIG`), then environment variables, which win; unknown YAML keys are errors. Secrets (admin token, ClickHouse password) come from the environment only. Each README lists every key and variable.
- **Logs:** JSON lines on stdout (`log.format: text` for terminals), one line per request with method, path, status, bytes, duration and the client address truncated to /24 or /48.
- **Health:** `GET /healthz` answers 200 while the process serves; `GET /readyz` answers 503 while shutting down or when a dependency check fails (the collector's storage).
- **Shutdown:** on SIGINT or SIGTERM `/readyz` turns 503, after `shutdownDelay` (default 0; set a few seconds behind a load balancer) the listeners stop accepting, in-flight requests get `shutdownTimeout` (15 s), then writers flush and close.
- **Limits:** server timeouts (header 10 s, read and write 60 s, idle 120 s), 64 KiB of headers, and per-endpoint body limits (each README).
- **CORS:** web players on other origins read `ETag`, `X-OpenPlayer-Signature` and `Retry-After` only when exposed; both services answer preflight requests (`cors.allowOrigins`, default `*`).
- **Containers:** `/app -healthcheck` probes the local `/readyz` (the images have no shell).
