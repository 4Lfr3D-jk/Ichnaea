#!/usr/bin/env node
import type { AddressInfo } from 'node:net';
import { parseArgs } from 'node:util';
import { analyze } from './analyze/engine.js';
import { LIMITS, planPages } from './audit/limits.js';
import { runAudit } from './audit/run.js';
import { forTerminal } from './report/text.js';
import { writeReports } from './report/write.js';

// Ligne de commande : ichnaea-audit <url> [<url> <url>] [--out dossier]
//                     ichnaea-audit --test-site [--out dossier]
// Les rapports sont écrits en local uniquement ; rien n'est envoyé à l'extérieur.

const USAGE = `Usage :
  ichnaea-audit <url> [<url> <url>]   audite jusqu'à ${LIMITS.maxPages} pages (http ou https)
  ichnaea-audit --test-site           audite le site de test local (mode test explicite)

Options :
  --out <dossier>   dossier des rapports (défaut : ./ichnaea-reports)
  --visible         ouvre le navigateur à l'écran (sites protégés contre les robots)
  --help            affiche cette aide`;

async function main(): Promise<number> {
  let args;
  try {
    args = parseArgs({
      allowPositionals: true,
      options: { out: { type: 'string' }, 'test-site': { type: 'boolean' }, visible: { type: 'boolean' }, help: { type: 'boolean' } },
    });
  } catch (e) {
    console.error(`${(e as Error).message}\n\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = args;
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  if (values['test-site'] && positionals.length) {
    console.error('--test-site ne se combine pas avec des URL : le mode test n’autorise que le site local.');
    return 2;
  }
  if (!values['test-site'] && positionals.length === 0) {
    console.error(USAGE);
    return 2;
  }

  let stopTestSite: (() => void) | undefined;
  let urls = positionals;
  let testMode: { port: number } | undefined;
  try {
    if (values['test-site']) {
      const { startServer } = await import('../test-site/server.js');
      const server = await startServer(0);
      const port = (server.address() as AddressInfo).port;
      stopTestSite = () => server.close();
      testMode = { port };
      urls = [`http://127.0.0.1:${port}/`, `http://127.0.0.1:${port}/checkout.html`];
      console.log(`Mode test : site local démarré sur 127.0.0.1:${port} (seule adresse autorisée).`);
    } else {
      planPages(urls); // refuse tout de suite une URL invalide ou trop de pages
    }

    console.log(`Audit de ${urls.length} page(s), 3 scénarios chacune (sans choix, refus, acceptation)…`);
    const capture = await runAudit({ urls, testMode, visible: values.visible });
    const analysis = analyze(capture);

    const files = writeReports(capture, analysis, values.out ?? 'ichnaea-reports');

    const { fait, probable } = analysis.counts;
    console.log(
      `${analysis.findings.length} constat(s) : ${fait} fait(s), ${probable} probable(s), ${analysis.counts['invérifiable']} invérifiable(s)` +
        (capture.interrupted ? ' — AUDIT INTERROMPU (durée maximale)' : ''),
    );
    for (const f of analysis.findings) console.log(forTerminal(`  [${f.severity}] [${f.classification}] ${f.title}`));
    console.log(`Rapport : ${files.html}`);
    console.log(`Données : ${files.json}`);
    return 0;
  } catch (e) {
    console.error(forTerminal(`Erreur : ${(e as Error).message}`));
    return 1;
  } finally {
    stopTestSite?.();
  }
}

process.exitCode = await main();
