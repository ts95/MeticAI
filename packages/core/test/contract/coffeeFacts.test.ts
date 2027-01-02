import { describe, test, expect } from "vitest";
import { makeMockPlatform, scriptedAI, scriptedMachine, throwingAI } from "../mockPlatform";
import { handle } from "../../src/handler";
import { buildFullProfilePrompt } from "../../src/ai/profilePromptFull";
import { coffeeFacts, keepCoffeeFacts } from "../../src/logic/coffeeFacts";
import type { PlatformAI } from "../../src/platform";

const ORIGINAL = `Here it is.

**Profile Created:** Test Bloom

**Description:** A bright washed coffee as a long shot.
- Roaster: Example Roasters
- **Cultivar:** Caturra, Typica
- Altitude: 1850-2100 masl
- Roast date: 2026-01-05

**Preparation:**
- Dose: 18 g
- Grind: 1.6

**Why This Works:** It does.

**Special Notes:** Dense beans; the soak helps.`;
const FACTS = ["- Roaster: Example Roasters", "- Cultivar: Caturra, Typica", "- Altitude: 1850-2100 masl", "- Roast date: 2026-01-05"];
const REWRITE = "Profile Created: Test Bloom\nDescription: A long shot.\n- Roaster: Example\n- Process: Washed\nPreparation:\n- Dose: 18 g\n- Grind: 1.5\nWhy This Works: Yes.\nSpecial Notes: None\nTags: Acidity";

const PROFILE = { id: "p1", name: "Test Bloom", temperature: 93, final_weight: 40, variables: [], stages: [{ name: "Soak" }] };
const machine = () =>
  scriptedMachine({
    "/api/v1/profile/get/p1": PROFILE,
    "/api/v1/profile/list": [PROFILE],
    "/api/v1/profile/save": { status: "ok" },
  });
const regenerate = (p: ReturnType<typeof makeMockPlatform>) =>
  handle(new Request("http://core.test/api/profile/p1/regenerate-description", { method: "POST" }), p).then((r) => r.json());

describe("coffee facts", () => {
  test("are read from the Description section only", () => {
    expect(coffeeFacts(ORIGINAL).map((f) => `- ${f.label}: ${f.value}`)).toEqual(FACTS);
    expect(coffeeFacts("Description: Plain.\nPreparation:\n- Dose: 18 g")).toEqual([]);
    expect(coffeeFacts(null)).toEqual([]);
  });

  test("earlier values win, new ones are added, other sections stay", () => {
    const merged = keepCoffeeFacts(REWRITE, [ORIGINAL]);
    expect(merged).toContain(`Description: A long shot.\n${[...FACTS.slice(0, 2), "- Process: Washed", ...FACTS.slice(2)].join("\n")}\n\nPreparation:\n- Dose: 18 g\n- Grind: 1.5\n`);
    expect(merged).not.toContain("- Roaster: Example\n");
    expect(merged).toContain("Special Notes: None");
  });

  test("survive a missing Description section, and text with no facts is left alone", () => {
    expect(keepCoffeeFacts("Just text", [ORIGINAL])).toBe(`Description:\n${FACTS.join("\n")}\n\nJust text`);
    expect(keepCoffeeFacts("Description: Plain.", ["Description: Old."])).toBe("Description: Plain.");
  });
});

describe("rewriting a description", () => {
  test("gives the AI the earlier one and keeps the facts it drops", async () => {
    let prompt = "";
    const ai: PlatformAI = {
      isConfigured: () => true,
      generateText: async (req) => {
        prompt = (req.contents as Array<{ parts: Array<{ text: string }> }>)[0]!.parts[0]!.text;
        return { text: REWRITE };
      },
    };
    const p = makeMockPlatform({ machine: machine(), ai });
    await p.storage.descriptions.write("p1", ORIGINAL);
    const { description } = await regenerate(p);
    expect(prompt).toContain("Dense beans; the soak helps.");
    for (const fact of FACTS) expect(description).toContain(fact);
    expect(await p.storage.descriptions.read("Test Bloom")).toBe(description);
  });

  test("keeps them when the AI fails", async () => {
    const p = makeMockPlatform({ machine: machine(), ai: throwingAI() });
    await p.storage.descriptions.write("Test Bloom", ORIGINAL);
    const { description } = await regenerate(p);
    expect(description).toContain("generated without AI");
    for (const fact of FACTS) expect(description).toContain(fact);
  });

  test("doesn't take facts from an older profile with the same name", async () => {
    const p = makeMockPlatform({ machine: machine(), ai: scriptedAI("Description: New.") });
    await p.storage.descriptions.write("Test Bloom", "Description: Old.\n- Score: 99");
    await p.storage.descriptions.write("p1", ORIGINAL);
    const { description } = await regenerate(p);
    expect(description).toContain(FACTS[0]);
    expect(description).not.toContain("Score");
  });

  test("keeps facts saved while the AI was writing", async () => {
    const p = makeMockPlatform({ machine: machine() });
    p.ai = { isConfigured: () => true, generateText: async () => {
      await p.storage.descriptions.write("Test Bloom", "Description: Old.\n- Score: 88");
      return { text: REWRITE };
    } };
    expect((await regenerate(p)).description).toContain("- Score: 88");
  });

  test("editing and renaming the profile keeps them", async () => {
    const p = makeMockPlatform({ machine: machine() });
    await p.storage.descriptions.write("Test Bloom", ORIGINAL);
    const res = await handle(new Request("http://core.test/api/profile/Test%20Bloom/edit", {
      method: "PUT", body: JSON.stringify({ name: "Renamed", temperature: 94 }) }), p);
    const { description } = await res.json();
    for (const fact of FACTS) expect(description).toContain(fact);
    expect(await p.storage.descriptions.read("Renamed")).toBe(description);
  });
});

test.each([false, true])("the creation prompt asks for the facts, the grind and the difficulty (compact: %s)", (compact) => {
  const prompt = buildFullProfilePrompt("Ada", "", [], true, compact);
  for (const label of ["Roaster", "Origin", "Cultivar", "Process", "Altitude", "Roast", "Roast date", "Flavor notes"]) {
    expect(prompt).toContain(`- ${label}: [`);
  }
  expect(prompt).toMatch(/suggested setting/);
  expect(prompt).toMatch(/tricky to extract/);
});
