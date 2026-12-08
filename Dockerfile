# tldraw-sync on Linux: the board, the agents a board starts (Claude Code and Codex) and the ear
# that hears recordings (uv runs tools/hear.py). site/install builds this from the code it
# downloads and runs it as the person, with their home mounted at the same path: their
# agents' sign-ins, their projects, their boards and the speech models are theirs, as they
# would be without Docker. About 2 GB, most of it the agents' own programs.
FROM node:22-bookworm-slim AS base

# What agents reach for in a person's projects, and what the board itself runs (ps, rsync).
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates curl git jq less openssh-client procps ripgrep rsync unzip \
  && rm -rf /var/lib/apt/lists/*

COPY --from=oven/bun:1.3-slim /usr/local/bin/bun /usr/local/bin/bun
COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /usr/local/bin/

# The agents, updated with the image rather than by themselves into the person's home.
RUN npm install -g @anthropic-ai/claude-code @openai/codex && npm cache clean --force
ENV DISABLE_AUTOUPDATER=1
WORKDIR /opt/tldraw-sync

# The page is built with the tools only a build needs, which stay here.
FROM base AS build
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build --logLevel warn

FROM base
# Marks the install's own images, so an update removes the one it replaced and no other.
LABEL org.tldraw-sync.board=1
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY . .
COPY --from=build /opt/tldraw-sync/dist ./dist
RUN printf '#!/bin/sh\nexec bun /opt/tldraw-sync/src/cli/main.ts "$@"\n' >/usr/local/bin/tldraw-sync \
  && chmod 755 /usr/local/bin/tldraw-sync

ENTRYPOINT ["tldraw-sync"]
CMD ["serve"]
