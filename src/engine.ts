// engine.ts — Publik Code's agent engine, built on Pi (@earendil-works/pi-coding-agent, MIT).
// Pi supplies the agent loop, built-in read/edit/write/bash tools, sessions and compaction.
// Publik Code adds: Publik as the default provider (through the local gateway, so no upstream key
// ever reaches Pi), an approval gate before any tool that changes files or runs commands, and an
// event stream for the desktop UI.
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const TIERS = ['publik-fast', 'publik-balanced', 'publik-smart'] as const;
export type Tier = (typeof TIERS)[number];
/** Tools that read only. Everything else (edit, write, bash, anything an extension adds) asks first. */
export const READ_ONLY_TOOLS = new Set(['read', 'ls', 'find', 'grep']);
export const ENGINE_TOOLS = ['read', 'ls', 'find', 'grep', 'edit', 'write', 'bash'];

export type ApprovalRequest = { id: string; tool: string; input: unknown };
export type EngineEvent =
  | { type: 'text'; delta: string }
  | { type: 'thinking'; delta: string }
  | { type: 'tool_start'; id: string; tool: string; input: unknown }
  | { type: 'tool_end'; id: string; tool: string; output: string; isError: boolean }
  | { type: 'turn_end' }
  | { type: 'settled'; aborted: boolean }
  | { type: 'error'; message: string }
  | { type: 'compaction'; phase: 'start' | 'end' | 'failed' }
  | { type: 'cost'; turnMicros: number | null; sessionMicros: number; calls: number; balanceMicros: number | null }
  | { type: 'retry'; attempt: number; maxAttempts: number; message: string };

export interface EngineOptions {
  cwd: string;
  /** Pi's agent dir. Kept inside the app's own data folder so a user's ~/.pi config never leaks in. */
  dataDir: string;
  /** The local gateway (127.0.0.1) and its per-launch bearer token. */
  gatewayURL: string;
  gatewayToken: string;
  provider: 'publik' | 'own';
  /** A Publik tier for provider 'publik', or the user's model id for 'own'. */
  model: string;
  approve: (request: ApprovalRequest) => Promise<boolean>;
  onEvent: (event: EngineEvent) => void;
  /** 'continue' the most recent conversation for this folder (default), start a 'new' one, or keep it in 'memory' only (tests). */
  session?: 'continue' | 'new' | 'memory';
  /** Open this exact session file (from listSessions) instead of the most recent one. */
  resumePath?: string;
  /** Start a new session that is a copy of this one (from listSessions). */
  forkPath?: string;
  thinking?: ThinkLevel;
  /** MCP servers to connect, secrets already resolved in memory (see mcp-store.ts). Empty/absent: no MCP at all. */
  mcpServers?: Record<string, Record<string, unknown>>;
}

export const THINK_LEVELS = ['off', 'low', 'high'] as const;
export type ThinkLevel = (typeof THINK_LEVELS)[number];
export const MAX_IMAGES = 4;
export const MAX_IMAGE_BASE64 = 6 * 1024 * 1024;
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
export type ImageInput = { mimeType: string; data: string };
/** Keeps only well-formed images: known type, base64 only, bounded size and count. */
export function cleanImages(value: unknown): ImageInput[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_IMAGES).flatMap((v: any) =>
    v && IMAGE_TYPES.includes(v.mimeType) && typeof v.data === 'string' && v.data.length > 0 && v.data.length <= MAX_IMAGE_BASE64 && /^[A-Za-z0-9+/]+={0,2}$/.test(v.data)
      ? [{ mimeType: v.mimeType as string, data: v.data as string }] : []);
}
export type SessionSummary = { path: string; id: string; name: string | null; title: string; modified: number; messages: number; forked: boolean };

const SYSTEM_APPEND = 'You are running inside Publik Code, a desktop app. The user sees your text, each tool call, and approves every edit, write and shell command before it runs. If the user declines a tool call, do not retry the same call; ask what they would prefer.';

// Keep a real dynamic import in the CommonJS bundle: Pi is ESM-only.
const importESM = new Function('specifier', 'return import(specifier)') as <T = any>(specifier: string) => Promise<T>;

/** Pi's package is ESM-only ("import" export), so require.resolve can't find it: walk node_modules ourselves. */
function piEntry(): string {
  for (let dir = dirname(fileURLToPath(import.meta.url)); ; dir = dirname(dir)) {
    const pkgDir = join(dir, 'node_modules', '@earendil-works', 'pi-coding-agent');
    if (existsSync(join(pkgDir, 'package.json'))) {
      const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
      const rel = pkg.exports?.['.']?.import ?? pkg.module ?? pkg.main ?? 'dist/index.js';
      return pathToFileURL(join(pkgDir, rel)).href;
    }
    if (dirname(dir) === dir) throw new Error('The Pi engine is missing from this build. Reinstall Publik Code.');
  }
}

function textOf(result: any): string {
  const parts = Array.isArray(result?.content) ? result.content : [];
  const text = parts.filter((p: any) => p?.type === 'text').map((p: any) => String(p.text)).join('\n');
  return text.length > 20_000 ? `${text.slice(0, 20_000)}\n… (truncated)` : text;
}

export function providerConfig(options: Pick<EngineOptions, 'gatewayURL' | 'gatewayToken' | 'provider' | 'model'>) {
  const model = (id: string, name: string) => ({
    type: 'chat' as const, id, name, reasoning: true, input: ['text', 'image'] as ['text', 'image'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128_000, maxTokens: 8192,
    // The gateway speaks plain Chat Completions: keep the system prompt a "system" message even for a reasoning model.
    compat: { supportsDeveloperRole: false, supportsStore: false },
  });
  return {
    name: options.provider === 'publik' ? 'Publik' : 'Your API',
    baseUrl: options.gatewayURL,
    apiKey: options.gatewayToken,
    api: 'openai-completions' as const,
    models: options.provider === 'publik'
      ? [model('publik-fast', 'Publik Fast'), model('publik-balanced', 'Publik Balanced'), model('publik-smart', 'Publik Smart')]
      : [model(options.model, options.model)],
  };
}

/** A session path is only ever used if it sits inside the app's own sessions folder. */
function insideSessions(sessionDir: string, path: string): string {
  const root = realpathSync(sessionDir); const file = realpathSync(path);
  if (!file.startsWith(root + sep) || !file.endsWith('.jsonl')) throw new Error('That session is not available.');
  return file;
}

/** The saved conversations for a project folder, newest first (Pi's SessionManager.list). */
export async function listSessions(dataDir: string, cwd: string): Promise<SessionSummary[]> {
  const pi = await importESM<typeof import('@earendil-works/pi-coding-agent')>(piEntry());
  const sessionDir = join(dataDir, 'pi', 'sessions');
  mkdirSync(sessionDir, { recursive: true });
  const all = await pi.SessionManager.list(cwd, sessionDir);
  return all.map(s => ({
    path: s.path, id: s.id, name: s.name ?? null, title: (s.name || s.firstMessage || 'Empty chat').replace(/\s+/g, ' ').slice(0, 120),
    modified: s.modified.getTime(), messages: s.messageCount, forked: Boolean(s.parentSessionPath),
  })).sort((a, b) => b.modified - a.modified);
}
/** Rename a saved session by its file (works for sessions that are not open). */
export async function renameSession(dataDir: string, path: string, name: string): Promise<void> {
  const pi = await importESM<typeof import('@earendil-works/pi-coding-agent')>(piEntry());
  const sessionDir = join(dataDir, 'pi', 'sessions');
  const clean = name.trim().replace(/\s+/g, ' ').slice(0, 120);
  if (!clean) throw new Error('Enter a name.');
  pi.SessionManager.open(insideSessions(sessionDir, path), sessionDir).appendSessionInfo(clean);
}

export async function startEngine(options: EngineOptions) {
  if (options.provider === 'publik' && !TIERS.includes(options.model as Tier)) throw new Error('Choose a Publik model tier.');
  // Resolve from this module's location so it works from source, the dist bundle and the packaged app.asar.
  const pi = await importESM<typeof import('@earendil-works/pi-coding-agent')>(piEntry());
  const agentDir = join(options.dataDir, 'pi');
  mkdirSync(agentDir, { recursive: true });
  const modelRuntime = await pi.ModelRuntime.create({ authPath: join(agentDir, 'auth.json'), modelsPath: null, refreshOnCreate: false });
  const providerId = options.provider === 'publik' ? 'publik' : 'own';
  modelRuntime.registerProvider(providerId, providerConfig(options));
  const model = modelRuntime.getModel(providerId, options.model);
  if (!model) throw new Error('The selected model is not available.');

  const settingsManager = pi.SettingsManager.inMemory({ compaction: { enabled: true }, retry: { enabled: true, maxRetries: 2 } });
  let counter = 0;
  const gate = (api: any) => {
    api.on('tool_call', async (event: any) => {
      if (READ_ONLY_TOOLS.has(event.toolName)) return undefined;
      const ok = await options.approve({ id: event.toolCallId ?? `call-${++counter}`, tool: event.toolName, input: event.input });
      return ok ? undefined : { block: true, reason: 'The user declined this action.' };
    });
  };
  // MCP: Pi's own MCP extension, fed from memory (never from a project file). Tools are exposed directly so each
  // one is an ordinary Pi tool call, which means the approval gate above sees every MCP call by name.
  const mcpEntries = Object.entries(options.mcpServers ?? {}).map(([name, config]) => ({ name, config: { ...config, exposure: 'direct' } as any, source: 'publik-code', scope: 'global' as const }));
  const mcpFactories = mcpEntries.length ? [pi.createMcpExtension({ loadConfig: () => ({ servers: mcpEntries, errors: [] }), logPath: join(agentDir, 'mcp.log'), startupWaitMs: 15_000 })] : [];
  const resourceLoader = new pi.DefaultResourceLoader({
    cwd: options.cwd, agentDir, settingsManager,
    // Project-supplied extensions/skills/prompts are executable or instruction-bearing; the desktop
    // app does not load them. AGENTS.md / CLAUDE.md context files still load, as in Pi.
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true,
    extensionFactories: [{ name: 'publik-code-approvals', factory: gate } as any, ...mcpFactories],
    appendSystemPrompt: [SYSTEM_APPEND],
  });
  await resourceLoader.reload();
  const sessionDir = join(agentDir, 'sessions');
  const sessionManager = options.session === 'memory' ? pi.SessionManager.inMemory(options.cwd)
    : options.resumePath ? pi.SessionManager.open(insideSessions(sessionDir, options.resumePath), sessionDir, options.cwd)
    : options.forkPath ? pi.SessionManager.forkFrom(insideSessions(sessionDir, options.forkPath), options.cwd, sessionDir)
    : options.session === 'new' ? pi.SessionManager.create(options.cwd, sessionDir)
    : pi.SessionManager.continueRecent(options.cwd, sessionDir);
  const { session } = await pi.createAgentSession({
    cwd: options.cwd, agentDir, model, thinkingLevel: options.thinking ?? 'off', modelRuntime, resourceLoader,
    tools: mcpEntries.length ? [...ENGINE_TOOLS, 'mcp__*'] : ENGINE_TOOLS, sessionManager, settingsManager,
  });
  await session.bindExtensions?.({} as any);

  const unsubscribe = session.subscribe((event: any) => {
    const emit = options.onEvent;
    switch (event.type) {
      case 'message_update': {
        const e = event.assistantMessageEvent;
        if (e?.type === 'text_delta') emit({ type: 'text', delta: e.delta });
        else if (e?.type === 'thinking_delta') emit({ type: 'thinking', delta: e.delta });
        break;
      }
      case 'message_end':
        if (event.message?.role === 'assistant' && event.message?.stopReason === 'error') emit({ type: 'error', message: String(event.message.errorMessage ?? 'The model request failed.') });
        if (event.message?.role === 'assistant') emit({ type: 'turn_end' });
        break;
      case 'tool_execution_start': emit({ type: 'tool_start', id: event.toolCallId, tool: event.toolName, input: event.args }); break;
      case 'tool_execution_end': emit({ type: 'tool_end', id: event.toolCallId, tool: event.toolName, output: textOf(event.result), isError: Boolean(event.isError) }); break;
      case 'compaction_start': emit({ type: 'compaction', phase: 'start' }); break;
      case 'compaction_end': emit({ type: 'compaction', phase: event.result && !event.aborted && !event.errorMessage ? 'end' : 'failed' }); break;
      case 'auto_retry_start': emit({ type: 'retry', attempt: event.attempt, maxAttempts: event.maxAttempts, message: String(event.errorMessage ?? '') }); break;
      case 'agent_settled': emit({ type: 'settled', aborted: Boolean(event.aborted) }); break;
    }
  });

  return {
    history: () => session.messages,
    prompt: async (text: string, images: ImageInput[] = []) => {
      const attached = images.map(i => ({ type: 'image' as const, mimeType: i.mimeType, data: i.data }));
      if (session.isStreaming) return session.followUp(text, attached);
      try { await session.prompt(text, attached.length ? { images: attached } : undefined); }
      catch (error) { options.onEvent({ type: 'error', message: error instanceof Error ? error.message : String(error) }); options.onEvent({ type: 'settled', aborted: false }); }
      return 'done';
    },
    abort: () => session.abort(),
    thinking: () => session.thinkingLevel as string,
    setThinking: (level: ThinkLevel) => {
      if (!THINK_LEVELS.includes(level)) throw new Error('Choose off, low or high.');
      session.setThinkingLevel(level);
      return session.thinkingLevel as string;
    },
    /** True when the conversation was summarized; false when it is too short to be worth it. */
    compact: async () => {
      try { await session.compact(); return true; }
      catch (error) { if (/nothing to compact|too small/i.test(String((error as Error)?.message))) return false; throw error; }
    },
    setName: (name: string) => {
      const clean = name.trim().replace(/\s+/g, ' ').slice(0, 120);
      if (!clean) throw new Error('Enter a name.');
      session.setSessionName(clean);
    },
    info: () => ({
      sessionPath: session.sessionFile ?? null, name: session.sessionName ?? null,
      /** AGENTS.md / CLAUDE.md files Pi loaded for this project (paths relative to the project when inside it). */
      contextFiles: (resourceLoader.getAgentsFiles().agentsFiles as Array<{ path: string }>).map(f => f.path),
    }),
    setTier: async (tier: Tier) => {
      const next = modelRuntime.getModel(providerId, tier);
      if (options.provider !== 'publik' || !next) throw new Error('Choose a Publik model tier.');
      await session.setModel(next);
    },
    stop: async () => {
      unsubscribe(); await session.abort().catch(() => {});
      // Tell extensions the session is ending (this is what closes MCP server connections and their child processes), as Pi's own runtime does.
      await Promise.race([session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' } as any), new Promise(r => setTimeout(r, 5000))]).catch(() => {});
      session.dispose();
    },
  };
}
export type Engine = Awaited<ReturnType<typeof startEngine>>;
