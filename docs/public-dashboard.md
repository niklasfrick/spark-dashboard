# Public dashboard

The public dashboard is a second dashboard that you can show to anyone. Visitors look at
it on a port of its own and cannot change it. It is off until you give it a port:

```bash
spark-dashboard --public-port 3001
```

For the service, set `SPARK_DASHBOARD_PUBLIC_PORT=3001` in
`/etc/spark-dashboard/config.env` and restart it. For containers, see
[docker.md](../deploy/docker/docker.md#public-dashboard).

## Editing it

**You edit it from the private dashboard**, which is the one on `--port`. The globe in
its header, or *Public dashboard* in the menu on a phone, opens the public one under
`/public`. A banner there says which dashboard you are on, and links to the public
address and back. The public dashboard has pages, panels and colors of its own, and
starts with the default page. Visitors see what you save the next time they load the
page.

**Visitors can** open its pages, go to the panel behind an alarm, and set the theme, the
engine rotation, the latency statistic and the SLO targets for their own browser. **They
cannot** change or save anything on the server, open the private dashboard, read engine
logs or reset figures.

## Exposing it safely

**Forward only the public port to the outside, never `--port`.** The private dashboard
has no login, so anyone who reaches its port can edit both. If the host itself can be
reached from the internet, also bind the private dashboard to an address that visitors
cannot reach, for example `--bind 127.0.0.1`.

**Put a reverse proxy or a tunnel in front of the public port, for TLS and for rate
limiting.** The dashboard speaks plain HTTP.

- The public port holds at most 256 connections open and lets at most 100 visitors watch
  at once, so that a crowd there does not stop the private dashboard.
- It limits no rate and does not tell visitors apart. Without a limit per address, one
  client can take every place.
- The proxy needs no rules for paths, because the port serves the public dashboard
  alone.
- The proxy must pass WebSockets and the browser's `Host` header through unchanged
  (nginx: `proxy_set_header Host $host;`).

## What visitors receive

**Visitors can read more than you show them.** Their browser receives the figures of
every GPU and engine on the host, now and for the last 15 minutes, whichever panels you
placed. Anyone can read these with the browser's developer tools:

| Visitors receive | They do not receive |
| --- | --- |
| GPU and CPU names, and every hardware figure | The host name |
| An alias for each engine's address, from which the address can be worked out (see below) | The address itself |
| The device name of the disk (`nvme0n1`) and the network interface (`eth0`) | A disk or interface name that holds a path, a host or a hardware address |
| Each engine's type, status, device, and whether it runs in Docker | Error messages, process ids and container ids |
| The names of the models it serves, private ones too, and what is known of their weights | The directories and registries the models are in, but for a relative directory of two parts (`models/my-model`), which looks like a repo |
| Every engine figure, and when each recent request ran and how fast | Prompts, answers and logs |
| The pages and panels of the public dashboard, and the version of Spark Dashboard | The pages and panels of the private dashboard |

An engine is named by its model and type. Two with the same of both also show an alias
such as `engine-9c136dfa`, which is always in the data in place of the address. The
alias keeps the address off the page and out of the feed, and does not keep it secret:
someone who wants to can work out a LAN address and its port from it. The model logos
come from Hugging Face, so a visitor's browser loads them from there.

[ADR-0010](./adr/0010-the-public-dashboard-has-its-own-port.md) says why it is a port
and not a page or a login.
