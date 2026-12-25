# Validation — 0.3.0

Verified on Apple Silicon macOS, December 25, 2026 (0.1.0 notes below were verified November 10, 2026).

## 0.3.0 (design pass)
- `npm run typecheck`, `npm test` 41/41 (adds renderer logic: diff numbering, shell risk hints, error wording), `npm run test:desktop` (adds keyboard approval and timeout), `npm run check:contrast` (light and dark). No live model call was made.
- Every screen and state captured in light and dark from the real app against scripted local servers (`scripts/capture-design.ts`).

## 0.2.0
- `npm run typecheck`; `npm test` 34/34 (adds: Think levels and reasoning events, image input and cleaning, sessions list/rename/resume/fork, context files, compaction, cost tracker incl. the live header shape, MCP through the approval gate with an in-memory secret, MCP store encryption/validation/trust, gateway image-size passthrough and `include_reasoning`); `npm run test:desktop` (gate-smoke + desktop-smoke) passes from source **and against the packaged 0.2.0 app**, and covers Think, image attach and paste, sessions, slash commands, the MCP Settings card with a real stdio server, and the cost line.
- **Live, `publik-fast`, throwaway repo** (`scripts/live-smoke.ts`): task completed, edit applied, `add(2,3) === 5`; the cost line said $0.0038 and the wallet moved by 3,790 micro-dollars.
- **Live Think, `publik-balanced`** (`LIVE_THINK=high`): 4 thinking blocks rendered, edit applied; cost line $0.0093, wallet delta 9,256 micro-dollars. Direct API probes: Fast ignores `reasoning_effort`; Balanced returns reasoning text; Smart returns text only with `include_reasoning: true` (now added by the gateway).
- **Live image, `publik-fast`** (`LIVE_IMAGE=1`, a solid red PNG): the model answered "Red"; cost $0.0005.
- Packaged `Publik Code.app` 0.2.0: `PUBLIK_SELF_TEST=1` prints `publik self-test: ok publik-code 0.2.0`. With an isolated HOME the unsigned app has no keychain, so Electron safeStorage is unavailable there; the app then refuses to save MCP secrets (tested), and the smoke covers the encrypted-secret path from source only.
- Total live spend about $0.02.
- Not tested live: Smart-tier thinking through the app (probed on the API only), MCP against a real third-party server (tested with a local stdio fixture), remote (HTTP) MCP servers, the trust dialog itself (test mode answers it; the dialog code is a plain `dialog.showMessageBox`), Windows, macOS Intel, signed builds.

## 0.1.1

## 0.1.1
- `npm run typecheck`; `npm test` 23/23; `npm run test:desktop` (gate-smoke + desktop-smoke) from source and the packaged app.
- **Live task through Publik** (`scripts/live-smoke.ts`, packaged app, `PUBLIK_API_KEY`, `publik-fast`, throwaway git repo): "add add(a, b) to math.js" ran, the edit was approved in the UI, `math.js` changed on disk, `add(2,3) === 5`. Cost about $0.004 per run (balance delta from `GET /wallet`).
- `PUBLIK_SELF_TEST=1` on the packaged app: `publik self-test: ok publik-code 0.1.1`.
- Not tested: Windows, macOS Intel, signed/notarized build, the 402 banner against the real API (covered by tests against a scripted 402).

## 0.1.0

## Passed
- `npm run typecheck`; `npm test` — 19 tests: Publik module (provider order, `POST /installs` provisioning, credential file mode 0600, 402 parsing, self-test line), gateway (auth, streaming, 402, 4 MB cap, tier validation), and the Pi engine against a scripted OpenAI-compatible model (reads run freely, writes ask, a decline is honored and nothing is written, `x-publik-*` meter headers flow, the real key never reaches the engine).
- `npm run test:desktop` from source **and** against the packaged `Publik Code.app`: onboarding, own-key connect, key redaction from renderer state, Pi workspace, an approved edit applied on disk, a declined shell command blocked, close project, provider switch.
- Packaged app Publik check with the real app token: `publik self-test: ok publik-code 0.1.0 (install f8d28e78)`.
- Live Publik API from the provisioned install: `GET /wallet` 200; `POST /chat/completions` (publik-balanced) → `402 insufficient_credit` with `top_up_url` (correct for an unlinked $0.00 install; surfaced in-app as message + one link).
- macOS arm64 DMG and ZIP build.

## Not yet verified
- A live model completing a full agent task: needs the computer linked to a Publik account (or a top-up). Tracked in the maintainer log.
- Interactive Windows behavior (installer is cross-built), macOS Intel.
- Signed/notarized distribution: no signing identities configured.
- GitHub Actions: workflow builds, tests and packages on push, but GitHub refuses to start jobs ("account is locked due to a billing issue").
