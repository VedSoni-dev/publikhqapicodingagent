/** Shared guard for the Electron smoke scripts: a log line before every step, a per-step and an overall timeout
 *  that kill the app, and a locked-screen pre-check. Without these a packaged app that is stuck behind a
 *  Keychain/GUI prompt on a headless, locked Mac hangs silently for ever.
 *  Env: PUBLIK_SMOKE_STEP_TIMEOUT_MS (default 90000), PUBLIK_SMOKE_TOTAL_TIMEOUT_MS (default 600000),
 *  PUBLIK_SMOKE_ALLOW_LOCKED=1 (skip the locked-screen check). */
import { execFileSync } from 'node:child_process';
import type { ElectronApplication } from '@playwright/test';

const num = (v: string | undefined, d: number) => { const n = Number(v); return v && Number.isFinite(n) && n > 0 ? n : d; };
const stepMs = num(process.env.PUBLIK_SMOKE_STEP_TIMEOUT_MS, 90_000);
const totalMs = num(process.env.PUBLIK_SMOKE_TOTAL_TIMEOUT_MS, 600_000);
const apps = new Set<ElectronApplication>();
let n = 0;
const log = (m: string) => process.stderr.write(`[smoke ${new Date().toISOString().slice(11, 19)}] ${m}\n`);
const HINT = 'If this is the packaged app, it may be waiting on a Keychain/safeStorage or other GUI prompt that nobody can click on a headless or locked Mac.';

export function screenLocked(): boolean {
  if (process.platform !== 'darwin') return false;
  try { return /<key>CGSSessionScreenIsLocked<\/key>\s*<true\/>/.test(execFileSync('ioreg', ['-n', 'Root', '-d1', '-a'], { encoding: 'utf8', timeout: 10_000 })); } catch { return false; }
}

/** Call first. A locked screen fails fast for the packaged app (source runs work locked, so those only warn). */
export function preflight(packaged: boolean) {
  log(`step timeout ${stepMs}ms, overall timeout ${totalMs}ms, ${packaged ? 'packaged app' : 'from source'}`);
  if (process.env.PUBLIK_SMOKE_ALLOW_LOCKED !== '1' && screenLocked()) {
    const msg = 'The macOS screen is locked, so GUI prompts (Keychain/safeStorage) for the app cannot be answered. Unlock the screen, or set PUBLIK_SMOKE_ALLOW_LOCKED=1 to run anyway.';
    if (packaged) { log(`ERROR: ${msg}`); process.exit(1); }
    log(`warning: ${msg}`);
  }
  setTimeout(() => { log(`ERROR: overall smoke timeout of ${totalMs}ms exceeded after ${n} step(s). ${HINT}`); killAll(); process.exit(1); }, totalMs).unref();
}

export function track(app: ElectronApplication) { apps.add(app); return app; }
function killAll() { for (const a of apps) { try { a.process().kill('SIGKILL'); } catch { /* already gone */ } } }

export async function step<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const i = ++n; const t0 = Date.now();
  log(`step ${i}: ${name}`);
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, rej) => { timer = setTimeout(() => { killAll(); rej(new Error(`Smoke step ${i} "${name}" timed out after ${stepMs}ms; app process killed. ${HINT}`)); }, stepMs); });
  try { const r = await Promise.race([fn(), timeout]); log(`step ${i} ok (${Date.now() - t0}ms)`); return r; }
  finally { clearTimeout(timer!); }
}
