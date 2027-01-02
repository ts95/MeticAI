/**
 * The facts from a coffee's packaging (roaster, origin, process, roast date, ...), kept as
 * "- Label: value" lines in a description's Description section. The photo of the bag is seen only
 * once, when the profile is created, so these lines are the only record of it: whenever a
 * description is rewritten, the earlier lines are carried over by code, not left to the AI.
 */

export const COFFEE_FACTS_FORMAT =
  `- Roaster: [brand]\n` +
  `- Coffee: [name on the bag]\n` +
  `- Origin: [country, region, farm or station, producer]\n` +
  `- Cultivar: [all of them]\n` +
  `- Process: [as specific as stated]\n` +
  `- Altitude: [meters above sea level]\n` +
  `- Roast: [level, and filter or espresso]\n` +
  `- Roast date: [date as printed]\n` +
  `- Flavor notes: [all of them]\n` +
  `- [Any other fact stated about the coffee, one line each: harvest, blend shares, score, decaf method, best before, weight, ...]`;

const LABEL_ORDER = [...COFFEE_FACTS_FORMAT.matchAll(/^- (\w[\w ]*): /gm)].map((m) => m[1]!.toLowerCase());

export const COFFEE_FACTS_RULES =
  `The coffee facts are a record of the packaging and have no word limit: keep every detail that is stated, and copy names, numbers and dates exactly. ` +
  `Use each label at most once and exactly as written above. Leave out the line of any fact that isn't stated or can't be read; never guess one.`;

export const GRIND_RULE =
  `The Grind line is required, always with a concrete suggested setting: a number on the user's grinder when it is known, otherwise a fineness relative to a normal espresso grind, with an approximate particle size in microns.`;

export const SPECIAL_NOTES_FORMAT =
  `[max 50 words: what makes this particular coffee tricky to extract (for example its density, process, roast level, age or decaffeination), and which choices in this profile accommodate that. 'None' only if nothing is known about the coffee]`;

const DESCRIPTION_SECTION =
  /^([ \t]*\*{0,2}Description:\*{0,2})([\s\S]*?)(?=^[ \t]*\*{0,2}(?:Preparation|Why This Works|Special Notes):|^PROFILE JSON|(?![\s\S]))/im;
const FACT_LINE = /^[ \t]*[-*•][ \t]+\*{0,2}([^:*\n]{1,40}):\*{0,2}[ \t]*(\S.*)$/;

export interface CoffeeFact {
  label: string;
  value: string;
}

/** The facts in lines of "- Label: value". */
export function parseFactLines(lines: string): CoffeeFact[] {
  return lines.split("\n").flatMap((line) => {
    const match = FACT_LINE.exec(line);
    return match ? [{ label: match[1]!.trim(), value: match[2]!.trim() }] : [];
  });
}

/** The coffee facts in a description, in order. */
export function coffeeFacts(description: string | null | undefined): CoffeeFact[] {
  const section = description ? DESCRIPTION_SECTION.exec(description)?.[2] ?? "" : "";
  return parseFactLines(section);
}

/** `description` with `facts` added, replacing those it has under the same labels. */
export function setCoffeeFacts(description: string, facts: CoffeeFact[]): string {
  return keepCoffeeFacts(description, [
    `Description:\n${facts.map((f) => `- ${f.label}: ${f.value}`).join("\n")}`,
  ]);
}

/**
 * `description` with the facts of the earlier ones put back. An earlier value wins over a new one:
 * it was read from the packaging, a rewrite wasn't. Among the earlier ones, the first wins.
 */
export function keepCoffeeFacts(
  description: string,
  earlier: Array<string | null | undefined>,
): string {
  const facts = new Map<string, CoffeeFact>();
  for (const source of [...earlier, description]) {
    for (const fact of coffeeFacts(source)) {
      const key = fact.label.toLowerCase();
      if (!facts.has(key)) facts.set(key, fact);
    }
  }
  if (!facts.size) return description;
  const rank = ([key]: [string, CoffeeFact]) => (LABEL_ORDER.indexOf(key) + 1 || LABEL_ORDER.length + 1);
  const ordered = [...facts].sort((a, b) => rank(a) - rank(b)).map(([, fact]) => fact);
  const lines = ordered.map((f) => `- ${f.label}: ${f.value}`).join("\n");
  if (!DESCRIPTION_SECTION.test(description)) {
    return `Description:\n${lines}\n\n${description}`;
  }
  return description
    .replace(DESCRIPTION_SECTION, (_all, heading: string, body: string) => {
      const prose = body.split("\n").filter((line) => !FACT_LINE.test(line)).join("\n").trim();
      return `${heading}${prose ? ` ${prose}` : ""}\n${lines}\n\n`;
    })
    .trimEnd();
}
