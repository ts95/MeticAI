import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../src/server.ts";
import { createNodePlatform } from "../src/platform/node.ts";

let hits: string[] = [];
let machine: ReturnType<typeof Bun.serve>;
let server: any;
let base: string;
const dir = mkdtempSync(join(tmpdir(), "metic-cross-"));

beforeAll(() => {
  machine = Bun.serve({ port: 0, fetch: (r) => { hits.push(new URL(r.url).pathname); return Response.json({}); } });
  const platform = createNodePlatform({ dataDir: dir, machineBaseUrl: `http://127.0.0.1:${machine.port}` });
  server = createServer({ port: 0, hostname: "127.0.0.1", platform } as any);
  server = server.server ?? server;
  base = `http://127.0.0.1:${server.port}`;
});
afterAll(() => { server.stop(true); machine.stop(true); rmSync(dir, { recursive: true, force: true }); });

const call = async (path: string, method: string, headers: Record<string, string>) => {
  hits = [];
  const status = (await fetch(base + path, { method, headers })).status;
  return { status, acted: hits.some((h) => h.includes("/action/")) };
};

test.each([
  ["another site's form", "/api/machine/command/purge", "POST", { origin: "https://evil.example" }],
  ["another site's image tag", "/api/v1/action/start", "GET", { "sec-fetch-site": "cross-site" }],
  ["a neighbouring host's image tag", "/api/v1/action/start", "GET", { "sec-fetch-site": "same-site" }],
  ["a sandboxed page", "/api/machine/command/start", "POST", { origin: "null" }],
])("refuses %s before it reaches the machine", async (_n, path, method, headers) => {
  expect(await call(path, method, headers as any)).toEqual({ status: 403, acted: false });
});

test("lets the app itself and header-less tools through", async () => {
  expect(await call("/api/machine/command/tare", "POST", { origin: base, "sec-fetch-site": "same-origin" })).toEqual({ status: 200, acted: true });
  expect(await call("/api/v1/action/tare", "GET", {})).toEqual({ status: 200, acted: true });
});

test("refuses another site's live-telemetry socket", async () => {
  expect((await call("/api/ws/live", "GET", { origin: "https://evil.example" })).status).toBe(403);
});
