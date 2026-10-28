# Aarvis AI — Personal Voice Assistant

A voice-first personal assistant dashboard built with React, TypeScript, and Vite. It runs a local LLM (Ollama, Qwen3), speaks with a local neural British voice (Kokoro), integrates Google Calendar and Gmail with confirm-before-save, and can drive code changes through a Copilot CLI bridge. Say "Hey Aarvis" to wake it.

## Run locally

```powershell
npm install
npm run aarvis:cli
```

In a second terminal:

```powershell
npm run dev
```

Open the local URL printed by Vite. For an iPhone home-screen install, the app will need to be served from a trusted HTTPS address on your network.

## Current MVP

- Responsive command-center dashboard.
- Add, complete, and remove tasks.
- Tasks are saved in the current browser's local storage.
- Tap-to-talk voice commands in browsers that provide Web Speech recognition; Aarvis can add a local task or read the task list aloud.
- Animated listening and speaking states, with a local Kokoro neural voice using its British English `bm_george` voice.
- Voice coding requests can be forwarded to GitHub Copilot CLI in a separate Git worktree.
- Google Calendar, Gmail, Google Home/Nest, and Spotify still need service authorization. The local Ollama chat endpoint is implemented but needs Ollama and a downloaded model.
- On-demand morning and evening spoken briefings; until Google connections exist, these only use Aarvis's local task list and clearly say what data is unavailable.
- Spotify is explicitly manual-only: neither briefing nor routine code starts playback.

For local AI, install [Ollama](https://ollama.com/download) and run `ollama pull qwen3:4b`. Qwen3-4B is available under Apache 2.0 and is a practical starting point for a PC with 32 GB RAM and an RTX 3060 Ti. Its current Ollama model layer is about 2.5 GB, compared with about 5.2 GB for Qwen3-8B; inference also needs additional working memory. The default is configurable with `AARVIS_OLLAMA_MODEL`; for example, in PowerShell set `$env:AARVIS_OLLAMA_MODEL = "another-local-model"` before `npm run aarvis:cli`. Use a different local model without changing the app features. Model releases can still become outdated, so this replaceable provider setup avoids depending on a model that can never be deprecated.

For voice AI and coding, start Ollama, then install and sign in to [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli). Run `npm run aarvis:cli` in one terminal and paste its printed session token into Connections. Use a second terminal for `npm run dev`. General voice questions are sent to the local Ollama model. A spoken feature/fix request launches Copilot Autopilot in an interactive session on a temporary Git worktree. First-run trust and Copilot tool approvals remain enabled and appear in the CLI terminal. When Copilot has finished, type `/exit` in its terminal session to close the task. Review the worktree and run checks yourself; Aarvis never commits, merges, or deploys these changes automatically.

Speech responses use the open-source [Kokoro-82M model](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX), with Apache-2.0 licensed model weights. The first spoken response downloads and caches the quantized model in the browser; subsequent speech is generated locally on your device. Your spoken response text is not sent to a speech service. Use **Hear voice** in the voice panel to try the selected British English voice.

The app does not currently schedule Google Calendar events, create reliable background alarms, send notifications, listen for a wake word, or control Google Home. iPhone web apps cannot run an always-on background wake-word listener. Those capabilities need supported iPhone integrations and explicit service authorization; browser timers are not a safe replacement for iPhone alarms.

## Google Calendar and Gmail

1. Copy `.env.example` to `.env` and replace the placeholder with your OAuth client secret. `.env` is git-ignored.
2. Run `npm start`, open Connections, and click **Connect**. In Testing mode Google shows an "unverified app" warning; choose Advanced, then Continue.
3. Refresh tokens are stored in `.aarvis/google-tokens.json` (git-ignored).

Scopes are Calendar events, Gmail read-only, and Gmail compose. Calendar events and email drafts are read back and only saved after you say or click **Confirm**. Aarvis saves drafts and never sends email. Briefings include today's and tomorrow's events and your latest unread email.

## Next steps

1. Add a secure Google OAuth flow and backend for Calendar event creation and explicitly scoped Gmail features; read back event details and confirm before saving.
2. Expand the supervised Copilot CLI integration with task history and local test/build validation.
3. Keep the local Ollama model configurable and add a model-provider adapter so models can be replaced without rewriting app features.
4. Use Home Assistant for supported Nest thermostat automations; keep the Google Home Mini on its supported Google Assistant path.
5. Add an iPhone Shortcut as the hands-free entry point, where iOS allows it.
6. Add a persistent reminder service and a reliable notification path for iPhone.
7. Validate agent changes with tests and health checks, then support rollback before any change is promoted.

Spotify playback is intended to run only after an explicit user command, including an optional five-minute wind-down request. It must not be part of an automatic morning or evening routine.
