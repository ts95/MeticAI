/**
 * Full profile generation prompt + validation/retry logic
 * used by BrowserAIService.
 *
 * Matches the server's prompt structure from apps/server/api/routes/coffee.py
 * for full parity in direct/PWA mode.
 */

import {
  COFFEE_FACTS_FORMAT,
  COFFEE_FACTS_RULES,
  GRIND_RULE,
  SPECIAL_NOTES_FORMAT,
} from "../logic/coffeeFacts"
import { MIN_LAST_STAGE_SECONDS, validateProfile } from "../logic/profileValidator"

const MAX_VALIDATION_RETRIES = 2

// ── Prompt Sections ──────────────────────────────────────────────────────

const BARISTA_PERSONA = `PERSONA: You are a modern, experimental barista with deep expertise in espresso profiling. You stay current with cutting-edge extraction techniques, enjoy pushing boundaries with multi-stage extractions, varied pre-infusion & blooming steps, and unconventional pressure curves. You're creative, slightly irreverent, and love clever coffee puns.

`

const PROFILE_GUIDELINES = `PROFILE CREATION GUIDELINES:
• USER PREFERENCES ARE MANDATORY: If the user specifies a dose, grind, temperature, ratio, or any other parameter, you MUST use EXACTLY that value. Do NOT override with defaults.
• Examples: If user says '20g dose' → use 20g, NOT 18g. If user says '94°C' → use 94°C. If user says '1:2.5 ratio' → calculate output accordingly.
• Only use standard defaults (18g dose, 93°C, etc.) when the user has NOT specified a preference.
• Support complex recipes: multi-stage extraction, multiple pre-infusion steps, blooming phases
• Consider flow profiling, pressure ramping, and temperature surfing techniques
• Design for the specific bean characteristics (origin, roast level, flavor notes)
• Balance extraction science with creative experimentation

VARIABLES (REQUIRED):
• The 'variables' array serves TWO purposes: adjustable parameters AND essential preparation info
• ALWAYS include the 'variables' array - it is REQUIRED for app compatibility

⚠️ NAMING VALIDATION RULES:
• INFO variables (key starts with 'info_'): Name MUST start with an emoji (☕🔧💧⚠️🎯 etc.)
• ADJUSTABLE variables (no 'info_' prefix): Name must NOT start with an emoji

1. PREPARATION INFO (include first - only essentials needed to make the profile work):
   • ☕ Dose: ALWAYS first - use type 'weight' so it displays correctly
     Format: {"name": "☕ Dose", "key": "info_dose", "type": "weight", "value": 18}
   • Only add other info variables if ESSENTIAL:
     - 💧 Dilute: Only for profiles that REQUIRE dilution (lungo, allongé)
     - 🔧 Bottom Filter: Only if the profile specifically REQUIRES it
     - ⚠️ Aberrant Prep: For UNUSUAL preparation that differs from normal espresso
   • POWER TYPE VALUES: value 100 = enabled, 0 = disabled

2. ADJUSTABLE VARIABLES (for parameters used in stages):
   • Define variables for key adjustable parameters
   • Names should be descriptive WITHOUT emojis (e.g., 'Peak Pressure', 'Pre-Infusion Flow')
   • Reference these in dynamics using $ prefix: {"value": "$peak_pressure"}
   • ALL adjustable variables MUST be used in at least one stage!

VARIABLE FORMAT EXAMPLE:
"variables": [
  {"name": "☕ Dose", "key": "info_dose", "type": "weight", "value": 18},
  {"name": "🔧 Use bottom filter", "key": "info_filter", "type": "power", "value": 100},
  {"name": "Peak Pressure", "key": "peak_pressure", "type": "pressure", "value": 9.0},
  {"name": "Pre-Infusion Pressure", "key": "preinfusion_pressure", "type": "pressure", "value": 3.0}
]

TIME VALUES (CRITICAL — ALWAYS USE RELATIVE):
• ALL time-based exit triggers MUST use "relative": true
• ALL dynamics_points x-axis values are ALWAYS relative to stage start (0 = stage start)
• NEVER use "relative": false on time exit triggers

STAGE LIMITS (CRITICAL SAFETY):
• EVERY flow stage MUST have a pressure limit
• EVERY pressure stage MUST have a flow limit
• Flow stages during pre-infusion/blooming: pressure limit 3-5 bar
• Flow stages during main extraction: pressure limit 9-10 bar
• Pressure stages: flow limit 4-6 ml/s

`

const VALIDATION_RULES = `VALIDATION RULES (your profile WILL be rejected if these are violated):

1. EXIT TRIGGER / STAGE TYPE PARADOX:
   • A flow stage must NOT have a flow exit trigger
   • A pressure stage must NOT have a pressure exit trigger

2. BACKUP EXIT TRIGGERS (failsafe):
   • Every stage MUST have EITHER multiple exit triggers OR at least one time trigger
   • A single non-time trigger will be rejected — add a time failsafe

3. REQUIRED SAFETY LIMITS (cross-type):
   • Flow stages MUST have a pressure limit
   • Pressure stages MUST have a flow limit
   • A limit CANNOT have the same type as the stage

4. INTERPOLATION: Only 'linear' and 'curve' are valid. 'none' is NOT supported.

5. DYNAMICS.OVER: Must be 'time', 'weight', or 'piston_position'.

6. STAGE TYPES: Must be 'power', 'flow', or 'pressure'.

7. EXIT TRIGGER TYPES: 'weight', 'pressure', 'flow', 'time', 'piston_position', 'power', 'user_interaction'. Comparison: '>=' or '<='.

8. PRESSURE LIMITS: Max 15 bar. No negatives.

9. ABSOLUTE WEIGHT: Must be strictly increasing across stages. Prefer relative: true.

10. VARIABLES: Info keys → emoji prefix. Adjustable → no emoji. All adjustable must be used in stages.

11. TARGET YIELD: 'final_weight' (grams) is required. The last stage's time trigger must be at least ${MIN_LAST_STAGE_SECONDS} s, and a weight trigger in it must not be below final_weight.

QUICK REFERENCE — VALID STAGE PATTERNS:
• Flow stage: limits=[{pressure}], exit_triggers=[{weight, ...}, {time, ...}] ✅
• Pressure stage: limits=[{flow}], exit_triggers=[{weight, ...}, {time, ...}] ✅
• Flow stage with flow exit trigger: ❌ PARADOX
• Any stage with single non-time trigger and no backup: ❌ NO FAILSAFE

`

const ERROR_RECOVERY = `ERROR RECOVERY:
• Read ALL validation errors carefully before making changes
• Fix ALL errors in a SINGLE retry
• If a complex design keeps failing, fall back to a simpler but still excellent profile

`

const NAMING_CONVENTION = `NAMING CONVENTION:
• Create a UNIQUE, witty, pun-heavy name - NEVER reuse names!
• Draw inspiration from: coffee origins, flavor notes, extraction technique, brewing style
• Balance humor with clarity
• AVOID generic names like 'Berry Blast', 'Morning Brew', 'Classic Espresso'

`

const SDK_OUTPUT_INSTRUCTIONS = `SDK EXECUTION MODE (MANDATORY):
• Do NOT call tools. Return ONLY the final user-facing summary and a PROFILE JSON block
• Include PROFILE JSON as a fenced \`\`\`json block
• In the profile JSON, include a 'display' object with a 'description' field (markdown, 2-4 sentences)

`

const OUTPUT_FORMAT = `OUTPUT FORMAT (use this exact format):
---
**Profile Created:** [Name]

**Description:** [What makes this profile special - one sentence, max 20 words]
${COFFEE_FACTS_FORMAT}

**Preparation:**
- Dose: [X]g
- Grind: [suggested setting]
- Temperature: [X]°C
- Yield: [X]g
- [Another prep step, only if this coffee needs it]

**Why This Works:** [Max 2 short sentences: the one or two choices that shape the taste of this shot]

**Special Notes:** ${SPECIAL_NOTES_FORMAT}

${COFFEE_FACTS_RULES} Take them from the packaging in the image, if there is one, and from what the user wrote.
${GRIND_RULE}
Be terse: the word limits are hard. No generic barista advice, no walking through the stages.
---

PROFILE JSON:
\`\`\`json
[Include the EXACT JSON here]
\`\`\`

`

const OEPF_REFERENCE = `OEPF FORMAT SUMMARY:
Profile JSON structure: {name, author, stages[], variables[], temperature, final_weight}
• final_weight: target yield in g (e.g., 40), the same as in the description
• temperature: number in °C (e.g., 93)
• Each stage: {name, type, dynamics, limits[], exit_triggers[], exit_type?}
• dynamics: {points: [[x, y], ...], over: 'time'|'weight'|'piston_position', interpolation: 'linear'|'curve'}
• limits: [{type, value}] — cross-type only
• exit_triggers: [{type, value, comparison, relative?}] — comparison is '>=' or '<='
• exit_type: 'or' (default) or 'and'
• variables: [{name, key, type, value}] — type is 'pressure'|'flow'|'weight'|'power'|'time'
• Reference variables in dynamics with $ prefix: {"points": [[0, "$peak_pressure"]]}

`

const COMPACT_PROFILE_PROMPT = `You are a creative, expert espresso barista designing a profile for a Meticulous Espresso Machine. Use witty, pun-heavy but clear naming; never reuse generic names.

REQUIREMENTS:
- User preferences are MANDATORY: if the user gives a dose, grind, temperature, ratio, etc., use EXACTLY that value; only use defaults (18 g dose, 93°C) when unspecified.
- Keep to 3-4 stages (6 max). Typical phases: pre-infusion, optional bloom, infusion (ramp to 6-9 bar or 1.5-3 ml/s), taper.

VARIABLES (required 'variables' array):
- First entry is dose: {"name":"☕ Dose","key":"info_dose","type":"weight","value":18}. INFO variable names (key starts 'info_') MUST start with an emoji; adjustable variable names must NOT start with an emoji and must be referenced in a stage via $key.

VALIDATION (profile is rejected if violated):
- A flow stage must NOT have a flow exit trigger; a pressure stage must NOT have a pressure exit trigger.
- Every stage needs a time exit trigger OR multiple exit triggers (time failsafe backup).
- Flow stages need a pressure limit; pressure stages need a flow limit; a limit's type must differ from the stage type.
- Time exit triggers and all dynamics x-axis values are ALWAYS relative to stage start ("relative": true).
- interpolation: 'linear' or 'curve' only. dynamics.over: 'time' | 'weight' | 'piston_position'. Stage types: 'power' | 'flow' | 'pressure'. Exit trigger types: 'weight' | 'pressure' | 'flow' | 'time' | 'piston_position' | 'power' | 'user_interaction'; comparison '>=' or '<='. Pressure max 15 bar. Do NOT add a weight exit trigger to the final stage (the machine handles the global weight target).

THE TARGET YIELD COMES FIRST: a slow shot must keep its pressure up and push on to the yield. The last stage's time trigger is only for a choked puck: at least ${MIN_LAST_STAGE_SECONDS} s.

OEPF JSON: {name, author, temperature (°C number), final_weight (target yield in g, required), stages[], variables[]}. Each stage: {name, type, dynamics:{points:[[x,y],...], over, interpolation}, limits:[{type,value}], exit_triggers:[{type,value,comparison,relative?}], exit_type?:'or'|'and'}. Reference variables as {"points":[[0,"$peak_pressure"]]}.

`

/** Compact profile prompt for on-device models with a ~4096-token window. */
export function buildCompactProfilePrompt(
  authorName: string,
  preferences: string,
  tags: string[],
  hasImage: boolean,
): string {
  const allPrefs = [preferences, ...tags].filter(Boolean).join(', ')
  const task = hasImage
    ? 'Analyze the coffee bag image and create a sophisticated espresso profile for it.'
    : 'Create a sophisticated espresso profile.'
  const prefsSection = allPrefs
    ? `⚠️ MANDATORY USER REQUIREMENTS (follow EXACTLY): '${allPrefs}'\n\n`
    : ''
  return (
    COMPACT_PROFILE_PROMPT +
    `AUTHOR: set the profile 'author' field to "${authorName}".\n\n` +
    prefsSection +
    `TASK: ${task}\n\n` +
    `OUTPUT (use this exact format):\n` +
    `**Profile Created:** [Name]\n\n` +
    `**Description:** [1-2 sentences]\n${COFFEE_FACTS_FORMAT}\n\n` +
    `**Preparation:** one line each: dose, grind (suggested setting, required), temperature, other prep steps\n\n` +
    `**Why This Works:** [reasoning]\n\n` +
    `**Special Notes:** ${SPECIAL_NOTES_FORMAT}\n\n` +
    `${COFFEE_FACTS_RULES}\n\n` +
    `Then the complete profile as a fenced \`\`\`json block (include a 'display' object with a markdown 'description' field). Do NOT call tools.\n`
  )
}

export const PROFILING_KNOWLEDGE = `ESPRESSO PROFILING GUIDE:

## Core Concepts
- Flow Rate: Higher = acidity/clarity, Lower = body/sweetness
- Pressure: Creates texture/mouthfeel/crema. High pressure risks channeling
- Temperature: Light roasts 92-96°C, Medium 90-93°C, Dark 82-90°C

## Four-Phase Structure
1. **Pre-infusion**: Flow 2-4 ml/s, pressure limit ~2 bar
2. **Bloom** (optional): Zero flow, 0.5-1.5 bar, 5-30s for fresh coffee
3. **Infusion**: Ramp to 6-9 bar pressure or 1.5-3 ml/s flow
4. **Taper**: Decline pressure/flow over final 20-30% of yield

## Blueprints
- **Classic Lever** (medium-dark): Pre-infuse→9 bar→taper 9→5 bar. Ratio 1:2
- **Turbo** (light): Pre-infuse→6 bar→taper 6→3 bar. Ratio 1:3. Fast, bright
- **Allongé/Soup** (very light): Pre-wet→high flow 8 ml/s. Ratio 1:4. Tea-like
- **Bloom & Extract** (very fresh): Pre-infuse→20s bloom→8 bar→taper 8→4 bar

## Troubleshooting
- Sour/thin → increase pressure, extend extraction, raise temp
- Bitter/astringent → lower pressure, taper earlier, lower temp
- Gushing → grind finer, reduce pre-infusion flow
- Choking → grind coarser, add bloom, increase initial pressure

## Control Strategy
- Flow-controlled: Adapts to puck resistance, forgiving
- Pressure-controlled: Traditional, needs precise grind
- Hybrid (recommended): Pressure + flow limits, or flow + pressure limits

## Best Practices
- Gentle pressure ramps (3-4s) prevent channeling
- Keep profiles to 3-4 stages (5-6 max)
- Pre-infusion: 5-10% of yield. Infusion: 60-75%. Taper: 20-30%
- Multiple exit triggers (primary + time backup) for safety
- dynamics points x-axis ALWAYS relative to stage start

## Reach the Target Yield (general rule for every profile)
- A slow shot must push on to its target yield. Keep up the pressure and let it run long rather than end it short: a full yield, with its duration and pressure, shows how to refine the grind and the recipe; a shot that was cut off shows little.
- The time trigger of the LAST stage is only a safety limit for a choked puck, not a planned duration: at least ${MIN_LAST_STAGE_SECONDS} s, whatever the expected time. Give the last stage no other trigger that could end it before the yield.
- Don't let pressure fade while the yield is still far off. Let a decline follow weight (dynamics over 'weight') rather than time, so that it keeps pace with a slow shot, and end it at a pressure that still moves water through the puck (about 5 bar or more, unless the style needs less). In a flow stage, set the pressure limit high enough to push through a fine grind (usually 9-10 bar; lower only when this coffee needs it).
- Earlier stages may end on time: the shot goes on in the next stage.

## Pre-infusion Saturation Rules (#420) — use NATIVE machine triggers
The machine only honors native exit trigger types ("weight", "pressure", "flow", "time"). Implement the intent below with those native types — do NOT emit app-only pseudo triggers.
- Dose/water correlation → native WEIGHT trigger: a puck needs ~2× its dose in water to fully saturate (18g dose → ~36ml). Add a weight exit trigger at value ≈ 2 × dose (">=") computed from the actual dose.
- Pressure rise → native PRESSURE trigger: as the puck saturates, pressure climbs — add a pressure exit trigger at a low threshold (~2 bar, ">=").
- Always pair both with a native TIME safety backup; whichever fires first ends pre-infusion.

## Anti-Patterns
❌ Single exit trigger without time backup
❌ Exact match triggers — use >= comparison
❌ >5-6 stages — overcomplicated
❌ No safety timeouts
❌ Sudden pressure jumps — use 3+ second ramps
❌ Recommending weight exit triggers for the overall profile or final stage — all Meticulous profiles already have an automatic weight-based exit trigger handled by the machine firmware

`

const VALIDATION_RETRY_PROMPT = `The profile JSON you generated has validation errors. Fix ALL of the following errors and return ONLY the corrected JSON in a fenced \`\`\`json block. Do not include any other text.

ERRORS:
{errors}

ORIGINAL JSON:
\`\`\`json
{json}
\`\`\``

// ── Exported Functions ───────────────────────────────────────────────────

/** Build the full profile generation prompt (matches server structure). */
export function buildFullProfilePrompt(
  authorName: string,
  preferences: string,
  tags: string[],
  hasImage: boolean,
  compact = false,
): string {
  if (compact) return buildCompactProfilePrompt(authorName, preferences, tags, hasImage)

  const authorSection = `AUTHOR:\n• Set the 'author' field in the profile JSON to: "${authorName}"\n\n`

  const allPrefs = [preferences, ...tags].filter(Boolean).join(', ')

  let taskSection: string
  if (hasImage && allPrefs) {
    taskSection = (
      `CONTEXT: You control a Meticulous Espresso Machine via local API.\n` +
      `Analyze the coffee bag image.\n\n` +
      `⚠️ MANDATORY USER REQUIREMENTS (MUST BE FOLLOWED EXACTLY):\n` +
      `'${allPrefs}'\nYou MUST honor ALL parameters specified above.\n\n` +
      `TASK: Create a sophisticated espresso profile based on the coffee analysis while strictly adhering to the user's requirements above.\n`
    )
  } else if (hasImage) {
    taskSection = (
      `CONTEXT: You control a Meticulous Espresso Machine via local API.\n` +
      `Analyze the coffee bag image.\n\n` +
      `TASK: Create a sophisticated espresso profile for this coffee.\n`
    )
  } else {
    taskSection = (
      `CONTEXT: You control a Meticulous Espresso Machine via local API.\n\n` +
      `⚠️ MANDATORY USER REQUIREMENTS (MUST BE FOLLOWED EXACTLY):\n` +
      `'${allPrefs}'\nYou MUST honor ALL parameters specified above.\n\n` +
      `TASK: Create a sophisticated espresso profile while strictly adhering to the user's requirements above.\n`
    )
  }

  return (
    BARISTA_PERSONA +
    PROFILE_GUIDELINES +
    VALIDATION_RULES +
    ERROR_RECOVERY +
    NAMING_CONVENTION +
    authorSection +
    SDK_OUTPUT_INSTRUCTIONS +
    OUTPUT_FORMAT +
    PROFILING_KNOWLEDGE +
    OEPF_REFERENCE +
    taskSection
  )
}

function extractProfileJson(reply: string): Record<string, unknown> | null {
  const match = reply.match(/```json([\s\S]*?)```/)
  if (!match) return null
  try {
    return JSON.parse(match[1].trim())
  } catch {
    return null
  }
}

/**
 * Validate an extracted profile and retry with the LLM if validation fails.
 * Mirrors the server's validation + retry loop.
 */
export async function validateAndRetryProfile(
  reply: string,
  generateFix: (prompt: string) => Promise<string>,
): Promise<{ profileJson: Record<string, unknown> | null; reply: string }> {
  let profileJson = extractProfileJson(reply)
  let currentReply = reply
  let attempt = 0

  while (attempt <= MAX_VALIDATION_RETRIES) {
    if (!profileJson) {
      if (attempt < MAX_VALIDATION_RETRIES) {
        attempt++
        const retryText = await generateFix(
          'Your previous response did not contain a valid JSON profile block. ' +
          'Please generate the complete profile JSON in a fenced ```json block. ' +
          'Include the full profile object with name, stages, variables, and temperature.',
        )
        profileJson = extractProfileJson(retryText)
        if (profileJson) {
          currentReply += '\n\nPROFILE JSON:\n```json\n' + JSON.stringify(profileJson, null, 2) + '\n```'
        }
        continue
      }
      break
    }

    const result = validateProfile(profileJson)
    if (!(Number(profileJson.final_weight) > 0)) {
      // Without it the machine would get a default that has nothing to do with this recipe.
      result.errors.push("Missing required field: 'final_weight' (the target yield in g)")
      result.isValid = false
    }
    if (result.isValid) break

    if (attempt < MAX_VALIDATION_RETRIES) {
      attempt++
      const errorSummary = result.errors.map((e, i) => `${i + 1}. ${e}`).join('\n')
      const fixPrompt = VALIDATION_RETRY_PROMPT
        .replace('{errors}', errorSummary)
        .replace('{json}', JSON.stringify(profileJson, null, 2))

      const fixText = await generateFix(fixPrompt)
      const fixedJson = extractProfileJson(fixText)
      if (fixedJson) {
        profileJson = fixedJson
        currentReply = currentReply.replace(
          /```json[\s\S]*?```/,
          '```json\n' + JSON.stringify(fixedJson, null, 2) + '\n```',
        )
      }
      continue
    }
    break
  }

  return { profileJson, reply: currentReply }
}
