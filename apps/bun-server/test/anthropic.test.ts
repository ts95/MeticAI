import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handle } from "@metic/core";
import { contentsToMessages } from "../src/platform/anthropic.ts";
import { createNodePlatform } from "../src/platform/node.ts";

const VARS = ["ANTHROPIC_API_KEY", "ANTHROPIC_MODEL", "ANTHROPIC_BASE_URL", "GEMINI_API_KEY"];
let saved: Record<string, string | undefined>;
let dir: string;
let server: ReturnType<typeof Bun.serve>;
let seen: { body: any; headers: Headers; path: string } | null;
let stopReason: string;

/** A fake Messages API that streams a reply, thinking block included. */
function sse(): string {
  const events: any[] = [
    { type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "x", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "SECRET" } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "grind " } },
    { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "finer" } },
    { type: "content_block_stop", index: 1 },
    { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 3 } },
    { type: "message_stop" },
  ];
  return events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
}

beforeEach(() => {
  saved = Object.fromEntries(VARS.map((v) => [v, process.env[v]]));
  for (const v of VARS) delete process.env[v];
  dir = mkdtempSync(join(tmpdir(), "metic-anthropic-"));
  seen = null;
  stopReason = "end_turn";
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      seen = { body: await req.json(), headers: new Headers([...req.headers]), path: new URL(req.url).pathname };
      return new Response(sse(), { headers: { "content-type": "text/event-stream" } });
    },
  });
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.port}`;
});
afterEach(() => {
  server.stop(true);
  rmSync(dir, { recursive: true, force: true });
  for (const v of VARS) saved[v] === undefined ? delete process.env[v] : (process.env[v] = saved[v]);
});

const claude = () => {
  process.env.ANTHROPIC_API_KEY = "test-key";
  return createNodePlatform({ dataDir: dir });
};

describe("provider choice", () => {
  test("an Anthropic key wins over a Gemini key", () => {
    process.env.GEMINI_API_KEY = "g";
    expect(claude().secrets.getAIConfig().provider).toBe("anthropic");
  });
  test("a Gemini key alone still uses Gemini", () => {
    process.env.GEMINI_API_KEY = "g";
    const p = createNodePlatform({ dataDir: dir });
    expect(p.secrets.getAIConfig().provider).toBe("gemini");
    expect(p.ai.currentModel?.()).toStartWith("gemini-");
  });
  test("no key means not configured", () => {
    expect(createNodePlatform({ dataDir: dir }).ai.isConfigured()).toBe(false);
  });
});

describe("generateText", () => {
  test("sends the prompt and image, and returns only the text", async () => {
    const { text } = await claude().ai.generateText({
      contents: [{ role: "user", parts: [{ inlineData: { mimeType: "image/png", data: "AAAA" } }, { text: "hi" }] }],
    });
    expect(text).toBe("grind finer");
    expect(seen!.path).toBe("/v1/messages");
    expect(seen!.headers.get("authorization")).toBe("Bearer test-key");
    expect(seen!.body.model).toBe("claude-opus-5-6");
    expect(seen!.body.messages).toEqual([
      { role: "user", content: [
        { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
        { type: "text", text: "hi" },
      ] },
    ]);
  });
  test("ANTHROPIC_MODEL overrides the model", async () => {
    process.env.ANTHROPIC_MODEL = "claude-haiku-5-5";
    await claude().ai.generateText({ contents: "hi" });
    expect(seen!.body.model).toBe("claude-haiku-5-5");
  });
  test.each(["refusal", "max_tokens"])("throws on %s instead of returning partial text", async (reason) => {
    stopReason = reason;
    await expect(claude().ai.generateText({ contents: "hi" })).rejects.toThrow(reason);
  });
});

test("unsupported image types are named in the error", () => {
  expect(() => contentsToMessages([{ parts: [{ inlineData: { mimeType: "image/heic", data: "A" } }] }])).toThrow("image/heic");
});

test("settings report Claude and never the key", async () => {
  const res = await handle(new Request("http://x/api/settings"), claude());
  const raw = await res.text();
  expect(JSON.parse(raw)).toMatchObject({ aiProvider: "anthropic", geminiApiKeyConfigured: true, geminiModel: "claude-opus-5-6" });
  expect(raw).not.toContain("test-key");
});
