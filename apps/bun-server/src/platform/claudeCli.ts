/**
 * PlatformAI through the host's logged-in Claude CLI. A bridge outside the container
 * listens on a Unix socket and runs `claude -p` with no tools,
 * or with only web search and page reading when a request asks for `web`.
 * The core's routes send Gemini-style `contents`: a string, or one user turn of
 * `{ text } | { inlineData }` parts. No server route passes `config` or several turns, so
 * those are rejected rather than silently ignored.
 */

import { existsSync } from "node:fs";
import type { PlatformAI } from "@metic/core/platform";

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"];

interface GeminiPart {
  text?: string;
  inlineData?: { mimeType: string; data: string };
}

function toBlock(part: GeminiPart) {
  if (typeof part.text === "string") return { type: "text", text: part.text };
  if (part.inlineData) {
    const { mimeType, data } = part.inlineData;
    if (!IMAGE_TYPES.includes(mimeType)) {
      throw new Error(`Claude cannot read ${mimeType} images; use JPEG, PNG, GIF or WebP`);
    }
    return { type: "image", source: { type: "base64", media_type: mimeType, data } };
  }
  throw new Error("Unsupported AI content part");
}

export function contentsToBlocks(contents: unknown) {
  if (typeof contents === "string") return [{ type: "text", text: contents }];
  if (!Array.isArray(contents) || contents.length !== 1 || contents[0].role === "model") {
    throw new Error("Unsupported AI contents");
  }
  return (contents[0].parts as GeminiPart[]).map(toBlock);
}

export function claudeCliAI(socket: string, model: string): PlatformAI {
  return {
    isConfigured: () => existsSync(socket),
    canUseWeb: true,
    currentModel: () => model,
    // The model is set on the host, so the picker offers only what is really used.
    listModels: async () => [{ id: model, display_name: model, description: "" }],
    async generateText(req) {
      if (req.config) throw new Error("AI request config is not supported with Claude");
      const res = await fetch("http://claude-bridge/generate", {
        unix: socket,
        method: "POST",
        body: JSON.stringify({ content: contentsToBlocks(req.contents), ...(req.web && { web: true }) }),
        signal: AbortSignal.timeout(600_000),
        timeout: false, // Bun's own 5-minute limit; the signal above is the limit
      } as RequestInit);
      const body = (await res.json()) as { text?: string; error?: string };
      if (!res.ok || typeof body.text !== "string") throw new Error(body.error || "Claude request failed");
      return { text: body.text };
    },
  };
}
