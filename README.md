# Aarvis AI — Personal AI Agent

A personal AI agent and command center built with React, TypeScript, and Vite. Type or say anything in one box. Aarvis works out which service it needs (live web search, weather, Google Calendar, Gmail, tasks, reminders, Spotify, maps, or a real phone call) and acts on it. It watches your inbox and calendar in the background and calls or texts you about the things that matter, like someone asking you to DJ. It speaks with a local neural British voice (Kokoro) and can drive code changes through a Copilot CLI bridge. Say "Hey Aarvis" to wake it.

## The agent

The **Command center** (the default view) is the main way to use Aarvis.

- **One command box.** "Plan my Saturday around a 7pm date", "who's the president right now", "any DJ booking requests?", "call me at 6 to leave for the gig", "move my dentist appointment to Friday". There are no modes and no questions about which app to use. Replies show which tools ran.
- **Brain.** The agent uses a real tool-calling model. With a free [Gemini API key](https://aistudio.google.com/apikey) it uses Gemini (`gemini-3.6-flash`, falling back to `gemini-3.5-flash` and then `gemini-3.1-flash-lite` when Google is busy). Without a key, or if Gemini is down, it falls back to local Ollama.
  - The fallback works on its own: Aarvis fetches the obvious data first (calendar, weather, tasks, web).
  - Relative dates like "Saturday" are resolved in code.
  - The fallback only gets action tools the request clearly asks for.
  - Gemini is much better at multi-step planning. On the free tier, Google may use prompts to improve its products.
- **Thinks before it acts.** Planning-style requests ("plan my Saturday", "can I take this gig?") switch on deep reasoning automatically: the model works through conflicts, travel time and order before calling tools. Each reply has a **How I thought about it** panel. You can force it with **◈ Think deeper**, or set Thinking to Auto, Fast or Deep in Agent settings.
- **Sends with your OK.** Aarvis can send email (including threaded replies) and reply to Instagram DMs. With **Ask before sending** on (the default), it shows a confirm card (**Send / Edit / Cancel**) instead of sending. Cards also work from the phone. A card can only be sent once.
- **Live web.** Current facts (news, leaders, scores, businesses) come from a web search, never the model's memory. Search is free by default (Google News RSS, Wikipedia, DuckDuckGo). Add a [Tavily](https://app.tavily.com) key (1,000 free searches a month) for better results.
- **Calendar planning.** Aarvis lists events, finds free time, and creates, moves and deletes events directly in your main Google account.
- **Location and leave-by alerts.** Set your home address in Agent settings. The phone app reports your precise location while open, and iOS Shortcuts can report leave/arrive in the background (see **Phone and Siri**).
  - When you leave home, Aarvis looks at your next calendar event with a location. It pushes the live-traffic drive time, with a Google Maps route you can tap.
  - Before each located event it tells you when to leave. The **Next trip** widget shows the same.
- **Alerts and calls.** Background watchers run every 30 seconds:
  - **Reminders.** Each one goes out as a push notification, text or phone call.
  - **Event alerts.** You get a heads-up before calendar events (default 15 minutes).
  - **Gmail triage.** Every 3 minutes Aarvis checks your inbox and an AI picks out booking/DJ requests and important mail, using your own "what counts as important" rules. Booking requests trigger a phone call when **Call me for bookings** is on.
  - **Instagram DMs.** These arrive instantly through a webhook, or are checked every 5 minutes. Booking requests are flagged the same way as email.
  - **Morning briefing.**
  - Everything also lands in the dashboard's **Alerts & requests** feed, with **Open in Gmail**, **Reply** and **Open route** buttons.
- **Texting Aarvis.** With Twilio and a public URL, you can text your Twilio number. Aarvis answers questions and acts on commands, and texts from other people that look like booking requests are flagged.
- **Your dashboard.** Use **Customize** to show, hide and reorder widgets: alerts, next trip, today, weather, Instagram, tasks, reminders, memory and connections. Use **Agent settings** for:
  - Keys, your phone number, home address and personality.
  - Alert rules, event lead time, call/text preferences and briefing time.
  - Test notification/text/call buttons.
  - Memories, and profiles.
- **Profiles and memory.** Everything lives in a local SQLite database (`.aarvis/aarvis.db`, git-ignored): settings, memories, chat, the alert feed and reminders. Each profile has its own chat, memories, reminders, feed and dashboard. Google, Spotify and keys come from the main (owner) account, which stays signed in.
- **Secrets vault.** API keys and OAuth tokens are encrypted at rest with AES-256-GCM. The master key is protected by Windows DPAPI (`.aarvis/master.key`), so a copied database is useless on another machine or Windows account. Keys are never sent to the browser, and only the owner profile can change them.

Setup, all optional and all free to start:

1. **Gemini** (strongly recommended): get a key at [aistudio.google.com/apikey](https://aistudio.google.com/apikey) (no card). Paste it in **Command center → Agent settings → Brain & keys**, or set `GEMINI_API_KEY` in `.env`.
2. **Public webhooks**, for incoming texts and instant Instagram DMs. Expose **only** `/hooks` with [Tailscale Funnel](https://tailscale.com/kb/1223/funnel):
   - Run `tailscale funnel --bg --https=8443 --set-path /hooks http://127.0.0.1:4179/hooks`.
   - Save `https://<pc>.<tailnet>.ts.net:8443` as **Public URL**.
   - Never funnel the dashboard itself.
   - Every hook checks the sender's signature (Twilio signature, Meta `X-Hub-Signature-256`).
3. **Twilio** (calls and texts):
   - Create a trial account at [twilio.com](https://www.twilio.com).
   - Paste the Account SID and Auth Token, and enter your own phone number under **You**.
   - Trial accounts must first verify your cell at **Phone Numbers → Verified Caller IDs**. Then press **Claim my Twilio number**: Aarvis buys the free trial number and points its SMS webhook at `<public URL>/hooks/twilio/sms`.
   - Trial calls and texts only reach verified numbers, and start with a short trial message.
4. **Instagram DMs** (Creator or Business account):
   - At [developers.facebook.com](https://developers.facebook.com/apps), create an app and add **Instagram → API setup with Instagram login**.
   - Generate a token for your account and paste it with the app secret (**App settings → Basic**).
   - Under Webhooks, use the callback URL and verify token shown in Agent settings, and subscribe to `messages`.
   - Press **Test**.
5. **Tavily** (optional): paste the key in Agent settings.
6. **Muse by Meta** (optional): create a key at [dev.meta.ai](https://dev.meta.ai) → API keys and add billing (pay-as-you-go). Paste the key in Agent settings and choose a mode:
   - **Standard** (`muse-spark-1.3`) keeps your data private.
   - **Contributor** (`muse-spark-1.3-contributor`) is about 12× cheaper, but Meta may train on what Aarvis sends.

   Then choose when to use Muse: deep planning only (default), always, only as a backup, or never. Gemini covers anything Muse can't answer.

Limits:
- Instagram only allows replies within 24 hours of the person's last message, up to 1,000 bytes. Instagram tokens last about 60 days and Aarvis warns before they expire.
- Background location on iPhone needs the Shortcuts automations. A web app can only see your location while it is open.
- iMessage has no public API.
- Alerts need the PC on and Aarvis running (see **Desktop shortcut** for the watchdog).

## Run locally

```powershell
npm install
npm start
```

Open **http://localhost:5173**. The launcher builds the production UI only when source files change, starts the backend and web server, waits for authenticated readiness, and reuses an existing healthy app instead of opening a second instance. Owned crashed services are retried up to three times. It never silently changes ports. On Windows it also starts the installed Ollama app if the default local runtime is offline; custom Ollama addresses and other operating systems require their own runtime startup. Install Ollama and download the configured model once.

For development only, use two terminals:

```powershell
npm run aarvis:cli
# In the second terminal:
npm run dev
```

Stop the production launcher before starting the development servers. Vite uses strict port 5173: if occupied it fails explicitly rather than moving to 5174 and losing your origin's permissions/storage. For an iPhone home-screen install, use a trusted HTTPS address on your network.

## Current MVP

- No-scroll desktop command center at window sizes of at least 761px wide and 600px tall. Sidebar views separate Overview, Ask Aarvis, My tasks, Calendar, Music, Places & travel, and Settings. Long task/event/place lists, music results/devices and assistant responses use Previous/Next pages, not scrolling panels. Music and permission setup have their own compact tabs; switching views does not disconnect the web player. Smaller windows and phones retain layouts that can scroll for readability.
- Add, complete, and remove tasks.
- The overview uses the full workspace for a seven-day forecast, upcoming Calendar events, actionable task priorities, Spotify mini-player, home/work travel and a compact voice/text assistant. Full views provide detail without hiding all useful information behind tabs.
- Tasks and explicitly saved places share persistent PC memory across desktop and phone. Existing browser tasks import once without overwriting the original list. Tasks also have a browser cache and an offline operation queue; reconnecting merges individual adds/completions/removals rather than replacing another device's entire list. Retry operation IDs prevent duplicate adds; the latest received completion wins if two devices change the same task. Sync failures are visible.
- Tap-to-talk voice commands in browsers that provide Web Speech recognition; Aarvis can add a local task or read the task list aloud.
- Animated listening and speaking states, with a local Kokoro neural voice using its British English `bm_george` voice.
- Voice coding requests can be forwarded to GitHub Copilot CLI in a separate Git worktree.
- Google Calendar, Gmail, and Spotify need service authorization (see the sections below). The local Ollama chat endpoint needs Ollama and a downloaded model.
- On-demand morning and evening spoken briefings; until Google connections exist, these only use Aarvis's local task list and clearly say what data is unavailable.
- Spotify is explicitly manual-only: neither briefing nor routine code starts playback.

For the local fallback AI, install [Ollama](https://ollama.com/download) and run `ollama pull qwen3:4b-instruct-2507-q4_K_M`.
- This is the non-thinking Qwen3-4B variant (Apache 2.0), which answers in under a second on an RTX 3060 Ti. The plain `qwen3:4b` tag is a thinking model that is slow and leaks its reasoning.
- An 8B model such as `qwen3:8b` also fits in 8 GB of VRAM and is a noticeably smarter fallback.
- The model is configurable with `AARVIS_OLLAMA_MODEL`. For example, in PowerShell set `$env:AARVIS_OLLAMA_MODEL = "another-local-model"` before `npm run aarvis:cli`.

For voice AI and coding, start Ollama, then install and sign in to [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli). Use `npm start`; the bridge token is read from `.aarvis/session-token` and embedded at build time, not printed into logs.
- Voice and typed requests go to the agent (see **The agent**).
- Only explicit coding requests ("code task …", "fix the app …") launch Copilot Autopilot, in an interactive session on a temporary Git worktree. For coding, use a foreground terminal so you can approve requests; the hidden daily-use shortcut is not an interactive coding terminal.
- When Copilot has finished, type `/exit` in its terminal session to close the task.
- Review the worktree and run checks yourself. Aarvis never commits, merges, or deploys these changes automatically.

Speech responses use the open-source [Kokoro-82M model](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX), with Apache-2.0 licensed model weights. The first spoken response downloads and caches the quantized model in the browser; subsequent speech is generated locally on your device. Your spoken response text is not sent to a speech service. Use **Hear voice** in **Ask Aarvis** to try the voice; **Stop voice** cancels speech or loading.

## Phone and Siri

Aarvis runs on your PC; the phone reaches it over [Tailscale](https://tailscale.com) (private, not public).

1. Install Tailscale on the PC and iPhone and sign in to the same account. Keep the iPhone VPN toggle on.
2. Run `tailscale serve --bg --https=443 http://localhost:5173` on the PC, then open the printed `https://<pc>.<tailnet>.ts.net` link in Safari and **Add to Home Screen**.
3. For hands-free use, set `AARVIS_SIRI_KEY` in `.env` and build a Shortcut named **Ask Aarvis**: Dictate Text → Get Contents of URL (`POST https://<pc>.<tailnet>.ts.net/api/siri`, header `X-Aarvis-Key`, JSON body `text` = Dictated Text) → Get Dictionary Value `answer` → Speak Text. Then say "Hey Siri, Ask Aarvis".

The Siri endpoint answers calendar and email questions, controls Spotify, schedules events and drafts emails with a spoken yes/no confirmation, and falls back to the local AI. Say "Hey Siri, open Aarvis" to open the home-screen app. Avoid the word "Jarvis" in shortcut names: Siri answers it with a built-in joke before looking at shortcuts. Browser wake-word listening ("Hey Aarvis") only works while the page is open; iOS does not allow background listening in a web app.

### The phone app

Phones (iPhone, Android) get their own app, separate from the desktop command center (`src/phone/`; add `?ui=phone` or `?ui=desktop` to the URL to force one). It has five tabs plus a ⚙ setup screen:

- **Home** (default): greeting, current weather with a 7-day strip, a quick-ask box, one-tap **To home / To work** live Google driving ETAs, the next calendar events, open tasks, and shortcuts.
- **Ask**: type or dictate to the local AI. It can add, complete, and remove tasks from natural language ("remind me to call the dentist"). Local task commands work offline and sync with the PC on reconnect.
- **Tasks**: the shared task list, with an offline device cache. Existing browser tasks carry over automatically.
- **Music**: an in-app Spotify Premium web player (now playing, play/pause/next/previous/shuffle, song search, and a "Play on" device picker). The in-app player (**Aarvis Phone** / **Aarvis Desktop**) starts automatically once Spotify is connected; player options live in Settings. Music plays in Aarvis, without opening Spotify. The web player stays connected when switching tabs, so phone chat music commands use it too. iPhone may require another tap on Play after a transfer. Unsupported browsers can explicitly choose **Use Spotify app instead**; that fallback needs the Spotify app open. Speakers are only used when explicitly selected in the device picker. `SPOTIFY_PHONE_DEVICE` selects the native phone fallback by name.
- **Plan**: the full seven-day forecast, your week's calendar, and saved Places & travel.
- **⚙ Setup** (header button): permissions, optional Google Maps Platform key setup, and **Alerts** (see below).

**Voice and calls.** Aarvis speaks on the phone with the same local Kokoro neural voice as the desktop. The PC generates the audio (`/api/tts`) and the phone plays it sentence by sentence; if the PC can't be reached it falls back to the phone's built-in voice. The **CALL** button starts a hands-free voice chat (it listens again each time Aarvis finishes, and hangs up after two silent listens). Hands-free listening needs browser speech recognition, which iOS home-screen apps don't have, so there you type or use the keyboard's dictation key and Aarvis still speaks back.

**Alerts ("Jarvis calls you").** In ⚙ Setup, tap **Turn on alerts**. Aarvis then sends a push notification at your morning and evening check-in times (default 08:00 and 21:00, editable there) and for reminders you set in chat, such as "remind me in 10 minutes to stretch" or "call me at 7pm to leave". Tapping the notification opens an incoming-call screen; **Answer** and Aarvis speaks a briefing (tasks and calendar) and then talks with you. On iPhone, notifications only work from the home-screen app (Share, then Add to Home Screen) on iOS 16.4 or later, over the Tailscale HTTPS address. Push keys, subscriptions, and reminders live in `.aarvis/` (git-ignored), and the PC must be on for check-ins to fire.

The phone never controls the desktop app: it has no Sleep mode and does not follow the PC's sleep state, so the PC dimming can no longer lock the phone. (Siri's "goodnight" is separate and still sleeps the PC screens.) The session token is now saved in `.aarvis/session-token` and survives restarts, so a phone page left open keeps working. If the phone ever asks for a key, paste the contents of that file once. The phone app also keeps a cached copy of itself so it opens even when the PC is unreachable, though AI replies and Spotify need the PC.

**Leave/arrive automations (background location).** A web app cannot track you in the background, so iPhone Shortcuts tells Aarvis when you come and go:

1. In Shortcuts → **Automation**, create **Leave** for your home location, set to run immediately.
2. Add **Get Contents of URL**:
   - URL: `https://<pc>.<tailnet>.ts.net/api/siri/location`, method POST.
   - Header `x-aarvis-key`: your `AARVIS_SIRI_KEY`.
   - JSON body: `{"event":"leave"}`.
3. Create the same automation for **Arrive**, with `{"event":"arrive"}`.

The phone must be on your tailnet (install Tailscale). Leaving home triggers the next-trip route and leave-by alert.

## Spotify

Create an app at developer.spotify.com with redirect URI `http://127.0.0.1:4179/auth/spotify/callback`, put its Client ID in `SPOTIFY_CLIENT_ID` in `.env`, and click **Connect** in Settings. Playback control needs Spotify Premium and only happens when you ask ("play ...", "pause", "next"). Speech recognition often mangles Punjabi and Indian names ("Karan Aujla" can come out as "Karen Angels"). Aarvis matches the heard artist to a built-in list by sound before searching. To teach it more, create `.aarvis/artists.json` (git-ignored) such as `{ "artists": ["Some Artist"], "aliases": { "what it heard": "Correct Name" } }`.

Desktop and phone can stream directly inside Aarvis using Spotify's Web Playback SDK. In Settings → Music player, use **Authorize / reconnect Spotify** once to grant the additional `streaming`, `user-read-email`, and `user-read-private` scopes; old remote-control authorizations cannot stream. Then click **Enable in-app web player** and Play or a search result. This creates **Aarvis Desktop** or **Aarvis Phone**, and player controls and app voice/chat music requests target that browser device. Enabling the player alone never starts music or transfers existing playback. Access tokens are short-lived and supplied to the SDK through an authenticated, non-cached bridge endpoint; refresh tokens stay on the PC.

Web playback needs Spotify Premium, a supported DRM-enabled browser, and HTTPS (or localhost). Privacy extensions or disabled protected-content support can block the SDK; failures are displayed rather than silently opening another app. Some iPhones require a second tap on Play. Choose **Use Spotify app instead** or select another device explicitly if needed. Only that explicit PC fallback can open `open.spotify.com`; `SPOTIFY_DEVICE` controls its device name. Siri has no browser audio player, so it still uses the native iPhone device.

After the web player successfully registers, this browser remembers that choice and reconnects its SDK on later launches. The explicit app fallback choice is remembered too. Registration never transfers playback or starts audio; Play still requires your action, and a browser can require a fresh audio activation tap. OAuth revocation, expired consent and unsupported DRM still require attention rather than a silent fallback.

## GTA weather, Google Maps and permissions

Open **Settings → Permissions → Location** on desktop or **Today** on the phone. **Enable all permissions** starts location, microphone and notification setup together, with individual retry controls. Browsers and operating systems control their own prompts; grants cannot be shared between devices, combined into a single OS prompt, or guaranteed to persist for iPhone speech recognition. On iPhone, notifications require HTTPS and an installed home-screen app. Google and Spotify account authorization remain separate.

Location is watched only while Aarvis is visible, after permission is granted; hiding the page stops the watch. **Stop location** clears the coordinates for this app session. Browser/site settings revoke permanent permission. Coordinates are kept in memory and rounded to two decimal places (roughly kilometre precision) before being sent to the local bridge and the selected weather provider. With **Share my location** on (Agent settings → Location), the phone app also sends a precise position to the PC for leave-home detection, at most every 3 minutes or after 100 m of movement. Only your latest position and whether you are at home are stored; GPS history is never written to disk. Without permission, Toronto is clearly labeled as the GTA default, not a detected location.

Both apps show current temperature, feels-like temperature, wind and **exactly seven daily forecasts** (high, low and precipitation chance), in Celsius/km/h. Assistants receive the same dated forecast and must distinguish the default city from detected position. Dates are validated, including week/month boundaries. Outages are explicit, not invented weather.

### One-time Google Maps Platform setup

1. In your own [Google Cloud project](https://console.cloud.google.com/google/maps-apis/overview), enable billing, **Weather API**, and **Routes API**. Create a server-side API key restricted to these APIs; set quotas and billing alerts.
2. Open **Settings → Google Maps** (or the setup disclosure in phone ⚙ Setup), paste the key, and select **Save key once**. It is stored only on the PC in git-ignored `.aarvis/google-platform.json`, never returned by status endpoints or embedded in the frontend. Alternatively set `GOOGLE_MAPS_API_KEY` in `.env` and restart. A saved key takes precedence.
3. Use **Test Google Weather** to verify access. A configured key is not proof that billing/APIs/restrictions are correct; failures are displayed. Routes access is verified when you explicitly check a journey.

Google Weather becomes primary when a key is configured. The adapter requests `days=7&pageSize=7`, validates all seven days and metric units, and displays Google Maps attribution. Without a key, [Open-Meteo](https://open-meteo.com/)'s no-key non-commercial weather API keeps the weekly forecast usable. If Google fails, the UI explicitly labels the Open-Meteo fallback. Open-Meteo responses have a bounded ten-minute memory cache; Google weather/routes are not stored in a server cache or on disk. Live Google requests can incur charges, including weather refreshes and weather context for assistant queries. Aarvis never creates a paid project or enables billing for you.

Google Maps search/directions links still need no key. There is no embedded map or automatic geocoding. Calendar/Gmail OAuth does **not** grant Weather/Routes access.

## Remembered places and driving directions

Open **Places & travel** on desktop or the Places panel in **Today** on the phone. Save **home**, **work**, or another name with its address or place description. Saving the same name replaces its address; **Forget** asks for confirmation. Places are shared between the two apps through the PC and survive restarts, in git-ignored `.aarvis/places.json`. Addresses stay on the PC (not in Git); they are included in the local AI's context, never automatically geocoded or sent to Google. The UI refreshes shared memory periodically and when returning to the app. Storage failures are shown explicitly rather than resetting saved data. Up to 50 places can be remembered.

Only explicit save actions create memory. In **Ask Aarvis**, phone chat or voice, try:

- “Remember my work is at [address].”
- “Remember that I live at [address].”
- “Where do I work?”
- “Forget my work.”
- “Directions from home to work.”
- “How long would it take me to get to work?”
- “Directions to Niagara Falls.”

Place commands work without Ollama running, but still need the PC bridge. General conversation can use saved places as context but does not silently save new addresses. The desktop retains and paginates the latest reply in **Ask Aarvis**. Home/work are saved destinations, never evidence of your current location.

**Directions** accepts saved names or any address for From and To. With a Maps key and an explicit starting address or permitted temporary device position, Google Routes returns a traffic-aware driving duration and distance directly in Aarvis, with attribution and a checked-at time. Overview **To home / To work** shortcuts use the same service. No route is requested automatically or polled; only an explicit journey request sends endpoints to Google. Missing origins are never filled with saved home or default Toronto. Provider errors are shown alongside the Maps link. Siri can read route results when an explicit origin was supplied; it cannot detect the phone's GPS position.

Without a key, or without a usable origin, the result remains a clickable Google Maps link, not an automatic launch. Opening the link sends route endpoints to Google. Saved places persist; **traffic estimates do not**. Request a fresh estimate before leaving instead of treating an old commute time as permanent memory.

Checks: `npm run build` and `node --test scripts\local-context.test.mjs scripts\google-platform.test.mjs scripts\spotify.test.mjs scripts\places.test.mjs scripts\tasks.test.mjs scripts\startup.test.mjs scripts\agent.test.mjs`.

Push reminders require the PC to stay on and a supported subscribed browser; they are not a replacement for reliable iPhone alarms.

## Google Calendar and Gmail

1. Copy `.env.example` to `.env` and replace the placeholder with your OAuth client secret. `.env` is git-ignored.
2. Run `npm start`, open Settings, and click **Connect**. In Testing mode Google shows an "unverified app" warning; choose Advanced, then Continue.
3. Refresh tokens are stored in `.aarvis/google-tokens.json` (git-ignored).

Scopes are Calendar events, Gmail read-only, and Gmail compose. The agent creates, moves and deletes calendar events directly when you ask, and tells you exactly what changed. It saves email drafts and never sends email. The Gmail watcher reads new inbox mail to spot booking requests and important messages.

Google OAuth apps left in External **Testing** mode can have refresh tokens expire after seven days. Move your own project to an appropriate production status if eligible, or reconnect when Google requires it. Aarvis stores refresh tokens, but cannot bypass consent, revocation, expired authorization or provider policies. Browser microphone/notifications/location and Spotify streaming consent also require your approval.

## Desktop shortcut

Run `powershell -ExecutionPolicy Bypass -File scripts\install-shortcuts.ps1` once. It puts **Aarvis AI** on your Desktop. It starts Ollama and the Aarvis server in the background if they are not running, then opens the dashboard in its own Chrome app window (no tabs or terminal). Closing the window leaves the server running so Siri and the phone keep working. Server logs go to `.aarvis/server.log`. Chrome is used instead of Electron so the browser wake word and microphone permission keep working.

The same script registers the **Aarvis AI watchdog** scheduled task (no admin needed). It runs at sign-in and every 5 minutes, starting Aarvis and Ollama only if they are not healthy, so crashes recover automatically. Remove it with `Unregister-ScheduledTask "Aarvis AI watchdog"`. Aarvis needs the PC on and signed in; set Windows sleep to **Never** for 24/7 phone access.

## Sleep

The **Sleep** button (or saying "goodnight" / "go to sleep", including through Siri) dims the Aarvis window on a black screen with an adjustable brightness slider and turns off your other displays over DDC/CI. It keeps the display the Aarvis window is currently on without changing display positions or the main display. Sleep state is stored in `.aarvis/sleep-state.json`. The bottom-center brightness slider and percentage stay visible; this dims only Aarvis's graphics, not the monitor backlight, and leaves the background black. Tab and the slider's arrow keys adjust controls without waking. Press a key outside the controls, click **Wake**, or say "Hey Aarvis, wake up" (or "wake up" to Siri) to wake every attached monitor. Wake retries power-on commands and checks each monitor's reported power state before reporting success; failures keep the state for a retry and are reported by the bridge. Monitors must support DDC/CI and have it enabled. If a monitor cannot be reached in standby, use its physical power button. This does not put the PC to sleep, so Aarvis and the Siri shortcut keep working.

## Next steps

1. Expand the supervised Copilot CLI integration with task history and local test/build validation.
2. ~~Add a model-provider adapter~~ Done: Gemini with an Ollama fallback (`scripts/llm.mjs`).
3. Keep the app always running and generate the iPhone Shortcut automatically on install.
4. ~~Add a persistent reminder service~~ Done: SQLite reminders with push/SMS/call delivery (`scripts/watchers.mjs`).
5. Validate agent changes with tests and health checks, then support rollback before any change is promoted.

Spotify playback is intended to run only after an explicit user command, including an optional five-minute wind-down request. It must not be part of an automatic morning or evening routine.
