import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handle } from "@metic/core";
import { contentsToBlocks } from "../src/platform/claudeCli.ts";
import { createNodePlatform } from "../src/platform/node.ts";

const VARS = ["CLAUDE_CLI_SOCKET", "CLAUDE_MODEL", "GEMINI_API_KEY"];
let saved: Record<string, string | undefined>;
let dir: string;
let server: ReturnType<typeof Bun.serve>;
let seen: any;
let reply: { status: number; body: unknown };

beforeEach(() => {
  saved = Object.fromEntries(VARS.map((v) => [v, process.env[v]]));
  for (const v of VARS) delete process.env[v];
  dir = mkdtempSync(join(tmpdir(), "metic-claude-"));
  seen = null;
  reply = { status: 200, body: { text: "grind finer" } };
  server = Bun.serve({
    unix: join(dir, "claude.sock"),
    async fetch(req: Request) {
      seen = { path: new URL(req.url).pathname, body: await req.json() };
      return Response.json(reply.body, { status: reply.status });
    },
  } as any);
});
afterEach(() => {
  server.stop(true);
  rmSync(dir, { recursive: true, force: true });
  for (const v of VARS) saved[v] === undefined ? delete process.env[v] : (process.env[v] = saved[v]);
});

const claude = (name = "claude.sock") => {
  process.env.CLAUDE_CLI_SOCKET = join(dir, name);
  return createNodePlatform({ dataDir: dir });
};

describe("provider choice", () => {
  test("the Claude socket wins over a Gemini key", () => {
    process.env.GEMINI_API_KEY = "g";
    expect(claude().secrets.getAIConfig().provider).toBe("claude");
  });
  test("without it Gemini is used", () => {
    process.env.GEMINI_API_KEY = "g";
    const p = createNodePlatform({ dataDir: dir });
    expect(p.secrets.getAIConfig().provider).toBe("gemini");
    expect(p.ai.currentModel?.()).toStartWith("gemini-");
  });
  test("configured only while the socket exists", () => {
    expect(claude().ai.isConfigured()).toBe(true);
    expect(claude("missing.sock").ai.isConfigured()).toBe(false);
  });
});

test("sends the image and prompt, returns the text", async () => {
  const { text } = await claude().ai.generateText({
    contents: [{ role: "user", parts: [{ inlineData: { mimeType: "image/png", data: "AAAA" } }, { text: "hi" }] }],
  });
  expect(text).toBe("grind finer");
  expect(seen).toEqual({
    path: "/generate",
    body: { content: [
      { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
      { type: "text", text: "hi" },
    ] },
  });
});

test("web access is asked for only when a request wants it", async () => {
  const { ai } = claude();
  expect(ai.canUseWeb).toBe(true);
  await ai.generateText({ contents: "hi", web: true });
  expect(seen.body.web).toBe(true);
  await ai.generateText({ contents: "hi" });
  expect(seen.body).not.toHaveProperty("web");
});

test("the bridge's error reaches the user", async () => {
  reply = { status: 502, body: { error: "usage limit reached" } };
  await expect(claude().ai.generateText({ contents: "hi" })).rejects.toThrow("usage limit reached");
});

test("unsupported image types are named in the error", () => {
  expect(() => contentsToBlocks([{ parts: [{ inlineData: { mimeType: "image/heic", data: "A" } }] }])).toThrow("image/heic");
});

test("settings report Claude and its model", async () => {
  process.env.CLAUDE_MODEL = "claude-haiku-5-5";
  const res = await handle(new Request("http://x/api/settings"), claude());
  expect(await res.json()).toMatchObject({ aiProvider: "claude", geminiApiKeyConfigured: true, geminiModel: "claude-haiku-5-5" });
});
