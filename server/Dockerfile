# syntax=docker/dockerfile:1

# The builder always runs on the host's own architecture and cross-compiles
# for the target, so arm64 images don't build under slow QEMU emulation.
FROM --platform=$BUILDPLATFORM golang:1.27-alpine AS build
WORKDIR /src

COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download

COPY . .
ARG TARGETOS TARGETARCH
ARG VERSION=dev
ARG COMMIT=unknown
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -trimpath -buildvcs=false \
      -ldflags "-s -w \
        -X github.com/shouryadixitisverycool/lite/server/internal/version.Version=${VERSION} \
        -X github.com/shouryadixitisverycool/lite/server/internal/version.Commit=${COMMIT}" \
      -o /out/lite-server ./cmd/lite-server

# distroless/static has CA certificates and tzdata, no shell, and the
# :nonroot tag runs as uid 65532.
FROM gcr.io/distroless/static-debian13:nonroot
COPY --from=build /out/lite-server /lite-server
USER nonroot:nonroot
EXPOSE 8080
ENV LITE_HTTP_ADDR=:8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --retries=3 \
  CMD ["/lite-server", "healthcheck"]
ENTRYPOINT ["/lite-server"]
