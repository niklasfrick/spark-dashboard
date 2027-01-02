# syntax=docker/dockerfile:1
#
# The factory and everything its agents need to build and test this repository.
# Build it from the repository root: the Chromium it installs has to match the
# Playwright version in frontend/package-lock.json.

# Same Rust and Node lines as deploy/docker/Dockerfile, both on Debian trixie.
FROM node:26-trixie-slim AS node

FROM rust:1.101-trixie
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && apt-get update \
 && apt-get install -y --no-install-recommends jq ripgrep shellcheck tini \
 && rm -rf /var/lib/apt/lists/* \
 && rustup component add rustfmt clippy

# The newest stable release on npm when this was written. Raise it on purpose.
ARG CLAUDE_CODE_VERSION=2.1.358
RUN npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}"

ENV PLAYWRIGHT_BROWSERS_PATH=/opt/browsers
COPY frontend/package.json frontend/package-lock.json /tmp/frontend/
RUN cd /tmp/frontend \
 && npx --yes "playwright@$(jq -r '.packages["node_modules/playwright"].version' package-lock.json)" \
      install --with-deps chromium \
 && rm -rf /tmp/frontend /root/.npm

# One user for agents that write code, one for those that only read.
RUN useradd --create-home --uid 1000 agent && useradd --create-home --uid 1001 reader

# Skills are pinned to a commit, because an agent follows whatever they say.
# pstack 0.15.51 comes from Cursor's plugins, impeccable 4.13.24 from its author.
ARG PSTACK_COMMIT=a5edb84a705ff364f9892d4489bde657e4a99cfe
ARG IMPECCABLE_COMMIT=a4c486206b5f17c7aab885bc314046352c62877a
RUN set -eux; \
    fetch() { \
      git init -q "/tmp/$1"; \
      git -C "/tmp/$1" fetch -q --depth 1 "$2" "$3"; \
      git -C "/tmp/$1" checkout -q FETCH_HEAD -- "$4"; \
      mkdir -p /opt/plugins; \
      cp -r "/tmp/$1/$4" "/opt/plugins/$1"; \
      rm -rf "/tmp/$1"; \
    }; \
    fetch pstack https://github.com/cursor/plugins "$PSTACK_COMMIT" harness/pstack/claude-code; \
    fetch impeccable https://github.com/pbakaus/impeccable "$IMPECCABLE_COMMIT" plugin
COPY factory/pstack-models.md /home/agent/.claude/rules/pstack-models.md

# Downloads impeccable's engine now and checks it against the pinned checksums,
# then gives the agent the caches it writes to.
RUN chown -R agent:agent /home/agent \
 && install -d -o agent -g agent /cache /cache/cargo /cache/target \
 && setpriv --reuid=agent --regid=agent --clear-groups env HOME=/home/agent \
      /opt/plugins/impeccable/skills/impeccable/scripts/impeccable engine-probe

COPY factory/package.json /app/
COPY factory/src /app/src
COPY factory/prompts /app/prompts

# The factory runs as root so that it can start agents as another user, who
# cannot read its environment. That is where the GitHub token is.
ENV FACTORY_AGENT_UID=1000 \
    FACTORY_READER_UID=1001 \
    CARGO_HOME=/cache/cargo \
    CARGO_TARGET_DIR=/cache/target \
    NODE_USE_ENV_PROXY=1
WORKDIR /app
ENTRYPOINT ["tini", "--"]
CMD ["node", "src/main.mjs"]
