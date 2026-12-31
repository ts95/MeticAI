import { describe, test, expect } from "vitest";
import { makeMockPlatform, scriptedMachine } from "../mockPlatform";
import { handle } from "../../src/handler";
import type { PlatformAI } from "../../src/platform";

const profile = (id: string, name: string) => ({ id, name, temperature: 93, final_weight: 40, variables: [], stages: [] });
const A = profile("a1", "Alpha");
const B = profile("b2", "Beta");
const C = profile("c3", "Gamma");

const machine = () =>
  scriptedMachine({
    "/api/v1/profile/list": [A, B, C],
    "/api/v1/profile/get/a1": A,
    "/api/v1/profile/get/b2": B,
    "/api/v1/profile/get/c3": C,
  });

/** AI that names the profile it was asked about; `fail` lists profiles it errors on. */
function ai(calls: string[], fail: string[] = []): PlatformAI {
  return {
    isConfigured: () => true,
    generateText: async (req) => {
      const name = /Profile name: (.*)/.exec(JSON.stringify(req.contents).replace(/\\n/g, "\n"))![1]!;
      calls.push(name);
      await new Promise((r) => setTimeout(r, 1));
      if (fail.includes(name)) throw new Error("usage limit reached");
      return { text: `Description: AI on ${name}` };
    },
  };
}

const sync = async (p: ReturnType<typeof makeMockPlatform>, ai_description = true) =>
  (await handle(
    new Request("http://core.test/api/profiles/auto-sync", { method: "POST", body: JSON.stringify({ ai_description }) }),
    p,
  )).json();

describe("auto-sync descriptions", () => {
  test("describes only profiles without an AI description, once", async () => {
    const calls: string[] = [];
    const p = makeMockPlatform({ machine: machine(), ai: ai(calls) });
    await p.storage.descriptions.write("Alpha", "Description: already written");
    await p.storage.descriptions.write("Beta", "This description was generated without AI assistance");
    expect(await sync(p)).toMatchObject({ status: "success", updated: ["Beta", "Gamma"], updated_count: 2 });
    expect(await p.storage.descriptions.read("Alpha")).toBe("Description: already written");
    expect(await p.storage.descriptions.read("Beta")).toBe("Description: AI on Beta");
    expect(await sync(p)).toMatchObject({ updated_count: 0 });
    expect(calls).toEqual(["Beta", "Gamma"]);
  });

  test("does nothing when the AI toggle is off", async () => {
    const calls: string[] = [];
    await sync(makeMockPlatform({ machine: machine(), ai: ai(calls) }), false);
    expect(calls).toEqual([]);
  });

  test("two browsers at once share one run", async () => {
    const calls: string[] = [];
    const p = makeMockPlatform({ machine: machine(), ai: ai(calls) });
    await Promise.all([sync(p), sync(p)]);
    expect(calls).toEqual(["Alpha", "Beta", "Gamma"]);
  });

  test("a failure stops the run, stores nothing, and waits an hour before retrying", async () => {
    const calls: string[] = [];
    let now = 1_000_000;
    const p = makeMockPlatform({ machine: machine(), ai: ai(calls, ["Alpha"]), clock: () => now });
    expect(await sync(p)).toMatchObject({ status: "success", updated_count: 0 });
    expect(calls).toEqual(["Alpha"]);
    expect(await p.storage.descriptions.read("Alpha")).toBeNull();
    expect(await sync(p)).toMatchObject({ updated: ["Beta", "Gamma"] });
    now += 61 * 60 * 1000;
    await sync(p);
    expect(calls).toEqual(["Alpha", "Beta", "Gamma", "Alpha"]);
  });

  test("the profile page gets the stored description", async () => {
    const p = makeMockPlatform({ machine: machine(), ai: ai([]) });
    const page = async () => (await handle(new Request("http://core.test/api/machine/profile/b2/json"), p)).json();
    expect(await page()).toEqual({ profile: B });
    await sync(p);
    expect(await page()).toEqual({ profile: B, description: "Description: AI on Beta" });
  });
});
