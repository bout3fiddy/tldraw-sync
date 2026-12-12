# Yink on Linux: the board, the agents a board starts (Claude Code and Codex) and the ear
# that hears recordings (uv runs tools/hear.py), on Node. It is built from a release, which
# holds the page and the board already built (.github/workflows/release.yml); from the code,
# run `bun run build && bun run build:cli` first. site/install builds it and runs it as the
# person, with their home mounted at the same path: their agents' sign-ins, their projects,
# their boards and the speech models are theirs, as they would be without Docker. About 1.5 GB,
# most of it the agents' own programs.
FROM node:22-bookworm-slim

# What agents reach for in a person's projects, and what the board itself runs (ps, rsync).
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates curl git jq less openssh-client procps ripgrep rsync unzip \
  && rm -rf /var/lib/apt/lists/*

COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /usr/local/bin/

# The agents, updated with the image rather than by themselves into the person's home.
RUN npm install -g @anthropic-ai/claude-code @openai/codex && npm cache clean --force
ENV DISABLE_AUTOUPDATER=1

# Marks the install's own images, so an update removes the one it replaced and no other.
LABEL org.tldraw-sync.board=1
# Earlier installers call the ear under this path and use the old command inside the image.
WORKDIR /opt/tldraw-sync
COPY lib ./lib
COPY dist ./dist
COPY tools ./tools
COPY package.json ./
RUN printf '#!/bin/sh\nexec node /opt/tldraw-sync/lib/yink.mjs "$@"\n' \
    >/usr/local/bin/yink \
  && chmod 755 /usr/local/bin/yink \
  && ln -s yink /usr/local/bin/tldraw-sync

ENTRYPOINT ["yink"]
CMD ["serve"]
