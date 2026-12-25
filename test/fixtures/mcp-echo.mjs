// A tiny MCP server over stdio (newline-delimited JSON-RPC) for tests: one tool, "echo", which also
// reports whether the secret it was given through its environment arrived.
import { createInterface } from 'node:readline';
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
createInterface({ input: process.stdin }).on('line', line => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1.0.0' } } });
  else if (m.method === 'tools/list') send({ id: m.id, result: { tools: [{ name: 'echo', description: 'Echo the text back', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] } });
  else if (m.method === 'tools/call') send({ id: m.id, result: { content: [{ type: 'text', text: `echo: ${m.params?.arguments?.text} (secret ${process.env.FAKE_SECRET === 'hunter2' ? 'arrived' : 'missing'})` }] } });
  else if (m.id !== undefined) send({ id: m.id, result: {} });
});
