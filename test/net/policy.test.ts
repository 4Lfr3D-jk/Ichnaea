import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, type Resolver } from '../../src/net/policy.js';

const PUBLIC_IP = '93.184.215.14';
const fakeDns = (table: Record<string, string[]>): Resolver => async (host) => {
  if (!(host in table)) throw new Error('ENOTFOUND');
  return table[host];
};
const dns = fakeDns({
  'public.example': [PUBLIC_IP],
  'rebind.example': [PUBLIC_IP, '127.0.0.1'],
  'meta.example': ['169.254.169.254'],
  '127.0.0.1.nip.io': ['127.0.0.1'],
  'v6local.example': ['::1'],
});

async function reason(host: string, port = 443) {
  const d = await decide(host, port, {}, dns);
  return d.allowed ? 'allowed' : d.reason;
}

test('domaine public autorisé, avec l’IP vérifiée', async () => {
  assert.deepEqual(await decide('public.example', 443, {}, dns), { allowed: true, ip: PUBLIC_IP });
});

test('noms réservés au réseau local bloqués', async () => {
  for (const h of ['localhost', 'LOCALHOST.', 'app.localhost', 'metadata.google.internal', 'nas.local', 'intranet', 'box.home.arpa']) {
    assert.equal(await reason(h), 'blocked-hostname', h);
  }
});

test('IP déguisées bloquées (après normalisation par le parseur d’URL, comme dans Chromium)', async () => {
  for (const raw of ['http://2130706433/', 'http://0x7f.1/', 'http://0177.0.0.1/', 'http://127.1/', 'http://[::ffff:127.0.0.1]/', 'http://[::1]/', 'http://169.254.169.254/']) {
    const host = new URL(raw).hostname;
    assert.equal(await reason(host, 80), 'blocked-ip', raw);
  }
});

test('domaine qui pointe vers une IP interne bloqué', async () => {
  assert.equal(await reason('meta.example'), 'blocked-ip');
  assert.equal(await reason('127.0.0.1.nip.io'), 'blocked-ip');
  assert.equal(await reason('v6local.example'), 'blocked-ip');
});

test('domaine qui mélange IP publique et privée bloqué', async () => {
  assert.equal(await reason('rebind.example'), 'blocked-ip');
});

test('échec DNS = bloqué (fail closed)', async () => {
  assert.equal(await reason('inconnu.example'), 'dns-failure');
});

test('ports autres que 80 et 443 bloqués', async () => {
  assert.equal(await reason('public.example', 22), 'blocked-port');
  assert.equal(await reason('public.example', 8080), 'blocked-port');
  assert.equal(await reason('public.example', 80), 'allowed');
});

test('mode test : seul 127.0.0.1:<port de test> est autorisé', async () => {
  const policy = { testMode: { host: '127.0.0.1' as const, port: 4173 } };
  assert.deepEqual(await decide('127.0.0.1', 4173, policy, dns), { allowed: true, ip: '127.0.0.1' });
  for (const [h, p] of [['127.0.0.1', 4174], ['localhost', 4173], ['public.example', 443], ['169.254.169.254', 80]] as const) {
    const d = await decide(h, p, policy, dns);
    assert.equal(d.allowed ? 'allowed' : d.reason, 'test-mode-only', `${h}:${p}`);
  }
});
