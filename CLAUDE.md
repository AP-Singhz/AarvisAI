# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Aarvis AI is a personal AI agent / command center that runs on the owner's **Windows PC** and is reached from desktop Chrome and from a phone over Tailscale. React 18 + TypeScript + Vite frontend; plain Node ESM (`.mjs`, no TypeScript, no framework) backend. The README is the user-facing spec for behavior; read the relevant section before changing a feature.

## Commands

```bash
npm install
npm start              # launcher: rebuilds dist/ if src changed, supervises backend + static server, opens the app
npm run dev            # Vite dev server on :5173 (proxies /api to :4179); run the backend separately:
npm run aarvis:cli     # backend API server on :4179
npm run build          # tsc -b && vite build  (this is also the type check; there is no linter)
```

Tests use the built-in Node test runner on the backend only (no frontend tests):

```bash
node --test scripts/*.test.mjs                 # all
node --test scripts/agent.test.mjs             # one file
node --test --test-name-pattern="fallback" scripts/agent.test.mjs   # one test
```

The README's "checks" are `npm run build` plus the full `node --test` list.

Ports are configurable via `AARVIS_WEB_PORT` (5173) and `AARVIS_CLI_PORT` (4179); they must differ and the launcher deliberately never falls back to another port.

## Architecture

**Process layout.** `scripts/start.mjs` is the launcher: it ensures Ollama is up, takes a lock in `.aarvis/launcher.json`, rebuilds `dist/` when any input is newer, then supervises two child processes with restart-on-crash:
- `scripts/aarvis-cli.mjs` — the backend HTTP server (raw `node:http`, one big request handler). All `/api/*` routes require `Authorization: Bearer <session token>`; `/hooks/*` (Twilio SMS, Instagram) are the only publicly exposed routes and are signature-verified instead; `/api/siri*` uses the `X-Aarvis-Key` header (`AARVIS_SIRI_KEY`).
- `scripts/serve.mjs` — serves `dist/` and proxies `/api/` and `/auth/` to the backend.

**Session token.** `scripts/token.mjs` creates a stable 64-hex token in `.aarvis/session-token`. `vite.config.ts` reads the same file and bakes it into the frontend as `__AARVIS_TOKEN__` at build time, so a token change requires a rebuild (the launcher tracks this).

**Backend modules** are factory functions (`createX(deps)`) wired together at the top of `aarvis-cli.mjs` — dependency injection by hand, which is what the tests rely on (they pass fake `fetch`, in-memory DBs, etc.). Key ones:
- `agent.mjs` — the tool-calling agent: `toolDeclarations`, tool execution, `needsDeepThinking`, and `resolveDates` (relative dates are resolved in code, not by the model). `localToolAllowed` restricts which *action* tools the local Ollama fallback may call based on the request text.
- `llm.mjs` — model adapters: `runGemini` (primary, with a model fallback chain) and `runOllama` (local fallback, default `qwen3:4b-instruct-2507-q4_K_M`, override with `AARVIS_OLLAMA_MODEL`), plus `classifyJson` used by watchers.
- `watchers.mjs` — background loop (every 30 s) for reminders, event alerts, Gmail triage, Instagram, leave-by alerts, briefings; outputs land in the feed and/or push/SMS/call.
- `db.mjs` — SQLite via `better-sqlite3` at `.aarvis/aarvis.db` (users, settings, feed, chat, reminders, pending actions, kv, secrets). One-off data migrations run at startup in `aarvis-cli.mjs` guarded by `db.kv` flags.
- `vault.mjs` — every secret at rest (API keys, OAuth refresh tokens, push keys) is AES-256-GCM sealed (`aarvis-sealed:v1:` prefix) with a master key wrapped by Windows DPAPI via PowerShell. `AARVIS_MASTER_KEY` (hex) bypasses DPAPI (useful for tests/non-Windows). Keys saved in Agent settings override `.env`.
- Integrations: `google.mjs` (Calendar/Gmail OAuth), `google-platform.mjs` (Maps Weather/Routes key), `spotify.mjs` + `artists.mjs` (sound-alike artist correction), `twilio.mjs`, `instagram.mjs`, `push.mjs` (web-push), `tts.mjs` (Kokoro), `travel.mjs`, `places.mjs`, `tasks.mjs`, `web-search.mjs`, `local-context.mjs` (weather/location context). `displays.ps1` drives DDC/CI monitor sleep.

**Outgoing sends need confirmation.** Email sends and Instagram replies go through "pending actions" (confirm cards) when `confirmSends` is on; a pending action can only be executed once. Preserve this when adding send-capable tools.

**Frontend.** `src/main.tsx` picks one of two completely separate apps by user agent (override with `?ui=phone|desktop`), loaded through distinct dynamic-import functions on purpose (merging them broke CSS splitting):
- Desktop: `src/desktop.tsx` → `App.tsx` (Jarvis HUD, widgets, settings, sleep mode) with the agent UI in `src/agent/` (`CommandCenter.tsx`, `AgentSettings.tsx`, `api.ts` holds the shared API types).
- Phone: `src/phone/` (`PhoneApp.tsx`, tabs, `voice.ts`, `commands.ts`). The phone must never depend on desktop state (e.g. sleep mode).
- `public/aarvis-sw.js` is the service worker (push notifications, offline shell).

**Local state** lives in git-ignored `.aarvis/` (DB, tokens, places, push subscriptions, logs, sleep state). Never commit it or `.env`; `.env.example` documents all config keys and should only contain placeholders.

## Platform notes

The app targets Windows: launcher, vault (DPAPI), display sleep, shortcuts (`install-shortcuts.ps1`, `launch.ps1`/`.vbs`) and Ollama auto-start all call PowerShell. On Linux the frontend builds and most tests run, but vault/display features need `AARVIS_MASTER_KEY` or will fail. One test in `startup.test.mjs` (the `..%5c` backslash path-escape check expecting 403) only passes on Windows; on Linux it gets 404.
