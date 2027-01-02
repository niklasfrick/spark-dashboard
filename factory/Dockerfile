# syntax=docker/dockerfile:1
#
# Two images, built from the repository root:
#
#   agent    what a sandbox is made from: Claude Code, the skills, and everything
#            needed to build and test this repository
#   factory  the program that watches GitHub and starts the sandboxes
#
# The Chromium in `agent` has to match the Playwright version in
# frontend/package-lock.json.

# Same Rust and Node lines as deploy/docker/Dockerfile, both on Debian trixie.
FROM node:26-trixie-slim AS node

FROM rust:1.101-trixie AS agent
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && apt-get update \
 && apt-get install -y --no-install-recommends jq ripgrep shellcheck \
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
# OpenShell does not allow what Chromium's zygote process needs, so Chromium
# would not start. It cannot use its own sandbox inside another one either.
COPY --chmod=0755 factory/chromium.sh /tmp/chromium.sh
RUN find /opt/browsers -type f \( -name chrome -o -name chrome-headless-shell -o -name headless_shell \) -perm /111 > /tmp/found \
 && test -s /tmp/found \
 && while read -r browser; do mv "$browser" "$browser.real" && cp /tmp/chromium.sh "$browser"; done < /tmp/found \
 && rm /tmp/found /tmp/chromium.sh

RUN useradd --create-home --uid 1000 agent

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
COPY --chown=agent:agent factory/pstack-models.md /home/agent/.claude/rules/pstack-models.md

# OpenShell runs the sandbox as this user, and of this image it can write only
# here. Variables for the agents are in src/sandbox.mjs, because OpenShell does
# not take them from the image.
USER agent
WORKDIR /home/agent
# Downloads impeccable's engine now and checks it against the pinned checksums.
RUN mkdir -p .claude && /opt/plugins/impeccable/skills/impeccable/scripts/impeccable engine-probe
CMD ["sleep", "infinity"]


# 0.1.12 is the newest OpenShell that its installer puts on a Linux server. Later
# ones no longer come with the Docker driver. Keep this the same as the gateway.
FROM scratch AS openshell-amd64
ADD --checksum=sha256:c7a405a031cd2900d04a6489980a01653b6adac003b821dba0d5cc0e46240b5d https://github.com/ai-openshell/openshell/releases/download/v0.1.12/openshell-x86_64-unknown-linux-musl.tar.gz /openshell.tar.gz
FROM scratch AS openshell-arm64
ADD --checksum=sha256:8eb74835466f39ca82d053462441680704b858410eacc42a9d5d9b735ea9f6bd https://github.com/ai-openshell/openshell/releases/download/v0.1.12/openshell-aarch64-unknown-linux-musl.tar.gz /openshell.tar.gz
FROM openshell-${TARGETARCH} AS openshell


FROM node AS factory
# OpenShell's client copies files into a sandbox over SSH.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git openssh-client tini \
 && rm -rf /var/lib/apt/lists/*
COPY --from=openshell /openshell.tar.gz /tmp/
RUN tar -xzf /tmp/openshell.tar.gz -C /usr/local/bin openshell && rm /tmp/openshell.tar.gz

# For the deployer, which starts release candidates.
COPY --from=docker:29.10.2-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker:29.10.2-cli /usr/local/libexec/docker/cli-plugins/docker-buildx /usr/local/libexec/docker/cli-plugins/docker-buildx

COPY factory/package.json /app/
COPY factory/src /app/src
COPY factory/prompts /app/prompts
COPY factory/openshell /app/openshell
WORKDIR /app
ENTRYPOINT ["tini", "--"]
CMD ["node", "src/main.mjs"]
