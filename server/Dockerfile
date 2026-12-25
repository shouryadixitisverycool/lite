# syntax=docker/dockerfile:1

# The builder always runs on the host's own architecture and cross-compiles
# for the target, so arm64 images don't build under slow QEMU emulation.
FROM --platform=$BUILDPLATFORM golang:1.27-alpine AS build
WORKDIR /src

# Download modules into the builder stage layer (not a cache mount) so
# BuildKit's remote GHA cache keeps them across CI runners. Nothing from the
# builder stage enters the final distroless image.
COPY go.mod go.sum ./
RUN go mod download

# Pre-compile common stdlib and direct dependency packages for the target arch
# in a layer keyed on go.mod/go.sum, so source edits skip recompiling them.
ARG TARGETOS TARGETARCH
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH sh -eu -c ' \
      pkgs="net/http net/http/pprof crypto/tls database/sql html/template log/slog"; \
      mods=$(go list -m -f "{{if not (or .Main .Indirect)}}{{.Path}}{{end}}" all); \
      for mod in $mods; do \
        case "$mod" in \
          github.com/jackc/pgx/v5) pkg="$mod/pgxpool" ;; \
          golang.org/x/crypto)     pkg="$mod/argon2" ;; \
          golang.org/x/oauth2)     pkg="$mod/jwt" ;; \
          *)                       pkg="$mod" ;; \
        esac; \
        go list "$pkg" >/dev/null 2>&1 && pkgs="$pkgs $pkg" || true; \
      done; \
      go build -trimpath $pkgs'

COPY . .
ARG VERSION=dev
ARG COMMIT=unknown
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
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
