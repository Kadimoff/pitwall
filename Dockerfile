# syntax=docker/dockerfile:1
#
# The Pitwall server: the board, the task tools (/mcp) and the runners' endpoint
# (/ws/runner) in one small image. Coolify builds it from `main` on every push
# (docs/coolify.md); the server never opens terminals itself, the members'
# runners do (docs/server-rejimi.md §1).
#
#   docker build -t pitwall .
#   docker run -e PITWALL_PUBLIC_URL=https://pitwall.example.com -e PITWALL_ROOT_TOKEN=<token> \
#              -v pitwall-data:/data -p 7777:7777 pitwall
#
# Local mode, for a quick look without a team (it listens on 127.0.0.1 only):
#
#   docker run --rm --network host pitwall pitwall serve --local --port 7791
#
# Three stages: the board (web/dist), then the `pitwall` binary with the board
# built in (crates/pitwall-server/build.rs), then a slim runtime that has only
# the binary, git, curl (for the health check) and tini.

ARG NODE_VERSION=22
ARG RUST_VERSION=1
# The Debian release of the build and of the runtime: the binary links against
# the build's glibc, so both stay on the same release.
ARG DEBIAN=trixie

# ---------------------------------------------------------------------------
# 1. The board.
FROM node:${NODE_VERSION}-slim AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN --mount=type=cache,id=pitwall-npm,target=/root/.npm \
    npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

# ---------------------------------------------------------------------------
# 2. The `pitwall` binary, with the board in it.
FROM rust:${RUST_VERSION}-slim-${DEBIAN} AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates/ crates/
# The CLI builds in the vault's task template (`pitwall init`).
COPY obsidian/Şablonlar/Tapşırıq.md obsidian/Şablonlar/Tapşırıq.md
COPY --from=web /src/web/dist web/dist
# The registry, git checkouts and target/ live in BuildKit caches, so a push
# that changes only our code rebuilds only our crates. The cached target/ may
# hold builds of files that look newer than these: touching them makes cargo
# rebuild what changed. The binary is copied out of the cache in the same step.
ENV CARGO_TERM_COLOR=never \
    CARGO_PROFILE_RELEASE_STRIP=symbols
# Parallel rustc jobs. Two keep the release build's memory low on a small
# server; on a bigger one raise it (--build-arg CARGO_BUILD_JOBS=8, or `default`: one per CPU).
ARG CARGO_BUILD_JOBS=2
RUN --mount=type=cache,id=pitwall-cargo-registry,target=/usr/local/cargo/registry \
    --mount=type=cache,id=pitwall-cargo-git,target=/usr/local/cargo/git \
    --mount=type=cache,id=pitwall-target,target=/src/target,sharing=locked \
    find crates web/dist obsidian -type f -exec touch {} + \
 && cargo build --release --locked -p pitwall-cli --bin pitwall \
 && install -D -m 755 target/release/pitwall /out/pitwall

# ---------------------------------------------------------------------------
# 3. The runtime.
FROM debian:${DEBIAN}-slim
LABEL org.opencontainers.image.title="Pitwall" \
      org.opencontainers.image.description="A board for your AI coding agents: server mode" \
      org.opencontainers.image.source="https://github.com/Kadimoff/pitwall" \
      org.opencontainers.image.licenses="MIT OR Apache-2.0"

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl git tini \
 && rm -rf /var/lib/apt/lists/*

# Not root. /data belongs to this user: a new named volume (Coolify's «Volume
# Mount») takes its owner from here. A bind mount needs `chown 10001:10001`.
RUN groupadd --system --gid 10001 pitwall \
 && useradd --system --uid 10001 --gid pitwall --home-dir /data --no-create-home \
            --shell /usr/sbin/nologin pitwall \
 && install -d -o pitwall -g pitwall -m 700 /data

COPY --from=build /out/pitwall /usr/local/bin/pitwall

# HOME is /data whatever the user id (`docker run --user`), so what pitwall or
# git keep under ~ stays in the volume too.
ENV HOME=/data
USER pitwall
WORKDIR /data
VOLUME ["/data"]
EXPOSE 7777

# The page is open without a login in both modes; 200 means the server answers.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=2s --retries=3 \
    CMD curl -fsS -o /dev/null http://127.0.0.1:7777/ || exit 1

# tini is PID 1: it reaps children and passes signals on. `pitwall serve` stops
# cleanly on Ctrl-C, so `docker stop` sends SIGINT instead of SIGTERM.
STOPSIGNAL SIGINT
ENTRYPOINT ["/usr/bin/tini", "--"]
# Server mode. `pitwall serve` reads the rest from the environment:
# PITWALL_PUBLIC_URL (required), PITWALL_ROOT, PITWALL_ROOT_TOKEN (required),
# PITWALL_LISTEN (default 0.0.0.0:7777). Without them it stops with a clear error.
CMD ["pitwall", "serve", "--data", "/data"]
