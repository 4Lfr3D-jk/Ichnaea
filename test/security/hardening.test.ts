import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { launchGuardedBrowser } from '../../src/browser/launch.js';
import { LIMITS, openAuditPage } from '../../src/audit/limits.js';
import { attachAutoconsent } from '../../src/collect/autoconsent.js';
import { runAudit } from '../../src/audit/run.js';
import { maskBody, maskUrl } from '../../src/privacy/mask.js';
import { forTerminal } from '../../src/report/text.js';
import { buildJsonReport, UNTRUSTED_NOTICE } from '../../src/report/json.js';
import { analyze } from '../../src/analyze/engine.js';

// Chaque test rejoue une attaque relevée par l'audit de sécurité d'octobre 2026.

const HOSTILE_TCF = `<!doctype html><body><script>
  var big = {}; for (var i = 0; i < 50000; i++) big[i] = true;
  window.__tcfapi = function (c, v, cb) { cb({ cmpId: 'x'.repeat(9999), eventStatus: 'y'.repeat(9999),
    purpose: { consents: big }, vendor: { consents: big } }, true); };
</script></body>`;

const INIT_SPAM = `<!doctype html><body><script>
  window.__received = 0;
  window.autoconsentReceiveMessage = function () { window.__received++; };
  for (var i = 0; i < 50; i++) window.autoconsentSendMessage({ type: 'init', url: location.href });
</script></body>`;

let server: http.Server;
let port: number;

before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/file') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="x.bin"' }).end('x'.repeat(1000));
      return;
    }
    const body = req.url === '/tcf' ? HOSTILE_TCF : req.url === '/spam' ? INIT_SPAM : '<a id="dl" href="/file">x</a>';
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(body);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as AddressInfo).port;
});

after(() => server.close());

test('texte géant piégé : masquage rapide (plus de blocage de plusieurs secondes)', () => {
  const started = Date.now();
  for (const v of ['a@' + '.'.repeat(50_000), 'a'.repeat(50_000) + '@', '0' + '1'.repeat(50_000)]) {
    const m = maskUrl(`https://x.fr/?q=${encodeURIComponent(v)}`);
    assert.deepEqual(m.pii, ['long-value']);
    maskBody(JSON.stringify({ v }));
  }
  assert.ok(Date.now() - started < 500, `${Date.now() - started} ms`);
});

test('JSON imbriqué à l’extrême ou corps énorme : aucun plantage', () => {
  const deep = '['.repeat(5_000) + ']'.repeat(5_000);
  assert.doesNotThrow(() => maskBody(deep));
  assert.match(maskBody('{"a":"' + 'x'.repeat(300_000) + '"}').lines[0], /trop volumineux/);
});

test('séquences de contrôle du Terminal neutralisées', () => {
  assert.equal(forTerminal('ok \x1b]0;pwned\x07 \x1b[2J fin'), 'ok �]0;pwned� �[2J fin');
  assert.equal(forTerminal('ligne 1\nligne 2\tindent'), 'ligne 1\nligne 2\tindent');
});

test('rapport JSON : avertissement « contenu non fiable » présent', () => {
  const capture = { tool: 'ichnaea' as const, startedAt: '', durationMs: 0, testMode: true, interrupted: false, limits: LIMITS, pages: [], blocked: [] };
  assert.equal(JSON.parse(buildJsonReport(capture, analyze(capture))).untrustedContentNotice, UNTRUSTED_NOTICE);
});

test('téléchargement forcé par une page : refusé', async () => {
  const g = await launchGuardedBrowser({ testMode: { port } });
  try {
    const { page } = await openAuditPage(g.browser, LIMITS, g.userAgent);
    await page.goto(`http://127.0.0.1:${port}/`);
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#dl')]);
    assert.ok(await download.failure(), 'le téléchargement aurait dû être annulé');
  } finally {
    await g.close();
  }
});

test('page qui réclame 50 fois les règles autoconsent : 10 réponses au plus', async () => {
  const g = await launchGuardedBrowser({ testMode: { port } });
  try {
    const { page } = await openAuditPage(g.browser, LIMITS, g.userAgent);
    await attachAutoconsent(page, { includeTestRule: true });
    await page.goto(`http://127.0.0.1:${port}/spam`);
    await page.waitForTimeout(1500);
    assert.equal(await page.evaluate('window.__received'), 10);
  } finally {
    await g.close();
  }
});

test('faux signal TCF démesuré : valeurs bornées et typées', async () => {
  const c = await runAudit({ urls: [`http://127.0.0.1:${port}/tcf`], testMode: { port }, scenarios: ['initial'] });
  const tcf = c.pages[0].scenarios[0].tcf?.before;
  assert.ok(tcf);
  assert.ok(tcf.purposeConsents.length <= 24);
  assert.ok((tcf.eventStatus ?? '').length <= 40);
  assert.equal(tcf.cmpId, undefined);
  assert.equal(tcf.vendorConsents, 50_000);
});

test('600 requêtes bloquées : journal plafonné à 500', async () => {
  const g = await launchGuardedBrowser();
  try {
    const page = await (await g.browser.newContext()).newPage();
    await page.setContent('<p>x</p>');
    await page.evaluate(`Promise.all(Array.from({ length: 600 }, (_, i) => fetch('http://10.0.0.1/' + i, { mode: 'no-cors' }).catch(() => null)))`);
    assert.equal(g.proxy.blocked.length, 500);
  } finally {
    await g.close();
  }
});
