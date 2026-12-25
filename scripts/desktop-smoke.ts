/** Electron end-to-end smoke with a scripted local model and a local stand-in for publikhq.com (no paid calls,
 *  nothing leaves the machine): Sign in with publik → "Use my own key", onboarding, own-key
 *  connection, Pi workspace, an approved edit that lands on disk, a declined command, shutdown. */
import { _electron as electron, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtemp, rm, mkdir, realpath, writeFile, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const temp = await realpath(await mkdtemp(join(tmpdir(), 'publik-code-desktop-')));
const workspace = join(temp, 'project');
await mkdir(workspace);
await writeFile(join(workspace, 'greet.js'), "export const greet = name => 'Hi ' + name;\n");
await writeFile(join(workspace, 'AGENTS.md'), 'Keep answers short.\n');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const chunk = (delta: unknown, finish: string | null = null) => `data: ${JSON.stringify({ id: 's', object: 'chat.completion.chunk', created: 0, model: 'local-model', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const call = (id: string, name: string, args: unknown) => chunk({ role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }) + chunk({}, 'tool_calls');
const say = (text: string) => chunk({ role: 'assistant', content: text }) + chunk({}, 'stop');
const thinkReply = (reasoning: string, text: string) => chunk({ role: 'assistant', reasoning_content: reasoning }) + chunk({ content: text }) + chunk({}, 'stop');
const bodies: any[] = [];
const script: string[] = [
  call('c1', 'read', { path: 'greet.js' }),
  call('c2', 'edit', { path: 'greet.js', edits: [{ oldText: "'Hi ' + name", newText: '`Hello, ${name}!`' }] }),
  call('c3', 'bash', { command: 'rm -rf ./node_modules' }),
  say('Updated greet.js to use a template literal. I skipped the cleanup command.'),
];
let calls = 0;
const publikCalls: any[] = [];
let standInBalance = 50000;
const readBody = async (req: any) => { let raw = ''; for await (const c of req) raw += c; try { return JSON.parse(raw || '{}'); } catch { return {}; } };
const upstream = createServer(async (req, res) => {
  bodies.push(await readBody(req));
  calls++;
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end((script.shift() ?? say('ok')) + 'data: [DONE]\n\n');
});
await new Promise<void>(r => upstream.listen(0, '127.0.0.1', r));
const port = (upstream.address() as any).port;

// Stand-in for publikhq.com: an already-claimed account with no plan, so the gate asks how to pay for AI.
const publik = createServer(async (req, res) => {
  const body = await readBody(req);
  if (req.url === '/api/v1/chat/completions') { // the Publik provider path: a priced reply, like the real gateway
    publikCalls.push(body);
    // Like the live API when streaming: the balance header is after a hold, no final charge is sent; the wallet shows the real balance afterwards.
    res.writeHead(200, { 'content-type': 'text/event-stream', 'x-publik-balance': String(standInBalance - 2000), 'x-publik-reserved-micros': '2000' });
    standInBalance -= 1500;
    return res.end(say('Priced answer.') + 'data: [DONE]\n\n');
  }
  res.setHeader('content-type', 'application/json');
  if (req.url === '/api/v1/installs') { res.writeHead(201); return res.end(JSON.stringify({ key: 'pk_desktop_not_real', install_id: '33333333-3333-4333-8333-333333333333', claim_url: 'http://127.0.0.1/claim' })); }
  if (req.url === '/api/v1/wallet') { res.writeHead(200); return res.end(JSON.stringify({ claim_state: 'claimed', claim_url: null, account: { handle: 'smoke' }, plan: { kind: 'none', label: null }, balance_micros: standInBalance === 50000 ? 0 : standInBalance, top_up_url: 'http://127.0.0.1/wallet', linked_at: null })); }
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
env.PUBLIK_CODE_TEST_MCP_TRUST = 'yes'; // answers the per-project MCP trust prompt in test mode only
env.PUBLIK_CODE_APPROVAL_TIMEOUT_MS = '6000'; // an unanswered approval is declined after this long (test mode only)
const executablePath = process.env.PUBLIK_CODE_PACKAGED_EXECUTABLE;
const app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: [...(executablePath ? [] : ['.']), `--user-data-dir=${join(temp, 'profile')}`], env });
app.process().stderr?.on('data', d => { if (process.env.SMOKE_APP_LOG) process.stderr.write(`[app] ${d}`); });
app.process().stdout?.on('data', d => { if (process.env.SMOKE_APP_LOG) process.stderr.write(`[app] ${d}`); });
try {
  const gate = await app.firstWindow();
  await expect(gate.getByRole('heading', { name: 'Choose how to pay for AI' })).toBeVisible({ timeout: 15000 });
  const windowOpened = app.waitForEvent('window'); // listen before the click: the window can open immediately
  await gate.getByRole('link', { name: 'Use my own key' }).click({ noWaitAfter: true });
  const page = await windowOpened;
  await expect(page.getByRole('heading', { name: 'Publik Code', level: 1 })).toBeVisible();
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
  await expect(page.locator('#ws-context')).toContainText('AGENTS.md'); // Pi loaded the project's context file
  const send = async (text: string) => { await page.getByLabel('Message').fill(text); await page.getByRole('button', { name: 'Send' }).click(); };

  // Think control: the slash menu sets High, the request carries reasoning_effort, and thinking renders as a collapsed block.
  await page.getByLabel('Message').fill('/think hi');
  await expect(page.locator('#slash-menu li')).toHaveCount(1);
  await page.getByLabel('Message').press('Enter');
  await expect(page.locator('#ws-think')).toHaveValue('high');
  script.push(thinkReply('Let me weigh this.', 'Answer after thinking.'));
  await send('Why is greet friendlier?');
  await expect(page.getByText('Answer after thinking.')).toBeVisible({ timeout: 30000 });
  const block = page.locator('details.thinking');
  await expect(block).toHaveCount(1);
  await expect(block.locator('.body')).toBeHidden(); // collapsed until opened
  await block.locator('summary').click();
  await expect(block.locator('.body')).toHaveText('Let me weigh this.');
  if (bodies.at(-1).reasoning_effort !== 'high') throw new Error('Think High did not reach the model request');
  await page.locator('#ws-think').selectOption('off');
  script.push(say('Short answer.'));
  await send('And without thinking?');
  await expect(page.getByText('Short answer.')).toBeVisible({ timeout: 30000 });
  if (bodies.at(-1).reasoning_effort !== undefined) throw new Error('Think Off still sent a reasoning effort: ' + JSON.stringify(bodies.at(-1).reasoning_effort) + JSON.stringify(Object.keys(bodies.at(-1))));

  // Images: the file picker, then a paste, each sent as an image_url part.
  await page.setInputFiles('#file', { name: 'shot.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.locator('#attachments img')).toHaveCount(1);
  script.push(say('I see a tiny image.'));
  await send('What is in this screenshot?');
  await expect(page.getByText('I see a tiny image.')).toBeVisible({ timeout: 30000 });
  const sentImage = JSON.stringify(bodies.at(-1).messages.at(-1).content);
  if (!sentImage.includes('"image_url"') || !sentImage.includes('data:image/jpeg;base64,')) throw new Error('The screenshot was not sent as an image input');
  await page.getByLabel('Message').evaluate((box, b64) => {
    const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const data = new DataTransfer(); data.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }));
    box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, PNG.toString('base64'));
  await expect(page.locator('#attachments img')).toHaveCount(1);
  await page.getByRole('button', { name: 'Remove image 1' }).click();
  await expect(page.locator('#attachments')).toBeHidden();

  // Sessions: name, list, rename, new chat, resume, fork.
  await page.getByLabel('Message').fill('/name Smoke chat');
  await page.getByLabel('Message').press('Enter'); // the menu offers "/name <text>" and fills it in
  await page.getByLabel('Message').press('Enter'); // then the typed command runs
  await expect(page.locator('#ws-name')).toHaveText('Smoke chat');
  await expect(page.locator('#sessions-list .session')).toHaveCount(1); // the sidebar lists saved chats without opening anything
  await page.getByRole('button', { name: 'Rename' }).click();
  await page.getByLabel('Chat name').fill('Renamed smoke');
  await page.getByLabel('Chat name').press('Enter');
  await expect(page.locator('#sessions-list .title')).toHaveText('Renamed smoke');
  await page.getByRole('button', { name: 'New chat' }).click();
  await expect(page.locator('#log .msg')).toHaveCount(0);
  await expect(page.locator('#sessions-list .session')).toHaveCount(1); // the empty new chat is not saved yet
  await page.getByRole('button', { name: 'Resume' }).click();
  await expect(page.getByText('Answer after thinking.')).toBeVisible({ timeout: 30000 });
  await page.getByRole('button', { name: 'Fork' }).click();
  await expect(page.getByText('Answer after thinking.')).toBeVisible({ timeout: 30000 });
  script.push(say('Forked reply.'));
  await send('Continue in the fork.');
  await expect(page.getByText('Forked reply.')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('#sessions-list .session')).toHaveCount(2);
  await expect(page.locator('#sessions-list')).toContainText('fork');

  // Slash commands: /compact on a short chat says so; /model is a no-op for an own API.
  await page.getByLabel('Message').fill('/compact');
  await page.getByLabel('Message').press('Enter');
  await expect(page.getByText('Nothing to compact yet: the chat is still short.')).toBeVisible({ timeout: 30000 });
  await expect(page.getByText('Conversation compacted.')).toHaveCount(0);
  // MCP: add a local server in Settings (its secret goes in encrypted), trust the project, and its tool runs behind the approval gate.
  await page.getByRole('button', { name: 'Settings' }).click(); // the sheet opens over the workspace
  await page.locator('#mcp-name').fill('fake');
  await page.locator('#mcp-command').fill(process.execPath);
  await page.locator('#mcp-args').fill(resolve('test/fixtures/mcp-echo.mjs'));
  await page.locator('#mcp-env').fill('FAKE_SECRET=hunter2');
  await page.getByRole('button', { name: 'Save server' }).click();
  // Secure storage can be missing (an unsigned packaged app with an isolated HOME has no keychain). The app must then refuse to save secrets.
  const secure = await page.locator('#mcp-note').isHidden();
  if (secure) {
    await expect(page.locator('#mcp-list')).toContainText('Secrets stored: env FAKE_SECRET');
  } else {
    await expect(page.locator('#error')).toContainText('Secure storage is unavailable');
    await page.locator('#mcp-env').fill('');
    await page.getByRole('button', { name: 'Save server' }).click();
    await expect(page.locator('#mcp-list')).toContainText('fake');
  }
  await expect(page.locator('#mcp-list')).not.toContainText('hunter2');
  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'New chat' }).click(); // reopens the project with the server (trust is auto-answered in test mode)
  await expect(page.locator('#log .msg')).toHaveCount(0);
  script.push(call('m1', 'mcp__fake__echo', { text: 'ping' }), say('The server said hello.'));
  await send('Use the fake server.');
  await expect(page.getByText('Allow mcp__fake__echo?')).toBeVisible({ timeout: 60000 });
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.getByText('The server said hello.')).toBeVisible({ timeout: 30000 });
  await expect(page.getByText(secure ? /echo: ping \(secret arrived\)/ : /echo: ping \(secret missing\)/)).toBeAttached();
  // Keyboard: Return and Esc answer an approval only from the card, never from the composer; an unanswered card times out.
  script.push(call('k1', 'bash', { command: 'echo declined-by-escape' }), say('Skipped it.'));
  await send('Run the first echo.');
  const card = page.locator('.approve');
  await expect(card).toBeVisible({ timeout: 30000 });
  await expect(card).toContainText('Run this command?');
  await page.waitForTimeout(700);
  await page.getByLabel('Message').focus();
  await page.keyboard.press('Enter'); // the composer is empty: nothing is sent, and the card is not answered
  await page.keyboard.press('Escape');
  await expect(card).toBeVisible();
  await card.focus();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Skipped it.')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.tool.bash .state').last()).toHaveText('declined');
  script.push(call('k2', 'bash', { command: 'echo allowed-by-return' }), say('Ran it.'));
  await send('Run the second echo.');
  await expect(card).toBeVisible({ timeout: 30000 });
  await page.waitForTimeout(700);
  await card.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Ran it.')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.tool.bash').last()).toContainText('allowed-by-return');
  script.push(call('k3', 'bash', { command: 'echo never-runs' }), say('Gave up waiting.'));
  await send('Run the third echo and then wait.');
  await expect(page.getByText('Timed out waiting for you.')).toBeVisible({ timeout: 30000 }); // declined by the timeout, not by a click
  await expect(page.getByText('Gave up waiting.')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.tool.bash').last().locator('.output')).toContainText('declined');
  const userData = join(temp, 'profile', 'pi');
  for (const name of await readdir(userData)) if (/^mcp/.test(name) && (await readFile(join(userData, name), 'utf8').catch(() => '')).includes('hunter2')) throw new Error(`${name} holds a plaintext secret`);

  await page.getByRole('button', { name: 'Close project' }).click();
  await expect(page.locator('#home')).toBeVisible();
  await expect(page.locator('#running-actions')).toBeHidden();
  await page.getByRole('button', { name: 'Publik balance', exact: true }).click();
  await page.getByRole('button', { name: 'Use Publik instead' }).click();
  await expect(page.getByText('Publik connected', { exact: true })).toBeVisible();
  // Per-task cost: with Publik as the provider, the priced reply (charge header) shows under the task and in the bar.
  await page.locator('#tier').selectOption('publik-fast');
  await page.getByRole('button', { name: 'Choose a project folder' }).click();
  await expect(page.locator('#workspace')).toBeVisible({ timeout: 30000 });
  await send('Say something priced.');
  await expect(page.getByText('Priced answer.')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.turn-cost')).toContainText('This task $0.0015 (1 model call)');
  await expect(page.locator('#ws-cost')).toContainText('Last task $0.0015');
  await expect(page.locator('#ws-balance')).toContainText('Balance $0.05');
  if (publikCalls.length !== 1 || publikCalls[0].model !== 'publik-fast') throw new Error('The Publik path did not use the selected tier');
  await page.getByRole('button', { name: 'Close project' }).click();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 850));
  await page.screenshot({ path: resolve('artifacts/desktop-narrow.png') });
  console.log('PASS: sign-in gate, onboarding, own-key connect, Pi workspace, approved edit applied, declined command blocked, context chip, Think (reasoning effort + collapsible thinking), image attach and paste, sessions (name, list, rename, new, resume, fork), slash commands, MCP server (encrypted secret, trust, approval gate), keyboard approval (Esc, Return, composer-safe, timeout), per-task cost, close, provider switch, key redaction.');
} finally {
  await app.close();
  upstream.closeAllConnections(); upstream.close();
  publik.closeAllConnections(); publik.close();
  await rm(temp, { recursive: true, force: true });
}
