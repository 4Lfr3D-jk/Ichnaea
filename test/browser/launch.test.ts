import { test } from 'node:test';
import assert from 'node:assert/strict';
import { launchGuardedBrowser, standardUserAgent } from '../../src/browser/launch.js';
import { LIMITS, openAuditPage } from '../../src/audit/limits.js';

test('identité standard de Chrome, au format réduit, selon le système', () => {
  assert.equal(
    standardUserAgent('156.0.8078.4', 'darwin'),
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36',
  );
  assert.match(standardUserAgent('156.0.8078.4', 'win32'), /Windows NT 10\.0; Win64; x64.*Chrome\/156\.0\.0\.0/);
});

test('la page d’audit s’annonce comme Chrome standard, plus comme « HeadlessChrome »', async () => {
  const g = await launchGuardedBrowser();
  try {
    const { page } = await openAuditPage(g.browser, LIMITS, g.userAgent);
    const ua = (await page.evaluate('navigator.userAgent')) as string;
    assert.ok(!ua.includes('Headless'), ua);
    assert.equal(ua, g.userAgent);
  } finally {
    await g.close();
  }
});
