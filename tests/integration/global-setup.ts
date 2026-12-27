// Starts the one-address gateway in front of the development stack for the
// length of the run.
import type { Server } from "node:http";
// @ts-expect-error -- a plain ES module script, shared with `npm run dev:stack`
import { startGateway } from "../../scripts/dev-stack/gateway.mjs";

export const GATEWAY_PORT = 54329;
let server: Server | undefined;

export async function setup() {
  server = await startGateway(GATEWAY_PORT);
}

export async function teardown() {
  await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
}
