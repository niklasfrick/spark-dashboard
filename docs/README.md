# Spark Dashboard documentation

Start with the [project README](../README.md) for the quick start. These pages hold the
details.

## Install and use

- [Installation](./installation.md): install as a service, manage, upgrade, uninstall
- [Docker](../deploy/docker/docker.md): Compose, networking modes, GPU passthrough,
  volumes
- [Configuration](./configuration.md): command-line options, environment variables, GPU
  selection, engine keys, demo mode
- [Dashboard](./dashboard.md): panels, pages and kiosk URLs, chart types, colors, engine
  rotation, model names
- [Public dashboard](./public-dashboard.md): a view-only dashboard for visitors, and
  what they can read
- [Log viewer](./log-viewer.md): engine container logs in a panel, and why it is off by
  default

## Reference

- [Engines](./engines/README.md): how detection works, and what each engine needs and
  reports
- [Configuration API](./configuration-api.md): the saved dashboards, their backup and
  their HTTP API
- [Per-model retention](./retention.md): which figures outlast a restart, and how to
  reset them
- [Architecture](./architecture.md): how the parts fit together, and the project
  structure

## Project

- [Contributing](../CONTRIBUTING.md): setup, tests, style, commits, releases
- [Software factory](../factory/README.md): the agents that triage issues, review pull
  requests and implement what is approved
- [Development scripts](../dev/README.md): the dev loop, its `.env`, the proxy, the demo
  recorder
- [Architecture decision records](./adr/): why the design is the way it is
- [Glossary and scope](../CONTEXT.md): the vocabulary, and what is out of scope
- [Changelog](../CHANGELOG.md): release notes
