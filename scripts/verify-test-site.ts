import type { Browser, Page } from 'playwright';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { launchGuardedBrowser } from '../src/browser/launch.js';
import { startServer } from '../test-site/server.js';

// Bloc 1 : prouve que chacun des 5 défauts volontaires est observable dans un vrai
// navigateur, et que la vérité terrain (expected-findings.json) liste exactement ces 5 défauts.
type Hit = { kind: string; params: Record<string, string> };
type Result = { id: string; ok: boolean; detail: string };

const results: Result[] = [];
const check = (id: string, ok: boolean, detail: string) => results.push({ id, ok, detail });

async function session<T>(browser: Browser, fn: (page: Page, hits: Hit[]) => Promise<T>): Promise<T> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const hits: Hit[] = [];
  page.on('request', (req) => {
    const u = new URL(req.url());
    const kind = u.pathname === '/g/collect' ? 'ga4' : u.pathname === '/tr/' ? 'meta' : null;
    if (kind) hits.push({ kind, params: Object.fromEntries(u.searchParams) });
  });
  try {
    return await fn(page, hits);
  } finally {
    await context.close();
  }
}

const server = await startServer(0); // port libre choisi par le système
const port = (server.address() as AddressInfo).port;
const base = `http://127.0.0.1:${port}`;
// Mode test explicite : le proxy de garde n'autorise que ce site local.
const guarded = await launchGuardedBrowser({ testMode: { port } });
const browser = guarded.browser;

try {
  // Scénario A : aucune interaction -> D1 et D5
  await session(browser, async (page, hits) => {
    await page.goto(base + '/');
    await page.waitForLoadState('networkidle');
    const cookie = await page.evaluate(() => document.cookie);
    const pageViews = hits.filter((h) => h.kind === 'ga4' && h.params.en === 'page_view');
    check('D1', !cookie.includes('consent=') && pageViews.length >= 1,
      `cookie de consentement absent: ${!cookie.includes('consent=')}, page_view GA4 vus: ${pageViews.length}`);

    const dl = JSON.stringify(await page.evaluate(() => (window as any).dataLayer));
    check('D5', dl.includes('<script>alert("ichnaea-test")</script>'.replace(/"/g, '\\"')),
      `dataLayer contient la valeur <script>: ${dl.includes('<script>')}`);
  });

  // Scénario B : refus -> D4 (et aucune requête Meta avant le clic)
  await session(browser, async (page, hits) => {
    await page.goto(base + '/');
    await page.waitForLoadState('networkidle');
    const metaBefore = hits.filter((h) => h.kind === 'meta').length;
    await page.click('#refuse');
    await page.waitForTimeout(500);
    const metaAfter = hits.filter((h) => h.kind === 'meta').length;
    check('D4', metaBefore === 0 && metaAfter >= 1, `requêtes Meta avant refus: ${metaBefore}, après refus: ${metaAfter}`);
  });

  // Scénario C : acceptation puis paiement -> D2 et D3
  await session(browser, async (page, hits) => {
    await page.goto(base + '/');
    await page.click('#accept');
    await page.waitForTimeout(300);
    hits.length = 0; // on ne garde que ce qui part depuis la page paiement
    await page.goto(base + '/checkout.html');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(300);

    const purchases = hits.filter((h) => h.kind === 'ga4' && h.params.en === 'purchase');
    const sameId = purchases.length > 0 && purchases.every((p) => p.params['ep.transaction_id'] === 'T-1001');
    check('D2', purchases.length === 2 && sameId, `purchase GA4 vus: ${purchases.length}, même transaction_id: ${sameId}`);

    const checkouts = hits.filter((h) => h.kind === 'ga4' && h.params.en === 'begin_checkout');
    const c = checkouts[0];
    check('D3', checkouts.length === 1 && !!c.params['epn.value'] && !('cu' in c.params),
      `begin_checkout vus: ${checkouts.length}, value présent: ${!!c?.params['epn.value']}, cu absent: ${!!c && !('cu' in c.params)}`);
  });

  // Cohérence de la vérité terrain : exactement D1..D5
  const truth = JSON.parse(readFileSync(new URL('../test-site/expected-findings.json', import.meta.url), 'utf8'));
  const ids = truth.findings.map((f: { id: string }) => f.id).join(',');
  check('VERITE', ids === 'D1,D2,D3,D4,D5', `expected-findings.json liste: ${ids}`);
  check('GARDE', guarded.proxy.blocked.length === 0, `requêtes bloquées par le proxy: ${guarded.proxy.blocked.length}`);
} finally {
  await guarded.close();
  server.close();
}

for (const r of results) console.log(`${r.ok ? 'OK    ' : 'ÉCHEC '} ${r.id.padEnd(7)} ${r.detail}`);
const failed = results.filter((r) => !r.ok).length;
console.log(failed === 0 ? `\n${results.length}/${results.length} contrôles réussis.` : `\n${failed} contrôle(s) en échec.`);
process.exitCode = failed === 0 ? 0 : 1;
