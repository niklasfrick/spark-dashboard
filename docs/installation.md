# Installation

The dashboard runs on Linux hosts with NVIDIA drivers. Install it as a `systemd` service
in one of two ways, or run it [in a container](#docker). Both service installs build
from source on the host.

## Option A: with cargo (recommended)

Run this on the host. It needs Rust 1.95+, NVIDIA drivers and internet access.

```bash
cargo install spark-dashboard
sudo ~/.cargo/bin/spark-dashboard service install
systemctl status spark-dashboard
```

`cargo install` pulls the crate from
[crates.io](https://crates.io/crates/spark-dashboard) and compiles it locally.
`service install` then does the rest:

- It copies the binary to `/usr/local/bin`.
- It creates a locked-down `spark-dashboard` system user and adds it to the `video`,
  `render` and `docker` groups, for NVML and Docker access.
- It writes the systemd unit and enables it.
- It writes `/etc/spark-dashboard/config.env`, unless that file exists.

The dashboard is then served on port 3000.

> **Why the explicit `~/.cargo/bin/` path?** `cargo install` puts the binary in
> `~/.cargo/bin`, which is not on `sudo`'s sanitized `secure_path`. It is not always on
> your interactive `PATH` either, depending on how Rust was installed. The absolute path
> works in both cases. Once `service install` has copied the binary to `/usr/local/bin`,
> later calls such as `sudo spark-dashboard service uninstall` resolve normally.

## Option B: from a local checkout

Use this to audit the source first, or to deploy an unreleased commit. It needs Rust
1.95+, Node.js 22.22.2+, 24.15+ or 26+, and npm. The build still downloads npm packages
and crates.

```bash
git clone https://github.com/niklasfrick/spark-dashboard.git
cd spark-dashboard
./deploy/host/install.sh
```

Run the script as your normal user, on the host. It builds the frontend
(`npm run build`) and the Rust binary (`cargo build --release`), then hands off to the
same `service install` as Option A. It asks for your sudo password once, when it
installs the service.

## Docker

The image is published for `linux/amd64` and `linux/arm64`. Compose comes with host
networking, GPU passthrough and the socket mount set up:

```bash
curl -fsSLO https://raw.githubusercontent.com/niklasfrick/spark-dashboard/main/deploy/docker/docker-compose.yml
curl -fsSL https://raw.githubusercontent.com/niklasfrick/spark-dashboard/main/deploy/docker/.env.docker.example -o .env
# set DOCKER_GID to your host's docker group: getent group docker | cut -d: -f3
docker compose up -d
```

[docker.md](../deploy/docker/docker.md) covers the plain `docker run` command,
networking modes, GPU passthrough, environment variables and troubleshooting.

## Managing the service

```bash
sudo systemctl {start|stop|restart} spark-dashboard
journalctl -u spark-dashboard -f          # follow logs
sudo spark-dashboard service status       # same as `systemctl status`
```

Settings live in `/etc/spark-dashboard/config.env`. See [Configuring the
service](./configuration.md#configuring-the-service).

## Upgrade

```bash
# Option A
cargo install --force spark-dashboard && sudo ~/.cargo/bin/spark-dashboard service install

# Option B
cd spark-dashboard && git pull && ./deploy/host/install.sh
```

You can run `service install` as often as you like. It stops the service, swaps the
binary and starts the service again. It keeps your `/etc/spark-dashboard/config.env`.

## Uninstall

```bash
sudo spark-dashboard service uninstall         # keep /etc/spark-dashboard
sudo spark-dashboard service uninstall --purge # also remove /etc/spark-dashboard
```

Neither form touches `/var/lib/spark-dashboard`, so saved dashboards survive an
uninstall and a reinstall. Remove that directory by hand to start clean.
