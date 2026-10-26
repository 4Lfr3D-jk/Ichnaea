import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { runAudit } from '../../src/audit/run.js';
import { analyze } from '../../src/analyze/engine.js';
import { compareWithGroundTruth, type ExpectedFinding } from '../../src/analyze/ground-truth.js';
import type { AuditCapture } from '../../src/collect/types.js';
import { startServer } from '../../test-site/server.js';

const expected = JSON.parse(readFileSync(new URL('../../test-site/expected-findings.json', import.meta.url), 'utf8'))
  .findings as ExpectedFinding[];

let server: http.Server;
let capture: AuditCapture;

before(async () => {
  server = await startServer(0);
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  capture = await runAudit({ urls: [`${base}/`, `${base}/checkout.html`], testMode: { port } });
});

after(() => server.close());

test('vérité terrain du site de test retrouvée exactement (0 faux positif, 0 faux négatif)', () => {
  const cmp = compareWithGroundTruth(analyze(capture).findings, expected);
  assert.deepEqual(cmp.missing, [], 'faux négatifs');
  assert.deepEqual(cmp.wrong, [], 'classe ou gravité erronée');
  assert.deepEqual(cmp.unexpected.map((f) => f.key), [], 'faux positifs');
  assert.equal(cmp.matched.length, 5);
});

test('déterminisme : même collecte => mêmes constats, dans le même ordre', () => {
  const a = analyze(structuredClone(capture));
  const b = analyze(structuredClone(capture));
  assert.deepEqual(a, b);
});

test('chaque constat a une classe, une gravité, une confiance et au moins une preuve', () => {
  for (const f of analyze(capture).findings) {
    assert.ok(['fait', 'probable', 'invérifiable'].includes(f.classification));
    assert.ok(['high', 'medium', 'low', 'info'].includes(f.severity));
    assert.ok(['high', 'medium', 'low'].includes(f.confidence));
    assert.ok(f.evidence.length > 0, f.key);
  }
});
