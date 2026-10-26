import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { analyze } from '../src/analyze/engine.js';
import { parseHits } from '../src/analyze/vendors.js';
import { runAudit } from '../src/audit/run.js';
import { renderHtmlReport } from '../src/report/render.js';
import { forTerminal } from '../src/report/text.js';

// Évaluation de l'outil sur une liste de sites réels (une URL par ligne dans un fichier).
// Usage : npm run bench -- <fichier-urls> [dossier-sortie]
// Écrit un rapport HTML par site et un summary.json pour comparer les résultats.

const [listFile, outArg] = process.argv.slice(2);
if (!listFile) {
  console.error('Usage : npm run bench -- <fichier-urls> [dossier-sortie]');
  process.exit(2);
}
const urls = readFileSync(listFile, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
const outDir = path.resolve(outArg ?? `ichnaea-reports/bench-${new Date().toISOString().slice(0, 16).replace(/:/g, '-')}`);
mkdirSync(outDir, { recursive: true });
const CONCURRENCY = 4;

async function auditOne(url: string) {
  const started = Date.now();
  try {
    const capture = await runAudit({ urls: [url] });
    const analysis = analyze(capture);
    const host = new URL(url).host;
    writeFileSync(path.join(outDir, `${host}.html`), renderHtmlReport(capture, analysis));
    const scenarios = capture.pages[0]?.scenarios ?? [];
    return {
      url,
      durationMs: capture.durationMs,
      interrupted: capture.interrupted,
      blocked: capture.blocked.length,
      scenarios: scenarios.map((s) => {
        const hits = s.requests.flatMap(parseHits);
        const count = (phase: string) =>
          hits.filter((h) => h.request.phase === phase).reduce<Record<string, number>>((acc, h) => {
            acc[h.vendor] = (acc[h.vendor] ?? 0) + 1;
            return acc;
          }, {});
        return {
          scenario: s.scenario,
          status: s.status,
          error: s.error,
          consent: s.consent.status,
          cmp: s.consent.cmp ?? s.cmpDetected.join(',') ?? '',
          requests: s.requests.length,
          before: count('before-choice'),
          after: count('after-choice'),
          cookiesBefore: s.cookies.before.map((c) => c.name),
        };
      }),
      findings: analysis.findings.map((f) => `${f.severity}|${f.classification}|${f.rule}|${f.title}`),
    };
  } catch (e) {
    return { url, durationMs: Date.now() - started, fatal: (e as Error).message.split('\n')[0] };
  }
}

const results: unknown[] = [];
const queue = [...urls];
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (queue.length) {
      const url = queue.shift()!;
      const r = await auditOne(url);
      results.push(r);
      console.log(forTerminal(`[${results.length}/${urls.length}] ${url} — ${'fatal' in r ? `ERREUR ${r.fatal}` : `${r.findings.length} constat(s)`}`));
    }
  }),
);
writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(results, null, 2));
console.log(`Résumé : ${path.join(outDir, 'summary.json')}`);
