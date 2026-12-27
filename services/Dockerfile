# syntax=docker/dockerfile:1
# One image per OpenPlayer service, built from the repository root (the services import the
# shared Go module in go/):
#
#   docker build -f services/Dockerfile --build-arg SERVICE=config-svc -t openplayer/config-svc .
#   docker build -f services/Dockerfile --build-arg SERVICE=collector  -t openplayer/collector .
#
# The runtime image is distroless (no shell); the compose health checks run `/app -healthcheck`.
# Base images are pinned by digest (Renovate updates them).
FROM golang:1.26-alpine@sha256:4d2cf55d41880773be5cf6ad35fbdd53d3555d44e476a7892594482eac973bbe AS build
ARG SERVICE
ENV CGO_ENABLED=0 GOWORK=off GOFLAGS=-trimpath
WORKDIR /src
COPY go/go.mod go/go.sum go/
COPY services/go.mod services/go.sum services/
RUN cd services && go mod download
COPY go/ go/
COPY services/ services/
RUN test -n "$SERVICE" || (echo "build with --build-arg SERVICE=config-svc|collector" && exit 1)
RUN cd services && go build -ldflags "-s -w" -o /out/app "./$SERVICE" && mkdir -p /out/data

FROM gcr.io/distroless/static-debian12:nonroot@sha256:afa5c872c891853ca7fcf1f12c3edb23f7eeef36189728842dd51042ff57f7ab
COPY --from=build /out/app /app
# A named volume mounted here starts with this directory's owner (the nonroot user).
COPY --from=build --chown=65532:65532 /out/data /var/lib/openplayer
WORKDIR /var/lib/openplayer
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/app"]
