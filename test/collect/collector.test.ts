import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { runAudit } from '../../src/audit/run.js';
import { buildInitResponse } from '../../src/collect/autoconsent.js';
import type { AuditCapture, CapturedRequest, ScenarioCapture } from '../../src/collect/types.js';
import { LIMITS } from '../../src/audit/limits.js';
import { startServer } from '../../test-site/server.js';

let server: http.Server;
let port: number;
let capture: AuditCapture;

before(async () => {
  server = await startServer(0);
  port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  capture = await runAudit({ urls: [`${base}/`, `${base}/checkout.html`], testMode: { port } });
});

after(() => server.close());

const scenario = (page: number, name: string): ScenarioCapture => {
  const s = capture.pages[page].scenarios.find((x) => x.scenario === name);
  assert.ok(s, `scénario ${name} absent`);
  return s;
};
const hits = (s: ScenarioCapture, vendor: 'ga4' | 'meta'): CapturedRequest[] =>
  s.requests.filter((r) => new URL(r.url).pathname === (vendor === 'ga4' ? '/g/collect' : '/tr/'));
const param = (r: CapturedRequest, k: string) => new URL(r.url).searchParams.get(k);

test('audit complet, non interrompu, aucune requête bloquée en mode test', () => {
  assert.equal(capture.interrupted, false);
  assert.equal(capture.testMode, true);
  assert.equal(capture.pages.length, 2);
  assert.deepEqual(capture.blocked, []);
  for (const p of capture.pages) for (const s of p.scenarios) assert.equal(s.error, undefined, `${p.url} ${s.scenario}`);
});

test('D1 observable : GA4 page_view avant tout choix, sans interaction', () => {
  const s = scenario(0, 'initial');
  assert.equal(s.consent.status, 'not-requested');
  const pv = hits(s, 'ga4').filter((r) => param(r, 'en') === 'page_view');
  assert.equal(pv.length, 1);
  assert.equal(pv[0].phase, 'before-choice');
});

test('D4 observable : aucune requête Meta avant le refus, une après', () => {
  const s = scenario(0, 'refuse');
  assert.deepEqual(s.consent, { requested: 'optOut', status: 'done', cmp: 'ichnaea-test-site', tMs: s.consent.tMs });
  const meta = hits(s, 'meta');
  assert.equal(meta.filter((r) => r.phase === 'before-choice').length, 0);
  assert.equal(meta.filter((r) => r.phase === 'after-choice').length, 1);
});

test('D2 et D3 observables sur la page paiement après acceptation', () => {
  const s = scenario(1, 'accept');
  assert.equal(s.consent.status, 'done');
  const ga4 = hits(s, 'ga4');
  const purchases = ga4.filter((r) => param(r, 'en') === 'purchase');
  assert.equal(purchases.length, 2);
  assert.ok(purchases.every((r) => r.phase === 'after-choice' && param(r, 'ep.transaction_id') === 'T-1001'));
  const checkout = ga4.filter((r) => param(r, 'en') === 'begin_checkout');
  assert.equal(checkout.length, 1);
  assert.equal(param(checkout[0], 'cu'), null);
});

test('page paiement sans choix ou avec refus : aucune mesure (contrôle négatif)', () => {
  assert.equal(hits(scenario(1, 'initial'), 'ga4').length, 0);
  assert.equal(hits(scenario(1, 'refuse'), 'ga4').length, 0);
});

test('D5 observable : la valeur <script> est dans la copie du dataLayer', () => {
  const dl = JSON.stringify(scenario(0, 'initial').dataLayer.before);
  assert.ok(dl.includes('"search_term":"<script>alert(\\"ichnaea-test\\")</script>"'), dl);
});

test('cookies résumés sans valeur', () => {
  const after = scenario(0, 'accept').cookies.after;
  const c = after.find((x) => x.name === 'consent');
  assert.ok(c);
  assert.equal(c.valueLength, 'granted'.length);
  assert.ok(!('value' in c));
});

test('la règle du site de test n’est chargée qu’en mode test', () => {
  assert.ok(buildInitResponse(true).includes('ichnaea-test-site'));
  assert.ok(!buildInitResponse(false).includes('ichnaea-test-site'));
});

test('mode test : une URL hors du site de test est refusée avant tout lancement', async () => {
  await assert.rejects(runAudit({ urls: ['https://example.com/'], testMode: { port } }), /Mode test/);
});

test('mode normal : une page interne bloquée par le garde-fou est une erreur, pas une page « sans défaut »', async () => {
  const blocked = await runAudit({ urls: ['http://192.168.1.1/'], scenarios: ['initial'] });
  const s = blocked.pages[0].scenarios[0];
  assert.match(s.error ?? '', /bloquée par le garde-fou réseau \(blocked-ip\)/);
  assert.ok(blocked.blocked.some((b) => b.host === '192.168.1.1'));
});

test('page en erreur HTTP (404) : erreur explicite, jamais analysée comme une page normale', async () => {
  const r = await runAudit({ urls: [`http://127.0.0.1:${port}/introuvable`], testMode: { port }, scenarios: ['initial'] });
  assert.equal(r.pages[0].scenarios[0].error, 'La page a répondu par une erreur (HTTP 404)');
});

test('durée maximale dépassée : résultat partiel marqué interrompu', async () => {
  const short = await runAudit({
    urls: [`http://127.0.0.1:${port}/`],
    testMode: { port },
    limits: { ...LIMITS, auditTimeoutMs: 1_500 },
  });
  assert.equal(short.interrupted, true);
});
