import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maskBody, maskDeep, maskQueryLines, maskUrl } from '../../src/privacy/mask.js';

const HASH = 'a'.repeat(64);

test('e-mail en clair et encodé masqués', () => {
  for (const raw of ['https://t.example/c?email=jean.dupont@example.fr', 'https://t.example/c?q=jean.dupont%40example.fr']) {
    const m = maskUrl(raw);
    assert.ok(!m.url.includes('dupont'), m.url);
    assert.ok(m.pii.length > 0);
  }
});

test('paramètres Meta « advanced matching » masqués (ud[em], ud[ph])', () => {
  const m = maskUrl(`https://www.facebook.com/tr?id=1&ev=Lead&ud[em]=${HASH}&ud[ph]=${HASH}`);
  assert.ok(!m.url.includes(HASH), m.url);
  assert.ok(m.url.includes('ev=Lead'));
});

test('téléphone, mot de passe et jeton masqués', () => {
  const m = maskUrl('https://x.example/p?tel=%2B33612345678&contact=0612345678&password=hunter2&access_token=abc');
  for (const secret of ['612345678', 'hunter2', 'abc']) assert.ok(!m.url.includes(secret), `${secret} dans ${m.url}`);
});

test('paramètre GA4 contenant un e-mail masqué (ep.user_email)', () => {
  const m = maskUrl('https://region1.google-analytics.com/g/collect?en=sign_up&ep.user_email=a%40b.fr');
  assert.ok(!m.url.includes('a%40b.fr') && !m.url.includes('a@b.fr'), m.url);
  assert.ok(m.url.includes('en=sign_up'));
});

test('e-mail dans le chemin et jeton dans le fragment masqués', () => {
  const m = maskUrl('https://x.example/users/jean%40example.fr/profile#access_token=secret123');
  assert.ok(!m.url.includes('jean') && !m.url.includes('secret123'), m.url);
});

test('paramètres de tracking ordinaires conservés intacts', () => {
  const raw = 'http://127.0.0.1:4173/g/collect?v=2&tid=G-TEST000000&en=purchase&_s=3&cu=EUR&epn.value=49.9&ep.transaction_id=T-1001&ts=1730000000000';
  const m = maskUrl(raw);
  assert.equal(m.url, raw);
  assert.deepEqual(m.pii, []);
});

test('corps POST GA4 (une ligne par événement) masqué ligne par ligne', () => {
  const m = maskQueryLines('en=page_view&_et=1\nen=sign_up&ep.email=jean%40example.fr');
  assert.deepEqual(m.lines[0], 'en=page_view&_et=1');
  assert.ok(!m.lines[1].includes('jean'));
  assert.deepEqual(m.pii, ['email']);
});

test('identifiant de session GA4 (sid) masqué comme « identifier », pas comme donnée personnelle', () => {
  const m = maskUrl('https://region1.google-analytics.com/g/collect?v=2&tid=G-X&sid=1793046083&en=page_view');
  assert.ok(!m.url.includes('1793046083'));
  assert.deepEqual(m.pii, ['identifier']);
});

test('20 sites FR : identifiants publicitaires et client GA4 masqués (buyeruid, cid, visitor_id)', () => {
  const m = maskUrl('https://ssp.example/match?bidder=1&buyeruid=5132203625108796328&cid=1605010656.17&visitor_id=abc');
  for (const v of ['5132203625108796328', '1605010656.17', 'abc']) assert.ok(!m.url.includes(v), m.url);
  assert.ok(m.url.includes('bidder=1'));
  assert.deepEqual(m.pii, ['identifier']);
});

test('e-mail glissé dans un champ identifiant (uid) : reste détecté comme e-mail', () => {
  assert.deepEqual(maskUrl('https://x.example/c?uid=jean%40example.fr').pii, ['email']);
});

test('dataLayer : valeurs personnelles masquées, le reste (dont <script>) conservé', () => {
  const found = new Set<string>();
  const out = maskDeep(
    [{ event: 'search', search_term: '<script>x</script>' }, { event: 'login', user: { email: 'a@b.fr', user_name: 'Jean' } }],
    found as Set<never>,
  );
  assert.deepEqual(out, [
    { event: 'search', search_term: '<script>x</script>' },
    { event: 'login', user: { email: '[masqué:email]', user_name: '[masqué:sensitive-key]' } },
  ]);
});

test('corps JSON (TikTok…) : e-mail masqué champ par champ, le reste conservé', () => {
  const m = maskBody(JSON.stringify({ event: 'CompletePayment', context: { user: { email: 'jean@example.fr' } }, properties: { value: 49.9 } }));
  assert.ok(!m.lines[0].includes('jean'), m.lines[0]);
  assert.ok(m.lines[0].includes('"event":"CompletePayment"'));
  assert.deepEqual(m.pii, ['email']);
});

test('métadonnées de page (json_ld) avec e-mail de contact : masquées, classées « page-data »', () => {
  const m = maskBody(JSON.stringify({ event: 'Pageview', json_ld: '{"@type":"Organization","email":"contact@shop.fr"}' }));
  assert.ok(!m.lines[0].includes('contact@shop.fr'));
  assert.deepEqual(m.pii, ['page-data']);
});

test('corps de format inconnu : jamais conservé (on ne sait pas y repérer les données personnelles)', () => {
  const m = maskBody('jean@example.fr;Jean Dupont;0612345678');
  assert.deepEqual(m.lines, ['[corps non conservé : 38 caractères, format non structuré]']);
});

test('corps « clé=valeur » : toujours masqué paramètre par paramètre', () => {
  assert.deepEqual(maskBody('en=page_view&ep.email=a%40b.fr').lines, ['en=page_view&ep.email=[masqué:email]']);
});

test('URL illisible remplacée, jamais recopiée', () => {
  assert.equal(maskUrl('pas une url avec jean@example.fr').url, '[URL illisible]');
});
