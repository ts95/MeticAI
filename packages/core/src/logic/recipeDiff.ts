/**
 * Comparing and checking versions of a recipe: the part of a machine profile the AI may change
 * (temperature, yield, variables, stages). Everything else always comes from the machine.
 *
 * `diffRecipes` is what the user approves, so every difference must show up in it.
 */

import { validateProfile } from "./profileValidator";

type Rec = Record<string, unknown>;

export interface Recipe {
  temperature: unknown;
  final_weight: unknown;
  variables: Rec[];
  stages: Rec[];
}

export interface RecipeChange {
  /** What changed; the app translates it. "other" carries the raw field name in `label`. */
  field: string;
  stage?: string;
  label?: string;
  /** null: it wasn't there before (`from`) or is gone (`to`). */
  from: string | null;
  to: string | null;
}

export function isRecord(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const records = (value: unknown): Rec[] => (Array.isArray(value) ? value.filter(isRecord) : []);

export function recipeOf(profile: Rec): Recipe {
  return {
    temperature: profile.temperature ?? null,
    final_weight: profile.final_weight ?? null,
    variables: records(profile.variables),
    stages: records(profile.stages),
  };
}

/** JSON with sorted keys, so that equal values give equal text. */
function canonical(value: unknown): string {
  return (
    JSON.stringify(value, (_key, v: unknown) =>
      isRecord(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v,
    ) ?? "null"
  );
}

export const sameRecipe = (a: Recipe, b: Recipe): boolean => canonical(a) === canonical(b);

// ── Stages ──────────────────────────────────────────────────────────────────

/** For each new stage, the index of the old stage it continues (by key, then by name), or -1. */
function matchStages(before: Rec[], after: Rec[]): number[] {
  const result = after.map(() => -1);
  for (const field of ["key", "name"]) {
    after.forEach((stage, i) => {
      if (result[i] !== -1 || !stage[field]) return;
      result[i] = before.findIndex((old, j) => old[field] === stage[field] && !result.includes(j));
    });
  }
  return result;
}

const DYNAMICS = ["points", "over", "interpolation"];

/** The machine knows `dynamics: { points }` and `dynamics_points`; give both as the former. */
function nested(stage: Rec): Rec {
  if (!DYNAMICS.some((k) => `dynamics_${k}` in stage)) return stage;
  const rest = { ...stage };
  const dynamics: Rec = {};
  for (const k of DYNAMICS) {
    if (`dynamics_${k}` in rest) dynamics[k] = rest[`dynamics_${k}`];
    delete rest[`dynamics_${k}`];
  }
  return { ...rest, dynamics: { ...dynamics, ...(isRecord(stage.dynamics) ? stage.dynamics : {}) } };
}

function flat(stage: Rec): Rec {
  const { dynamics, ...rest } = nested(stage);
  for (const [k, v] of Object.entries(isRecord(dynamics) ? dynamics : {})) rest[`dynamics_${k}`] = v;
  return rest;
}

/**
 * Complete what the AI wrote with what the recipe already has, so that a field it left out isn't
 * a change, and stages keep their keys and notation.
 */
export function completeRecipe(raw: Rec, base: Recipe): Recipe {
  const given = Array.isArray(raw.variables) ? records(raw.variables) : base.variables;
  const kept = base.variables.flatMap((old) => {
    const next = given.find((v) => v.key === old.key);
    return next ? [{ ...old, ...next }] : [];
  });
  const added = given.filter((v) => !base.variables.some((old) => old.key === v.key));

  const isFlat = base.stages.some((s) => "dynamics_points" in s);
  const stages = Array.isArray(raw.stages) ? records(raw.stages) : base.stages;
  const matches = matchStages(base.stages, stages);
  return {
    temperature: raw.temperature ?? base.temperature,
    final_weight: raw.final_weight ?? base.final_weight,
    variables: [...kept, ...added],
    stages: stages.map((stage, i) => {
      const old = base.stages[matches[i]!];
      const next = nested(stage);
      if (!old) {
        const key = next.key ?? String(next.name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "_");
        return isFlat ? flat({ ...next, key }) : { ...next, key };
      }
      const oldNested = nested(old);
      const merged: Rec = { ...oldNested, ...next };
      if (old.key) merged.key = old.key;
      if (isRecord(oldNested.dynamics) && isRecord(next.dynamics)) {
        merged.dynamics = { ...oldNested.dynamics, ...next.dynamics };
      }
      if (Array.isArray(next.exit_triggers)) {
        merged.exit_triggers = next.exit_triggers.map((t: unknown) =>
          isRecord(t) ? { ...records(old.exit_triggers).find((o) => o.type === t.type), ...t } : t,
        );
      }
      return "dynamics_points" in old ? flat(merged) : merged;
    }),
  };
}

// ── Checking ────────────────────────────────────────────────────────────────

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function problems(recipe: Recipe): Set<string> {
  const found = new Set<string>();
  const { temperature, final_weight: weight, variables } = recipe;
  if (!isNumber(temperature) || temperature < 50 || temperature > 100) {
    found.add("temperature must be a number from 50 to 100 (°C)");
  }
  if (!isNumber(weight) || weight <= 0 || weight > 500) {
    found.add("final_weight must be a number above 0, at most 500 (g)");
  }
  const values = new Map<string, unknown>();
  for (const v of variables) {
    if (typeof v.key !== "string" || !v.key) found.add("every variable needs a key");
    else if (values.has(v.key)) found.add(`variable '${v.key}' is defined twice`);
    else values.set(v.key, v.value);
    if (!isNumber(v.value) || v.value < 0) found.add(`variable '${v.key}' needs a number of 0 or more`);
  }

  const stages = recipe.stages.map(nested);
  if (stages.length > 20) found.add("at most 20 stages");
  const resolve = (value: unknown, where: string): unknown => {
    let resolved = value;
    if (typeof value === "string" && value.startsWith("$")) {
      if (!values.has(value.slice(1))) {
        found.add(`${where} uses the undefined variable ${value}`);
        return 0;
      }
      resolved = values.get(value.slice(1));
    }
    if (!isNumber(resolved) || resolved < 0) {
      found.add(`${where} needs a number of 0 or more, or a variable`);
      return 0;
    }
    return resolved;
  };
  let readable = true;
  const resolvedStages = stages.map((stage) => {
    const where = `stage '${stage.name}'`;
    const dynamics = stage.dynamics;
    const points = isRecord(dynamics) ? dynamics.points : undefined;
    const lists = [stage.exit_triggers ?? [], stage.limits ?? []];
    if (
      !Array.isArray(points) || !points.length || !points.every((p) => Array.isArray(p) && p.length === 2) ||
      !lists.every((list) => Array.isArray(list) && list.every(isRecord))
    ) {
      found.add(`${where} needs dynamics.points as [[x, y], ...] and lists of exit_triggers and limits`);
      readable = false;
      return stage;
    }
    return {
      ...stage,
      dynamics: {
        ...(dynamics as Rec),
        points: (points as unknown[][]).map((p) => p.map((v) => resolve(v, `${where}: a dynamics point`))),
      },
      exit_triggers: (lists[0] as Rec[]).map((t) => {
        if (typeof t.relative !== "boolean" || !t.comparison) {
          found.add(`${where}: the ${t.type} exit trigger needs "relative" and "comparison"`);
        }
        return { ...t, value: t.type === "user_interaction" ? t.value : resolve(t.value, `${where}: an exit trigger`) };
      }),
      limits: (lists[1] as Rec[]).map((l) => ({ ...l, value: resolve(l.value, `${where}: a limit`) })),
    };
  });
  if (readable) {
    // Once as written, for the rules on variables; once with their values, for the limits.
    const { final_weight } = recipe;
    const asWritten = { name: "recipe", stages, variables, final_weight };
    const asRun = { name: "recipe", stages: resolvedStages, variables: [], final_weight };
    for (const p of [asWritten, asRun]) for (const e of validateProfile(p).errors) found.add(e);
  }
  return found;
}

/** What is wrong with `revised` that wasn't already wrong with `base`. */
export function newProblems(base: Recipe, revised: Recipe): string[] {
  const known = problems(base);
  return [...problems(revised)].filter((p) => !known.has(p));
}

// ── Showing ─────────────────────────────────────────────────────────────────

const UNITS: Record<string, string> = {
  temperature: "°C", weight: "g", pressure: "bar", flow: "ml/s", time: "s", power: "%",
};

export function diffRecipes(before: Recipe, after: Recipe): RecipeChange[] {
  const changes: RecipeChange[] = [];

  const quantity = (value: unknown, type: unknown, recipe: Recipe): string => {
    const unit = UNITS[String(type)];
    if (typeof value === "string" && value.startsWith("$")) {
      const variable = recipe.variables.find((v) => v.key === value.slice(1));
      return String(variable?.name ?? value);
    }
    const shown = isNumber(value) ? String(+value.toFixed(3)) : String(value ?? "–");
    return unit ? `${shown} ${unit}` : shown;
  };
  const curve = (stage: Rec, recipe: Recipe): string => {
    const d = isRecord(stage.dynamics) ? stage.dynamics : {};
    const points = Array.isArray(d.points) ? (d.points as unknown[]) : [];
    const pairs = points.map((p) => (Array.isArray(p) ? p : [0, p]));
    if (pairs.length === 1 && pairs[0]![0] === 0) return quantity(pairs[0]![1], stage.type, recipe);
    return pairs.map(([x, y]) => `${quantity(x, d.over, recipe)}: ${quantity(y, stage.type, recipe)}`).join(" · ");
  };
  const triggers = (stage: Rec, recipe: Recipe): string =>
    records(stage.exit_triggers).map((t) => {
      const type = String(t.type);
      const sign = t.comparison === "<=" ? "≤" : "≥";
      const plus = type !== "time" && t.relative === true ? "+" : "";
      const absolute = type === "time" && t.relative !== true ? " (abs.)" : "";
      return `${UNITS[type] ? "" : `${type} `}${sign} ${plus}${quantity(t.value, type, recipe)}${absolute}`;
    }).join(" · ");
  const limits = (stage: Rec, recipe: Recipe): string =>
    records(stage.limits)
      .map((l) => `${UNITS[String(l.type)] ? "" : `${l.type} `}${quantity(l.value, l.type, recipe)}`)
      .join(" · ");
  const summary = (stage: Rec, recipe: Recipe): string =>
    [stage.type, curve(stage, recipe), triggers(stage, recipe), limits(stage, recipe)].filter(Boolean).join(" | ");

  /** Add a change if the values differ, as raw JSON if they'd look the same. */
  const compare = (
    where: Omit<RecipeChange, "from" | "to">, from: unknown, to: unknown, shownFrom: string, shownTo: string,
  ) => {
    if (canonical(from ?? null) === canonical(to ?? null)) return;
    const same = shownFrom === shownTo;
    changes.push({
      ...where,
      from: from == null ? null : same ? canonical(from) : shownFrom || "–",
      to: to == null ? null : same ? canonical(to) : shownTo || "–",
    });
  };

  for (const [field, type] of [["temperature", "temperature"], ["final_weight", "weight"]] as const) {
    compare({ field }, before[field], after[field], quantity(before[field], type, before), quantity(after[field], type, after));
  }

  for (const key of new Set([...before.variables, ...after.variables].map((v) => v.key))) {
    const old = before.variables.find((v) => v.key === key);
    const next = after.variables.find((v) => v.key === key);
    const label = String(next?.name ?? old?.name ?? key);
    compare(
      { field: "variable", label }, old?.value, next?.value,
      quantity(old?.value, old?.type, before), quantity(next?.value, next?.type, after),
    );
    if (old && next) {
      for (const k of new Set([...Object.keys(old), ...Object.keys(next)])) {
        if (k !== "value") {
          compare({ field: "other", label: `${label}: ${k}` }, old[k], next[k], String(old[k]), String(next[k]));
        }
      }
    }
  }

  const matches = matchStages(before.stages, after.stages);
  before.stages.forEach((stage, i) => {
    if (!matches.includes(i)) {
      changes.push({ field: "stage", label: String(stage.name), from: summary(nested(stage), before), to: null });
    }
  });
  after.stages.forEach((rawStage, i) => {
    const next = nested(rawStage);
    const stage = String(next.name);
    if (matches[i] === -1) {
      changes.push({ field: "stage", label: stage, from: null, to: summary(next, after) });
      return;
    }
    const old = nested(before.stages[matches[i]!]!);
    const oldDynamics = isRecord(old.dynamics) ? old.dynamics : {};
    const nextDynamics = isRecord(next.dynamics) ? next.dynamics : {};
    for (const k of new Set([...Object.keys(oldDynamics), ...Object.keys(nextDynamics)])) {
      if (k === "points") {
        compare({ stage, field: "curve" }, oldDynamics[k], nextDynamics[k], curve(old, before), curve(next, after));
      } else {
        compare({ stage, field: "other", label: k }, oldDynamics[k], nextDynamics[k], String(oldDynamics[k]), String(nextDynamics[k]));
      }
    }
    for (const k of new Set([...Object.keys(old), ...Object.keys(next)])) {
      if (k === "dynamics") continue;
      if (k === "exit_triggers") {
        compare({ stage, field: k }, old[k], next[k], triggers(old, before), triggers(next, after));
      } else if (k === "limits") {
        compare({ stage, field: k }, old[k], next[k], limits(old, before), limits(next, after));
      } else {
        const field = k === "name" || k === "type" ? k : "other";
        compare({ stage, field, ...(field === "other" ? { label: k } : {}) }, old[k], next[k], String(old[k]), String(next[k]));
      }
    }
  });
  // Where an added stage goes, or that stages swapped places. A removal is clear without this.
  if (matches.some((m, i) => m === -1 || (i > 0 && m < matches[i - 1]!))) {
    const names = (recipe: Recipe) => recipe.stages.map((s) => String(s.name)).join(" → ");
    compare({ field: "order" }, matches, before.stages.map((_, i) => i), names(before), names(after));
  }
  return changes;
}
