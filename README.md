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
- Google Calendar, Gmail, and Spotify need service authorization (see the sections below). The local Ollama chat endpoint needs Ollama and a downloaded model.
- On-demand morning and evening spoken briefings; until Google connections exist, these only use Aarvis's local task list and clearly say what data is unavailable.
- Spotify is explicitly manual-only: neither briefing nor routine code starts playback.

For local AI, install [Ollama](https://ollama.com/download) and run `ollama pull qwen3:4b-instruct-2507-q4_K_M`. This is the non-thinking Qwen3-4B variant (Apache 2.0), which answers in under a second on an RTX 3060 Ti; the plain `qwen3:4b` tag is a thinking model that is slow and leaks its reasoning. The default is configurable with `AARVIS_OLLAMA_MODEL`; for example, in PowerShell set `$env:AARVIS_OLLAMA_MODEL = "another-local-model"` before `npm run aarvis:cli`. Use a different local model without changing the app features.

For voice AI and coding, start Ollama, then install and sign in to [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli). Run `npm run aarvis:cli` in one terminal and paste its printed session token into Connections. Use a second terminal for `npm run dev`. General voice questions are sent to the local Ollama model. A spoken feature/fix request launches Copilot Autopilot in an interactive session on a temporary Git worktree. First-run trust and Copilot tool approvals remain enabled and appear in the CLI terminal. When Copilot has finished, type `/exit` in its terminal session to close the task. Review the worktree and run checks yourself; Aarvis never commits, merges, or deploys these changes automatically.

Speech responses use the open-source [Kokoro-82M model](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX), with Apache-2.0 licensed model weights. The first spoken response downloads and caches the quantized model in the browser; subsequent speech is generated locally on your device. Your spoken response text is not sent to a speech service. Use **Hear voice** in the voice panel to try the selected British English voice.

## Phone and Siri

Aarvis runs on your PC; the phone reaches it over [Tailscale](https://tailscale.com) (private, not public).

1. Install Tailscale on the PC and iPhone and sign in to the same account. Keep the iPhone VPN toggle on.
2. Run `tailscale serve --bg --https=443 http://localhost:5173` on the PC, then open the printed `https://<pc>.<tailnet>.ts.net` link in Safari and **Add to Home Screen**.
3. For hands-free use, set `AARVIS_SIRI_KEY` in `.env` and build a Shortcut named **Ask Aarvis**: Dictate Text → Get Contents of URL (`POST https://<pc>.<tailnet>.ts.net/api/siri`, header `X-Aarvis-Key`, JSON body `text` = Dictated Text) → Get Dictionary Value `answer` → Speak Text. Then say "Hey Siri, Ask Aarvis".

The Siri endpoint answers calendar and email questions, controls Spotify, schedules events and drafts emails with a spoken yes/no confirmation, and falls back to the local AI. Say "Hey Siri, open Aarvis" to open the home-screen app. Avoid the word "Jarvis" in shortcut names: Siri answers it with a built-in joke before looking at shortcuts. Browser wake-word listening ("Hey Aarvis") only works while the page is open; iOS does not allow background listening in a web app.

On small screens, navigation is simplified to **Aarvis**, **Tasks**, **Calendar**, and **More**. Connections and briefings live under More; voice settings are expandable. Tasks are still stored per browser, not synchronized with the PC.

Opening the phone app, returning to it, saying "Hey Aarvis", or saying "wake up" does **not** turn on the PC or its monitors. There is no Wake-on-LAN. The PC must already be running with Aarvis and Tailscale available; otherwise the phone shows that it cannot reach it.

### Monitors off and low power

Use **All monitors off + low power** under Home PC (or say "turn off monitors" / "goodnight", including through Siri):

- Windows receives a monitor power-off command for **all attached monitors**, regardless of their number or arrangement. No monitor names are hard-coded, no displays are disconnected, and this action does not change or restore the display layout.
- Aarvis saves the home PC's current Windows power plan and selects Power Saver. A keep-awake helper prevents automatic system sleep while this mode is active; it does not prevent manual sleep, shutdown, Windows updates, or laptop lid actions.
- AI inference and coding temporarily use the saved normal plan (Balanced if the saved plan was already Power Saver). Concurrent requests keep the boost until the last finishes, then return to Power Saver. Idle Ollama models are unloaded to release model resources; the next request may take longer. If Ollama cannot be reached to unload a model, Aarvis logs the error; Power Saver remains active.
- **PC options → Turn monitors on** (or the explicit spoken command "turn on monitors") is the remote control for turning the screens back on. **Exit low power** restores the saved plan without turning screens on.
- Opening or refreshing any client only reads status. A server restart resumes a previously selected low-power mode, but does not send any monitor-on/off commands.

These controls run on the Windows PC hosting the Aarvis server, not on the iPhone. Physical mouse/keyboard input, Windows, or other programs can still wake monitors; Aarvis does not continually force them off. Power Saver must be available on the host; failures appear in the app rather than being reported as success. Lower power consumption depends on hardware and workload, not a guaranteed wattage.

To update the home installation after changes made on another laptop: commit/push the changes, pull them on the home PC, run `npm ci`, then restart the existing Aarvis server using your usual shortcut or `npm start`. Do not copy `.env` or `.aarvis` from the development laptop; keep the home PC's credentials and local state. No display/power command needs to run on the development laptop.

## Spotify

Create an app at developer.spotify.com with redirect URI `http://127.0.0.1:4179/auth/spotify/callback`, put its Client ID in `SPOTIFY_CLIENT_ID` in `.env`, and click **Connect** under Connections. Playback control needs Spotify Premium and only happens when you ask ("play ...", "pause", "next"). Speech recognition often mangles Punjabi and Indian names ("Karan Aujla" can come out as "Karen Angels"). Aarvis matches the heard artist to a built-in list by sound before searching. To teach it more, create `.aarvis/artists.json` (git-ignored) such as `{ "artists": ["Some Artist"], "aliases": { "what it heard": "Correct Name" } }`.

Music only plays on this PC in Chrome: if the Spotify web player is not open, Aarvis opens `open.spotify.com` in Chrome (you must be signed in there) and waits for it to appear as a device before playing. Set `SPOTIFY_DEVICE` in `.env` to use a different device by name.

The app does not create reliable background alarms or send notifications; browser timers are not a safe replacement for iPhone alarms.

## Google Calendar and Gmail

1. Copy `.env.example` to `.env` and replace the placeholder with your OAuth client secret. `.env` is git-ignored.
2. Run `npm start`, open Connections, and click **Connect**. In Testing mode Google shows an "unverified app" warning; choose Advanced, then Continue.
3. Refresh tokens are stored in `.aarvis/google-tokens.json` (git-ignored).

Scopes are Calendar events, Gmail read-only, and Gmail compose. Calendar events and email drafts are read back and only saved after you say or click **Confirm**. Aarvis saves drafts and never sends email. Briefings include today's and tomorrow's events and your latest unread email.

## Desktop shortcut

Run `powershell -ExecutionPolicy Bypass -File scripts\install-shortcuts.ps1` once. It puts **Aarvis AI** on your Desktop. It starts Ollama and the Aarvis server in the background if they are not running, then opens the dashboard in its own Chrome app window (no tabs or terminal). Closing the window leaves the server running so Siri and the phone keep working. Server logs go to `.aarvis/server.log`. Chrome is used instead of Electron so the browser wake word and microphone permission keep working.

## Sleep

The legacy desktop-only **Sleep** button dims the Aarvis window on a black screen with an adjustable brightness slider and turns off your other displays. It keeps the display the Aarvis window is currently on; `scripts/displays.ps1` finds that display, switches the rest off, and remembers the layout in `.aarvis/display-layout.json`. Press any key on that desktop or click its **Wake** control to restore the layout. Phone clients do not inherit this overlay or its keyboard wake behavior. This does not put the PC to sleep. For all screens off without display-layout changes, use **All monitors off + low power** instead. Generic spoken "wake up" now only wakes the assistant; explicitly say "turn on monitors" to change displays.

## Next steps

1. Expand the supervised Copilot CLI integration with task history and local test/build validation.
2. Keep the local Ollama model configurable and add a model-provider adapter so models can be replaced without rewriting app features.
3. Keep the app always running and generate the iPhone Shortcut automatically on install.
4. Add a persistent reminder service and a reliable notification path for iPhone.
5. Validate agent changes with tests and health checks, then support rollback before any change is promoted.

Spotify playback is intended to run only after an explicit user command, including an optional five-minute wind-down request. It must not be part of an automatic morning or evening routine.
