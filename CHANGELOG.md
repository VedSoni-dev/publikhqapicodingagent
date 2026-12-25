# Changelog

## 0.3.0 — 2026-12-25

A design pass: Publik Code now looks and behaves like a Mac app. Nothing about what the agent can do changed; the renderer, the approval card and a few main-process details did.

### Changed
- **Workspace layout.** A left sidebar (project name, New chat, saved chats with Resume, Fork and Rename, Settings, Close project), a transcript in a comfortable 720 px reading column, and the composer pinned at the bottom with the tier and Think chips and the balance and cost readout. On macOS the title bar is hidden inset with the traffic lights in the sidebar; Windows keeps its normal frame. Under 820 px the chats list becomes an overlay.
- **Diffs.** One unified diff component for edits and writes: file path header with +/- counts, old and new line-number gutters, add and remove tinting, context lines read from the file on disk, overlapping edits merged, long writes collapsed behind "Show N more lines", and a write over an existing file diffed against what is there. Monospace is `ui-monospace, SF Mono, Menlo`.
- **Approval card.** Inline in the transcript. Return allows and Esc declines only while the card itself has the keyboard, so a key meant for the composer cannot answer it (the card also ignores keys in its first half second and held keys, and only takes focus when the composer is empty). Shell commands show a plain risk hint (deletes files, needs admin rights, downloads and runs a script, rewrites git history, installs packages, uses the network, or runs with your permissions). "Allow for this session" now says what it covers; for commands it reads "Allow every command for this session" and warns that deletes and installs will run unasked.
- **Home.** One calm path: connect (Publik or your own key), then pick a folder, with a recent-projects list. The Publik disclosure and cost sentence are kept, at a readable size. MCP moved into a Settings sheet (Cmd+, or the Settings button).
- **States.** Designed empty, loading, offline, gateway down, out of credit (only the service's own message and its top-up link), a folder that is gone or not readable, and an approval that timed out. Red banners are replaced by calm inline messages; action errors appear in one message at the top of the window on any screen.
- **Dark mode** with real tokens on `:root` (`prefers-color-scheme`), a system font stack (SF on macOS, Segoe UI Variable on Windows) and a spacing and type scale. `npm run check:contrast` checks every text pair in both themes (all pass WCAG AA).

### Added
- Approvals are declined after 15 minutes unanswered (`approval_expired`), and the card says nothing ran.
- Recent projects (last six, stored in the app's data folder). A folder that is missing or not readable is reported before the current session is touched.
- Assistant messages render fenced code blocks and inline code.
- `scripts/capture-design.ts` puts the app in every state (scripted local servers, no live calls) and captures light and dark screenshots; `scripts/check-contrast.mjs`; unit tests for the diff, risk and error-classification logic.

### Notes
- Desktop smoke now covers the keyboard rules (Esc and Return on the card, the composer cannot answer it) and the timeout. Smoke labels changed: the home heading is "Publik Code", the sidebar lists chats without a "Chats" toggle, and Settings opens a sheet with a "Done" button.
- Vibrancy is not used: translucent chrome could not be verified legible in both themes on this build.

## 0.2.0 — 2026-12-25

Closes the main feature gaps: you can see what a task cost, turn thinking on, show the agent a screenshot, pick up old chats, drive the composer with `/` commands, and add MCP tools.

### Added
- **Per-task cost.** Each task shows what it cost and your balance afterwards (`This task $0.0038 (5 model calls)`), plus "last task / this chat" in the workspace bar. Publik does not send a final charge on streamed replies, so the cost is the balance before the task (balance header plus the hold) minus the wallet read once the task settles; an explicit `x-publik-charge-micros` is used when present. Checked live: the line matched the wallet's own balance change to the micro-dollar.
- **Think control** (Off / Low / High) in the workspace bar and as `/think`. Reasoning streams into a collapsible "Thinking" block. Publik Balanced and Smart reason; Fast ignores it (the bar says so). The gateway adds `include_reasoning` to Publik requests that ask for reasoning, because Smart otherwise returns only an encrypted blob.
- **Images.** Paste, drop or attach (up to 4) screenshots in the composer; they are downscaled to 1568 px and sent as image input. The gateway body cap is now 20 MB (was 4 MB) so screenshots fit.
- **Chats.** A list of saved chats per project with Resume, Fork and Rename (Pi's SessionManager: list, open, forkFrom). `/name` names the open chat.
- **Slash commands**: `/new`, `/compact`, `/model fast|balanced|smart`, `/name`, `/think`, `/chats`, with a menu in the composer. A "Context loaded: AGENTS.md" chip shows when Pi loaded a context file.
- **MCP servers** (Settings card on the home screen). Servers live in an app-owned `mcp.json` under Pi's agent dir; env and header values are stored with Electron safeStorage, never in the JSON. A server starts only in a project you trusted through a one-time prompt, and every MCP tool call goes through the same Allow / Decline gate as edits. Project `.pi/` extensions and MCP files stay off.

### Changed
- The renderer is now small ES modules (`src/renderer/js/`: store, home, transcript, composer, sessions, mcp) bundled by `scripts/build.mjs` into `dist/renderer/app.js`. No framework, no new dependencies. The double-wrapped `render()` is gone.
- Compaction reports "Compaction did not run" instead of "Conversation compacted" when there was nothing to compact.
- Closing a project now shuts down MCP server processes (Pi's `session_shutdown`).

### Fixed
- Changing the tier in the workspace bar could send the old tier, because the bar was re-rendered from saved state before the new value was read.

## 0.1.1 — 2026-12-25

One working branch: the Pi engine (0.1.0), Sign in with publik, the self-test and the own-key save fix in a single line of history.

### Fixed
- Starting a new chat, switching projects or stopping while a reply was streaming left the Stop button and the busy state stuck on, and stale Allow / Decline bars on screen. The workspace now resets whenever a session is replaced or a turn ends.
- A second click on **Choose a project folder** while the folder dialog was open stacked another dialog.
- A message sent while a turn was running could fail as an unhandled rejection; it now shows as an error in the transcript.
- With `PUBLIK_API_KEY` set (development), the Sign in gate asked how to pay on every launch because there was no credential file to save the answer in. The environment key now means "pay with publik".

- The workspace bar showed the live balance as raw micro-dollars (e.g. 905878408); it now shows dollars.

### Changed
- Version 0.1.1; more tests (402 through the engine, abort during an approval, env-key gate).

## 0.1.0 — 2026-11-10

First public release.

### Added
- **Engine built on Pi** (`@earendil-works/pi-coding-agent` 1.5.1, MIT): agent loop, read/ls/find/grep/edit/write/bash tools, persistent sessions per project folder, automatic context compaction, retries.
- **Native workspace**: streamed replies, a card for every tool call, inline diffs for edits and new files, the exact command for shell calls, **Allow / Decline** on every edit, write and command, plus "allow for this session" per tool. Stop, New chat, tier switcher (Fast / Balanced / Smart).
- **Publik by default**: per-install key provisioning (`POST /installs`) after a one-paragraph disclosure, `publik-balanced` default tier, live balance from `x-publik-*` headers, HTTP 402 shows Publik's message and its one top-up link.
- **Bring your own key**: any OpenAI-compatible endpoint or local model server; key saved with OS encryption or kept for the session.
- **`PUBLIK_SELF_TEST=1`** on the built app prints `publik self-test: ok publik-code 0.1.0 …` and exits.
- Local loopback gateway with a per-launch token, so the engine never sees a real API key; 4 MB request cap.
- Tests: Publik module, gateway, Pi engine against a scripted model, Electron end-to-end (approve an edit, decline a command).

### Changed
- Replaced the embedded OpenCode engine and web UI used in October 2026 development builds.

### Known limitations
- Builds are unsigned (macOS Gatekeeper / Windows SmartScreen warnings).
- Windows build is cross-compiled on macOS; interactive Windows testing pending.
- No MCP servers, plugins or code editor yet. Tool approvals are not an OS sandbox.
