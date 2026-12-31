import { describe, test, expect } from "vitest";
import { makeMockPlatform, scriptedMachine } from "../mockPlatform";
import { handle } from "../../src/handler";
import { buildGrinderContext } from "../../src/logic/grinder";
import { setAnnotation, setRating, deleteAnnotation, getAnnotation } from "../../src/routes/annotations";

const DAY = 86400;
const T0 = 1_798_700_000;
const shot = (n: number, name: string, seconds: number, weight: number) => ({
  id: `s${n}`, time: T0 + n * DAY, file: `f${n}.json`, name, profile: { id: name, name },
  data: [{ shot: { weight: 0 }, time: 0, profile_time: 0 }, { shot: { weight }, time: seconds * 1000, profile_time: seconds * 1000 }],
});
const SHOTS = [shot(1, "Decaf", 24, 40), shot(2, "Decaf", 31, 40), shot(3, "Decaf", 28, 41), shot(4, "Colombia", 60, 42)];
const date = (n: number) => new Date((T0 + n * DAY) * 1000).toISOString().slice(0, 10);
const key = (n: number) => `${date(n)}/f${n}.json`;
const at = (n: number) => ({ key: key(n), time: T0 + n * DAY });

const platform = () => makeMockPlatform({ machine: scriptedMachine({ "/api/v1/history": { history: SHOTS } }) });
type P = ReturnType<typeof platform>;
const req = async (p: P, n: number, grind?: unknown) => {
  const res = await handle(
    new Request(`http://core.test/api/shots/${date(n)}/f${n}.json/grind`,
      grind === undefined ? {} : { method: "PUT", body: JSON.stringify({ grind }) }), p);
  return { code: res.status, ...(await res.json()) };
};

describe("grind setting per shot", () => {
  test("is stored, and offered to the next shot of the same profile only", async () => {
    const p = platform();
    expect(await req(p, 1, 1.4)).toMatchObject({ code: 200, grind: 1.4, previous_grind: null });
    expect(await req(p, 2)).toMatchObject({ grind: null, previous_grind: 1.4 });
    expect(await req(p, 4)).toMatchObject({ grind: null, previous_grind: null });
    expect(await req(p, 1, null)).toMatchObject({ grind: null });
    expect(await req(p, 2)).toMatchObject({ previous_grind: null });
  });

  test.each(["1.4", -1, 5000, {}])("rejects %j", async (bad) => {
    expect((await req(platform(), 1, bad)).code).toBe(422);
  });

  test("survives edits to notes and rating, and leaves them alone", async () => {
    const p = platform();
    await setAnnotation(p, date(1), "f1.json", "nice", 4);
    await req(p, 1, 1.4);
    expect(await getAnnotation(p, date(1), "f1.json")).toMatchObject({ annotation: "nice", rating: 4 });
    await setRating(p, date(1), "f1.json", null);
    await setAnnotation(p, date(1), "f1.json", "", null);
    expect(await req(p, 1)).toMatchObject({ grind: 1.4 });
    await deleteAnnotation(p, date(1), "f1.json");
    expect(await req(p, 1)).toMatchObject({ grind: 1.4 });
  });
});

describe("what the AI is told", () => {
  test("nothing when nothing is known", async () => {
    expect(await buildGrinderContext(platform(), "Decaf", at(3))).toBe("");
  });

  test("the grinder, this shot's setting and earlier shots, but not later ones or other coffees", async () => {
    const p = platform();
    await handle(new Request("http://core.test/api/settings", {
      method: "POST", body: JSON.stringify({ grinderModel: "Sculptor 078S", grinderNotes: "higher is coarser" }) }), p);
    await req(p, 1, 1.5); await req(p, 2, 1.3); await req(p, 3, 1.4); await req(p, 4, 9.9);
    const text = await buildGrinderContext(p, "Decaf", at(2));
    expect(text).toContain("Model: Sculptor 078S");
    expect(text).toContain("higher is coarser");
    expect(text).toContain("Setting used for this shot: 1.3");
    expect(text).toContain("- 1.5: 24 s, 40 g");
    expect(text).not.toContain("- 1.4:");
    expect(text).not.toContain("9.9");
    expect(text).toContain("how the shots at different settings compare");
  });

  test("an unrecorded shot is assumed to use the last setting, and that is said", async () => {
    const p = platform();
    await req(p, 1, 1.5);
    const text = await buildGrinderContext(p, "Decaf", at(3));
    expect(text).toContain("not recorded; probably 1.5");
    expect(text).toContain("its size is an estimate");
  });
});
