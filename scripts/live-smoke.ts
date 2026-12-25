/** Live end-to-end against the real Publik API (spends a few cents of real credit). Not part of `npm test`.
 *  PUBLIK_API_KEY=pk_... [PUBLIK_CODE_PACKAGED_EXECUTABLE=/path/to/Publik\ Code] npx tsx scripts/live-smoke.ts
 *  Runs in a throwaway git repo and an isolated $HOME: "add add(a,b) to math.js", approve the edit, check the file. */
import { _electron as electron, expect } from '@playwright/test';
import { mkdtemp, mkdir, realpath, writeFile, readFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

if (!process.env.PUBLIK_API_KEY) throw new Error('Set PUBLIK_API_KEY (never printed or logged).');
const tier = process.env.LIVE_TIER ?? 'publik-fast';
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
  await page.getByLabel('Message').fill('Add a function add(a, b) to math.js that returns the sum, exported like the existing one. Keep it to that one change.');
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
  const after = await readFile(join(workspace, 'math.js'), 'utf8');
  const balance = await page.locator('#ws-balance').textContent();
  console.log(`file after:\n${after}\nbalance label: ${balance}\ngit diff:\n${execFileSync('git', ['diff', '--stat'], { cwd: workspace }).toString()}`);
  if (!/add\s*=|function add/.test(after)) throw new Error('The approved edit did not land');
  const ok = execFileSync('node', ['--input-type=module', '-e', `import {add} from ${JSON.stringify(join(workspace, 'math.js'))}; console.log(add(2,3))`]).toString().trim();
  if (ok !== '5') throw new Error(`add(2,3) gave ${ok}`);
  console.log('PASS: live task through Publik, edit approved and applied, add(2,3) = 5.');
} finally {
  await app.close();
  await rm(temp, { recursive: true, force: true });
}
