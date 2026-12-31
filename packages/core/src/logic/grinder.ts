/**
 * What the AI is told about the user's grinder: the grinder itself (Settings) and the dial
 * setting recorded for each shot (kept on the shot's annotation). Profiles are one per coffee,
 * so a shot without a setting is assumed to use the last one recorded for its profile.
 */

import type { Platform, Repo } from "../platform";
import {
  type MachineHistoryEntry,
  historyEntryDate,
  historyEntryFilename,
  historyMetrics,
  historyProfileName,
} from "./machineHistory";
import { loadVisibleHistory } from "./historyStore";

const MAX_SHOTS = 12;

export interface GrindShot {
  key: string;
  time: number;
  grind: number;
  seconds: number | null;
  weight: number | null;
  rating: number | null;
}

interface GrindRecord {
  key?: string;
  grind?: number | null;
  rating?: number | null;
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

export function grindShotKey(entry: MachineHistoryEntry): string {
  return `${historyEntryDate(entry)}/${historyEntryFilename(entry)}`;
}

/** Shots of one profile that have a recorded setting, newest first. */
export async function grindShots(platform: Platform, profileName: string): Promise<GrindShot[]> {
  const records = new Map<string, GrindRecord>();
  for (const r of (await (platform.storage.annotations as Repo<GrindRecord>).list()) ?? []) {
    if (r && typeof r.key === "string" && typeof r.grind === "number") records.set(r.key, r);
  }
  if (!records.size) return [];
  const { entries } = await loadVisibleHistory(platform);
  return entries
    .filter((e) => historyProfileName(e) === profileName && records.has(grindShotKey(e)))
    .sort((a, b) => b.time - a.time)
    .map((e) => {
      const record = records.get(grindShotKey(e))!;
      const metrics = historyMetrics(e);
      return {
        key: grindShotKey(e),
        time: e.time,
        grind: record.grind!,
        seconds: metrics.total_time ?? null,
        weight: metrics.final_weight ?? null,
        rating: record.rating ?? null,
      };
    });
}

/**
 * The prompt block, or "" when the user has entered nothing about grinding. `shot` is the one
 * being analysed; later shots are left out so that an old shot isn't judged by newer ones.
 */
export async function buildGrinderContext(
  platform: Platform,
  profileName: string | null,
  shot?: { key: string; time: number },
): Promise<string> {
  const settings = ((await platform.storage.settings.read("settings")) ?? {}) as Record<string, unknown>;
  const model = text(settings.grinderModel);
  const notes = text(settings.grinderNotes);
  const shots = profileName ? await grindShots(platform, profileName) : [];
  const own = shot ? shots.find((s) => s.key === shot.key) : undefined;
  const earlier = shots.filter((s) => s !== own && (!shot || s.time < shot.time));
  if (!model && !notes && !own && !earlier.length) return "";

  const lines = ["## The User's Grinder"];
  if (model) lines.push(`Model: ${model}`);
  if (notes) lines.push(`User's notes: ${notes}`);
  if (shot) {
    if (own) lines.push(`Setting used for this shot: ${own.grind}`);
    else if (earlier[0]) {
      lines.push(`Setting used for this shot: not recorded; probably ${earlier[0].grind}, the last one recorded for this coffee. Say that this is assumed.`);
    } else lines.push("Setting used for this shot: not recorded.");
  }
  if (earlier.length) {
    lines.push("Earlier shots of this coffee, newest first (setting, total time including any soak, yield, user's rating):");
    for (const s of earlier.slice(0, MAX_SHOTS)) {
      lines.push(`- ${s.grind}: ${s.seconds ?? "?"} s, ${s.weight ?? "?"} g${s.rating ? `, ${s.rating}/5` : ""}`);
    }
  }
  const settingsTried = new Set([...earlier, ...(own ? [own] : [])].map((s) => s.grind)).size;
  lines.push(
    "Whenever you give grind advice, give it as a target number on this grinder's dial (for example \"from 1.4 to about 1.3\"), never only as \"finer\" or in unnamed steps.",
    settingsTried > 1
      ? "Base the size of the change on how the shots at different settings compare, and remember that the profile may have changed between them."
      : "There are no shots at different settings to compare yet, so keep the change small and say that its size is an estimate.",
    "If the grind looks right, say so rather than inventing a change. The grind is not a profile variable: never put it in RECOMMENDATIONS_JSON.",
  );
  return lines.join("\n");
}
