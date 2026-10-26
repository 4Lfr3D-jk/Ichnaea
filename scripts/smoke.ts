import { launchGuardedBrowser } from '../src/browser/launch.js';

// Test minimal : ouvre example.com avec le navigateur protégé d'Ichnaea
// (sandbox actif, contexte jetable, tout le trafic passe par le proxy de garde).
const guarded = await launchGuardedBrowser();
try {
  const context = await guarded.browser.newContext();
  const page = await context.newPage();
  const response = await page.goto('https://example.com', { timeout: 30_000 });
  console.log('status :', response?.status());
  console.log('title  :', await page.title());
  console.log('browser:', guarded.browser.version());
  console.log('bloqué :', guarded.proxy.blocked.length, 'requête(s)');
  await context.close();
} finally {
  await guarded.close();
}
