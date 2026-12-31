/**
 * Claude-backed PlatformAI. The core's routes send Gemini-style `contents` (a string, or
 * `{ role, parts: [{ text } | { inlineData }] }[]`); this translates them to the Messages API.
 * No server route passes `config`, so it is rejected rather than silently ignored.
 */

import Anthropic from "@anthropic-ai/sdk";
import type { AIConfig, PlatformAI } from "@metic/core/platform";

export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-6";

type Beta = Anthropic.Beta.Messages.BetaMessageParam;
type Block = Anthropic.Beta.Messages.BetaContentBlockParam;

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;
type ImageType = (typeof IMAGE_TYPES)[number];

interface GeminiPart {
  text?: string;
  inlineData?: { mimeType: string; data: string };
}

function toBlock(part: GeminiPart): Block {
  if (typeof part.text === "string") return { type: "text", text: part.text };
  if (part.inlineData) {
    const { mimeType, data } = part.inlineData;
    if (!IMAGE_TYPES.includes(mimeType as ImageType)) {
      throw new Error(`Claude cannot read ${mimeType} images; use JPEG, PNG, GIF or WebP`);
    }
    return { type: "image", source: { type: "base64", media_type: mimeType as ImageType, data } };
  }
  throw new Error("Unsupported AI content part");
}

export function contentsToMessages(contents: unknown): Beta[] {
  if (typeof contents === "string") return [{ role: "user", content: contents }];
  if (!Array.isArray(contents)) throw new Error("Unsupported AI contents");
  return (contents as Array<{ role?: string; parts: GeminiPart[] }>).map((entry) => ({
    role: entry.role === "model" ? "assistant" : "user",
    content: entry.parts.map(toBlock),
  }));
}

export function anthropicAI(getConfig: () => AIConfig): PlatformAI {
  const model = () => getConfig().model || DEFAULT_ANTHROPIC_MODEL;
  return {
    isConfigured: () => !!getConfig().apiKey,
    currentModel: model,
    // The model is set by ANTHROPIC_MODEL, so the picker offers only what is really used.
    listModels: async () => [{ id: model(), display_name: model(), description: "" }],
    async generateText(req) {
      const { apiKey } = getConfig();
      if (!apiKey) throw new Error("AI not configured");
      if (req.config) throw new Error("AI request config is not supported with Claude");
      const client = new Anthropic({ apiKey });
      const message = await client.beta.messages
        .stream({
          model: model(),
          max_tokens: 64000,
          output_config: { effort: "medium" },
          // If a safety classifier declines, the API retries on another Claude model.
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          messages: contentsToMessages(req.contents),
        })
        .finalMessage();
      if (message.stop_reason !== "end_turn") {
        throw new Error(`Claude stopped early (${message.stop_reason})`);
      }
      return { text: message.content.map((b) => (b.type === "text" ? b.text : "")).join("") };
    },
  };
}
