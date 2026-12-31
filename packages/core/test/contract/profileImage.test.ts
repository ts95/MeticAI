import { describe, test, expect } from "vitest";
import { makeMockPlatform } from "../mockPlatform";
import { handle } from "../../src/handler";

const FULL = { id: "a1", name: "Alpha", stages: [{ name: "Fill" }], display: { accentColor: "#123456", image: "/old.png" } };
const img = (bytes: number[] | number, type = "image/jpeg") =>
  new Blob([typeof bytes === "number" ? new Uint8Array(bytes) : new Uint8Array(bytes)], { type });

function setup({ full = FULL as unknown, save = 200 } = {}) {
  const saved: any[] = [];
  const machine = {
    getBaseUrl: () => "http://machine.test",
    fetch: async (path: string, init?: RequestInit) => {
      if (path === "/api/v1/profile/list") return Response.json([{ id: "a1", name: "Alpha" }]);
      if (path === "/api/v1/profile/get/a1") return full ? Response.json(full) : new Response("{}", { status: 500 });
      if (path === "/api/v1/profile/save") { saved.push(JSON.parse(String(init!.body))); return new Response("{}", { status: save }); }
      return new Response("{}", { status: 404 });
    },
  };
  return { saved, p: makeMockPlatform({ machine }) };
}
const upload = (p: ReturnType<typeof setup>["p"], parts: Record<string, Blob>, name = "Alpha") => {
  const body = new FormData();
  for (const [k, v] of Object.entries(parts)) body.append(k, v, `${k}.${v.type.split("/")[1]!.replace("+xml", "")}`); // Bun drops the type without an extension
  return handle(new Request(`http://x/api/profile/${name}/image`, { method: "POST", body }), p);
};

describe("POST /api/profile/{name}/image", () => {
  test("sends the machine the thumbnail inside the whole profile, and serves the full picture", async () => {
    const { saved, p } = setup();
    const res = await upload(p, { file: img([1, 2, 3, 4], "image/png"), thumbnail: img([255, 0, 16]) });
    expect(res.status).toBe(200);
    expect(saved).toEqual([{ ...FULL, display: { accentColor: "#123456", image: "data:image/jpeg;base64,/wAQ" } }]);
    const shown = await handle(new Request("http://x/api/profile/Alpha/image-proxy"), p);
    expect([...new Uint8Array(await shown.arrayBuffer())]).toEqual([1, 2, 3, 4]);
  });

  test.each([
    ["not an image", { file: img([1], "text/html") }, 400],
    ["an SVG", { file: img([1], "image/svg+xml") }, 400],
    ["too large for the machine without a thumbnail", { file: img(400_000) }, 413],
  ])("rejects %s", async (_n, parts, status) => {
    const { saved, p } = setup();
    expect((await upload(p, parts as Record<string, Blob>)).status).toBe(status);
    expect(saved).toEqual([]);
  });

  test("never saves a profile whose stages it couldn't read", async () => {
    for (const full of [null, { id: "a1", name: "Alpha" }]) {
      const { saved, p } = setup({ full });
      expect((await upload(p, { file: img([1]) })).status).toBe(502);
      expect(saved).toEqual([]);
    }
  });

  test("keeps nothing when the machine refuses, and 404s for an unknown profile", async () => {
    const { p } = setup({ save: 500 });
    expect((await upload(p, { file: img([1]) })).status).toBe(502);
    expect(await p.storage.images.read("image-proxy:Alpha")).toBeNull();
    expect((await upload(p, { file: img([1]) }, "Ghost")).status).toBe(404);
  });
});

test("picture generation says plainly that it isn't available", async () => {
  const res = await handle(new Request("http://x/api/profile/Alpha/generate-image?style=x", { method: "POST" }), setup().p);
  expect(res.status).toBe(501);
  expect((await res.json()).detail).toContain("Upload one instead");
});
