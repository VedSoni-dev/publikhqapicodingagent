/** Capture every screen and state of the app, light and dark, with scripted local servers (no live model calls,
 *  nothing leaves this machine, no real Publik key).
 *
 *   npx tsx scripts/capture-design.ts                 # writes DESIGN_OUT (default artifacts/design-shots/after)
 *   DESIGN_MODE=before DESIGN_OUT=… npx tsx scripts/capture-design.ts   # same flow against an older build (a few steps differ)
 *
 * A stand-in for publikhq.com serves the wallet and a scripted chat model; states that need a failing network
 * (offline, gateway down, out of credit) are put on screen by sending the same events the main process sends.
 */
import { _electron as electron, expect, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const BEFORE = process.env.DESIGN_MODE === 'before';
const out = resolve(process.env.DESIGN_OUT ?? 'artifacts/design-shots/after');
await mkdir(out, { recursive: true });
const temp = await realpath(await mkdtemp(join(tmpdir(), 'publik-design-')));
const workspace = join(temp, 'todo-app');
await mkdir(join(workspace, 'src'), { recursive: true });
await writeFile(join(workspace, 'AGENTS.md'), 'Keep answers short.\n');
await writeFile(join(workspace, 'package.json'), JSON.stringify({ name: 'todo-app', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
const greetSource = [
  '// Greetings used across the todo app.',
  "import { titleCase } from './text.js';",
  '',
  'export function greet(name) {',
  "  const clean = titleCase(String(name ?? '').trim());",
  "  if (!clean) return 'Hi there';",
  "  return 'Hi ' + clean;",
  '}',
  '',
  'export function farewell(name) {',
  "  return 'Bye ' + titleCase(name);",
  '}',
  '',
].join('\n');
await writeFile(join(workspace, 'src', 'greet.js'), greetSource);

// ---- scripted model + stand-in for publikhq.com ----
const chunk = (delta: unknown, finish: string | null = null) => `data: ${JSON.stringify({ id: 's', object: 'chat.completion.chunk', created: 0, model: 'publik-balanced', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const reason = (text: string) => chunk({ role: 'assistant', reasoning_content: text });
const call = (id: string, name: string, args: unknown, thinking?: string) => (thinking ? reason(thinking) : '') + chunk({ role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }) + chunk({}, 'tool_calls');
const say = (text: string) => chunk({ role: 'assistant', content: text }) + chunk({}, 'stop');
const script: Array<string | { delay: number; body: string }> = [];
let balance = 4_250_000;
let gateOpen = true; // the sign-in gate only asks how to pay when the wallet is empty
const readBody = async (req: any) => { let raw = ''; for await (const c of req) raw += c; try { return JSON.parse(raw || '{}'); } catch { return {}; } };
const publik = createServer(async (req, res) => {
  await readBody(req);
  if (req.url === '/api/v1/chat/completions') {
    const next = script.shift() ?? say('Done.');
    const body = typeof next === 'string' ? next : next.body;
    if (typeof next !== 'string') await new Promise(r => setTimeout(r, next.delay));
    res.writeHead(200, { 'content-type': 'text/event-stream', 'x-publik-balance': String(balance - 2000), 'x-publik-reserved-micros': '2000' });
    balance -= 3800;
    return res.end(body + 'data: [DONE]\n\n');
  }
  res.setHeader('content-type', 'application/json');
  if (req.url === '/api/v1/installs') { res.writeHead(201); return res.end(JSON.stringify({ key: 'pk_design_not_real', install_id: '33333333-3333-4333-8333-333333333333', claim_url: 'http://127.0.0.1/claim' })); }
  if (req.url === '/api/v1/wallet') { res.writeHead(200); return res.end(JSON.stringify({ claim_state: 'claimed', claim_url: null, account: { handle: 'design' }, plan: { kind: 'none', label: null }, balance_micros: gateOpen ? 0 : balance, top_up_url: 'http://127.0.0.1/wallet', linked_at: '2026-12-01T00:00:00Z' })); }
  if (req.url === '/api/v1/telemetry') { res.writeHead(204); return res.end(); }
  res.writeHead(404); res.end('{}');
});
await new Promise<void>(r => publik.listen(0, '127.0.0.1', r));
const upstream = createServer((_req, res) => { res.writeHead(200); res.end('{}'); });
await new Promise<void>(r => upstream.listen(0, '127.0.0.1', r));

const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));
for (const k of ['ELECTRON_RUN_AS_NODE', 'PUBLIK_API_KEY', 'PUBLIK_SELF_TEST', 'DO_NOT_TRACK', 'PUBLIK_TELEMETRY']) delete env[k];
env.PUBLIK_ORIGIN = `http://127.0.0.1:${(publik.address() as any).port}`; env.PUBLIK_APP_TOKEN = 'pat_design_not_real';
env.HOME = temp; env.XDG_CONFIG_HOME = join(temp, '.config'); env.LOCALAPPDATA = join(temp, 'AppData');
env.PUBLIK_CODE_TEST = '1'; env.PUBLIK_CODE_TEST_WORKSPACE = workspace;

const W = 1280, H = 820;
const pause = (ms: number) => new Promise(r => setTimeout(r, ms));
let app: ElectronApplication | undefined;
let page: Page;
let count = 0;
/** Screenshot the current state in light and dark. */
async function shoot(name: string, opts: { fullPage?: boolean } = {}) {
  count++;
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await pause(220);
    for (let attempt = 0; ; attempt++) { // an occasional capture stalls on a window nobody is looking at; retry it
      try { await page.screenshot({ path: join(out, `${String(count).padStart(2, '0')}-${name}-${scheme}.png`), timeout: 10000, ...opts }); break; }
      catch (error) { if (attempt >= 3) throw error; await pause(500); }
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
}
const sendMain = (channel: string, value: unknown) => app!.evaluate(({ BrowserWindow }, [c, v]) => BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.webContents.getURL().includes('index.html'))?.webContents.send(c as string, v), [channel, value] as const);
const send = async (text: string) => { await page.getByLabel('Message').fill(text); await page.getByRole('button', { name: 'Send' }).click(); };
const baseState = () => page.evaluate(() => (window as any).publik.state());

try {
  app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'profile')}`], env });
  const gate = await app.firstWindow();
  await expect(gate.getByRole('heading', { name: 'Choose how to pay for AI' })).toBeVisible({ timeout: 20000 });
  const opened = app.waitForEvent('window');
  await gate.getByRole('link', { name: 'Use my own key' }).click({ noWaitAfter: true });
  page = await opened;
  gateOpen = false;
  await app.evaluate(({ BrowserWindow }, [w, h]) => { for (const win of BrowserWindow.getAllWindows()) if (win.webContents.getURL().includes('index.html')) win.setContentSize(w, h); }, [W, H]);
  await page.waitForLoadState('domcontentloaded');
  await expect(page.locator('#home')).toBeVisible();
  await pause(500);
  await shoot('home-first-run');

  // Loading: the engine is starting.
  await sendMain('state', { ...(await baseState()), busy: true });
  await pause(200);
  await shoot('home-loading');
  await sendMain('state', { ...(await baseState()), busy: false });

  await page.getByRole('button', { name: 'Your own API key' }).click();
  await shoot('home-own-key');
  await page.getByLabel('API base URL').fill(`http://127.0.0.1:${(upstream.address() as any).port}/v1`);
  await page.getByLabel('API key', { exact: true }).fill('design-not-a-real-key');
  await page.getByLabel('Model ID', { exact: true }).fill('local-model');
  await page.getByLabel('Remember securely on this computer').uncheck();
  await page.getByRole('button', { name: 'Save connection' }).click();
  await expect(page.getByText('Your API connected')).toBeVisible();
  await pause(300);
  await shoot('home-own-key-connected');

  await page.getByRole('button', { name: 'Publik balance', exact: true }).click();
  await page.getByRole('button', { name: 'Use Publik instead' }).click();
  await expect(page.getByText('Publik connected', { exact: true })).toBeVisible();
  await pause(300);
  await shoot('home-publik-connected');

  // Settings (MCP tools).
  if (BEFORE) {
    await page.locator('#mcp-card').scrollIntoViewIfNeeded();
    await shoot('settings-mcp', { fullPage: true });
    await page.evaluate(() => window.scrollTo(0, 0));
  } else {
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.locator('#mcp-name').fill('filesystem');
    await pause(200);
    await shoot('settings-mcp');
    await page.getByRole('button', { name: 'Done' }).click();
  }

  // Open the project.
  await page.getByRole('button', { name: 'Choose a project folder' }).click();
  await expect(page.locator('#workspace')).toBeVisible({ timeout: 30000 });
  await pause(600);
  await shoot('workspace-empty');
  if (process.platform === 'darwin') { // the real window, with the traffic lights (page screenshots leave the title bar out); skipped if the OS will not capture it
    try {
      const id = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('index.html'))?.getMediaSourceId());
      if (id) execFileSync('screencapture', ['-x', '-o', '-l', id.split(':')[1], join(out, 'native-window-mac.png')]);
    } catch (error) { console.log('native window capture skipped:', String(error).split('\n')[0]); }
  }

  // One long task: thinking, a read, an edit, a new file, a risky command, then a summary.
  const testFile = Array.from({ length: 46 }, (_, i) => i === 0 ? "import test from 'node:test';" : i === 1 ? "import assert from 'node:assert/strict';" : i === 2 ? "import { greet, farewell } from './greet.js';" : i % 5 === 3 ? `test('greet case ${i}', () => assert.equal(greet('person ${i}'), 'Hello, Person ${i}!'));` : i % 5 === 4 ? `test('farewell case ${i}', () => assert.equal(farewell('person ${i}'), 'Goodbye, Person ${i}!'));` : '').join('\n') + '\n';
  script.push(
    call('c1', 'read', { path: 'src/greet.js' }, 'The greeting is built from string concatenation and has no punctuation. A template literal reads better, and farewell should match it.'),
    call('c2', 'edit', { path: 'src/greet.js', edits: [
      { oldText: "  if (!clean) return 'Hi there';\n  return 'Hi ' + clean;", newText: "  if (!clean) return 'Hello there!';\n  return `Hello, ${clean}!`;" },
      { oldText: "  return 'Bye ' + titleCase(name);", newText: '  return `Goodbye, ${titleCase(name)}!`;' },
    ] }),
    call('c3', 'write', { path: 'src/greet.test.js', content: testFile }),
    call('c4', 'bash', { command: 'rm -rf ./build && npm test' }),
    say('Both greetings now use template literals with punctuation.\n\nI added `src/greet.test.js` with 18 cases. I skipped the command that deletes `./build`, so the tests have not run. Run them with:\n\n```sh\nnpm test\n```'),
  );
  await page.getByLabel('Message').fill('/think high');
  await page.getByLabel('Message').press('Enter');
  await send('Make the greetings friendlier, add tests, and clean the build folder.');
  await expect(page.getByText('Apply this edit?')).toBeVisible({ timeout: 30000 });
  await pause(500);
  await shoot('approval-edit');
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.getByText('Write this file?')).toBeVisible({ timeout: 30000 });
  await pause(400);
  await shoot('approval-write-long');
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.getByText('Run this command?')).toBeVisible({ timeout: 30000 });
  await pause(400);
  await shoot('approval-bash-risky');
  await page.getByRole('button', { name: 'Decline', exact: true }).click();
  await expect(page.getByText('I skipped the command that deletes')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('#abort')).toBeHidden();
  await expect(page.locator('.turn-cost')).toBeVisible({ timeout: 15000 });
  await pause(600);
  await shoot('transcript-finished');
  await page.locator('details.thinking summary').first().click();
  await pause(200);
  await shoot('transcript-thinking-open');

  // Chats: name this one, start two more.
  await page.getByLabel('Message').fill('/name Friendlier greetings');
  await page.getByLabel('Message').press('Enter'); await page.getByLabel('Message').press('Enter');
  await expect(page.locator('#ws-name')).toHaveText('Friendlier greetings');
  await page.getByRole('button', { name: 'New chat' }).click();
  await expect(page.locator('#log .msg')).toHaveCount(0);
  script.push(say('This is a small todo app. `src/greet.js` holds the greeting helpers and `AGENTS.md` asks for short answers.'));
  await send('Give me a short tour of this project.');
  await expect(page.getByText('This is a small todo app.')).toBeVisible({ timeout: 30000 });
  await page.getByLabel('Message').fill('/name Project tour');
  await page.getByLabel('Message').press('Enter'); await page.getByLabel('Message').press('Enter');
  await expect(page.locator('#ws-name')).toHaveText('Project tour');
  await page.getByRole('button', { name: 'New chat' }).click();
  if (BEFORE) { await page.getByRole('button', { name: 'Chats' }).click(); }
  await expect(page.locator('#sessions-list .session')).toHaveCount(2, { timeout: 15000 });
  if (!BEFORE) await page.locator('#sessions-list .session').nth(1).hover(); // reveals the row's fork and rename buttons
  await pause(400);
  await shoot('chats');
  if (BEFORE) await page.getByRole('button', { name: 'Close', exact: true }).click();

  // Working: a slow reply.
  script.push({ delay: 3500, body: say('Almost there.') });
  await send('Is there a lint script?');
  await expect(page.locator('#abort')).toBeVisible();
  await pause(900);
  await shoot('working');
  await expect(page.getByText('Almost there.')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('#abort')).toBeHidden();
  await pause(500);

  // Failure states.
  const gatewayDown = 'The model connection failed or was interrupted. Try again.';
  await sendMain('engine', { type: 'error', message: `503 Service Unavailable. ${gatewayDown}` });
  await pause(300);
  await shoot('state-gateway-down');
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await sendMain('engine', { type: 'error', message: 'fetch failed' });
  await pause(300);
  await shoot('state-offline');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await sendMain('state', { ...(await baseState()), payment: { message: 'Your Publik balance is $0.00. Add credit to keep going.', url: 'https://publikhq.com/dashboard/billing' } });
  await pause(300);
  await shoot('state-out-of-credit');
  await sendMain('state', { ...(await baseState()), payment: null });
  if (!BEFORE) {
    await sendMain('engine', { type: 'approval', id: 'timeout-1', tool: 'bash', input: { command: 'npm install left-pad' } });
    await sendMain('engine', { type: 'approval_expired', id: 'timeout-1', afterMs: 900000 });
    await pause(300);
    await shoot('state-approval-timeout');
  }

  // Narrow window.
  await app.evaluate(({ BrowserWindow }) => { for (const win of BrowserWindow.getAllWindows()) if (win.webContents.getURL().includes('index.html')) win.setSize(760, 850); });
  await pause(500);
  await shoot('workspace-narrow');
  await app.evaluate(({ BrowserWindow }, [w, h]) => { for (const win of BrowserWindow.getAllWindows()) if (win.webContents.getURL().includes('index.html')) win.setContentSize(w, h); }, [W, H]);

  // Back on the first screen: recent projects, then a project that has moved.
  await page.getByRole('button', { name: 'Close project' }).click();
  await expect(page.locator('#home')).toBeVisible();
  await pause(400);
  if (!BEFORE) {
    await shoot('home-recent-projects');
    await rename(workspace, `${workspace}-moved`);
    await page.getByRole('button', { name: /Open todo-app/ }).click();
    await expect(page.locator('#error')).toBeVisible();
    await pause(300);
    await shoot('home-no-folder-access');
    await rename(`${workspace}-moved`, workspace);
  }
  console.log(`Captured ${count} states (light and dark) in ${out}`);
} finally {
  await app?.close().catch(() => {});
  publik.closeAllConnections(); publik.close(); upstream.closeAllConnections(); upstream.close();
  await rm(temp, { recursive: true, force: true });
}
