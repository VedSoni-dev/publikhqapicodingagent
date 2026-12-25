/** Electron end-to-end smoke with a scripted local model and a local stand-in for publikhq.com (no paid calls,
 *  nothing leaves the machine): Sign in with publik → "Use my own key", onboarding, own-key
 *  connection, Pi workspace, an approved edit that lands on disk, a declined command, shutdown. */
import { _electron as electron, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtemp, rm, mkdir, realpath, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const temp = await realpath(await mkdtemp(join(tmpdir(), 'publik-code-desktop-')));
const workspace = join(temp, 'project');
await mkdir(workspace);
await writeFile(join(workspace, 'greet.js'), "export const greet = name => 'Hi ' + name;\n");

const chunk = (delta: unknown, finish: string | null = null) => `data: ${JSON.stringify({ id: 's', object: 'chat.completion.chunk', created: 0, model: 'local-model', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const call = (id: string, name: string, args: unknown) => chunk({ role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }) + chunk({}, 'tool_calls');
const say = (text: string) => chunk({ role: 'assistant', content: text }) + chunk({}, 'stop');
const script = [
  call('c1', 'read', { path: 'greet.js' }),
  call('c2', 'edit', { path: 'greet.js', edits: [{ oldText: "'Hi ' + name", newText: '`Hello, ${name}!`' }] }),
  call('c3', 'bash', { command: 'rm -rf ./node_modules' }),
  say('Updated greet.js to use a template literal. I skipped the cleanup command.'),
];
let calls = 0;
const upstream = createServer(async (req, res) => {
  for await (const _ of req) { /* drain */ }
  calls++;
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end((script.shift() ?? say('ok')) + 'data: [DONE]\n\n');
});
await new Promise<void>(r => upstream.listen(0, '127.0.0.1', r));
const port = (upstream.address() as any).port;

// Stand-in for publikhq.com: an already-claimed account with no plan, so the gate asks how to pay for AI.
const publik = createServer(async (req, res) => {
  for await (const _ of req) { /* drain */ }
  res.setHeader('content-type', 'application/json');
  if (req.url === '/api/v1/installs') { res.writeHead(201); return res.end(JSON.stringify({ key: 'pk_desktop_not_real', install_id: '33333333-3333-4333-8333-333333333333', claim_url: 'http://127.0.0.1/claim' })); }
  if (req.url === '/api/v1/wallet') { res.writeHead(200); return res.end(JSON.stringify({ claim_state: 'claimed', claim_url: null, account: { handle: 'smoke' }, plan: { kind: 'none', label: null }, balance_micros: 0, top_up_url: 'http://127.0.0.1/wallet', linked_at: null })); }
  if (req.url === '/api/v1/telemetry') { res.writeHead(204); return res.end(); }
  res.writeHead(404); res.end('{}');
});
await new Promise<void>(r => publik.listen(0, '127.0.0.1', r));

const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));
for (const k of ['ELECTRON_RUN_AS_NODE', 'PUBLIK_API_KEY', 'PUBLIK_SELF_TEST', 'DO_NOT_TRACK', 'PUBLIK_TELEMETRY']) delete env[k];
env.PUBLIK_ORIGIN = `http://127.0.0.1:${(publik.address() as any).port}`; env.PUBLIK_APP_TOKEN = 'pat_desktop_smoke_not_real';
// Isolate from any real Publik credential file on this machine (it lives under $HOME).
env.HOME = temp; env.XDG_CONFIG_HOME = join(temp, '.config'); env.LOCALAPPDATA = join(temp, 'AppData');
env.PUBLIK_CODE_TEST = '1';
env.PUBLIK_CODE_TEST_WORKSPACE = workspace;
const executablePath = process.env.PUBLIK_CODE_PACKAGED_EXECUTABLE;
const app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: [...(executablePath ? [] : ['.']), `--user-data-dir=${join(temp, 'profile')}`], env });
try {
  const gate = await app.firstWindow();
  await expect(gate.getByRole('heading', { name: 'Choose how to pay for AI' })).toBeVisible({ timeout: 15000 });
  await gate.getByRole('link', { name: 'Use my own key' }).click({ noWaitAfter: true });
  const page = await app.waitForEvent('window');
  await expect(page.getByRole('heading', { name: 'Make something worth shipping.' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose a project folder' })).toBeDisabled();
  await page.getByRole('button', { name: 'Your own API key' }).click();
  await page.getByLabel('API base URL').fill(`http://127.0.0.1:${port}/v1`);
  await page.getByLabel('API key', { exact: true }).fill('test-only-not-a-real-key');
  await page.getByLabel('Model ID', { exact: true }).fill('local-model');
  await page.getByLabel('Remember securely on this computer').uncheck();
  await page.getByRole('button', { name: 'Save connection' }).click();
  await expect(page.getByText('Your API connected')).toBeVisible();
  await expect(page.locator('#own-saved')).toContainText('Saved. Using local-model');
  const exposed = await page.evaluate(async () => JSON.stringify(await (window as any).publik.state()));
  if (exposed.includes('test-only-not-a-real-key')) throw new Error('A saved key leaked into renderer state');
  await page.getByRole('button', { name: 'Choose a project folder' }).click();
  await expect(page.locator('#workspace')).toBeVisible({ timeout: 30000 });
  await page.getByLabel('Message').fill('Make greet friendlier.');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Apply this edit?')).toBeVisible({ timeout: 30000 });
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.getByText('Run this command?')).toBeVisible({ timeout: 30000 });
  await page.getByRole('button', { name: 'Decline', exact: true }).click();
  await expect(page.getByText('I skipped the cleanup command.')).toBeVisible({ timeout: 30000 });
  const after = await readFile(join(workspace, 'greet.js'), 'utf8');
  if (!after.includes('`Hello, ${name}!`')) throw new Error(`Approved edit did not land: ${after}`);
  if (calls !== 4) throw new Error(`Expected 4 model calls, saw ${calls}`);
  await mkdir('artifacts', { recursive: true });
  await page.screenshot({ path: resolve('artifacts/desktop-workspace.png') });
  await expect(page.locator('#abort')).toBeHidden(); // the turn settled: no stuck Stop button
  await page.getByRole('button', { name: 'Close project' }).click();
  await expect(page.locator('#home')).toBeVisible();
  await expect(page.locator('#running-actions')).toBeHidden();
  await page.getByRole('button', { name: 'Publik balance', exact: true }).click();
  await page.getByRole('button', { name: 'Use Publik instead' }).click();
  await expect(page.getByText('Publik connected', { exact: true })).toBeVisible();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 850));
  await page.screenshot({ path: resolve('artifacts/desktop-narrow.png'), fullPage: true });
  console.log('PASS: sign-in gate, onboarding, own-key connect, Pi workspace, approved edit applied, declined command blocked, close, provider switch, key redaction.');
} finally {
  await app.close();
  upstream.closeAllConnections(); upstream.close();
  publik.closeAllConnections(); publik.close();
  await rm(temp, { recursive: true, force: true });
}
