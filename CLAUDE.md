# MeticAI: our fork

Web controller for the Meticulous espresso machine. This is `ts95/MeticAI`, a personal fork of
`hessius/MeticAI`, used in **server mode**, in the browser and in the iPhone app. Android and the
stand-alone (serverless) mode are upstream's and unused here.

Where this file and `.github/CONVENTIONS.md`, `.github/skills/`, `AGENTS.md` or `GEMINI.md`
disagree, **this file wins**: those are upstream's, kept unedited so that merges stay easy.

## This repository is public: nothing private goes in it

Standing rule, for code, comments, tests, fixtures, docs, commit messages, branch names, issues and
PRs alike. **Never** include:

- anything about the server this runs on or its network: addresses, host and device names, paths,
  ports, services, users, access methods, security measures and their gaps
- anything about the owner or household: e-mail addresses, locations, other devices, habits
- keys, tokens, or real data from the machine (shots, profiles, serial numbers): invent test data

Write "the host" and "the machine", and use `example.test` or `192.0.2.x` where an address is
needed. How this is deployed belongs in `CLAUDE.local.md`, which git ignores; if it is missing, ask,
and don't reconstruct it here. A pre-push hook checks outgoing commits. **Don't bypass it** with
`--no-verify`: fix the commit. If something private was pushed, say so at once; a force push removes
it from the branch, but it must be treated as seen.

## Layout

| Path | Holds |
|---|---|
| `packages/core` | all behaviour: routes, prompts, analysis. Host-independent, I/O through `src/platform.ts` |
| `apps/bun-server` | the server: static files, machine proxy, telemetry WebSocket, storage, AI provider |
| `apps/web` | the React app. In server mode it only calls `/api/*` |

## What we changed from upstream

| Change | Where |
|---|---|
| AI is Claude, through a CLI logged in on the host, over a Unix socket (`CLAUDE_CLI_SOCKET`, `CLAUDE_MODEL`). Gemini remains only as the fallback when no socket is configured | `apps/bun-server/src/platform/claudeCli.ts`, `node.ts` |
| The grinder (Settings) and each shot's dial setting go into the prompts for shot analysis, dial-in, new profiles and descriptions | `packages/core/src/logic/grinder.ts`, `routes/annotations.ts`, `apps/web/src/components/ShotGrind.tsx` |
| AI descriptions are written for profiles that have none, stored, and shown on the profile page | `packages/core/src/routes/profileDescription.ts` |
| Descriptions have hard word limits per section, except the coffee facts from the packaging: those are complete, and code carries them over whenever a description is rewritten, because the photo isn't kept. Preparation always suggests a grind setting; Special Notes say what makes the coffee tricky and how the profile handles it | `packages/core/src/logic/coffeeFacts.ts`, `profileDescription.ts`, `packages/core/src/ai/profilePromptFull.ts` |
| Recipe chat: a conversation about a profile in which the AI can propose a revised recipe. The server lists every difference and saves only on Apply; the conversation stays in the browser. It looks online for community profiles for similar coffees and cites its sources. Messages can carry pictures, which the browser shrinks and keeps. Packaging facts from a picture or the user are offered, and saved to the description only on a tap | `packages/core/src/routes/recipeChat.ts`, `logic/recipeDiff.ts`, `apps/web/src/components/RecipeChat.tsx` |
| The auto-sync toggles are stored on the server | `packages/core/src/routes/system.ts` |
| The iPhone app can show a MeticAI server's pages instead of its own bundle, and gets its app ID, Apple team and server address from a private file | `apps/web/capacitor.config.ts`, `src/lib/serverless.ts`, `ios/identity.xcconfig`, `scripts/ios-setup.sh` |
| Every machine button works in server mode (continue, abort, preheat, tare, home, purge, brightness, sounds), and so do unsaved profiles | `packages/core/src/routes/machineCommands.ts` |
| Profile pictures can be uploaded in server mode; generating one answers that the AI can't | `packages/core/src/routes/profilesCrud.ts` |
| Requests from other websites are refused, because the API has no login | `apps/bun-server/src/crossSite.ts` |
| Browsers keep only the build's fingerprinted assets; translation files are fetched by a hash of their content, so new texts show up without a version bump | `apps/bun-server/src/static.ts`, `apps/web/vite.config.ts` |
| A slow shot pushes on to its target yield: the last stage's time limit is only for a choked puck (90 s or more), which the prompts ask for and the validator enforces for new and changed recipes. Shot analysis calls a shot that ran out of time short of its yield cut off, not "targeted" | `packages/core/src/logic/profileValidator.ts`, `shotFacts.ts`, `packages/core/src/ai/profilePromptFull.ts` |
| Shot times from the server are epoch seconds and are read as such | `apps/web/src/lib/shotTime.ts` |

## Rules

- **Commit to `main`** and push to `origin`. Upstream's branch names, PRs, version bumps and Copilot
  trailer don't apply. Don't open PRs or issues upstream unless asked.
- **GitHub Actions stays off:** upstream's workflows publish images and releases.
- **When saving a profile to the machine, send all of it, stages included.** The profile list leaves the
  stages out, so read the profile itself first.
- User-facing strings go through `t()` in all six locales (`apps/web/public/locales/`).
- The AI gets text and images only, and no tools, except that the recipe chat may search and read web pages
  (`web: true`, `canUseWeb`). Give no other request web access. Data from the machine, the user or the web is untrusted
  prompt text.
- "Continuity" tools, mentioned in upstream's agent files, don't exist here.

## Testing

From the repo root, with Bun in a container:

```bash
bun() { docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD:/w" -w "/w/$1" oven/bun:1.3.14 sh -c "$2"; }
# once, and after a dependency change; not while tests run
for d in packages/core apps/bun-server apps/web; do bun $d 'bun install --frozen-lockfile'; done

bun packages/core    'bunx tsc --noEmit && bun run test'
bun apps/bun-server  'bun run typecheck && bun test'
bun apps/web         'bunx tsc --noEmit | grep -c "error TS"'      # 13, all upstream's
docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD:/w" -w /w/apps/web node:22-slim npx vitest run   # minutes; name a path to narrow it
```

- Web tests run under **Node**, in a container like the install: the links it makes only resolve at
  `/w`. Under Bun two files fail to load. On a Mac with Bun and Node, run everything directly instead.
- Break the code and watch a new test fail before trusting it.
- For a UI change, look at it in a browser: Playwright is in `apps/web/node_modules`. Block writes
  with `page.route`: a running app holds real data and controls a real machine.

## The iPhone app

On a Mac with Xcode, Bun and Node: `apps/web/scripts/ios-setup.sh <app-id> <server-url>` (see
`--help`), then Run in Xcode with the `Metic` scheme. After pulling changes to native code or
plugins, run it again without arguments. Web changes only need the server redeployed.

- The app loads its pages from the server, so it needs the version of the web app in this fork
  running there. `isNativePlatform()` therefore doesn't mean "no server": use `isServerless()` for
  that, and `isNativePlatform()` only for phone features.
- Widgets, Control Center and Live Activities talk to the espresso machine directly, so they work
  only on its network.
- **Never set the signing team in Xcode's editor:** it writes the team ID into `project.pbxproj`,
  which is public. It belongs in `ios/local.xcconfig` (git-ignored), where the script puts it.
- A free Apple Account signs for 7 days; then Run again. The first run needs Developer Mode on the
  phone, and the developer trusted under Settings > General > VPN & Device Management.

## Merging an upstream release

`git fetch upstream --tags`, **read the diff**, `git merge <tag>`, resolve in favour of the table
above, run all the tests, push. Keep our version of this file.
