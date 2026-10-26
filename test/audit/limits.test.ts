import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { launchGuardedBrowser } from '../../src/browser/launch.js';
import { AuditTimeoutError, LIMITS, openAuditPage, planPages, withDeadline } from '../../src/audit/limits.js';

let server: http.Server;
let port: number;

before(async () => {
  server = http.createServer((req, res) => {
    const url = req.url ?? '/';
    if (url.startsWith('/r/')) {
      const n = Number(url.split('/')[2]);
      if (n > 0) {
        res.writeHead(302, { Location: `/r/${n - 1}` }).end();
        return;
      }
    }
    if (url === '/slow') return; // ne répond jamais
    if (url === '/with-ad-frame') {
      res.writeHead(200, { 'Content-Type': 'text/html' }).end('<h1>page</h1><iframe src="/r/8"></iframe>');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html' }).end('ok');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as AddressInfo).port;
});

after(() => {
  server.closeAllConnections();
  server.close();
});

test('les limites officielles sont celles de SECURITY.md', () => {
  assert.deepEqual(LIMITS, { maxRedirects: 5, pageTimeoutMs: 30_000, auditTimeoutMs: 180_000, maxPages: 3 });
});

test('5 redirections acceptées, la 6e refusée avant d’être suivie', async () => {
  const g = await launchGuardedBrowser({ testMode: { port } });
  try {
    const { page, redirectLimitHits } = await openAuditPage(g.browser);
    assert.equal((await page.goto(`http://127.0.0.1:${port}/r/5`))?.status(), 200);
    await assert.rejects(page.goto(`http://127.0.0.1:${port}/r/6`), /ERR_BLOCKED_BY_CLIENT/);
    assert.deepEqual(redirectLimitHits, [`http://127.0.0.1:${port}/r/1`]);
  } finally {
    await g.close();
  }
});

test('20 sites FR : iframe tierce qui dépasse la limite => bloquée, mais pas comptée comme page incomplète', async () => {
  const g = await launchGuardedBrowser({ testMode: { port } });
  try {
    const { page, redirectLimitHits } = await openAuditPage(g.browser);
    const frameRequests: string[] = [];
    page.on('request', (r) => frameRequests.push(new URL(r.url()).pathname));
    assert.equal((await page.goto(`http://127.0.0.1:${port}/with-ad-frame`))?.status(), 200);
    await page.waitForTimeout(500);
    assert.deepEqual(redirectLimitHits, []);
    assert.ok(frameRequests.includes('/r/3'), 'la chaîne de l’iframe a bien commencé');
    assert.ok(!frameRequests.includes('/r/2'), 'la 6e redirection de l’iframe ne doit pas être suivie');
  } finally {
    await g.close();
  }
});

test('délai par page appliqué', async () => {
  const g = await launchGuardedBrowser({ testMode: { port } });
  try {
    const { page } = await openAuditPage(g.browser, { ...LIMITS, pageTimeoutMs: 500 });
    const started = Date.now();
    await assert.rejects(page.goto(`http://127.0.0.1:${port}/slow`), /Timeout/);
    assert.ok(Date.now() - started < 5_000);
  } finally {
    await g.close();
  }
});

test('durée maximale d’audit : interruption et fermeture', async () => {
  let closed = false;
  await assert.rejects(
    withDeadline(200, () => new Promise(() => undefined), async () => {
      closed = true;
    }),
    AuditTimeoutError,
  );
  assert.equal(closed, true);
});

test('durée maximale d’audit : un audit rapide n’est pas interrompu', async () => {
  assert.equal(await withDeadline(1_000, async () => 'fini', async () => undefined), 'fini');
});

test('3 pages maximum, doublons fusionnés, URL invalides refusées', () => {
  assert.equal(planPages(['https://a.example/', 'https://a.example/', 'https://a.example/b']).length, 2);
  assert.throws(() => planPages(['https://a.example/1', 'https://a.example/2', 'https://a.example/3', 'https://a.example/4']), /Trop de pages/);
  assert.throws(() => planPages([]), /Aucune page/);
  assert.throws(() => planPages(['file:///etc/passwd']), /Protocole refusé/);
});
