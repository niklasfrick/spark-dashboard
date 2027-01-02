// The only way out of the agents' network. It tunnels HTTPS to the hosts a
// build needs and refuses everything else, which keeps an agent off the
// server's own network and leaves it few places to send anything.

import http from "node:http";
import net from "node:net";
import { pathToFileURL } from "node:url";

export const ALLOWED_HOSTS = [
  "api.anthropic.com",
  "github.com",
  "api.github.com",
  "codeload.github.com",
  "raw.githubusercontent.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "registry.npmjs.org",
  "crates.io",
  "index.crates.io",
  "static.crates.io",
  "static.rust-lang.org",
];

export function createProxy(allowed = ALLOWED_HOSTS, connect = net.connect) {
  const hosts = new Set(allowed);
  const server = http.createServer((_request, response) => {
    response.writeHead(403).end("Only HTTPS to an allowed host goes through here\n");
  });
  server.on("connect", (request, client, head) => {
    client.on("error", () => {});
    const match = /^([a-z0-9.-]+):443$/i.exec(request.url);
    const host = match?.[1].toLowerCase();
    if (!hosts.has(host)) {
      console.log(JSON.stringify({ at: new Date().toISOString(), refused: request.url }));
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const upstream = connect(443, host, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(client).pipe(upstream);
    });
    upstream.on("error", () => client.destroy());
    client.on("close", () => upstream.destroy());
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const extra = (process.env.FACTORY_EXTRA_HOSTS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  createProxy([...ALLOWED_HOSTS, ...extra]).listen(3128);
  process.on("SIGTERM", () => process.exit(0));
}
