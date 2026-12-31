# MeticAI: our fork

Web controller for the Meticulous espresso machine. This is `ts95/MeticAI`, a personal fork of
`hessius/MeticAI`, used in **server mode only**. The native iOS/Android apps are in the tree but
unused here.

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
| Descriptions have hard word limits per section | `profileDescription.ts`, `packages/core/src/ai/profilePromptFull.ts` |
| The auto-sync toggles are stored on the server | `packages/core/src/routes/system.ts` |
| Shot times from the server are epoch seconds and are read as such | `apps/web/src/lib/shotTime.ts` |

## Rules

- **Commit to `main`** and push to `origin`. Upstream's branch names, PRs, version bumps and Copilot
  trailer don't apply. Don't open PRs or issues upstream unless asked.
- **GitHub Actions stays off:** upstream's workflows publish images and releases.
- User-facing strings go through `t()` in all six locales (`apps/web/public/locales/`).
- The AI has no tools and gets text and images only. Data from the machine or the user is untrusted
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
(cd apps/web && npx vitest run)                                    # takes minutes; name a path to narrow it
```

- Web tests run under **Node**: under Bun two files fail to load.
- Break the code and watch a new test fail before trusting it.
- For a UI change, look at it in a browser: Playwright is in `apps/web/node_modules`. Block writes
  with `page.route`: a running app holds real data and controls a real machine.

## Merging an upstream release

`git fetch upstream --tags`, **read the diff**, `git merge <tag>`, resolve in favour of the table
above, run all the tests, push. Keep our version of this file.
