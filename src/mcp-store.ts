// mcp-store.ts — the app's own list of MCP servers, kept under Pi's agentDir as mcp.json.
// The JSON holds only non-secret settings. Every env value and header value is a secret (tokens are
// the usual content), so the values live in an encrypted side file (Electron safeStorage in the app)
// and mcp.json keeps just the key names with a placeholder. Project files (.pi/mcp.json) are never read.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Cipher { available(): boolean; encrypt(text: string): Buffer; decrypt(data: Buffer): string }
export type McpServerInput = {
  name: string; command?: string; args?: string[]; url?: string;
  env?: Record<string, string>; headers?: Record<string, string>; enabled?: boolean;
};
export type McpServerView = { name: string; kind: 'stdio' | 'http'; command: string | null; args: string[]; url: string | null; envKeys: string[]; headerKeys: string[]; enabled: boolean };
type Stored = { command?: string; args?: string[]; url?: string; env?: Record<string, string>; headers?: Record<string, string>; enabled?: boolean };
const PLACEHOLDER = 'stored-securely';
const NAME = /^[A-Za-z0-9_-]{1,40}$/;
const KEY = /^[A-Za-z0-9_.-]{1,80}$/;

function cleanPairs(value: unknown, what: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (value == null) return out;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error(`${what} must be name and value pairs.`);
  for (const [k, v] of Object.entries(value)) {
    if (!KEY.test(k)) throw new Error(`${what}: "${k}" is not a valid name.`);
    if (typeof v !== 'string' || v.length > 4000) throw new Error(`${what}: value for "${k}" is missing or too long.`);
    out[k] = v;
  }
  return out;
}
/** HTTPS only, or plain HTTP to this computer. No credentials in the URL itself. */
function cleanURL(value: string): string {
  let u: URL;
  try { u = new URL(value); } catch { throw new Error('Enter a full server URL, like https://example.com/mcp.'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.username || u.password || u.hash || (u.protocol !== 'https:' && !(local && u.protocol === 'http:'))) throw new Error('Use an HTTPS server URL (HTTP is allowed only on this computer) without a password in it.');
  return u.href;
}

export function createMcpStore(options: { dir: string; cipher: Cipher }) {
  const jsonPath = join(options.dir, 'mcp.json');
  const secretsPath = join(options.dir, 'mcp-secrets.enc');
  const trustPath = join(options.dir, 'mcp-trust.json');
  mkdirSync(options.dir, { recursive: true });

  const readJSON = (): Record<string, Stored> => {
    try { const j = JSON.parse(readFileSync(jsonPath, 'utf8')); return j && typeof j.mcpServers === 'object' ? j.mcpServers : {}; } catch { return {}; }
  };
  const writeJSON = (servers: Record<string, Stored>) => writeFileSync(jsonPath, JSON.stringify({ mcpServers: servers }, null, 2) + '\n', { mode: 0o600 });
  type Secrets = Record<string, { env?: Record<string, string>; headers?: Record<string, string> }>;
  const readSecrets = (): Secrets => {
    if (!existsSync(secretsPath) || !options.cipher.available()) return {};
    try { return JSON.parse(options.cipher.decrypt(readFileSync(secretsPath))); } catch { return {}; }
  };
  const writeSecrets = (secrets: Secrets) => {
    if (Object.keys(secrets).length === 0) { writeFileSync(secretsPath, ''); return; }
    writeFileSync(secretsPath, options.cipher.encrypt(JSON.stringify(secrets)), { mode: 0o600 });
  };

  return {
    list(): McpServerView[] {
      return Object.entries(readJSON()).map(([name, s]) => ({
        name, kind: s.url ? 'http' as const : 'stdio' as const, command: s.command ?? null, args: s.args ?? [], url: s.url ?? null,
        envKeys: Object.keys(s.env ?? {}), headerKeys: Object.keys(s.headers ?? {}), enabled: s.enabled !== false,
      }));
    },
    /** Add or replace one server. An empty env/headers object keeps the secrets already saved for that name. */
    save(input: McpServerInput): void {
      if (!input || typeof input.name !== 'string' || !NAME.test(input.name)) throw new Error('Name the server with letters, numbers, - or _ (up to 40).');
      const url = input.url?.trim();
      const command = input.command?.trim();
      if (!!url === !!command) throw new Error('Give either a command to run or a server URL, not both.');
      const env = cleanPairs(input.env, 'Environment'); const headers = cleanPairs(input.headers, 'Headers');
      if (url && Object.keys(env).length) throw new Error('A remote server takes headers, not environment variables.');
      if (command && Object.keys(headers).length) throw new Error('A local command takes environment variables, not headers.');
      if (command && /[\n\r]/.test(command)) throw new Error('The command is one program; put its arguments in the arguments box.');
      const args = (input.args ?? []).map(String).filter(a => a.length > 0);
      if (args.length > 50 || args.some(a => a.length > 2000)) throw new Error('Too many or too long arguments.');
      const servers = readJSON(); const secrets = readSecrets();
      const previous = secrets[input.name] ?? {};
      const hasSecrets = Object.keys(env).length > 0 || Object.keys(headers).length > 0;
      if (hasSecrets && !options.cipher.available()) throw new Error('Secure storage is unavailable on this computer, so secrets cannot be saved.');
      const nextEnv = Object.keys(env).length ? env : previous.env ?? {};
      const nextHeaders = Object.keys(headers).length ? headers : previous.headers ?? {};
      const entry: Stored = url ? { url: cleanURL(url) } : { command, args };
      if (Object.keys(nextEnv).length) entry.env = Object.fromEntries(Object.keys(nextEnv).map(k => [k, PLACEHOLDER]));
      if (Object.keys(nextHeaders).length) entry.headers = Object.fromEntries(Object.keys(nextHeaders).map(k => [k, PLACEHOLDER]));
      entry.enabled = input.enabled !== false;
      servers[input.name] = entry;
      if (Object.keys(nextEnv).length || Object.keys(nextHeaders).length) secrets[input.name] = { ...(Object.keys(nextEnv).length ? { env: nextEnv } : {}), ...(Object.keys(nextHeaders).length ? { headers: nextHeaders } : {}) };
      else delete secrets[input.name];
      writeSecrets(secrets); writeJSON(servers);
    },
    remove(name: string): void {
      const servers = readJSON(); const secrets = readSecrets();
      delete servers[name]; delete secrets[name];
      writeSecrets(secrets); writeJSON(servers);
    },
    setEnabled(name: string, enabled: boolean): void {
      const servers = readJSON();
      if (!servers[name]) throw new Error('That server is not saved.');
      servers[name].enabled = enabled; writeJSON(servers);
    },
    /** The enabled servers with real secret values filled in, for Pi's MCP extension. In memory only. */
    resolve(): Record<string, Record<string, unknown>> {
      const secrets = readSecrets(); const out: Record<string, Record<string, unknown>> = {};
      for (const [name, s] of Object.entries(readJSON())) {
        if (s.enabled === false) continue;
        const { enabled: _enabled, env, headers, ...rest } = s;
        const config: Record<string, unknown> = { ...rest };
        if (env) config.env = Object.fromEntries(Object.keys(env).filter(k => secrets[name]?.env?.[k] !== undefined).map(k => [k, secrets[name].env![k]]));
        if (headers) config.headers = Object.fromEntries(Object.keys(headers).filter(k => secrets[name]?.headers?.[k] !== undefined).map(k => [k, secrets[name].headers![k]]));
        out[name] = config;
      }
      return out;
    },
    /** Trust is per project folder and must be granted explicitly before any server is started for it. */
    isTrusted(project: string): boolean { return readTrust().includes(canon(project)); },
    trust(project: string): void { const t = readTrust(); if (!t.includes(canon(project))) writeFileSync(trustPath, JSON.stringify({ trusted: [...t, canon(project)] }, null, 2), { mode: 0o600 }); },
    untrust(project: string): void { writeFileSync(trustPath, JSON.stringify({ trusted: readTrust().filter(p => p !== canon(project)) }, null, 2), { mode: 0o600 }); },
    describe(name: string): string {
      const s = readJSON()[name];
      return s ? (s.url ? `${name}: ${new URL(s.url).host}` : `${name}: ${[s.command, ...(s.args ?? [])].join(' ')}`) : name;
    },
  };
  function canon(p: string) { try { return realpathSync(p); } catch { return p; } }
  function readTrust(): string[] {
    try { const j = JSON.parse(readFileSync(trustPath, 'utf8')); return Array.isArray(j.trusted) ? j.trusted.filter((x: unknown) => typeof x === 'string') : []; } catch { return []; }
  }
}
export type McpStore = ReturnType<typeof createMcpStore>;
