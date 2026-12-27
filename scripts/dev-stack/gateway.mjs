#!/usr/bin/env node
/**
 * One address for the development stack (stack.sh), as Caddy gives a real
 * server (deploy/tencent/Caddyfile): /auth/v1, /rest/v1 and /storage/v1 on
 * one port, each prefix stripped, and a request with an API key but no user
 * token acting as the key's role.
 *
 *   node scripts/dev-stack/gateway.mjs [port]     default 54321
 *
 * Used by the integration tests (tests/integration) and by `npm run dev:stack`.
 */
import http from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));

export function readStackEnv(file = resolve(HERE, "../../.dev-stack/stack.env")) {
  const env = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const at = line.indexOf("=");
    if (at > 0) env[line.slice(0, at)] = line.slice(at + 1);
  }
  return env;
}

export function startGateway(port = 54321, env = readStackEnv()) {
  const routes = [
    ["/auth/v1", new URL(env.DEV_STACK_AUTH), { "x-forwarded-prefix": "/auth/v1" }],
    ["/rest/v1", new URL(env.DEV_STACK_REST), {}],
    ["/storage/v1", new URL(env.DEV_STACK_STORAGE), { "x-forwarded-prefix": "/storage/v1" }],
    // The functions runtime, when it is running (stack.sh functions).
    ["/functions/v1", new URL(process.env.DEV_STACK_FUNCTIONS || env.DEV_STACK_FUNCTIONS || "http://127.0.0.1:9000"), {}],
  ];
  const cors = {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "*",
    "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS,HEAD",
    "access-control-expose-headers": "content-range,x-total-count",
  };
  const server = http.createServer((req, res) => {
    if (req.method === "OPTIONS") {
      res.writeHead(204, cors).end();
      return;
    }
    const route = routes.find(([prefix]) => req.url === prefix || req.url.startsWith(prefix + "/") || req.url.startsWith(prefix + "?"));
    if (!route) {
      res.writeHead(404, { "content-type": "application/json", ...cors }).end('{"message":"no such service"}');
      return;
    }
    const [prefix, target, extra] = route;
    const headers = { ...req.headers, ...extra, host: target.host };
    if (headers.apikey && !headers.authorization) headers.authorization = `Bearer ${headers.apikey}`;
    const upstream = http.request(
      { hostname: target.hostname, port: target.port, method: req.method, path: req.url.slice(prefix.length) || "/", headers },
      (up) => {
        const out = { ...up.headers };
        for (const k of Object.keys(out)) if (k.startsWith("access-control-")) delete out[k];
        res.writeHead(up.statusCode ?? 502, { ...out, ...cors });
        up.pipe(res);
      },
    );
    upstream.on("error", (e) => {
      res.writeHead(502, { "content-type": "application/json", ...cors }).end(JSON.stringify({ message: String(e) }));
    });
    req.pipe(upstream);
  });
  return new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(port, "127.0.0.1", () => ok(server));
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2] || 54321);
  await startGateway(port);
  console.log(`dev-stack gateway on http://127.0.0.1:${port}`);
}
