# Log viewer

The log viewer streams an engine container's Docker logs into a panel. It is off by
default and works on Linux only. Turn it on with `--enable-log-viewer` or
`SPARK_DASHBOARD_ENABLE_LOG_VIEWER=1`.

## Before you enable it

- **`/ws/logs` is unauthenticated.** The dashboard binds `0.0.0.0` by default and the
  WebSocket has no auth layer, so anyone who can reach the port can read the stream.
- **Engine logs can contain sensitive data.** They commonly include prompts, request
  payloads, and API keys passed on the command line. Treat the endpoint as equivalent to
  `docker logs` access.
- **Enable it only on trusted networks.** Put the dashboard behind a reverse proxy with
  auth, bind it to localhost with `--bind 127.0.0.1`, or restrict the port with a
  firewall. Do not enable it on a public-facing host.

A reverse proxy must pass the browser's `Host` header through unchanged (nginx:
`proxy_set_header Host $host;`), because `/ws` and `/ws/logs` refuse a WebSocket whose
`Origin` does not match `Host`.

The [public dashboard](./public-dashboard.md) never serves logs.

## Using it

Logs are a **panel**. Add it from the palette and bind it like any other engine panel:
it follows the page's selection, or you pin it to one engine, so two log panels can
watch two engines side by side. The default preset places none. Before 0.14.0 this was a
fixed drawer at the bottom of the page that followed the selected engine tab.

## How it works

The flag registers an extra `/ws/logs` WebSocket endpoint. The panel passes its engine's
endpoint as `/ws/logs?engine=<endpoint>`. The server checks it against the engines it
tracks, so only their containers can be streamed.

The logs come from the Docker API through bollard. No `docker` CLI and no shell are
needed, so it works in distroless images. Per container, one background Docker log
stream feeds every panel that watches it, and stops when the last viewer disconnects.
stdout and stderr are line-buffered, so split frames don't produce partial lines.
