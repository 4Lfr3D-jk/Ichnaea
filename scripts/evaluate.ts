import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { runAudit } from '../src/audit/run.js';
import { analyze } from '../src/analyze/engine.js';
import { compareWithGroundTruth, type ExpectedFinding } from '../src/analyze/ground-truth.js';
import { startServer } from '../test-site/server.js';

// Mesure du moteur sur le site de test : audit réel (mode test), puis comparaison
// à la vérité terrain. Code de sortie 0 seulement si tout correspond, sans faux positif.
const expected = JSON.parse(readFileSync(new URL('../test-site/expected-findings.json', import.meta.url), 'utf8'))
  .findings as ExpectedFinding[];

const server = await startServer(0);
const port = (server.address() as AddressInfo).port;
const base = `http://127.0.0.1:${port}`;
try {
  const capture = await runAudit({ urls: [`${base}/`, `${base}/checkout.html`], testMode: { port } });
  const result = analyze(capture);
  const cmp = compareWithGroundTruth(result.findings, expected);

  for (const m of cmp.matched) console.log(`OK        ${m.expected.id}  ${m.expected.rule.padEnd(26)} ${m.expected.page}`);
  for (const w of cmp.wrong) console.log(`ERRONÉ    ${w.expected.id}  ${w.expected.rule.padEnd(26)} ${w.problems.join(', ')}`);
  for (const m of cmp.missing) console.log(`MANQUANT  ${m.id}  ${m.rule.padEnd(26)} ${m.page}  (faux négatif)`);
  for (const u of cmp.unexpected) console.log(`EN TROP   --  ${u.rule.padEnd(26)} ${u.title}  (faux positif)`);

  const ok = cmp.matched.length === expected.length && cmp.unexpected.length === 0;
  console.log(
    `\nAttendus : ${expected.length} | trouvés corrects : ${cmp.matched.length} | erronés : ${cmp.wrong.length} | ` +
      `manquants : ${cmp.missing.length} | en trop : ${cmp.unexpected.length} | audit ${capture.durationMs} ms`,
  );
  console.log(ok ? 'RÉSULTAT : vérité terrain retrouvée exactement.' : 'RÉSULTAT : écart avec la vérité terrain.');
  process.exitCode = ok ? 0 : 1;
} finally {
  server.close();
}
