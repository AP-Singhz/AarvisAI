# Aarvis AI

A mobile-friendly personal assistant dashboard built with React, TypeScript, and Vite.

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
- Animated listening state and spoken responses.
- Voice coding requests can be forwarded to GitHub Copilot CLI in a separate Git worktree.
- Google Calendar, Gmail, local Ollama AI, and Google Home/Nest connection points are placeholders, not active integrations.

For voice coding, install and sign in to [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli), run `npm run aarvis:cli` in one terminal, and paste the printed session token into the Connections panel. Use a second terminal for `npm run dev`. A spoken feature/fix request launches Copilot Autopilot in an interactive session on a temporary Git worktree. First-run trust and Copilot tool approvals remain enabled and appear in the CLI terminal. When Copilot has finished, type `/exit` in its terminal session to close the task. Review the worktree and run checks yourself; Aarvis never commits, merges, or deploys these changes automatically.

The app does not currently schedule Google Calendar events, create reliable background alarms, send notifications, listen for a wake word, or control Google Home. iPhone web apps cannot run an always-on background wake-word listener. Those capabilities need supported iPhone integrations and explicit service authorization; browser timers are not a safe replacement for iPhone alarms.

## Next steps

1. Add a secure Google OAuth flow and backend for Calendar event creation and explicitly scoped Gmail features.
2. Expand the supervised Copilot CLI integration with task history and local test/build validation.
3. Add a model-provider adapter and optional local Ollama runtime so AI models can be replaced without rewriting app features.
4. Use Home Assistant for supported Nest thermostat automations; keep the Google Home Mini on its supported Google Assistant path.
5. Add an iPhone Shortcut as the hands-free entry point, where iOS allows it.
6. Add a persistent reminder service and a reliable notification path for iPhone.
7. Validate agent changes with tests and health checks, then support rollback before any change is promoted.
