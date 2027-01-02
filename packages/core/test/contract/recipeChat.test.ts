import { describe, expect, test } from "vitest";
import { handle } from "../../src/handler";
import type { Platform } from "../../src/platform";
import { makeMockPlatform } from "../mockPlatform";

const PROFILE = {
  id: "p1",
  name: "Test Roast",
  author: "Someone",
  display: { image: "/img.png" },
  change_id: "abc",
  temperature: 93,
  final_weight: 40,
  variables: [{ key: "peak", name: "Peak", type: "pressure", value: 9 }],
  stages: [
    {
      key: "fill", name: "Fill", type: "flow",
      dynamics: { points: [[0, 4]], over: "time", interpolation: "linear" },
      exit_triggers: [{ type: "time", value: 8, comparison: ">=", relative: true }],
      limits: [{ type: "pressure", value: 3 }],
    },
    {
      key: "hold", name: "Hold", type: "pressure",
      dynamics: { points: [[0, "$peak"]], over: "time", interpolation: "linear" },
      exit_triggers: [{ type: "time", value: 30, comparison: ">=", relative: true }],
      limits: [{ type: "flow", value: 4 }],
    },
  ],
};
type Profile = typeof PROFILE;
const copy = (): Profile => structuredClone(PROFILE);
const json = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";

/** A machine that keeps what is saved to it, and an AI that gives the answers in turn. */
function setup(answers: string[] = [], history: unknown[] = []) {
  const state = { profile: copy() as Record<string, unknown>, saves: [] as Record<string, unknown>[], prompts: [] as string[], web: [] as unknown[], pictures: [] as unknown[][] };
  const platform: Platform = makeMockPlatform({
    machine: {
      getBaseUrl: () => "http://machine.test",
      fetch: async (path, init) => {
        if (path === "/api/v1/profile/get/p1") return Response.json(state.profile);
        if (path === "/api/v1/profile/list") return Response.json([{ id: "p1", name: "Test Roast" }]);
        if (path === "/api/v1/profile/save") {
          state.profile = JSON.parse(String(init!.body));
          state.saves.push(state.profile);
          return Response.json({});
        }
        if (path === "/api/v1/history") {
          const full = JSON.parse(String(init?.body ?? "{}")).dump_data;
          return Response.json({ history: full ? history : history.map((h) => ({ ...(h as object), data: null })) });
        }
        return new Response("{}", { status: 404 });
      },
    },
    ai: {
      isConfigured: () => true,
      generateText: async (req) => {
        const { parts } = (req.contents as { parts: { text: string }[] }[])[0]!;
        state.prompts.push(parts.at(-1)!.text);
        state.pictures.push(parts.slice(0, -1));
        state.web.push(req.web);
        return { text: answers.shift() ?? "" };
      },
    },
  });
  const post = async (path: string, body: unknown) => {
    const res = await handle(
      new Request(`http://core.test/api/profile/Test%20Roast/${path}`, { method: "POST", body: JSON.stringify(body) }),
      platform,
    );
    return { status: res.status, body: await res.json() };
  };
  const say = (text = "Too sour") => post("chat", { messages: [{ role: "user", text }] });
  return { state, platform, post, say };
}

describe("recipe chat", () => {
  test("searches the web where the host can, knowing the coffee; the repair pass doesn't", async () => {
    const broken = { ...copy(), stages: [] };
    const { state, platform, say } = setup([`Try this.\n${json(broken)}`, "Never mind."]);
    platform.ai.canUseWeb = true;
    await platform.storage.descriptions.write("Test Roast", "Description: A coffee.\n- Process: Honey");
    await say();
    expect(state.prompts[0]).toContain("- Process: Honey");
    expect(state.prompts[0]).toMatch(/Decent or Meticulous Home[\s\S]*Cite every claim/);
    expect(state.web).toEqual([true, undefined]);
  });

  test("sees the newest pictures, each labelled where it was sent", async () => {
    const { state, post } = setup(["A washed coffee."]);
    const picture = (n: number) => `data:image/jpeg;base64,AAA${n}`;
    const res = await post("chat", { messages: [
      { role: "user", text: "", images: ["", picture(0), picture(1)] },
      { role: "assistant", text: "Nice." },
      { role: "user", text: "And these?", images: [2, 3, 4, 5, 6, 7, 8].map(picture) },
    ] });
    expect(res.status).toBe(200);
    expect(state.pictures[0]).toHaveLength(16);
    expect(state.pictures[0]!.slice(0, 2)).toEqual([{ text: "Picture 1:" }, { inlineData: { mimeType: "image/jpeg", data: "AAA1" } }]);
    expect(state.pictures[0]!.at(-1)).toEqual({ inlineData: { mimeType: "image/jpeg", data: "AAA8" } });
    const gone = '"a picture that is no longer available"';
    expect(state.prompts[0]!.replace(/\s+/g, "")).toContain(`[${gone},${gone},"Picture1"]`.replace(/ /g, ""));
    expect(state.prompts[0]).not.toContain("base64");
  });

  test("the repair pass sees the pictures too", async () => {
    const { state, post } = setup([json({ ...copy(), stages: [] }), "Never mind."]);
    await post("chat", { messages: [{ role: "user", text: "", images: ["data:image/png;base64,AAAA"] }] });
    expect(state.pictures).toHaveLength(2);
    expect(state.pictures[1]).toEqual(state.pictures[0]);
    expect(state.pictures[1]).toHaveLength(2);
  });

  test.each([
    ["https://example.test/a.jpg"], ["data:image/svg+xml;base64,AAAA"], [7], [`data:image/png;base64,${"A".repeat(3_000_001)}`],
  ])("refuses a picture that isn't a small enough one", async (image) => {
    const { state, post } = setup(["No."]);
    expect((await post("chat", { messages: [{ role: "user", text: "Hi", images: [image] }] })).status).toBe(400);
    expect(state.prompts).toEqual([]);
  });

  test("offers only facts the description lacks or has differently, and saves them on request", async () => {
    const block = "```facts\n- Roaster: Example\n- Process: Washed\n- Altitude: 1900 masl\n- Special Notes: x\n```";
    const { state, platform, post, say } = setup([`It is washed. Save that?\n${block}`]);
    const stored = "Description: A coffee.\n- Roaster: Example\n- Process: Honey\n\nPreparation:\n- Dose: 18 g";
    await platform.storage.descriptions.write("Test Roast", stored);
    await platform.storage.descriptions.write("p1", "Description: First.\n- Process: Honey");
    const { body } = await say();
    expect(body).toMatchObject({ reply: "It is washed. Save that?", proposal: null });
    expect(body.facts).toEqual([
      { label: "Process", from: "Honey", to: "Washed" },
      { label: "Altitude", from: null, to: "1900 masl" },
    ]);
    expect(await platform.storage.descriptions.read("Test Roast")).toBe(stored);

    const saved = await post("chat/facts", { facts: body.facts });
    expect(saved.body.description).toBe(
      "Description: A coffee.\n- Roaster: Example\n- Process: Washed\n- Altitude: 1900 masl\n\nPreparation:\n- Dose: 18 g",
    );
    expect(await platform.storage.descriptions.read("Test Roast")).toBe(saved.body.description);
    // Rewrites take the facts from the first description.
    expect(await platform.storage.descriptions.read("p1")).toContain("- Process: Washed");
    expect(state.saves).toEqual([]);
  });

  test("offers facts and a recipe together, and tells the AI what was saved", async () => {
    const { state, post } = setup([`Both.\n\`\`\`facts\n- Process: Washed\n\`\`\`\n${json({ ...copy(), temperature: 91 })}`]);
    const { body } = await post("chat", { messages: [
      { role: "user", text: "Hi" },
      { role: "assistant", text: "Save?", facts: { items: [{ label: "Roaster", from: null, to: "Example" }], status: "saved" } },
      { role: "user", text: "Cooler" },
    ] });
    expect(body).toMatchObject({ reply: "Both.", facts: [{ label: "Process", from: null, to: "Washed" }] });
    expect(body.proposal.changes).toHaveLength(1);
    expect(state.prompts[0]!.replace(/\s+/g, "")).toContain('"facts":{"offered":["Roaster:Example"],"status":"saved"}');
  });

  test("a profile without a description gets one with the facts", async () => {
    const { post } = setup();
    const { body } = await post("chat/facts", { facts: [{ label: "Process", to: "Washed" }] });
    expect(body.description).toMatch(/- Process: Washed[\s\S]*Preparation:/);
  });

  test.each([
    [[]], ["x"], [[{ label: "Process" }]], [[{ label: "Preparation", to: "x" }]], [[{ label: "A", to: "x\nPreparation: y" }]], [[{ label: "A:b", to: "x" }]],
  ])("refuses malformed facts", async (facts) => {
    const { platform, post } = setup();
    expect((await post("chat/facts", { facts })).status).toBe(400);
    expect(await platform.storage.descriptions.read("Test Roast")).toBeNull();
  });

  test("a recipe that would cut a slow shot short is sent back, unless it already was so", async () => {
    const withLimit = (value: number, temperature = 93) => {
      const r = copy();
      r.stages[1]!.exit_triggers[0]!.value = value;
      return { ...r, temperature };
    };
    const { state, say } = setup([json(withLimit(40)), json(withLimit(90)), json(withLimit(30, 92))]);
    expect((await say()).body).toMatchObject({ invalid: false, proposal: { changes: [{ field: "exit_triggers" }] } });
    expect(state.prompts[1]).toContain("(40 s) would end a slow shot short of its yield");
    expect((await say()).body.proposal.changes).toMatchObject([{ field: "temperature" }]);
    expect(state.prompts).toHaveLength(3);
  });

  test("isn't told about web access where there is none", async () => {
    const { state, say } = setup(["How sour?"]);
    await say();
    expect(state.prompts[0]).not.toContain("Looking online");
    expect(state.web).toEqual([undefined]);
  });

  test("answers without a proposal, knowing the recipe, the shots and the notes", async () => {
    const old = { ...copy(), temperature: 90 };
    const { state, platform, say } = setup(["How sour?"], [
      { id: "s1", time: 1_700_000_000, file: "s1.json", profile: old, data: [{ shot: { weight: 38.5 }, time: 27_300 }] },
      { id: "s2", time: 1_700_000_100, file: "s2.json", profile: { ...copy(), name: "Another" } },
    ]);
    await platform.storage.annotations.write("2023-11-14/s1.json", {
      key: "2023-11-14/s1.json", annotation: "like lemon", rating: 2, grind: 1.4,
    });
    const { body } = await say();
    expect(body).toMatchObject({ reply: "How sour?", proposal: null, invalid: false });
    const prompt = state.prompts[0]!;
    expect(prompt).toContain("27.3 s, 38.5 g, grind 1.4, rated 2/5");
    expect(prompt).toContain("like lemon");
    expect(prompt).toContain("temperature: 90 °C -> 93 °C");
    expect(prompt).toContain("Too sour");
    expect(prompt).not.toContain("Another");
    expect(state.saves).toEqual([]);
  });

  test("proposes a change, lists every difference, and keeps fields the AI left out", async () => {
    const r = copy();
    r.temperature = 91;
    r.variables[0]!.value = 8;
    r.stages[0]!.exit_triggers = [{ type: "time", value: 12 }] as never;
    const { say, state } = setup([`Cooler, longer fill.\n${json({ temperature: r.temperature, variables: r.variables, stages: r.stages })}`]);
    const { body } = await say();
    expect(body.reply).toBe("Cooler, longer fill.");
    expect(body.proposal.changes).toEqual([
      { field: "temperature", from: "93 °C", to: "91 °C" },
      { field: "variable", label: "Peak", from: "9 bar", to: "8 bar" },
      { stage: "Fill", field: "exit_triggers", from: "≥ 8 s", to: "≥ 12 s" },
    ]);
    expect(body.proposal.revised.final_weight).toBe(40);
    expect(state.saves).toEqual([]);
  });

  test("shows added, removed and reshaped stages", async () => {
    const r = copy();
    r.stages.shift();
    r.stages[0]!.dynamics.points = [[0, 9], [20, 6]];
    r.stages.unshift({ ...copy().stages[0]!, key: "soak", name: "Soak" });
    const { body } = await setup([json({ ...r, variables: [] })]).say();
    expect(body.proposal.changes.map((c: { field: string; label?: string }) => [c.field, c.label])).toEqual([
      ["variable", "Peak"], ["stage", "Fill"], ["stage", "Soak"], ["curve", undefined], ["order", undefined],
    ]);
    expect(body.proposal.changes[3]).toMatchObject({ from: "Peak", to: "0 s: 9 bar · 20 s: 6 bar" });
  });

  test("sends an unsafe recipe back once, then shows no proposal", async () => {
    const r = copy();
    r.variables[0]!.value = 20; // only too high once the variable is filled in
    const { state, say } = setup([`A ${json(r)}`, `B ${json(r)}`]);
    const { body } = await say();
    expect(state.prompts).toHaveLength(2);
    expect(state.prompts[1]).toContain("exceeds 15 bar");
    expect(body).toMatchObject({ reply: "B", proposal: null, invalid: true });
  });

  test("a flaw the recipe already has doesn't block a change", async () => {
    const { state, say } = setup([json({ temperature: 91 })]);
    (state.profile as Profile).stages[0]!.limits = [];
    const { body } = await say();
    expect(body.proposal.changes).toHaveLength(1);
    expect(state.prompts).toHaveLength(1);
  });

  test("rejects malformed conversations", async () => {
    const { post } = setup();
    for (const messages of [undefined, [], [{ role: "assistant", text: "x" }], [{ role: "user", text: " " }], [{ role: "user", text: "x".repeat(4001) }]]) {
      expect((await post("chat", { messages })).status).toBe(400);
    }
  });
});

describe("applying a proposal", () => {
  async function proposed() {
    const s = setup([json({ temperature: 91 })]);
    return { ...s, proposal: (await s.say()).body.proposal };
  }

  test("saves the whole profile, and undo restores it", async () => {
    const { state, post, proposal } = await proposed();
    const applied = await post("chat/apply", { base: proposal.base, revised: proposal.revised });
    expect(applied.status).toBe(200);
    const { change_id: _, ...expected } = copy();
    expect(state.saves[0]).toEqual({ ...expected, temperature: 91 });
    const undone = await post("chat/apply", { base: applied.body.recipe, revised: proposal.base, undo: true });
    expect(undone.status).toBe(200);
    expect(state.saves[1]).toEqual(expected);
  });

  test("refuses when the recipe was changed elsewhere", async () => {
    const { state, post, proposal } = await proposed();
    (state.profile as Profile).final_weight = 36;
    expect((await post("chat/apply", { base: proposal.base, revised: proposal.revised })).status).toBe(409);
    expect(state.saves).toEqual([]);
  });

  test("checks the recipe again before saving", async () => {
    const { state, post, proposal } = await proposed();
    const bad = { ...proposal.revised, temperature: 130 };
    expect((await post("chat/apply", { base: proposal.base, revised: bad })).status).toBe(422);
    expect((await post("chat/apply", { base: proposal.base, revised: {} })).status).toBe(400);
    expect(state.saves).toEqual([]);
  });
});
