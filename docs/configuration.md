# Configuration

Set the server up with command-line options or with environment variables. An option
wins over its variable.

## Commands and options

```
spark-dashboard [OPTIONS]                              run the server (default)
spark-dashboard service install [--prefix /usr/local]  install the systemd service
spark-dashboard service uninstall [--purge]            remove it
spark-dashboard service status                         same as `systemctl status`
spark-dashboard healthcheck [--port 3000]              probe /healthz, exit 0 or 1
```

Every option of the server has a variable:

| Option | Environment variable | Default | Purpose |
| --- | --- | --- | --- |
| `-p`, `--port <PORT>` | `SPARK_DASHBOARD_PORT` | `3000` | Listen port |
| `-b`, `--bind <BIND>` | `SPARK_DASHBOARD_BIND` | `0.0.0.0` | Bind address |
| `--public-port <PORT>` | `SPARK_DASHBOARD_PUBLIC_PORT` | unset | Port of the [public dashboard](./public-dashboard.md). Unset, there is none |
| `--public-bind <ADDR>` | `SPARK_DASHBOARD_PUBLIC_BIND` | `0.0.0.0` | Bind address of the public dashboard |
| `--poll-interval <MS>` | `SPARK_DASHBOARD_POLL_INTERVAL` | `500` | How often the hardware is sampled and the engines are polled, in milliseconds |
| `--state-dir <DIR>` | `SPARK_DASHBOARD_STATE_DIR` | `/var/lib/spark-dashboard` | [Directory for saved state](#state-directory) |
| `--gpu-index <IDX>` | `SPARK_DASHBOARD_GPU_INDEX` | unset | [Monitor one GPU](#gpu-selection), by NVML index |
| `--simulate-gpus <N>` | `SPARK_DASHBOARD_SIMULATE_GPUS` | `0` | Append N fictive GPUs with simulated data. A [development aid](../dev/README.md#simulating-extra-gpus) |
| `--demo` | `SPARK_DASHBOARD_DEMO` | off | Run on simulated data only. See [Demo mode](#demo-mode) |
| `--engine <TYPE>` | `SPARK_DASHBOARD_ENGINE` | unset | [Engine type](#engines-given-by-hand): `vllm`, `sglang`, `llamacpp`, `infernix`, `hibana`, `basalt`, `tensorrt-llm`, `tensorfold`, `dgpp`, `nemochonk` or `ollama` |
| `--engine-url <URL>` | `SPARK_DASHBOARD_ENGINE_URL` | unset | Endpoint of that engine, paired by position with `--engine` |
| `--engine-api-key <KEY>` | `SPARK_DASHBOARD_ENGINE_API_KEY` | unset | [API key](#engine-api-keys) for an endpoint, paired by position with `--engine-url` |
| `--provider-api-key <KEY>` | `SPARK_DASHBOARD_PROVIDER_API_KEY` | unset | Fallback API key for any endpoint |
| `--enable-log-viewer` | `SPARK_DASHBOARD_ENABLE_LOG_VIEWER` | off | Stream engine container logs at `/ws/logs`. Linux only. Read [Log viewer](./log-viewer.md) first |

Two settings exist as environment variables only:

| Variable | Default | Purpose |
| --- | --- | --- |
| `HF_HUB_OFFLINE` | unset | `1` sends nothing to Hugging Face. See [Model names and logos](./dashboard.md#model-names-and-logos) |
| `RUST_LOG` | `info` | Log level: `error`, `warn`, `info`, `debug` or `trace` |

**The dashboard binds `0.0.0.0` by default and has no login.** Anyone who reaches its
port can see and edit it. To keep it on the host itself, use `--bind 127.0.0.1`.

## Configuring the service

An installed service reads `/etc/spark-dashboard/config.env`. Set any variable from the
tables above there, then restart the service:

```bash
sudo systemctl restart spark-dashboard
```

[`config.env.example`](../deploy/host/config.env.example) is the template that
`service install` starts from. For a container, set the variables in the `.env` file of
the Compose setup, which passes on all of them except `SPARK_DASHBOARD_DEMO`. With plain
`docker run`, use `-e` or the options themselves. See [docker.md](../deploy/docker/docker.md#environment-variables).
The dev scripts read a `.env` file of their own, see
[dev/README.md](../dev/README.md#required-environment-variables).

## State directory

The dashboard saves its state in one directory:

| File | Holds |
| --- | --- |
| `dashboards.json` | The pages, panels and colors. See [Configuration API](./configuration-api.md) |
| `public-dashboard.json` | The same for the [public dashboard](./public-dashboard.md) |
| `retention.json` | The figures kept per model. See [Per-model retention](./retention.md) |

Both deployments use the default path, `/var/lib/spark-dashboard`:

| Deployment | Where it lives | Provided by |
| --- | --- | --- |
| systemd | `/var/lib/spark-dashboard` | The unit's `StateDirectory=` grant, created and chowned to the service user on start |
| Docker | The `spark-dashboard-state` volume | The Compose named volume, which survives everything short of `down -v` |

Saved dashboards therefore outlive restarts, upgrades and container replacement.

Change the location with `--state-dir` or `SPARK_DASHBOARD_STATE_DIR`. Under systemd
that also needs a unit override, because `ProtectSystem=strict` leaves the granted state
directory as the only writable path. A state directory that is not writable at startup
is not fatal: the dashboard runs
[read-only](./configuration-api.md#read-only-instances).

## GPU selection

On multi-GPU hosts, Spark Dashboard monitors all available NVIDIA GPUs by default. Use
`--gpu-index` to focus on one device.

## Engines given by hand

Engines are [detected automatically](./engines/README.md#how-detection-works). When
detection does not find one, name it:

```bash
spark-dashboard --engine vllm --engine-url http://localhost:8000
```

For a service, put the same values in `/etc/spark-dashboard/config.env`:

```bash
SPARK_DASHBOARD_ENGINE=vllm
SPARK_DASHBOARD_ENGINE_URL=http://localhost:8000
```

For several engines, separate the values with commas. Types and URLs are paired by
position.

## Engine API keys

An engine that requires a key, such as a vLLM started with `--api-key`, needs the
dashboard to send it:

- `--engine-api-key` sets the key of one endpoint. It is paired by position with
  `--engine-url`, and works without `--engine` for a server that detection finds.
- `--provider-api-key` or `SPARK_DASHBOARD_PROVIDER_API_KEY` is the fallback for every
  endpoint without a key of its own. It covers detected engines too.

```bash
spark-dashboard --engine infernix --engine-url http://localhost:8000 --engine-api-key <KEY>
# or: SPARK_DASHBOARD_ENGINE=infernix SPARK_DASHBOARD_ENGINE_URL=http://localhost:8000 \
#     SPARK_DASHBOARD_ENGINE_API_KEY=<KEY>
```

The dashboard never reads a key from the engine's process. Without the key an engine
asks for, the metric panels say that authentication is required.

The URL must name the endpoint that detection finds: its scheme, host and port.

- `localhost`, `127.0.0.1` and `[::1]` count as one host. A key given for
  `http://127.0.0.1:8000` reaches a server found as `http://localhost:8000`.
- With `--engine`, such a URL and the detected server are one engine, shown at the URL
  you gave. A URL that names the host in another way, such as its LAN address for
  `localhost`, makes two engines of one server.
- A server started without `--host`, or bound to `0.0.0.0` or `::`, is found as
  `http://localhost:<port>`. So is a container port published on every interface or on a
  loopback address.
- A server bound to a named address is found at that address, `--host 127.0.0.1`
  included.
- A vLLM or SGLang process started with `--host ::` is not detected. Name it with
  `--engine` and `--engine-url`.

The dashboard reads the model from `/v1/models` once and caches it. It reads it again
when the engine restarts or after 10 minutes, so an engine that needs a key is not asked
on every poll.

## Demo mode

`--demo` or `SPARK_DASHBOARD_DEMO=1` runs the dashboard on simulated data only, for
demos, screenshots and recordings on any machine:

```bash
spark-dashboard --demo --port 3001 --state-dir "$(mktemp -d)"
```

It shows two simulated GPUs (or `--simulate-gpus N`), a vLLM that serves
`Qwen/Qwen3-32B`, and an Ollama with two models loaded. The vLLM fills every metric
panel except **Experts** and **Expert activity**, which vLLM does not report. CPU (per
core), memory, disk and network are simulated too.

- **Nothing is read from the host.** NVML and engine detection are off, and `--engine`
  and `--engine-url` are ignored.
- **Every run looks the same.** The values move smoothly but depend only on the time
  since start, and the clock starts at 2026-01-01 12:00 UTC. It restarts at 12:00 on
  every server start, so reload an open tab after a restart.
- **The models are still looked up on Hugging Face**, so their official names and logos
  need internet access.
- **It never writes `retention.json`.** Changes to the layout are saved to the state
  directory as usual, hence the temporary one above.
