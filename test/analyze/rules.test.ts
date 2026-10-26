import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../../src/analyze/engine.js';
import { parseHits } from '../../src/analyze/vendors.js';
import { LIMITS } from '../../src/audit/limits.js';
import type { AuditCapture, CapturedRequest, CookieSummary, Phase, ScenarioCapture } from '../../src/collect/types.js';
import type { PiiKind } from '../../src/privacy/mask.js';

// Collectes fabriquées à la main pour tester les règles sur des cas réels délicats.
const PAGE = 'https://shop.example/';
const GA = 'https://region1.google-analytics.com/g/collect?v=2&tid=G-ABC123&cid=1.2';

function req(url: string, phase: Phase, tMs: number, extra: Partial<CapturedRequest> = {}): CapturedRequest {
  return { url, host: new URL(url).host, method: 'GET', resourceType: 'image', mainFrame: true, phase, tMs, postLines: [], pii: [], ...extra };
}

function scenario(name: ScenarioCapture['scenario'], requests: CapturedRequest[], extra: Partial<ScenarioCapture> = {}): ScenarioCapture {
  return {
    scenario: name,
    url: PAGE,
    consent:
      name === 'initial'
        ? { requested: 'none', status: 'not-requested', cmp: null }
        : { requested: name === 'refuse' ? 'optOut' : 'optIn', status: 'done', cmp: 'didomi', tMs: 2000 },
    cmpDetected: ['didomi'],
    requests,
    dataLayer: { before: [], after: null },
    cookies: { before: [], after: [] },
    pii: [],
    redirectLimitHits: [],
    ...extra,
  };
}

function capture(scenarios: ScenarioCapture[], extra: Partial<AuditCapture> = {}): AuditCapture {
  return {
    tool: 'ichnaea', startedAt: '2026-10-26T00:00:00.000Z', durationMs: 1, testMode: false, interrupted: false,
    limits: LIMITS, pages: [{ url: PAGE, scenarios }], blocked: [], ...extra,
  };
}

const rules = (c: AuditCapture) => analyze(c).findings.map((f) => `${f.rule}:${f.classification}:${f.severity}`);

test('signature GA4 reconnue sur un domaine first-party (server-side GTM)', () => {
  const hits = parseHits(req('https://sgtm.shop.example/g/collect?v=2&tid=G-ABC123&en=page_view', 'before-choice', 10));
  assert.equal(hits[0]?.vendor, 'ga4');
});

test('chemin /g/collect sans la signature GA4 complète : non reconnu', () => {
  assert.deepEqual(parseHits(req('https://x.example/g/collect?foo=bar', 'before-choice', 10)), []);
});

test('GA4 en POST : une ligne de corps = un événement, avec les paramètres communs', () => {
  const hits = parseHits(req(`${GA}&cu=EUR`, 'after-choice', 10, { method: 'POST', postLines: ['en=page_view', 'en=scroll&epn.percent_scrolled=90'] }));
  assert.deepEqual(hits.map((h) => [h.event, h.params.cu]), [['page_view', 'EUR'], ['scroll', 'EUR']]);
});

test('Google Ads : conversion reconnue', () => {
  const hits = parseHits(req('https://googleads.g.doubleclick.net/pagead/viewthroughconversion/123/?label=x', 'before-choice', 10));
  assert.equal(hits[0]?.vendor, 'google-ads');
});

test('Consent Mode refusé (gcs=G100) : règle dédiée de gravité basse, pas « avant consentement »', () => {
  const r = rules(capture([scenario('initial', [req(`${GA}&en=page_view&gcs=G100`, 'before-choice', 50)])]));
  assert.deepEqual(r, ['consent-mode-ping:fait:low']);
});

test('Consent Mode accordé (gcs=G111) avant choix : bien « avant consentement »', () => {
  const r = rules(capture([scenario('initial', [req(`${GA}&en=page_view&gcs=G111`, 'before-choice', 50)])]));
  assert.deepEqual(r, ['tracking-before-consent:fait:high']);
});

test('un même défaut vu dans 3 scénarios donne UN constat avec 3 preuves', () => {
  const pv = () => [req(`${GA}&en=page_view`, 'before-choice', 50)];
  const f = analyze(capture([scenario('initial', pv()), scenario('refuse', pv()), scenario('accept', pv())])).findings;
  assert.equal(f.length, 1);
  assert.equal(f[0].evidence.length, 3);
});

test('bannière non reconnue : refus « invérifiable », jamais de constat « après refus »', () => {
  const notFound = { requested: 'optOut' as const, status: 'popup-not-found' as const, cmp: null };
  const r = rules(capture([scenario('refuse', [req('https://www.facebook.com/tr/?id=1&ev=PageView', 'after-choice', 3000)], { consent: notFound, cmpDetected: [] })]));
  assert.deepEqual(r, ['consent-action-unverified:invérifiable:medium']);
});

test('événement identique 2 fois en moins d’une seconde : doublon « probable »', () => {
  const r = rules(capture([scenario('accept', [
    req(`${GA}&en=add_to_cart&cu=EUR&epn.value=10&_s=1`, 'before-choice', 100),
    req(`${GA}&en=add_to_cart&cu=EUR&epn.value=10&_s=2`, 'before-choice', 400),
  ])]));
  assert.ok(r.includes('duplicate-event:probable:medium'), r.join());
});

test('même événement espacé de plus d’une seconde ou user_engagement répété : pas de doublon', () => {
  const r = rules(capture([scenario('accept', [
    req(`${GA}&en=view_item_list&_s=1`, 'after-choice', 2100),
    req(`${GA}&en=view_item_list&_s=2`, 'after-choice', 3500),
    req(`${GA}&en=user_engagement&_et=10`, 'after-choice', 2200),
    req(`${GA}&en=user_engagement&_et=20`, 'after-choice', 2300),
  ])]));
  assert.ok(!r.some((x) => x.startsWith('duplicate-event')), r.join());
});

test('purchase sans transaction_id : paramètre manquant', () => {
  const r = rules(capture([scenario('accept', [req(`${GA}&en=purchase&cu=EUR&epn.value=10`, 'after-choice', 2100)])]));
  assert.deepEqual(r, ['missing-ecommerce-param:fait:medium']);
});

test('20 sites FR : champ `em` Google Ads après acceptation => gravité basse ; avant le choix => haute', () => {
  const ads = 'https://www.google.com/pagead/1p-conversion/123/?label=x&em=[masqué:sensitive-key]';
  const after = rules(capture([scenario('accept', [req(ads, 'after-choice', 2500, { pii: ['sensitive-key'] })])]));
  const before = rules(capture([scenario('initial', [req(ads, 'before-choice', 500, { pii: ['sensitive-key'] })])]));
  assert.ok(after.includes('pii-in-tracking:probable:low'), after.join());
  assert.ok(before.includes('pii-in-tracking:probable:high'), before.join());
});

test('données personnelles : e-mail = fait, hash seul = probable', () => {
  const email: PiiKind[] = ['email'];
  const hash: PiiKind[] = ['hash'];
  const a = rules(capture([scenario('accept', [req(`${GA}&en=sign_up`, 'after-choice', 2100, { pii: email })])]));
  // Hash envoyé sans consentement (avant tout choix) : reste « haute ».
  const b = rules(capture([scenario('initial', [req('https://www.facebook.com/tr/?id=1&ev=Lead', 'before-choice', 2100, { pii: hash })])]));
  assert.deepEqual(a, ['pii-in-tracking:fait:high']);
  assert.ok(b.includes('pii-in-tracking:probable:high'), b.join());
});

test('régression premier site réel : `sid` GA4 masqué (identifier) ne déclenche pas « données personnelles »', () => {
  const r = rules(capture([scenario('refuse', [req(`${GA}&en=page_view&gcs=G100&sid=[masqué:identifier]`, 'before-choice', 50, { pii: ['identifier'] })])]));
  assert.deepEqual(r, ['consent-mode-ping:fait:low']);
});

test('régression premier site réel : requête « refusée » juste après une acceptation = transition, ignorée', () => {
  const r = rules(capture([scenario('accept', [req(`${GA}&en=user_engagement&gcs=G110`, 'after-choice', 2114)])]));
  assert.deepEqual(r, []);
});

test('20 sites FR : accès refusé (HTTP 403) => UN seul constat « audit impossible », rien sur le consentement', () => {
  const err = 'Accès refusé par le site (HTTP 403) : il bloque probablement les navigateurs automatisés';
  const notFound = (n: 'refuse' | 'accept') => ({ requested: n === 'refuse' ? 'optOut' as const : 'optIn' as const, status: 'popup-not-found' as const, cmp: null });
  const f = analyze(capture([
    scenario('initial', [], { error: err, cmpDetected: [] }),
    scenario('refuse', [], { error: err, cmpDetected: [], consent: notFound('refuse') }),
    scenario('accept', [], { error: err, cmpDetected: [], consent: notFound('accept') }),
  ])).findings;
  assert.deepEqual(f.map((x) => x.rule), ['audit-incomplete']);
  assert.equal(f[0].title, 'Audit impossible : Accès refusé par le site (HTTP 403)');
  assert.equal(f[0].evidence.length, 3);
});

test('20 sites FR : ni bannière ni mesure => une simple information', () => {
  const notFound = (n: 'refuse' | 'accept') => ({ requested: n === 'refuse' ? 'optOut' as const : 'optIn' as const, status: 'popup-not-found' as const, cmp: null });
  const r = rules(capture([
    scenario('initial', [], { cmpDetected: [] }),
    scenario('refuse', [], { cmpDetected: [], consent: notFound('refuse') }),
    scenario('accept', [], { cmpDetected: [], consent: notFound('accept') }),
  ]));
  assert.deepEqual(r, ['no-tracking-observed:fait:info']);
});

test('20 sites FR : bannière chargée mais non pilotable => « non vérifiable », jamais « aucune bannière »', () => {
  const notFound = (n: 'refuse' | 'accept') => ({ requested: n === 'refuse' ? 'optOut' as const : 'optIn' as const, status: 'popup-not-found' as const, cmp: null });
  const tc = [req('https://privacy.trustcommander.net/v1/consent.js', 'before-choice', 300)];
  const f = analyze(capture([
    scenario('initial', tc, { cmpDetected: [] }),
    scenario('refuse', tc, { cmpDetected: [], consent: notFound('refuse') }),
    scenario('accept', tc, { cmpDetected: [], consent: notFound('accept') }),
  ])).findings;
  assert.deepEqual(f.map((x) => x.rule), ['consent-action-unverified']);
  assert.match(f[0].summary, /TrustCommander\) est chargée par la page/);
});

test('20 sites FR : Google /ccm/collect et Universal Analytics reconnus', () => {
  assert.equal(parseHits(req('https://www.google.com/ccm/collect?en=page_view&gcs=G111', 'after-choice', 10))[0]?.vendor, 'google-ads');
  const ua = parseHits(req('https://www.google-analytics.com/collect', 'after-choice', 10, { method: 'POST', postLines: ['v=1&tid=UA-1-1&t=pageview'] }));
  assert.deepEqual(ua.map((h) => [h.vendor, h.event]), [['ua', 'pageview']]);
  assert.deepEqual(parseHits(req('https://www.google-analytics.com/collect?v=1&tid=G-X', 'after-choice', 10)), []);
});

test('P2 : envois des nouveaux outils reconnus, simples chargements de script ignorés', () => {
  const vendor = (url: string, extra: Partial<CapturedRequest> = {}) => parseHits(req(url, 'after-choice', 10, extra))[0]?.vendor ?? null;
  assert.equal(vendor('https://logs1412.xiti.com/hit.xiti?s=123&p=accueil'), 'piano');
  assert.equal(vendor('https://abcd.pa-cd.com/event?s=123'), 'piano');
  assert.equal(vendor('https://analytics.tiktok.com/api/v2/pixel', { method: 'POST', postLines: ['{"event":"Pageview"}'] }), 'tiktok');
  assert.equal(parseHits(req('https://analytics.tiktok.com/api/v2/pixel', 'after-choice', 10, { postLines: ['{"event":"Pageview"}'] }))[0].event, 'Pageview');
  assert.equal(vendor('https://px.ads.linkedin.com/collect?pid=1&fmt=js'), 'linkedin');
  assert.equal(vendor('https://sslwidget.criteo.com/event?a=1'), 'criteo');
  assert.equal(vendor('https://k.clarity.ms/collect'), 'clarity');
  assert.equal(vendor('https://bat.bing.com/action/0?ti=1&evt=pageLoad'), 'bing');
  for (const lib of ['https://analytics.tiktok.com/i18n/pixel/events.js', 'https://bat.bing.com/bat.js', 'https://www.clarity.ms/tag/abc', 'https://static.criteo.net/js/ld/publishertag.js']) {
    assert.equal(vendor(lib), null, lib);
  }
});

test('P2 : TikTok avant tout choix => constat, cookie _ttp regroupé', () => {
  const ck: CookieSummary = { name: '_ttp', domain: '.x.fr', path: '/', session: false, httpOnly: false, secure: true, sameSite: 'None', valueLength: 27 };
  const r = rules(capture([scenario('initial', [req('https://analytics.tiktok.com/api/v2/pixel', 'before-choice', 900, { postLines: ['{"event":"Pageview"}'] })], { cookies: { before: [ck], after: [] } })]));
  assert.deepEqual(r.sort(), ['tracking-before-consent:fait:high', 'tracking-cookie-before-consent:fait:high']);
});

test('P2 TCF : consentement transmis après un refus => constat haute', () => {
  const tcf = { before: { purposeConsents: [], vendorConsents: 0 }, after: { purposeConsents: [1, 7], vendorConsents: 42 } };
  const f = analyze(capture([scenario('refuse', [], { tcf })])).findings;
  assert.deepEqual(f.map((x) => `${x.rule}:${x.severity}`), ['tcf-signal:high']);
  assert.match(f[0].summary, /1 \(stocker\/lire.*7 \(mesure de la publicité\).*42 partenaire/);
});

test('P2 TCF : refus cohérent (aucune finalité) ou pas de TCF => aucun constat', () => {
  const ok = { before: { purposeConsents: [], vendorConsents: 0 }, after: { purposeConsents: [], vendorConsents: 0 } };
  assert.deepEqual(rules(capture([scenario('refuse', [], { tcf: ok })])), []);
  assert.deepEqual(rules(capture([scenario('refuse', [])])), []);
});

test('P2 TCF : rien transmis après acceptation => probable ; consentement avant tout choix => haute', () => {
  const empty = { before: { purposeConsents: [], vendorConsents: 0 }, after: { purposeConsents: [], vendorConsents: 0, eventStatus: 'useractioncomplete' } };
  assert.deepEqual(rules(capture([scenario('accept', [], { tcf: empty })])), ['tcf-signal:probable:medium']);
  const early = { before: { purposeConsents: [1], vendorConsents: 3 }, after: null };
  assert.deepEqual(rules(capture([scenario('initial', [], { tcf: early })])), ['tcf-signal:fait:high']);
});

test('20 sites FR : e-mail public dans les métadonnées de page (json_ld) => pas de constat', () => {
  const r = rules(capture([scenario('accept', [req('https://analytics.tiktok.com/api/v2/pixel', 'after-choice', 2500, { postLines: ['{"event":"Pageview"}'], pii: ['page-data'] })])]));
  assert.ok(!r.some((x) => x.startsWith('pii-in-tracking')), r.join());
});

test('20 sites FR : événements TikTok répétés => pas de « doublon » (contenu dans le corps)', () => {
  const tt = (t: number) => req('https://analytics.tiktok.com/api/v2/pixel', 'after-choice', t, { postLines: ['{"event":"Pageview"}'] });
  assert.deepEqual(rules(capture([scenario('accept', [tt(2100), tt(2300)])])), []);
});

test('20 sites FR : cookies Piano avant tout choix => fait, gravité basse (mode exempté possible)', () => {
  const ck = (name: string): CookieSummary => ({ name, domain: '.x.fr', path: '/', session: false, httpOnly: false, secure: true, sameSite: 'Lax', valueLength: 10 });
  const f = analyze(capture([scenario('initial', [], { cookies: { before: [ck('_pcid'), ck('_pprv')], after: [] } })])).findings;
  assert.deepEqual(f.map((x) => `${x.rule}:${x.severity}`), ['tracking-cookie-before-consent:low']);
  assert.match(f[0].summary, /exempté/);
});

test('20 sites FR : refus et acceptation non testés => UN constat avec deux preuves', () => {
  const notFound = (n: 'refuse' | 'accept') => ({ requested: n === 'refuse' ? 'optOut' as const : 'optIn' as const, status: 'popup-not-found' as const, cmp: null });
  const f = analyze(capture([
    scenario('refuse', [req(`${GA}&en=page_view&gcs=G100`, 'before-choice', 50)], { consent: notFound('refuse') }),
    scenario('accept', [], { consent: notFound('accept') }),
  ])).findings.filter((x) => x.rule === 'consent-action-unverified');
  assert.equal(f.length, 1);
  assert.equal(f[0].title, "Consentement non vérifiable (le refus et l'acceptation)");
  assert.equal(f[0].evidence.length, 2);
});

test('20 sites FR : cookies regroupés par outil (Google Analytics, Meta), un constat chacun', () => {
  const ck = (name: string): CookieSummary => ({ name, domain: '.x.fr', path: '/', session: false, httpOnly: false, secure: true, sameSite: 'Lax', valueLength: 10 });
  const f = analyze(capture([scenario('initial', [], { cookies: { before: ['_ga', '_gid', '_gat_UA-1-1', '_fbp'].map(ck), after: [] } })])).findings;
  assert.deepEqual(f.map((x) => x.title).sort(), [
    'Cookies Google Analytics déposés avant tout choix (3)',
    'Cookies Meta Pixel déposés avant tout choix (1)',
  ]);
});

test('cookie _ga présent avant tout choix : constat', () => {
  const ga: CookieSummary = { name: '_ga', domain: '.shop.example', path: '/', session: false, httpOnly: false, secure: false, sameSite: 'Lax', valueLength: 26 };
  const r = rules(capture([scenario('initial', [], { cookies: { before: [ga], after: [] } })]));
  assert.deepEqual(r, ['tracking-cookie-before-consent:fait:high']);
});

test('balisage dangereux dans le dataLayer, mais pas un texte ordinaire avec « < »', () => {
  const dl = [{ event: 'x', a: '<img src=x onerror=alert(1)>', b: 'prix < 10 €' }];
  const f = analyze(capture([scenario('initial', [], { dataLayer: { before: dl, after: null } })])).findings;
  assert.deepEqual(f.map((x) => x.title), ['dataLayer : code HTML/JavaScript dans la valeur « a »']);
});

test('audit interrompu et erreur de chargement : constats « invérifiable »', () => {
  const r = rules(capture([scenario('initial', [], { error: 'page.goto: Timeout 30000ms exceeded' })], { interrupted: true }));
  assert.deepEqual(r.sort(), ['audit-incomplete:invérifiable:info', 'audit-incomplete:invérifiable:info']);
});
