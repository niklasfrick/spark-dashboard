// A Docker socket that can only answer what the dashboard asks to find engines.
// Even a read-only mount of the real one lets a container control the host.

import { chmod, rm } from "node:fs/promises";
import http from "node:http";

const ALLOWED = /^(?:\/v[\d.]+)?\/(?:_ping|version|containers\/json|containers\/[\w.-]+\/(?:json|top))$/;

export function mayAsk(method, url) {
  return method === "GET" && ALLOWED.test(url.split("?")[0]);
}

const INSPECT = /\/containers\/[\w.-]+\/json$/;
const SECRET = /token|key|secret|pass|credential|auth/i;

/** The dashboard reads an engine's port from its environment, which also holds keys and tokens. */
export function withoutSecrets(body) {
  const container = JSON.parse(body);
  if (container.Config?.Env) container.Config.Env = container.Config.Env.filter((pair) => !SECRET.test(pair.split("=")[0]));
  return JSON.stringify(container);
}

export async function serveSocket(path, dockerSocket = "/var/run/docker.sock") {
  await rm(path, { force: true });
  const server = http.createServer((request, response) => {
    if (!mayAsk(request.method, request.url)) {
      response.writeHead(403, { "content-type": "application/json" }).end('{"message":"Not allowed for a release candidate"}');
      return;
    }
    const upstream = http.request({ socketPath: dockerSocket, path: request.url, method: "GET", headers: { host: "docker" } }, async (answer) => {
      if (answer.statusCode !== 200 || !INSPECT.test(request.url.split("?")[0])) {
        response.writeHead(answer.statusCode, answer.headers);
        answer.pipe(response);
        return;
      }
      try {
        const body = withoutSecrets(Buffer.concat(await answer.toArray()).toString());
        response.writeHead(200, { "content-type": "application/json" }).end(body);
      } catch {
        response.destroy();
      }
    });
    upstream.on("error", () => (response.headersSent ? response.destroy() : response.writeHead(502).end()));
    response.on("close", () => upstream.destroy());
    upstream.end();
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(path, resolve));
  await chmod(path, 0o666); // The dashboard runs as an unprivileged user.
  return server;
}
