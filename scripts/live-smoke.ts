/** Live end-to-end against the real Publik API (spends a few cents of real credit). Not part of `npm test`.
 *  PUBLIK_API_KEY=pk_... [PUBLIK_CODE_PACKAGED_EXECUTABLE=/path/to/Publik\ Code] npx tsx scripts/live-smoke.ts
 *  Runs in a throwaway git repo and an isolated $HOME: "add add(a,b) to math.js", approve the edit, check the file.
 *  LIVE_THINK=high  turn Think on first and require a thinking block (or at least a priced, successful turn).
 *  LIVE_IMAGE=1     instead attach a solid red PNG and ask its color (needs a tier that accepts images). */
import { _electron as electron, expect } from '@playwright/test';
import { mkdtemp, mkdir, realpath, writeFile, readFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

if (!process.env.PUBLIK_API_KEY) throw new Error('Set PUBLIK_API_KEY (never printed or logged).');
const tier = process.env.LIVE_TIER ?? 'publik-fast';
const think = process.env.LIVE_THINK;
const imageMode = process.env.LIVE_IMAGE === '1';
/** A solid-red 64x64 PNG, built by hand so the script has no image dependency. */
function redPng() {
  const crc = (buf: Buffer) => { let c, t = -1; for (const b of buf) { c = (t ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t = (t >>> 8) ^ c; } return (t ^ -1) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type), data]); const out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), 8 + data.length); return out; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(64, 0); ihdr.writeUInt32BE(64, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: 64 }, () => Buffer.from([255, 0, 0])))]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: 64 }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}
const temp = await realpath(await mkdtemp(join(tmpdir(), 'publik-code-live-')));
const workspace = join(temp, 'project');
await mkdir(workspace);
await writeFile(join(workspace, 'math.js'), "export const sub = (a, b) => a - b;\n");
for (const args of [['init', '-q'], ['add', '.'], ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'init']]) execFileSync('git', args, { cwd: workspace });

const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));
delete env.ELECTRON_RUN_AS_NODE; delete env.PUBLIK_SELF_TEST;
env.HOME = temp; env.XDG_CONFIG_HOME = join(temp, '.config'); env.LOCALAPPDATA = join(temp, 'AppData');
env.DO_NOT_TRACK = '1'; env.PUBLIK_CODE_TEST = '1'; env.PUBLIK_CODE_TEST_WORKSPACE = workspace;
const executablePath = process.env.PUBLIK_CODE_PACKAGED_EXECUTABLE;
const app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: [...(executablePath ? [] : ['.']), `--user-data-dir=${join(temp, 'profile')}`], env });
try {
  const gate = await app.firstWindow();
  // With PUBLIK_API_KEY and a claimed wallet there is no gate screen: the first window is the app.
  const page = gate.url().startsWith('data:') ? await app.waitForEvent('window') : gate;
  await expect(page.getByRole('heading', { name: 'Make something worth shipping.' })).toBeVisible({ timeout: 30000 });
  await expect(page.getByText('Publik connected', { exact: true })).toBeVisible();
  await page.locator('#tier').selectOption(tier);
  await page.getByRole('button', { name: 'Choose a project folder' }).click();
  await expect(page.locator('#workspace')).toBeVisible({ timeout: 30000 });
  if (think) await page.locator('#ws-think').selectOption(think);
  if (imageMode) {
    await page.setInputFiles('#file', { name: 'red.png', mimeType: 'image/png', buffer: redPng() });
    await expect(page.locator('#attachments img')).toHaveCount(1);
    await page.getByLabel('Message').fill('What single color is this image? Answer with one word.');
  } else await page.getByLabel('Message').fill('Add a function add(a, b) to math.js that returns the sum, exported like the existing one. Keep it to that one change.');
  await page.getByRole('button', { name: 'Send' }).click();
  // The model may read first (free), then asks to edit or write. Approve every gated call.
  for (let i = 0; i < 6; i++) {
    const allow = page.getByRole('button', { name: 'Allow', exact: true });
    const done = page.locator('#abort');
    await Promise.race([allow.waitFor({ timeout: 120000 }), done.waitFor({ state: 'hidden', timeout: 120000 })]).catch(() => {});
    if (await allow.count()) await allow.first().click(); else break;
  }
  await expect(page.locator('#abort')).toBeHidden({ timeout: 120000 });
  await page.screenshot({ path: resolve('artifacts/live-workspace.png') });
  const balance = await page.locator('#ws-balance').textContent();
  const taskCost = await page.locator('.turn-cost').last().textContent().catch(() => null);
  const thinkingBlocks = await page.locator('details.thinking').count();
  console.log(`balance label: ${balance}\ncost line: ${taskCost}\nthinking blocks: ${thinkingBlocks}`);
  if (!taskCost) throw new Error('No per-task cost line appeared');
  if (imageMode) {
    const reply = (await page.locator('.msg.assistant').last().textContent()) ?? '';
    console.log(`reply: ${reply}`);
    if (!/red/i.test(reply)) throw new Error('The model did not describe the red image');
    console.log('PASS: live image turn through Publik; the model saw the image.');
  } else {
    const after = await readFile(join(workspace, 'math.js'), 'utf8');
    console.log(`file after:\n${after}\ngit diff:\n${execFileSync('git', ['diff', '--stat'], { cwd: workspace }).toString()}`);
    if (!/add\s*=|function add/.test(after)) throw new Error('The approved edit did not land');
    const ok = execFileSync('node', ['--input-type=module', '-e', `import {add} from ${JSON.stringify(join(workspace, 'math.js'))}; console.log(add(2,3))`]).toString().trim();
    if (ok !== '5') throw new Error(`add(2,3) gave ${ok}`);
    if (think && !thinkingBlocks) console.log('NOTE: Think was on but the gateway returned no reasoning text (the request still succeeded).');
    console.log('PASS: live task through Publik, edit approved and applied, add(2,3) = 5.');
  }
} finally {
  await app.close();
  await rm(temp, { recursive: true, force: true });
}
