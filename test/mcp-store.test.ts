import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createMcpStore, type Cipher } from '../src/mcp-store.js';

// A reversible stand-in for safeStorage: scrambles bytes so plaintext cannot be found on disk.
const fakeCipher = (available = true): Cipher => ({
  available: () => available,
  encrypt: text => Buffer.from(Buffer.from(text).map(b => b ^ 0x5a)),
  decrypt: data => Buffer.from(data).map(b => b ^ 0x5a).toString(),
});
const setup = (t: any, cipher = fakeCipher()) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'publik-mcp-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, store: createMcpStore({ dir: join(dir, 'pi'), cipher }) };
};

test('secrets are encrypted at rest, never listed, and resolved only in memory', t => {
  const { dir, store } = setup(t);
  store.save({ name: 'tools', command: 'npx', args: ['-y', 'some-mcp'], env: { API_KEY: 'sk-live-supersecret' } });
  store.save({ name: 'docs', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer tok-supersecret' } });
  for (const file of readdirSync(join(dir, 'pi'))) assert.ok(!readFileSync(join(dir, 'pi', file), 'utf8').includes('supersecret'), `${file} must not hold a plaintext secret`);
  const listed = JSON.stringify(store.list());
  assert.ok(!listed.includes('supersecret'));
  assert.deepEqual(store.list().find(s => s.name === 'tools')!.envKeys, ['API_KEY']);
  const resolved = store.resolve() as any;
  assert.equal(resolved.tools.env.API_KEY, 'sk-live-supersecret');
  assert.equal(resolved.docs.headers.Authorization, 'Bearer tok-supersecret');
  assert.equal(resolved.tools.enabled, undefined);
});

test('saving again without new secrets keeps the old ones; disabling hides a server; removing deletes its secrets', t => {
  const { store } = setup(t);
  store.save({ name: 'tools', command: 'npx', args: ['a'], env: { API_KEY: 'k1' } });
  store.save({ name: 'tools', command: 'npx', args: ['b'] });
  assert.equal((store.resolve() as any).tools.env.API_KEY, 'k1');
  assert.deepEqual((store.resolve() as any).tools.args, ['b']);
  store.setEnabled('tools', false);
  assert.deepEqual(store.resolve(), {});
  assert.equal(store.list()[0].enabled, false);
  store.remove('tools');
  assert.deepEqual(store.list(), []);
  store.save({ name: 'tools', command: 'npx' });
  assert.equal((store.resolve() as any).tools.env, undefined);
});

test('input is validated: names, command vs URL, URL scheme, and no secrets without secure storage', t => {
  const { store } = setup(t);
  assert.throws(() => store.save({ name: 'bad name', command: 'x' }), /Name the server/);
  assert.throws(() => store.save({ name: 'a', command: 'x', url: 'https://e.com/mcp' }), /either a command/);
  assert.throws(() => store.save({ name: 'a' }), /either a command/);
  assert.throws(() => store.save({ name: 'a', url: 'http://example.com/mcp' }), /HTTPS/);
  assert.throws(() => store.save({ name: 'a', url: 'https://user:pw@example.com/mcp' }), /HTTPS/);
  assert.throws(() => store.save({ name: 'a', command: 'npx -y thing\nrm -rf /' }), /one program/);
  assert.throws(() => store.save({ name: 'a', url: 'https://e.com/mcp', env: { A: 'b' } }), /headers/);
  store.save({ name: 'local', url: 'http://127.0.0.1:8080/mcp' });
  const { store: noCrypto } = setup(t, fakeCipher(false));
  assert.throws(() => noCrypto.save({ name: 'a', command: 'x', env: { A: 'b' } }), /Secure storage is unavailable/);
  noCrypto.save({ name: 'plain', command: 'x' }); // no secrets: fine
});

test('trust is per project folder and explicit', t => {
  const { dir, store } = setup(t);
  assert.equal(store.isTrusted(dir), false);
  store.trust(dir);
  assert.equal(store.isTrusted(dir), true);
  assert.equal(store.isTrusted(join(dir, 'other')), false);
  store.untrust(dir);
  assert.equal(store.isTrusted(dir), false);
});
