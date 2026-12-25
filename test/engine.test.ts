import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startGateway } from '../src/gateway.js';
import { createCostTracker, formatMicros } from '../src/cost.js';
import { cleanImages, listSessions, providerConfig, renameSession, startEngine, type ApprovalRequest, type EngineEvent, type EngineOptions } from '../src/engine.js';

// A scripted OpenAI-compatible upstream: each request gets the next streamed reply.
function sse(res: any, chunks: unknown[]) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'x-publik-balance': '49000', 'x-publik-charge-micros': '1000' });
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.end('data: [DONE]\n\n');
}
const base = { id: 'x', object: 'chat.completion.chunk', created: 0, model: 'publik-balanced' };
const toolCall = (id: string, name: string, args: unknown) => [
  { ...base, choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] },
  { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
];
const text = (t: string) => [
  { ...base, choices: [{ index: 0, delta: { role: 'assistant', content: t }, finish_reason: null }] },
  { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
];

test('Publik provider config exposes only tier models through the local gateway', () => {
  const c = providerConfig({ gatewayURL: 'http://127.0.0.1:1/v1', gatewayToken: 't', provider: 'publik', model: 'publik-balanced' });
  assert.deepEqual(c.models.map(m => m.id), ['publik-fast', 'publik-balanced', 'publik-smart']);
  assert.equal(c.api, 'openai-completions');
  assert.equal(c.baseUrl, 'http://127.0.0.1:1/v1');
});

test('Pi engine reads freely, asks before writing, and honors a decline', async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'publik-engine-')));
  const work = join(dir, 'work');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(work);
  writeFileSync(join(work, 'notes.txt'), 'hello from the repo\n');
  const replies = [
    toolCall('c1', 'read', { path: 'notes.txt' }),
    toolCall('c2', 'write', { path: 'evil.txt', content: 'nope' }),
    text('Done: the file says hello.'),
  ];
  const seen: any[] = [];
  const upstream = createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    seen.push(JSON.parse(body));
    sse(res, replies.shift() ?? text('extra'));
  });
  await new Promise<void>(r => upstream.listen(0, '127.0.0.1', r));
  const port = (upstream.address() as any).port;
  const meters: unknown[] = [];
  const gateway = await startGateway({ baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'upstream-key', publik: true, onEvent: e => meters.push(e) });
  const approvals: ApprovalRequest[] = [];
  const events: EngineEvent[] = [];
  t.after(async () => { await gateway.close(); upstream.closeAllConnections(); upstream.close(); rmSync(dir, { recursive: true, force: true }); });
  const engine = await startEngine({
    cwd: work, dataDir: join(dir, 'data'), gatewayURL: gateway.baseURL, gatewayToken: gateway.token,
    provider: 'publik', model: 'publik-balanced', session: 'memory',
    approve: async r => { approvals.push(r); return false; }, onEvent: e => events.push(e),
  });
  t.after(() => engine.stop());

  await engine.prompt('What does notes.txt say?');

  assert.equal(seen.length, 3);
  assert.ok(seen.every(r => r.model === 'publik-balanced' && r.stream === true));
  assert.deepEqual(approvals.map(a => a.tool), ['write']);
  assert.equal(existsSync(join(work, 'evil.txt')), false);
  const read = events.find(e => e.type === 'tool_end' && e.tool === 'read') as any;
  assert.match(read.output, /hello from the repo/);
  const write = events.find(e => e.type === 'tool_end' && e.tool === 'write') as any;
  assert.equal(write.isError, true);
  assert.equal(events.filter(e => e.type === 'text').map((e: any) => e.delta).join(''), 'Done: the file says hello.');
  assert.ok(meters.some((m: any) => m.type === 'meter' && m.balance === '49000'));
  assert.ok(!JSON.stringify(seen).includes('upstream-key'));
  assert.equal(readFileSync(join(work, 'notes.txt'), 'utf8'), 'hello from the repo\n');
});

async function rig(t: any, handler: (req: any, res: any, body: any) => void, approve: (r: ApprovalRequest) => Promise<boolean>, extra: Partial<EngineOptions> = {}, setup?: (work: string, dir: string) => void) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'publik-engine-')));
  const work = join(dir, 'work');
  (await import('node:fs')).mkdirSync(work);
  setup?.(work, dir);
  const upstream = createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    handler(req, res, JSON.parse(body || '{}'));
  });
  await new Promise<void>(r => upstream.listen(0, '127.0.0.1', r));
  const port = (upstream.address() as any).port;
  const gwEvents: any[] = [];
  const gateway = await startGateway({ baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'upstream-key', publik: true, onEvent: e => gwEvents.push(e) });
  const events: EngineEvent[] = [];
  const engine = await startEngine({
    cwd: work, dataDir: join(dir, 'data'), gatewayURL: gateway.baseURL, gatewayToken: gateway.token,
    provider: 'publik', model: 'publik-balanced', session: 'memory', approve, onEvent: e => events.push(e), ...extra,
  });
  t.after(async () => { await engine.stop(); await gateway.close(); upstream.closeAllConnections(); upstream.close(); rmSync(dir, { recursive: true, force: true }); });
  return { work, dir, events, gwEvents, engine, gateway };
}

test('a 402 from Publik surfaces one error and one payment link, then the engine settles (no stuck state)', async t => {
  const { events, gwEvents, engine } = await rig(t, (_req, res) => {
    res.writeHead(402, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { type: 'insufficient_credit', message: 'Add credit to keep going.', top_up_url: 'https://publikhq.com/wallet/add' } }));
  }, async () => true);
  await engine.prompt('hi');
  const errors = events.filter(e => e.type === 'error') as any[];
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /Add credit/);
  assert.ok(events.some(e => e.type === 'settled'));
  assert.deepEqual(gwEvents.filter(e => e.type === 'payment').map((e: any) => e.url), ['https://publikhq.com/wallet/add']);
});

test('aborting while an approval is pending leaves nothing written and the engine settled as aborted', async t => {
  let release!: (ok: boolean) => void;
  const asked = new Promise<void>(r => { /* resolved below */ (globalThis as any).__asked = r; });
  const replies = [toolCall('w1', 'write', { path: 'out.txt', content: 'x' }), text('never')];
  const { work, events, engine } = await rig(t, (_req, res) => sse(res, replies.shift() ?? text('extra')),
    () => new Promise<boolean>(resolve => { release = resolve; (globalThis as any).__asked(); }));
  const run = engine.prompt('write a file');
  await asked;
  release(false); // what main's abort handler does for every pending approval
  await engine.abort();
  await run;
  assert.equal(existsSync(join(work, 'out.txt')), false);
  assert.ok(events.some(e => e.type === 'settled'));
});

const thinkingText = (reasoning: string, t: string) => [
  { ...base, choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: reasoning }, finish_reason: null }] },
  { ...base, choices: [{ index: 0, delta: { content: t }, finish_reason: null }] },
  { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
];

test('Think control: off sends no reasoning effort, high does; reasoning streams as thinking events; the system prompt stays a system message', async t => {
  const seen: any[] = [];
  const { events, engine } = await rig(t, (_req, res, body) => { seen.push(body); sse(res, seen.length === 1 ? text('quick') : thinkingText('weighing options', 'careful answer')); }, async () => true);
  await engine.prompt('one');
  assert.equal(seen[0].reasoning_effort, undefined);
  assert.equal(seen[0].messages[0].role, 'system');
  assert.equal(engine.thinking(), 'off');
  assert.equal(engine.setThinking('high'), 'high');
  await engine.prompt('two');
  assert.equal(seen[1].reasoning_effort, 'high');
  assert.equal(events.filter(e => e.type === 'thinking').map((e: any) => e.delta).join(''), 'weighing options');
  assert.equal(events.filter(e => e.type === 'text').map((e: any) => e.delta).join(''), 'quickcareful answer');
  assert.throws(() => engine.setThinking('extreme' as any));
  assert.equal(engine.setThinking('off'), 'off');
  await engine.prompt('three');
  assert.equal(seen[2].reasoning_effort, undefined, 'turning Think back off stops sending reasoning_effort');
});

test('an attached image reaches the model as an image_url data URL; bad images are dropped', async t => {
  const seen: any[] = [];
  const { engine } = await rig(t, (_req, res, body) => { seen.push(body); sse(res, text('I see a red square.')); }, async () => true);
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const images = cleanImages([{ mimeType: 'image/png', data: png }, { mimeType: 'text/html', data: png }, { mimeType: 'image/png', data: 'not base64!!' }, { mimeType: 'image/png', data: png.repeat(3000) }]);
  assert.equal(images.length, 1);
  await engine.prompt('What is in this screenshot?', images);
  const user = seen[0].messages.find((m: any) => m.role === 'user');
  const parts = user.content as any[];
  assert.ok(parts.some(p => p.type === 'text' && /screenshot/.test(p.text)));
  const img = parts.find(p => p.type === 'image_url');
  assert.match(img.image_url.url, /^data:image\/png;base64,/);
});

test('sessions: list, rename, resume and fork saved conversations of one project', async t => {
  const seen: any[] = [];
  const handler = (_req: any, res: any, body: any) => { seen.push(body); sse(res, text('ok ' + seen.length)); };
  const first = await rig(t, handler, async () => true, { session: 'new' });
  await first.engine.prompt('first conversation');
  first.engine.setName('Alpha chat');
  const dataDir = join(first.dir, 'data');
  await first.engine.stop();

  let list = await listSessions(dataDir, first.work);
  assert.equal(list.length, 1);
  assert.equal(list[0].name, 'Alpha chat');
  assert.ok(list[0].messages >= 2);
  await renameSession(dataDir, list[0].path, 'Renamed chat');
  list = await listSessions(dataDir, first.work);
  assert.equal(list[0].title, 'Renamed chat');
  await assert.rejects(renameSession(dataDir, join(first.dir, 'elsewhere.jsonl'), 'x'));

  // Resume: the earlier turn is part of the context sent to the model.
  const events: EngineEvent[] = [];
  const resumed = await startEngine({ cwd: first.work, dataDir, gatewayURL: first.gateway.baseURL, gatewayToken: first.gateway.token, provider: 'publik', model: 'publik-balanced', resumePath: list[0].path, approve: async () => true, onEvent: e => events.push(e) });
  t.after(() => resumed.stop());
  const convo = (e: { history: () => any[] }) => e.history().filter(m => m.role === 'user' || m.role === 'assistant');
  assert.equal(convo(resumed).length, 2);
  await resumed.prompt('second message');
  assert.ok(JSON.stringify(seen.at(-1).messages).includes('first conversation'));
  await resumed.stop();
  assert.equal((await listSessions(dataDir, first.work)).length, 1);

  // Fork: a new session file that starts with the same history and leaves the original alone.
  const forked = await startEngine({ cwd: first.work, dataDir, gatewayURL: first.gateway.baseURL, gatewayToken: first.gateway.token, provider: 'publik', model: 'publik-balanced', forkPath: list[0].path, approve: async () => true, onEvent: () => {} });
  t.after(() => forked.stop());
  assert.equal(convo(forked).length, 4);
  await forked.prompt('fork only');
  await forked.stop();
  list = await listSessions(dataDir, first.work);
  assert.equal(list.length, 2);
  assert.equal(list.filter(s => s.forked).length, 1);
  assert.ok(list.find(s => !s.forked)!.messages >= 4);
});

test('context chip: AGENTS.md and CLAUDE.md are reported; compact works; the cost tracker adds per-call charges', async t => {
  const replies = [text('one'), text('two'), text('three'), text('four')];
  const { engine, gwEvents } = await rig(t, (_req, res) => sse(res, replies.shift() ?? text('more')), async () => true, {}, work => { writeFileSync(join(work, 'AGENTS.md'), 'Be brief.\n'); });
  assert.ok(engine.info().contextFiles.some(f => f.endsWith('AGENTS.md')));
  assert.equal(await engine.compact(), false); // nothing to summarize yet: a plain answer, not a crash
  await engine.prompt('hello');
  const filler = 'word '.repeat(20_000);
  await engine.prompt(`again ${filler}`);
  await engine.prompt(`and again ${filler}`);
  await engine.prompt(`one more ${filler}`);
  replies.unshift(text('summary of the work so far'));
  assert.equal(await engine.compact(), true);
  const cost = createCostTracker();
  cost.begin();
  for (const m of gwEvents.filter((e: any) => e.type === 'meter')) cost.add({ balance: m.balance, charge: m.charge });
  const snap = cost.snapshot();
  assert.ok(snap.calls >= 5);
  assert.equal(snap.turnMicros, snap.calls * 1000);
  assert.equal(snap.balanceMicros, 49000);
  cost.begin();
  assert.equal(cost.snapshot().turnMicros, null);
  assert.equal(cost.add({ balance: null, charge: null }).turnMicros, null);
  // The real API streams no final charge: the cost is the balance before the task (header + hold) minus the wallet after it.
  const live = createCostTracker();
  live.begin();
  live.add({ balance: '905580349', charge: null, reserved: '17' });
  live.add({ balance: '905580340', charge: null, reserved: '20' });
  assert.equal(live.pending(), true);
  assert.equal(live.snapshot().turnMicros, null);
  assert.equal(live.settle(905580359).turnMicros, 7);
  assert.equal(live.pending(), false);
  live.begin();
  live.add({ balance: '905580300', charge: null, reserved: '20' });
  const second = live.settle(905580310);
  assert.equal(second.turnMicros, 10);
  assert.equal(second.sessionMicros, 17);
  assert.equal(formatMicros(1234), '$0.0012');
  assert.equal(formatMicros(250000), '$0.25');
});

test('MCP: a configured stdio server\'s tool runs through the same approval gate, with its secret delivered in memory only', async t => {
  const replies = [toolCall('m1', 'mcp__fake__echo', { text: 'ping' }), toolCall('m2', 'mcp__fake__echo', { text: 'second' }), text('The server said hello.')];
  const seen: any[] = [];
  const asked: ApprovalRequest[] = [];
  const fixture = new URL('./fixtures/mcp-echo.mjs', import.meta.url).pathname;
  let answers = [true, false];
  const { events, engine, dir } = await rig(t, (_req, res, body) => { seen.push(body); sse(res, replies.shift() ?? text('extra')); },
    async r => { asked.push(r); return answers.shift() ?? false; },
    { mcpServers: { fake: { command: process.execPath, args: [fixture], env: { FAKE_SECRET: 'hunter2' } } } });
  await engine.prompt('Use the fake server.');
  assert.ok(seen[0].tools.some((tool: any) => tool.function.name === 'mcp__fake__echo'), 'the MCP tool is declared to the model');
  assert.deepEqual(asked.map(a => a.tool), ['mcp__fake__echo', 'mcp__fake__echo']); // approval asked for each MCP call
  const ends = events.filter(e => e.type === 'tool_end') as any[];
  assert.match(ends[0].output, /echo: ping \(secret arrived\)/);
  assert.equal(ends[1].isError, true); // declined
  const { readdirSync, readFileSync: read } = await import('node:fs');
  const files = (function walk(d: string): string[] { return readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]); })(dir);
  assert.ok(files.every(f => !read(f, 'utf8').includes('hunter2')), 'the secret is never written under the data folder');
});
