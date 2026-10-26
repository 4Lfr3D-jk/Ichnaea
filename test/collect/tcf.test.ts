import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { runAudit } from '../../src/audit/run.js';
import { analyze } from '../../src/analyze/engine.js';

// Page qui simule une CMP compatible TCF DÉFECTUEUSE : après un refus, __tcfapi annonce
// encore un consentement pour les finalités 1 et 7. La bannière reprend le format du site
// de test (la règle autoconsent du mode test la pilote).
const PAGE = `<!doctype html><html><body>
<div id="banner" role="dialog" aria-label="Consentement aux cookies">
  <button id="accept">Accepter</button><button id="refuse">Refuser</button>
</div>
<script>
  var choice = null;
  window.__tcfapi = function (cmd, version, cb) {
    if (cmd !== 'getTCData') return;
    var consents = choice ? { 1: true, 7: true, 3: false } : {};
    cb({ cmpId: 999, gdprApplies: true, eventStatus: choice ? 'useractioncomplete' : 'cmpuishown',
         purpose: { consents: consents }, vendor: { consents: choice ? { 1: true, 2: true } : {} } }, true);
  };
  document.getElementById('accept').onclick = function () { choice = 'accept'; document.getElementById('banner').hidden = true; };
  document.getElementById('refuse').onclick = function () { choice = 'refuse'; document.getElementById('banner').hidden = true; };
</script></body></html>`;

let server: http.Server;
let port: number;

before(async () => {
  server = http.createServer((_req, res) => res.writeHead(200, { 'Content-Type': 'text/html' }).end(PAGE));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as AddressInfo).port;
});

after(() => server.close());

test('signal TCF lu avant et après le choix, incohérence après refus détectée', async () => {
  const capture = await runAudit({ urls: [`http://127.0.0.1:${port}/`], testMode: { port }, scenarios: ['refuse'] });
  const s = capture.pages[0].scenarios[0];
  assert.equal(s.consent.status, 'done');
  assert.deepEqual(s.tcf?.before?.purposeConsents, []);
  assert.deepEqual(s.tcf?.after?.purposeConsents, [1, 7]);
  assert.equal(s.tcf?.after?.vendorConsents, 2);
  const f = analyze(capture).findings.filter((x) => x.rule === 'tcf-signal');
  assert.deepEqual(f.map((x) => x.title), ['Signal TCF : consentement transmis malgré un refus']);
});
