import { app, BrowserWindow, ipcMain, dialog, shell, Menu, safeStorage, nativeTheme } from 'electron';
import { join, dirname, basename, resolve as resolvePath, relative, isAbsolute } from 'node:path';
import { readFileSync, writeFileSync, existsSync, realpathSync, statSync, accessSync, constants as fsConstants } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startGateway, safeLink, validateBaseURL, type GatewayEvent } from './gateway';
import { startEngine, listSessions, renameSession, cleanImages, TIERS, THINK_LEVELS, type Engine, type EngineEvent, type Tier, type ThinkLevel } from './engine';
import { createCostTracker, formatMicros } from './cost';
import { createMcpStore, type McpStore } from './mcp-store';
import { APP_SLUG, APP_VERSION, ensureSignedIn, resolveProvider, readCredential, setChoice, type GateAction, type GateScreen, type GateUI } from './publik';

/** Shown next to "Connect Publik" on the home screen. */
const DISCLOSURE =
  "Publik API runs this app's AI with no key to paste, priced per use in dollars from your publik balance or plan. " +
  "Your prompts go through publik's servers to the model. You can switch to your own key at any time.";

app.setName('Publik Code');
let window: BrowserWindow;
let engine: Engine | undefined;
let tier: Tier = 'publik-balanced';
let thinking: ThinkLevel = 'off';
let costs = createCostTracker();
let mcp: McpStore;
let mcpActive: string[] = [];
let engineInfo: { sessionPath: string | null; name: string | null; contextFiles: string[] } | null = null;
const pending = new Map<string, { tool: string; resolve: (ok: boolean) => void }>();
/** An unanswered approval is declined after this long, so an unattended task cannot run something hours later. */
const APPROVAL_TIMEOUT_MS = (() => { const test = process.env.PUBLIK_CODE_TEST === '1' ? Number(process.env.PUBLIK_CODE_APPROVAL_TIMEOUT_MS) : NaN; return Number.isFinite(test) && test > 0 ? test : 15 * 60_000; })();
const MAX_RECENT = 6;
let recent: string[] = [];
const recentPath = () => join(app.getPath('userData'), 'recent.json');
function loadRecent() {
  try { const list = JSON.parse(readFileSync(recentPath(), 'utf8')); recent = Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string').slice(0, MAX_RECENT) : []; } catch { recent = []; }
}
function pushRecent(folder: string) {
  recent = [folder, ...recent.filter(p => p !== folder)].slice(0, MAX_RECENT);
  try { writeFileSync(recentPath(), JSON.stringify(recent)); } catch { /* the list is a convenience */ }
}
/** Say plainly why a folder cannot be opened, before the engine starts. */
function checkFolder(folder: string): string {
  const name = basename(folder) || folder;
  try {
    const real = realpathSync(folder);
    if (!statSync(real).isDirectory()) throw Object.assign(new Error('not a folder'), { code: 'ENOTDIR' });
    accessSync(real, fsConstants.R_OK | fsConstants.X_OK);
    return real;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EACCES' || code === 'EPERM') throw new Error(`Publik Code can't open "${name}". This computer hasn't given it access to that folder. Allow it in System Settings > Privacy & Security > Files & Folders, or choose another folder.`);
    throw new Error(`Publik Code can't find "${name}". It may have been moved, renamed or deleted. Choose a folder again.`);
  }
}
/** What an edit or write is about to change, read from disk, so the card can show line numbers and a real diff. */
function previewFor(request: { tool: string; input: unknown }): unknown {
  if (!workspace || (request.tool !== 'edit' && request.tool !== 'write')) return undefined;
  const input = request.input as any;
  if (typeof input?.path !== 'string') return undefined;
  try {
    const file = resolvePath(workspace, input.path.replace(/^@/, ''));
    const inside = relative(workspace, file);
    if (inside.startsWith('..') || isAbsolute(inside)) return undefined;
    if (!existsSync(file)) return { exists: false };
    const info = statSync(file);
    if (!info.isFile() || info.size > 200_000) return undefined;
    const text = readFileSync(file, 'utf8');
    if (request.tool === 'write') return { exists: true, before: text };
    const lines = text.split('\n');
    const edits = (Array.isArray(input.edits) ? input.edits : []).map((e: any) => {
      const old = String(e?.oldText ?? '');
      const at = old ? text.indexOf(old) : -1;
      if (at < 0 || text.indexOf(old, at + 1) >= 0) return null; // not found, or ambiguous: show it without line numbers
      const line = text.slice(0, at).split('\n').length;
      const count = old.split('\n').length;
      const from = Math.max(0, line - 1 - 2);
      return { line, contextStart: from + 1, before: lines.slice(from, line - 1), after: lines.slice(line - 1 + count, line - 1 + count + 2) };
    });
    return { exists: true, edits };
  } catch { return undefined; }
}
const alwaysAllow = new Set<string>();
let gateway: Awaited<ReturnType<typeof startGateway>> | undefined;
let busy = false;
let choosing = false; // a folder dialog is open
let quitting = false;
let workspace: string | null = null;
let own: { apiKey: string; baseURL: string; model: string } | null = null;
let meter: Extract<GatewayEvent, { type: 'meter' }> | null = null;
let payment: Extract<GatewayEvent, { type: 'payment' }> | null = null;
let walletBalance: number | null = null;
let accountLink: string | null = null;
let claimed = false;
let lastNotice: string | null = null;
const root = app.getAppPath();
const homeURL = pathToFileURL(join(root, 'src/renderer/index.html')).href;
const cleanMessage = (message: string) => message.replace(/\b(?:pk_|pat_|pbt_)[A-Za-z0-9_-]+/g, '[redacted]');
/** Sign in with publik (https://publikhq.com/sdk/publik.ts.md), drawn in a small window before the app's own.
 *  Not dialog.showMessageBox: on macOS a parentless message box blocks the main process, which would stop
 *  the gate's 3-second sign-in check until the user clicked again. Closing this window quits the app. */
let gateWindow: BrowserWindow | null = null;
let gatePassed = false;
const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
function gateHtml(screen: GateScreen): string {
  const buttons = screen.buttons.map((b, i) => `<a class="${i ? 'b' : 'b p'}" href="https://publik-gate.invalid/${i}">${esc(b.label)}</a>`).join('');
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Publik Code</title><style>
:root{color-scheme:light dark}body{margin:0;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#f6f4ef;color:#1c1b19;display:grid;place-items:center;min-height:100vh}
main{max-width:360px;padding:32px 28px}small{color:#6d6a63;letter-spacing:.04em;text-transform:uppercase;font-size:11px}h1{font-size:22px;margin:4px 0 10px}
p{margin:0 0 12px;color:#3b3934}.note{color:#6d6a63;font-size:13px}.row{display:flex;gap:10px;flex-wrap:wrap;margin-top:18px}
.b{display:inline-block;padding:9px 16px;border-radius:9px;border:1px solid #cfcac0;color:inherit;text-decoration:none;font-weight:600}.p{background:#1c1b19;color:#f6f4ef;border-color:#1c1b19}
@media (prefers-color-scheme:dark){body{background:#171614;color:#f1eee8}p{color:#d6d2ca}.note,small{color:#9c978d}.b{border-color:#46433d}.p{background:#f1eee8;color:#171614;border-color:#f1eee8}}
</style><main><small>Publik Code</small><h1>${esc(screen.title)}</h1><p>${esc(screen.body)}</p>${screen.note ? `<p class="note">${esc(screen.note)}</p>` : ''}<div class="row">${buttons}</div></main>`;
}
const gateUI: GateUI = {
  show(screen, signal) {
    return new Promise<GateAction>(resolve => {
      if (!gateWindow || gateWindow.isDestroyed()) {
        gateWindow = new BrowserWindow({ width: 480, height: 380, resizable: false, fullscreenable: false, title: 'Publik Code', backgroundColor: '#f6f4ef', show: false,
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, javascript: false } });
        gateWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        gateWindow.once('ready-to-show', () => gateWindow?.show());
        gateWindow.on('closed', () => { gateWindow = null; if (!gatePassed) app.exit(0); });
      }
      const contents = gateWindow.webContents;
      const onNavigate = (event: Electron.Event, url: string) => {
        event.preventDefault();
        const index = Number(/^https:\/\/publik-gate\.invalid\/(\d+)$/.exec(url)?.[1] ?? -1);
        const button = screen.buttons[index];
        if (button && !signal.aborted) { contents.off('will-navigate', onNavigate); resolve(button.action); }
      };
      contents.on('will-navigate', onNavigate);
      signal.addEventListener('abort', () => contents.off('will-navigate', onNavigate), { once: true }); // the gate moved on
      void gateWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(gateHtml(screen))}`);
    });
  },
  openUrl(url) { const link = safeLink(url); if (link) void shell.openExternal(link); },
};
const ownPath = () => join(app.getPath('userData'), 'own-provider.enc');
function loadOwn() {
  try {
    if (safeStorage.isEncryptionAvailable() && existsSync(ownPath())) {
      const data = JSON.parse(safeStorage.decryptString(readFileSync(ownPath())));
      if (typeof data.apiKey === 'string' && typeof data.model === 'string') own = { ...data, baseURL: validateBaseURL(data.baseURL) };
    }
  } catch { lastNotice = 'Your saved API connection could not be unlocked. Enter it again.'; }
}
function contextLabels(): string[] {
  const root = workspace ?? '';
  return (engineInfo?.contextFiles ?? []).map(f => (root && f.startsWith(root + '/') ? f.slice(root.length + 1) : f.replace(/^.*\//, '~/…/')));
}
function publicState() {
  const provider = resolveProvider(own);
  const c = readCredential();
  const tokenReady = Boolean(process.env.PUBLIK_APP_TOKEN || existsSync(join(root, 'publik-app-token.txt')));
  return {
    version: APP_VERSION, slug: APP_SLUG, disclosure: DISCLOSURE, tokenReady,
    provider: provider.kind, own: own ? { baseURL: own.baseURL, model: own.model } : null,
    balanceMicros: walletBalance,
    balanceHeader: meter?.balance ?? null, chargeMicros: meter?.charge ?? null,
    cost: (() => { const c = costs.snapshot(); return c.turnMicros === null && !c.sessionMicros ? null : `Last task ${c.turnMicros === null ? 'n/a' : formatMicros(c.turnMicros)} · this chat ${formatMicros(c.sessionMicros)}`; })(),
    recent: recent.map(path => ({ path, name: basename(path) || path })),
    thinking, mcpActive, sessionName: engineInfo?.name ?? null, contextFiles: contextLabels(),
    linked: claimed,
    accountLink: accountLink ?? safeLink(c?.claim_url),
    payment, workspace, running: Boolean(engine), busy, notice: lastNotice, tier,
  };
}
function notify() { if (window && !window.isDestroyed()) window.webContents.send('state', publicState()); }
function send(channel: string, value?: unknown) { if (window && !window.isDestroyed()) window.webContents.send(channel, value); }
function showHome() { window.show(); notify(); send('home'); }
function showWorkspace() { if (engine) { notify(); send('workspace'); } }
/** After a task ends, read the wallet once to learn what it cost (streaming replies carry no final charge). */
async function settleCost() {
  const provider = resolveProvider(own);
  const tracker = costs;
  if (provider.kind !== 'publik' || !tracker.pending()) return;
  try {
    await new Promise(resolve => setTimeout(resolve, 400)); // let the charge post
    const response = await fetch(`${validateBaseURL(provider.baseURL)}/wallet`, { headers: { authorization: `Bearer ${provider.apiKey}` }, redirect: 'error', signal: AbortSignal.timeout(10000) });
    const body = await response.json().catch(() => ({})) as any;
    const balance = body.balance_micros ?? body.wallet?.balance_micros;
    if (!response.ok || typeof balance !== 'number' || !Number.isFinite(balance)) return;
    walletBalance = balance;
    if (meter) meter = { ...meter, balance: String(balance) };
    const snapshot = tracker.settle(balance);
    if (tracker === costs) { emit({ type: 'cost', ...snapshot }); notify(); }
  } catch { /* the cost line is a convenience; the balance refreshes on the next call */ }
}
function emit(event: EngineEvent | { type: 'approval'; id: string; tool: string; input: unknown; preview?: unknown; expiresInMs?: number } | { type: 'approval_expired'; id: string; afterMs: number }) {
  if (event.type === 'error') event = { ...event, message: cleanMessage(event.message) };
  if (event.type === 'settled') void settleCost();
  send('engine', event);
}
async function stopEngine() {
  for (const p of pending.values()) p.resolve(false);
  pending.clear(); alwaysAllow.clear();
  const oldEngine = engine; engine = undefined; engineInfo = null;
  await oldEngine?.stop();
  const oldGateway = gateway; gateway = undefined;
  await oldGateway?.close();
  notify();
}
async function refreshWallet() {
  const provider = resolveProvider(own);
  if (provider.kind !== 'publik') return publicState();
  const response = await fetch(`${validateBaseURL(provider.baseURL)}/wallet`, { headers: { authorization: `Bearer ${provider.apiKey}` }, redirect: 'error', signal: AbortSignal.timeout(15000) });
  const body = await response.json().catch(() => ({})) as any;
  if (!response.ok) throw new Error(typeof body.error?.message === 'string' ? body.error.message : 'Could not refresh your Publik balance.');
  const balance = body.balance_micros ?? body.wallet?.balance_micros;
  if (typeof balance === 'number' && Number.isFinite(balance)) walletBalance = balance;
  const balanceHeader = response.headers.get('x-publik-balance');
  if (balanceHeader) meter = { type: 'meter', balance: balanceHeader, charge: meter?.charge ?? null, reserved: null, usage: null, budget: null, reset: null };
  const state = body.claim_state ?? body.install?.claim_state;
  if (state === 'claimed') claimed = true;
  accountLink = safeLink(body.top_up_url ?? body.add_credit_url ?? body.wallet?.add_credit_url) ?? accountLink;
  payment = null;
  notify();
  return publicState();
}
/** The folder picker, plus a confirmation when a session is already open. Undefined when the person cancels. */
async function chooseFolder(): Promise<string | undefined> {
  const selected = process.env.PUBLIK_CODE_TEST_WORKSPACE && process.env.PUBLIK_CODE_TEST === '1'
    ? { canceled: false, filePaths: [process.env.PUBLIK_CODE_TEST_WORKSPACE] }
    : await dialog.showOpenDialog(window, { title: 'Open a project you trust', properties: ['openDirectory', 'createDirectory'] });
  if (selected.canceled || !selected.filePaths[0]) return undefined;
  if (engine) {
    const result = await dialog.showMessageBox(window, { type: 'question', message: 'Stop the current coding session and open another project?', buttons: ['Cancel', 'Open project'], defaultId: 0, cancelId: 0 });
    if (result.response !== 1) return undefined;
  }
  return selected.filePaths[0];
}
/** MCP servers start programs or reach out to services, so a project must be trusted explicitly, once, before any run for it. */
async function mcpForProject(folder: string): Promise<Record<string, Record<string, unknown>> | undefined> {
  const servers = mcp.resolve();
  const names = Object.keys(servers);
  if (!names.length) return undefined;
  if (!mcp.isTrusted(folder)) {
    const testAnswer = process.env.PUBLIK_CODE_TEST === '1' ? process.env.PUBLIK_CODE_TEST_MCP_TRUST : undefined;
    const yes = testAnswer ? testAnswer === 'yes' : (await dialog.showMessageBox(window, {
      type: 'warning', message: `Run ${names.length} MCP server${names.length === 1 ? '' : 's'} in this project?`,
      detail: `${names.map(n => mcp.describe(n)).join('\n')}\n\nMCP servers run programs or connect to services with your account's permissions, and start as soon as the project opens. Every tool call they offer still asks you first. Only trust servers you added yourself.`,
      buttons: ['Don\'t use MCP here', 'Trust this project'], defaultId: 0, cancelId: 0,
    })).response === 1;
    if (!yes) return undefined;
    mcp.trust(folder);
  }
  return servers;
}
async function launch(selectedTier: string, mode: 'continue' | 'new' = 'continue', folder?: string, which: { resumePath?: string; forkPath?: string } = {}) {
  if (busy) throw new Error('The coding engine is already starting.');
  if (!TIERS.includes(selectedTier as Tier)) throw new Error('Choose a valid Publik tier.');
  const provider = resolveProvider(own);
  if (provider.kind === 'needs_own_key') throw new Error('Connect Publik or your own API first.');
  let target = folder;
  if (!target) {
    if (choosing) return publicState(); // a second click while a dialog is open must not stack another one
    choosing = true;
    try { target = await chooseFolder(); } finally { choosing = false; }
    if (!target) return publicState();
  }
  const real = checkFolder(target); // before anything is stopped: a folder that cannot be opened leaves the current session alone
  busy = true; notify();
  try {
    await stopEngine();
    workspace = real;
    const mcpServers = await mcpForProject(workspace);
    mcpActive = mcpServers ? Object.keys(mcpServers) : [];
    tier = selectedTier as Tier;
    gateway = await startGateway({ baseURL: provider.baseURL, apiKey: provider.apiKey, publik: provider.kind === 'publik', onEvent: event => {
      if (event.type === 'meter') {
        meter = event;
        const c = costs.add({ balance: event.balance, charge: event.charge, reserved: event.reserved });
        emit({ type: 'cost', ...c });
      }
      else payment = { ...event, message: cleanMessage(event.message) };
      notify();
    } });
    engine = await startEngine({
      cwd: workspace, dataDir: app.getPath('userData'), gatewayURL: gateway.baseURL, gatewayToken: gateway.token,
      provider: provider.kind === 'own' ? 'own' : 'publik', model: provider.kind === 'own' ? own!.model : tier, session: mode, thinking, mcpServers, ...which,
      approve: request => {
        if (alwaysAllow.has(request.tool)) return Promise.resolve(true);
        return new Promise<boolean>(resolve => {
          const timer = setTimeout(() => { if (pending.delete(request.id)) { emit({ type: 'approval_expired', id: request.id, afterMs: APPROVAL_TIMEOUT_MS }); resolve(false); } }, APPROVAL_TIMEOUT_MS);
          pending.set(request.id, { tool: request.tool, resolve: ok => { clearTimeout(timer); resolve(ok); } });
          emit({ type: 'approval', ...request, preview: previewFor(request) });
        });
      },
      onEvent: emit,
    });
    lastNotice = null; pushRecent(workspace);
    costs = createCostTracker(); engineInfo = engine.info();
    send('history', engine.history());
    showWorkspace();
  } catch (error) { await stopEngine(); throw error; }
  finally { busy = false; notify(); }
  return publicState();
}
function register(channel: string, action: (...args: any[]) => any) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (event.sender !== window.webContents || event.senderFrame?.url !== homeURL) throw new Error('Untrusted sender.');
    try { return { ok: true, value: await action(...args) }; }
    catch (error) { return { ok: false, error: cleanMessage(error instanceof Error ? error.message : 'The action could not be completed.') }; }
  });
}
app.whenReady().then(async () => {
  // Sign in with publik before any window. PUBLIK_SELF_TEST=1 prints the self-test line here and exits.
  // ensureSignedIn() also starts usage counting (app_opened, then active_session every 30 minutes).
  const gate = await ensureSignedIn(gateUI);
  claimed = gate.wallet.claim_state === 'claimed';
  walletBalance = gate.wallet.balance_micros;
  accountLink = safeLink(gate.wallet.top_up_url);
  loadOwn(); loadRecent();
  mcp = createMcpStore({ dir: join(app.getPath('userData'), 'pi'), cipher: { available: () => safeStorage.isEncryptionAvailable(), encrypt: t => safeStorage.encryptString(t), decrypt: b => safeStorage.decryptString(b) } });
  window = new BrowserWindow({ width: 1240, height: 840, minWidth: 720, minHeight: 600, title: 'Publik Code', backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1c1e' : '#ffffff',
    // macOS: content runs under the title bar and the traffic lights sit inside it. Windows keeps its normal frame.
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 20, y: 18 } } : {}),
    webPreferences: { preload: join(root, 'dist/preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  gatePassed = true; gateWindow?.destroy(); // the app's window exists now, so closing the gate does not quit
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.on('close', event => { if (!quitting) { event.preventDefault(); app.quit(); } });
  register('state', publicState);
  register('provision', async (consent: boolean) => {
    if (consent !== true) throw new Error('Accept the Publik disclosure to continue.');
    if (engine) throw new Error('Stop the current workspace before changing API connections.');
    setChoice('publik');
    return publicState();
  });
  register('refresh', refreshWallet);
  register('save-own', async (data: any) => {
    if (engine) throw new Error('Stop the current workspace before changing API connections.');
    // An empty key keeps the saved one, so the base URL or model can change without pasting the key again.
    const apiKey = typeof data?.apiKey === 'string' && data.apiKey.trim() ? data.apiKey.trim() : own?.apiKey;
    if (!data || !apiKey || typeof data.model !== 'string' || !data.model.trim() || data.model.length > 200) throw new Error('Enter a key and a model ID.');
    const next = { baseURL: validateBaseURL(data.baseURL), apiKey, model: data.model.trim() };
    if (data.remember && !safeStorage.isEncryptionAvailable()) throw new Error('Secure storage is unavailable. Uncheck Remember to use this key for this session only.');
    own = next;
    setChoice('own_key');
    const { rmSync } = await import('node:fs');
    if (data.remember) writeFileSync(ownPath(), safeStorage.encryptString(JSON.stringify(own)), { mode: 0o600 });
    else rmSync(ownPath(), { force: true });
    return publicState();
  });
  register('use-publik', async () => {
    if (engine) throw new Error('Stop the current workspace before changing API connections.');
    own = null; setChoice('publik'); const { rmSync } = await import('node:fs'); rmSync(ownPath(), { force: true }); return publicState();
  });
  register('open-link', async (kind: string) => {
    const state = publicState();
    const url = kind === 'payment' ? state.payment?.url : kind === 'account' ? state.accountLink : kind === 'dashboard' ? 'https://publikhq.com/dashboard/api' : kind === 'source' ? 'https://github.com/VedSoni-dev/publikhqapicodingagent' : null;
    const link = safeLink(url, kind !== 'source' && (kind !== 'payment' || resolveProvider(own).kind === 'publik'));
    if (!link) throw new Error('No valid account link is available. Open your Publik dashboard.');
    await shell.openExternal(link);
  });
  register('launch', (selected: string, folder?: unknown) => {
    // Only a folder from the recent list can be named by the page; anything else goes through the system folder picker.
    if (folder !== undefined && (typeof folder !== 'string' || !recent.includes(folder))) throw new Error('Choose a project folder again.');
    return launch(selected, 'continue', folder as string | undefined);
  });
  register('new-chat', async () => { if (!workspace) throw new Error('Open a project first.'); return launch(tier, 'new', workspace); });
  register('prompt', async (text: unknown, images: unknown) => {
    if (!engine) throw new Error('Open a project first.');
    const attached = cleanImages(images);
    if (typeof text !== 'string' || (!text.trim() && !attached.length)) return publicState();
    payment = null; costs.begin(); notify();
    // The turn's outcome reaches the UI as engine events; a rejection here must not become an unhandled one.
    void engine.prompt(text.slice(0, 200_000) || 'What is in this image?', attached).catch(error => emit({ type: 'error', message: error instanceof Error ? error.message : 'The request failed.' }));
    return publicState();
  });
  register('abort', async () => { for (const p of pending.values()) p.resolve(false); pending.clear(); await engine?.abort(); return publicState(); });
  register('approve', async (id: unknown, ok: unknown, always: unknown) => {
    const entry = typeof id === 'string' ? pending.get(id) : undefined;
    if (!entry) return publicState();
    pending.delete(id as string);
    // "Allow for this session" covers later calls of the same tool until the workspace stops.
    if (ok === true && always === true) alwaysAllow.add(entry.tool);
    entry.resolve(ok === true);
    return publicState();
  });
  register('set-tier', async (next: unknown) => {
    if (!TIERS.includes(next as Tier)) throw new Error('Choose a valid Publik tier.');
    tier = next as Tier;
    if (engine && resolveProvider(own).kind === 'publik') await engine.setTier(tier);
    return publicState();
  });
  register('set-think', async (level: unknown) => {
    if (!THINK_LEVELS.includes(level as ThinkLevel)) throw new Error('Choose off, low or high.');
    thinking = level as ThinkLevel;
    engine?.setThinking(thinking);
    return publicState();
  });
  register('compact', async () => { if (!engine) throw new Error('Open a project first.'); return { compacted: await engine.compact() }; });
  register('set-name', async (name: unknown) => {
    if (!engine || typeof name !== 'string') throw new Error('Open a project first.');
    engine.setName(name); engineInfo = engine.info(); notify(); return publicState();
  });
  register('sessions', async () => {
    if (!workspace) throw new Error('Open a project first.');
    return { current: engine?.info().sessionPath ?? null, sessions: await listSessions(app.getPath('userData'), workspace) };
  });
  register('resume-session', async (path: unknown) => { if (!workspace || typeof path !== 'string') throw new Error('Open a project first.'); return launch(tier, 'continue', workspace, { resumePath: path }); });
  register('fork-session', async (path: unknown) => { if (!workspace || typeof path !== 'string') throw new Error('Open a project first.'); return launch(tier, 'new', workspace, { forkPath: path }); });
  register('rename-session', async (path: unknown, name: unknown) => {
    if (typeof path !== 'string' || typeof name !== 'string') throw new Error('Choose a session.');
    if (engine && engine.info().sessionPath === path) engine.setName(name); else await renameSession(app.getPath('userData'), path, name);
    if (engine) engineInfo = engine.info();
    notify();
  });
  const mcpView = () => ({ servers: mcp.list(), active: mcpActive, trusted: workspace ? mcp.isTrusted(workspace) : null, encryption: safeStorage.isEncryptionAvailable(), running: Boolean(engine) });
  register('mcp-list', async () => mcpView());
  register('mcp-save', async (input: any) => { mcp.save(input); return mcpView(); });
  register('mcp-remove', async (name: unknown) => { if (typeof name !== 'string') throw new Error('Choose a server.'); mcp.remove(name); return mcpView(); });
  register('mcp-toggle', async (name: unknown, enabled: unknown) => { if (typeof name !== 'string') throw new Error('Choose a server.'); mcp.setEnabled(name, enabled === true); return mcpView(); });
  register('mcp-untrust', async () => { if (workspace) mcp.untrust(workspace); return mcpView(); });
  register('home', showHome);
  register('resume', showWorkspace);
  register('stop', async () => { await stopEngine(); showHome(); return publicState(); });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ label: app.name, submenu: [{ role: 'about' as const }, { type: 'separator' as const }, { role: 'quit' as const }] }] : []),
    { label: 'File', submenu: [{ label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => send('settings') }, { label: 'Back to workspace', accelerator: 'CmdOrCtrl+Shift+O', click: showWorkspace }, { type: 'separator' }, { role: 'quit' }] },
    { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' },
  ]));
  void window.loadURL(homeURL);
});
app.on('before-quit', event => {
  if (quitting) return;
  event.preventDefault(); quitting = true;
  void stopEngine().finally(() => app.quit());
});
app.on('window-all-closed', () => app.quit());
