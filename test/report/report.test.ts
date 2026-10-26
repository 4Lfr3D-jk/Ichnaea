import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { analyze } from '../../src/analyze/engine.js';
import { LIMITS } from '../../src/audit/limits.js';
import type { AuditCapture } from '../../src/collect/types.js';
import { escapeHtml, html } from '../../src/report/html.js';
import { buildJsonReport, REPORT_SCHEMA } from '../../src/report/json.js';
import { renderHtmlReport } from '../../src/report/render.js';

// Collecte piégée : du code malveillant dans tous les champs qu'une page peut influencer.
const PAYLOADS = ['<img src=x onerror=alert(1)>', '<script>alert(2)</script>', '<svg onload=alert(3)>', '"><iframe src=javascript:alert(4)>'];

const trap: AuditCapture = {
  tool: 'ichnaea', startedAt: '2026-10-26T10:00:00.000Z', durationMs: 4200, testMode: false, interrupted: true, limits: LIMITS,
  pages: [{
    url: 'https://evil.example/',
    scenarios: [{
      scenario: 'refuse', url: 'https://evil.example/',
      consent: { requested: 'optOut', status: 'failed', cmp: PAYLOADS[1] },
      cmpDetected: [PAYLOADS[1]],
      requests: [{ url: 'https://region1.google-analytics.com/g/collect?v=2&tid=G-X&en=%3Cscript%3E', host: 'region1.google-analytics.com', method: 'GET',
        resourceType: 'image', mainFrame: true, phase: 'before-choice', tMs: 10, postLines: [], pii: [] }],
      dataLayer: { before: [{ event: 'x', a: PAYLOADS[0], b: PAYLOADS[3] }], after: null },
      cookies: { before: [], after: [] }, pii: [], redirectLimitHits: [], error: `boom ${PAYLOADS[2]}`,
    }],
  }],
  blocked: [{ at: '', host: '10.0.0.1', port: 80, reason: 'blocked-ip', detail: PAYLOADS[2] }],
};

const report = renderHtmlReport(trap, analyze(trap));

test('échappement : & < > " \' toujours échappés, fragments html imbriqués conservés', () => {
  assert.equal(escapeHtml(`<a href="x" onclick='y'>&</a>`), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
  assert.equal(html`<b>${'<i>'}</b>${html`<br>`}`.value, '<b>&lt;i&gt;</b><br>');
});

// Balises réellement présentes dans le HTML (le texte échappé « &lt;img … » n'en est pas une).
const tags = [...report.matchAll(/<([a-z][a-z0-9-]*)([^>]*)>/gi)].map((m) => ({ name: m[1].toLowerCase(), attrs: m[2] }));

test('rapport piégé : aucune balise ni attribut dangereux, les charges sont du texte échappé', () => {
  for (const name of ['script', 'img', 'svg', 'iframe', 'object', 'embed', 'link', 'form']) {
    assert.ok(!tags.some((t) => t.name === name), `balise <${name}> présente`);
  }
  assert.ok(!tags.some((t) => /\son[a-z]+\s*=/i.test(t.attrs)), 'attribut on…= présent dans une balise');
  for (const p of PAYLOADS) assert.ok(report.includes(escapeHtml(p)), `charge non retrouvée échappée : ${p}`);
});

test('rapport autonome : politique CSP stricte, aucune ressource externe', () => {
  assert.match(report, /Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'/);
  assert.ok(!tags.some((t) => /\s(src|href|action)\s*=/i.test(t.attrs)), 'attribut src/href/action dans une balise');
  assert.ok(!/url\(/i.test(report.slice(0, report.indexOf('</style>'))), 'url() dans le CSS');
});

test('rapport piégé affiché dans Chromium : aucune alerte, le code est visible comme du texte', async () => {
  const browser = await chromium.launch({ chromiumSandbox: true });
  try {
    const page = await (await browser.newContext()).newPage();
    const dialogs: string[] = [];
    page.on('dialog', async (d) => {
      dialogs.push(d.message());
      await d.dismiss();
    });
    await page.setContent(report);
    await page.waitForTimeout(300);
    assert.deepEqual(dialogs, []);
    assert.equal(await page.locator('script, img, svg, iframe').count(), 0);
    // textContent inclut les sections « Preuves » repliées (innerText ne les compte pas).
    const text = (await page.locator('body').textContent()) ?? '';
    assert.ok(text.includes('<img src=x onerror=alert(1)>'));
    assert.ok(text.includes('ne constitue ni un avis juridique'));
  } finally {
    await browser.close();
  }
});

test('rapport JSON : schéma versionné, relisible', () => {
  const parsed = JSON.parse(buildJsonReport(trap, analyze(trap)));
  assert.equal(parsed.schema, REPORT_SCHEMA);
  assert.ok(Array.isArray(parsed.analysis.findings));
});

const cli = (args: string[]) =>
  spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], { encoding: 'utf8', timeout: 180_000 });

test('CLI : sans argument => aide et code 2 ; URL file:// refusée => code 1', () => {
  assert.equal(cli([]).status, 2);
  const bad = cli(['file:///etc/passwd']);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Protocole refusé/);
});

test('CLI : --test-site ne se combine pas avec une URL (code 2)', () => {
  assert.equal(cli(['--test-site', 'https://example.com/']).status, 2);
});

test('CLI : audit du site de test => rapports HTML et JSON écrits, 5 constats', () => {
  const out = mkdtempSync(path.join(os.tmpdir(), 'ichnaea-cli-'));
  try {
    const run = cli(['--test-site', '--out', out]);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /5 constat\(s\) : 5 fait\(s\)/);
    const [dir] = readdirSync(out);
    assert.ok(existsSync(path.join(out, dir, 'report.html')));
    const json = JSON.parse(readFileSync(path.join(out, dir, 'report.json'), 'utf8'));
    assert.equal(json.analysis.findings.length, 5);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
