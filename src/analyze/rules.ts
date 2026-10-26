import type { AuditCapture, PageCapture, Scenario, ScenarioCapture } from '../collect/types.js';
import { cmpSignals } from './cmp.js';
import { parseHits, VENDOR_LABEL, type Hit } from './vendors.js';
import type { Classification, Confidence, Evidence, Finding, RuleId, Severity } from './types.js';

// Règles déterministes. Chaque règle lit la collecte d'UNE page (tous scénarios
// confondus) et renvoie des constats. Un même défaut vu dans plusieurs scénarios
// donne UN constat avec plusieurs preuves.

export interface ScenarioView {
  capture: ScenarioCapture;
  hits: Hit[];
}

export interface PageView {
  page: PageCapture;
  scenarios: ScenarioView[];
}

export function buildPageView(page: PageCapture): PageView {
  return {
    page,
    scenarios: page.scenarios.map((capture) => ({ capture, hits: capture.requests.flatMap(parseHits) })),
  };
}

const SCENARIO_LABEL: Record<Scenario, string> = {
  initial: 'sans interaction',
  refuse: 'scénario refus',
  accept: 'scénario acceptation',
};

const MAX_EVIDENCE = 10;

// Regroupe les constats d'une règle par « discriminant » (ex. le fournisseur).
class Collector {
  private readonly byKey = new Map<string, Finding>();

  constructor(
    private readonly rule: RuleId,
    private readonly pageUrl: string,
  ) {}

  add(
    discriminator: string,
    base: { title: string; classification: Classification; severity: Severity; confidence: Confidence; summary: string },
    evidence: Evidence,
  ) {
    const key = `${this.rule}|${this.pageUrl}|${discriminator}`;
    let finding = this.byKey.get(key);
    if (!finding) {
      finding = { key, rule: this.rule, page: this.pageUrl, evidence: [], ...base };
      this.byKey.set(key, finding);
    }
    if (finding.evidence.length < MAX_EVIDENCE) finding.evidence.push(evidence);
  }

  results(): Finding[] {
    return [...this.byKey.values()];
  }
}

const hitEvidence = (s: ScenarioView, hit: Hit, description: string, tMs = hit.request.tMs): Evidence => ({
  scenario: s.capture.scenario,
  kind: 'request',
  description,
  url: hit.request.url,
  phase: hit.request.phase,
  tMs,
});

const eventsOf = (hits: Hit[]) => [...new Set(hits.map((h) => h.event))].join(', ');

// D1 — mesure envoyée avant tout choix sur la bannière.
export function trackingBeforeConsent(view: PageView): Finding[] {
  const out = new Collector('tracking-before-consent', view.page.url);
  const cmpSeen = view.scenarios.some((s) => s.capture.cmpDetected.length > 0);
  const before = view.scenarios.flatMap((s) =>
    s.hits.filter((h) => h.request.phase === 'before-choice' && !h.consentModeDenied).map((h) => ({ s, h })),
  );
  for (const vendor of new Set(before.map((x) => x.h.vendor))) {
    const hits = before.filter((x) => x.h.vendor === vendor);
    for (const { s, h } of hits) {
      out.add(
        vendor,
        {
          title: `${VENDOR_LABEL[vendor]} : mesure envoyée avant tout choix de consentement`,
          classification: 'fait',
          severity: 'high',
          confidence: 'high',
          summary:
            `Des requêtes ${VENDOR_LABEL[vendor]} (${eventsOf(hits.map((x) => x.h))}) partent avant toute réponse ` +
            (cmpSeen ? 'à la bannière de consentement.' : "de l'utilisateur ; aucune bannière connue n'a été reconnue sur la page."),
        },
        hitEvidence(s, h, `${SCENARIO_LABEL[s.capture.scenario]} : « ${h.event} » envoyé ${h.request.tMs} ms après le début du chargement, avant tout choix`),
      );
    }
  }
  return out.results();
}

// Requêtes Consent Mode « sans cookie » (stockage refusé) : fait technique, gravité basse.
export function consentModePing(view: PageView): Finding[] {
  const out = new Collector('consent-mode-ping', view.page.url);
  for (const s of view.scenarios) {
    // Après une acceptation, les requêtes encore « refusées » ne sont qu'une transition : ignorées.
    const relevant = s.hits.filter(
      (x) => x.consentModeDenied && !(s.capture.scenario === 'accept' && x.request.phase === 'after-choice'),
    );
    for (const h of relevant) {
      out.add(
        h.vendor,
        {
          title: `${VENDOR_LABEL[h.vendor]} : requêtes « sans cookie » du Consent Mode`,
          classification: 'fait',
          severity: 'low',
          confidence: 'medium',
          summary:
            `Des requêtes ${VENDOR_LABEL[h.vendor]} sont envoyées avec un consentement refusé (paramètre gcs=${h.params.gcs}). ` +
            "Le Consent Mode les prévoit sans cookie, mais des données (page, événement, appareil) partent quand même vers Google.",
        },
        hitEvidence(s, h, `${SCENARIO_LABEL[s.capture.scenario]} : « ${h.event} » avec gcs=${h.params.gcs} (${h.request.phase === 'before-choice' ? 'avant' : 'après'} le choix)`),
      );
    }
  }
  return out.results();
}

// D4 — mesure envoyée après un refus effectivement cliqué.
export function trackingAfterRefusal(view: PageView): Finding[] {
  const out = new Collector('tracking-after-refusal', view.page.url);
  for (const s of view.scenarios) {
    const c = s.capture;
    if (c.scenario !== 'refuse' || c.consent.status !== 'done') continue;
    const after = s.hits.filter((h) => h.request.phase === 'after-choice' && !h.consentModeDenied);
    for (const h of after) {
      const sinceClick = h.request.tMs - (c.consent.tMs ?? 0);
      out.add(
        h.vendor,
        {
          title: `${VENDOR_LABEL[h.vendor]} : mesure envoyée après un refus`,
          classification: 'fait',
          severity: 'high',
          confidence: 'high',
          summary: `Après un clic sur « Refuser » (bannière ${c.consent.cmp}), des requêtes ${VENDOR_LABEL[h.vendor]} (${eventsOf(after.filter((x) => x.vendor === h.vendor))}) continuent de partir.`,
        },
        hitEvidence(s, h, `« ${h.event} » envoyé ${sinceClick} ms après le clic sur Refuser`),
      );
    }
  }
  return out.results();
}

// Le refus et/ou l'acceptation n'ont pas pu être testés : UN constat par page, au lieu de conclure.
// Cas particulier : ni bannière ni mesure connue => simple information, rien à vérifier.
export function consentActionUnverified(view: PageView): Finding[] {
  const untested = view.scenarios.filter(
    (s) => s.capture.scenario !== 'initial' && !s.capture.error && s.capture.consent.status !== 'done',
  );
  if (untested.length === 0) return [];

  const anyTracking = view.scenarios.some((s) => s.hits.length > 0 || hasTrackingCookie(s));
  const recognized = [...new Set(view.scenarios.flatMap((s) => s.capture.cmpDetected))];
  const loaded = cmpSignals(view.scenarios.flatMap((s) => s.capture.requests));
  const anyBanner = recognized.length > 0 || loaded.length > 0;
  if (!anyTracking && !anyBanner) {
    const out = new Collector('no-tracking-observed', view.page.url);
    for (const s of untested) {
      out.add(
        'page',
        {
          title: 'Aucune bannière ni mesure connue observée',
          classification: 'fait',
          severity: 'info',
          confidence: 'medium',
          summary:
            "Aucune requête GA4, Meta ou Google Ads et aucune bannière connue n'ont été vues sur cette page : il n'y a rien à vérifier côté consentement. D'autres outils, non couverts par Ichnaea, peuvent exister.",
        },
        { scenario: s.capture.scenario, kind: 'consent', description: 'aucune bannière reconnue, aucune mesure connue' },
      );
    }
    return out.results();
  }

  const out = new Collector('consent-action-unverified', view.page.url);
  const what = untested.map((s) => (s.capture.scenario === 'refuse' ? 'le refus' : "l'acceptation")).join(' et ');
  for (const s of untested) {
    const c = s.capture;
    const reason =
      c.consent.status === 'popup-not-found'
        ? recognized.length
          ? `la bannière ${recognized.join(', ')} est présente mais ne s'est pas affichée`
          : loaded.length
            ? `une bannière (${loaded.join(', ')}) est chargée par la page, mais Ichnaea ne sait pas encore la piloter`
            : "aucune bannière connue n'a été reconnue (bannière maison ou non couverte par les règles autoconsent)"
        : c.consent.status === 'timeout'
          ? 'le clic sur la bannière n’a pas confirmé son résultat à temps'
          : 'le clic sur la bannière a échoué';
    out.add(
      'consent',
      {
        title: `Consentement non vérifiable (${what})`,
        classification: 'invérifiable',
        severity: 'medium',
        confidence: 'high',
        summary: `Ichnaea n'a pas pu tester ${what} : ${reason}. Aucun constat n'est tiré de ces scénarios.`,
      },
      { scenario: c.scenario, kind: 'consent', description: `statut : ${c.consent.status}${c.consent.cmp ? ` (bannière ${c.consent.cmp})` : ''}` },
    );
  }
  return out.results();
}

const TRANSACTION_EVENTS = new Set(['purchase', 'refund']);
const transactionId = (h: Hit) => h.params['ep.transaction_id'] ?? h.params.transaction_id;

// D2 — même transaction envoyée plusieurs fois dans une même visite (chiffre d'affaires gonflé).
export function duplicateTransaction(view: PageView): Finding[] {
  const out = new Collector('duplicate-transaction', view.page.url);
  for (const s of view.scenarios) {
    const groups = new Map<string, Hit[]>();
    for (const h of s.hits) {
      const tid = transactionId(h);
      if (h.vendor !== 'ga4' || !TRANSACTION_EVENTS.has(h.event) || !tid) continue;
      const k = `${h.event}|${tid}`;
      groups.set(k, [...(groups.get(k) ?? []), h]);
    }
    for (const [k, hits] of groups) {
      if (hits.length < 2) continue;
      const [event, tid] = k.split('|');
      for (const h of hits) {
        out.add(
          `${event}|${tid}`,
          {
            title: `GA4 : transaction « ${tid} » envoyée ${hits.length} fois (${event})`,
            classification: 'fait',
            severity: 'high',
            confidence: 'high',
            summary: `L'événement ${event} avec le même transaction_id (${tid}) est envoyé ${hits.length} fois dans la même visite : le chiffre d'affaires et le nombre de transactions sont gonflés dans GA4.`,
          },
          hitEvidence(s, h, `${SCENARIO_LABEL[s.capture.scenario]} : « ${event} » transaction_id=${tid} à ${h.request.tMs} ms`),
        );
      }
    }
  }
  return out.results();
}

// Paramètres qui changent à chaque requête et ne disent rien du contenu de l'événement.
const VOLATILE = new Set(['_s', '_et', '_p', '_z', 'tfd', 'rnd', 'ts', '_ss', '_fv', '_nsi', 'sct', 'seg', '_ee', 'gcd',
  'dma', 'tag_exp', 'frm', '_tu', 'ec', 'ler', 'it', 'rqm', 'rqid', 'o', 'cdl', 'coo', 'random']);
const REPEATING_EVENTS = new Set(['user_engagement']);
// Seuls les outils dont on lit vraiment le contenu (paramètres d'URL) : pour TikTok ou Clarity,
// le contenu est dans le corps et deux événements différents sembleraient identiques.
const DUPLICATE_VENDORS = new Set(['ga4', 'ua', 'meta', 'google-ads']);
const DUPLICATE_WINDOW_MS = 1_000;

// Événement identique envoyé plusieurs fois en moins d'une seconde (hors transactions).
export function duplicateEvent(view: PageView): Finding[] {
  const out = new Collector('duplicate-event', view.page.url);
  for (const s of view.scenarios) {
    const groups = new Map<string, Hit[]>();
    for (const h of s.hits) {
      if (REPEATING_EVENTS.has(h.event) || !DUPLICATE_VENDORS.has(h.vendor)) continue;
      if (h.vendor === 'ga4' && TRANSACTION_EVENTS.has(h.event) && transactionId(h)) continue; // règle dédiée
      const stable = Object.entries(h.params)
        .filter(([k]) => !VOLATILE.has(k))
        .sort(([a], [b]) => a.localeCompare(b));
      const k = `${h.vendor}|${h.event}|${JSON.stringify(stable)}`;
      groups.set(k, [...(groups.get(k) ?? []), h]);
    }
    for (const hits of groups.values()) {
      const close = hits.filter((h, i) => i > 0 && h.request.tMs - hits[i - 1].request.tMs <= DUPLICATE_WINDOW_MS);
      if (close.length === 0) continue;
      const h0 = hits[0];
      for (const h of hits) {
        out.add(
          `${h0.vendor}|${h0.event}`,
          {
            title: `${VENDOR_LABEL[h0.vendor]} : événement « ${h0.event} » envoyé en double`,
            classification: 'probable',
            severity: 'medium',
            confidence: 'medium',
            summary: `L'événement « ${h0.event} » part ${hits.length} fois avec des paramètres identiques à moins d'une seconde d'intervalle. C'est très probablement un double déclenchement (deux balises, ou une balise déclenchée deux fois).`,
          },
          hitEvidence(s, h, `${SCENARIO_LABEL[s.capture.scenario]} : « ${h.event} » à ${h.request.tMs} ms`),
        );
      }
    }
  }
  return out.results();
}

// Événements e-commerce GA4 pour lesquels la devise est obligatoire dès qu'une valeur est envoyée.
const VALUE_EVENTS = new Set(['add_payment_info', 'add_shipping_info', 'add_to_cart', 'add_to_wishlist', 'begin_checkout',
  'generate_lead', 'purchase', 'refund', 'remove_from_cart', 'view_cart', 'view_item']);

// D3 — paramètre e-commerce obligatoire manquant.
export function missingEcommerceParam(view: PageView): Finding[] {
  const out = new Collector('missing-ecommerce-param', view.page.url);
  for (const s of view.scenarios) {
    for (const h of s.hits) {
      if (h.vendor !== 'ga4' || !VALUE_EVENTS.has(h.event)) continue;
      const hasValue = h.params['epn.value'] !== undefined || h.params['ep.value'] !== undefined;
      const hasCurrency = !!h.params.cu || !!h.params['ep.currency'];
      if (hasValue && !hasCurrency) {
        out.add(
          `${h.event}|currency`,
          {
            title: `GA4 : « ${h.event} » envoyé avec une valeur mais sans devise`,
            classification: 'fait',
            severity: 'medium',
            confidence: 'high',
            summary: `L'événement ${h.event} contient une valeur (value) mais pas de devise (currency / cu). GA4 exige la devise dès qu'une valeur est envoyée : les montants risquent d'être ignorés dans les rapports.`,
          },
          hitEvidence(s, h, `${SCENARIO_LABEL[s.capture.scenario]} : « ${h.event} » value=${h.params['epn.value'] ?? h.params['ep.value']}, sans cu`),
        );
      }
      if (h.event === 'purchase' && !transactionId(h)) {
        out.add(
          'purchase|transaction_id',
          {
            title: 'GA4 : « purchase » envoyé sans transaction_id',
            classification: 'fait',
            severity: 'medium',
            confidence: 'high',
            summary: "L'événement purchase n'a pas de transaction_id : GA4 ne peut pas dédoublonner les achats.",
          },
          hitEvidence(s, h, `${SCENARIO_LABEL[s.capture.scenario]} : « purchase » sans transaction_id`),
        );
      }
    }
  }
  return out.results();
}

const DANGEROUS_HTML = /<\s*(script|iframe|img|svg|object|embed|link|style)\b|\bon[a-z]+\s*=|javascript:/i;

function walk(value: unknown, path: string, visit: (path: string, key: string, v: string) => void, key = '') {
  if (typeof value === 'string') visit(path, key, value);
  else if (Array.isArray(value)) value.forEach((v, i) => walk(v, `${path}[${i}]`, visit, key));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) walk(v, `${path}.${k}`, visit, k);
  }
}

// D5 — balisage HTML/JS dans une valeur du dataLayer (risque d'injection si une balise le réécrit dans la page).
export function htmlInDataLayer(view: PageView): Finding[] {
  const out = new Collector('html-in-datalayer', view.page.url);
  for (const s of view.scenarios) {
    for (const [moment, dl] of [['avant le choix', s.capture.dataLayer.before], ['après le choix', s.capture.dataLayer.after]] as const) {
      if (!dl) continue;
      walk(dl, 'dataLayer', (path, key, v) => {
        if (!DANGEROUS_HTML.test(v)) return;
        out.add(
          key || path,
          {
            title: `dataLayer : code HTML/JavaScript dans la valeur « ${key || path} »`,
            classification: 'fait',
            severity: 'low',
            confidence: 'high',
            summary: `Une valeur du dataLayer contient du balisage exécutable. Si une balise (par ex. un tag HTML personnalisé dans GTM) réécrit cette valeur dans la page, cela peut ouvrir une faille d'injection (XSS).`,
          },
          { scenario: s.capture.scenario, kind: 'datalayer', description: `${path} (${moment}) = ${v.slice(0, 120)}` },
        );
      });
    }
  }
  return out.results();
}

// Données personnelles détectées dans une requête de mesure (valeurs déjà masquées à la capture).
// La gravité dépend du contexte : sans consentement (avant le choix, ou après un refus) => haute ;
// après acceptation, une donnée chiffrée ou un champ dédié (ex. `em` des conversions améliorées
// Google Ads) est l'usage prévu => basse. Un e-mail ou un téléphone EN CLAIR reste haute partout.
export function piiInTracking(view: PageView): Finding[] {
  const out = new Collector('pii-in-tracking', view.page.url);
  for (const s of view.scenarios) {
    for (const h of s.hits) {
      // Identifiants techniques (`sid` de GA4) et métadonnées de page (`json_ld`) : masqués, pas une fuite.
      const kinds = h.request.pii.filter((k) => k !== 'identifier' && k !== 'page-data' && k !== 'long-value');
      if (kinds.length === 0) continue;
      const direct = kinds.includes('email') || kinds.includes('phone');
      const consented = s.capture.scenario === 'accept' && h.request.phase === 'after-choice';
      const minor = consented && !direct;
      out.add(
        `${h.vendor}|${minor ? 'consented' : 'sensitive'}`,
        {
          title: minor
            ? `${VENDOR_LABEL[h.vendor]} : données personnelles chiffrées envoyées après acceptation`
            : `${VENDOR_LABEL[h.vendor]} : données personnelles dans les requêtes`,
          classification: direct ? 'fait' : 'probable',
          severity: minor ? 'low' : 'high',
          confidence: direct ? 'high' : 'medium',
          summary: minor
            ? `Après acceptation, des requêtes ${VENDOR_LABEL[h.vendor]} portent un champ de données personnelles (${kinds.join(', ')}), probablement chiffré (par ex. conversions améliorées). C'est un usage prévu une fois le consentement donné ; à vérifier que la donnée est bien hachée.`
            : `Des requêtes ${VENDOR_LABEL[h.vendor]} contiennent des données qui ressemblent à des données personnelles (${kinds.join(', ')})${consented ? ', dont certaines en clair' : ', sans consentement donné'}. Les valeurs ont été masquées par Ichnaea ; seul leur type est conservé.`,
        },
        hitEvidence(s, h, `${SCENARIO_LABEL[s.capture.scenario]} : « ${h.event} » contient ${kinds.join(', ')}`),
      );
    }
  }
  return out.results();
}

// Cookies de mesure connus, regroupés par outil (_ga, _gid et _gat couvrent GA4 et l'ancien Universal Analytics).
const TRACKING_COOKIES: Array<[RegExp, string]> = [
  [/^_ga($|_)/, 'Google Analytics'],
  [/^_gid$/, 'Google Analytics'],
  [/^_gat/, 'Google Analytics'],
  [/^_fbp$/, 'Meta Pixel'],
  [/^_fbc$/, 'Meta Pixel'],
  [/^_gcl_(au|aw|dc|gb)$/, 'Google Ads'],
  [/^_ttp$/, 'TikTok Pixel'],
  [/^_uet(sid|vid)$/, 'Microsoft Ads (Bing UET)'],
  [/^_cl(ck|sk)$/, 'Microsoft Clarity'],
  [/^cto_bundle$/, 'Criteo'],
  [/^(_pcid|_pctx|_pprv|atuserid)$/, 'Piano Analytics (AT Internet)'],
  [/^li_fat_id$/, 'LinkedIn Insight'],
];

const cookieTool = (name: string) => TRACKING_COOKIES.find(([re]) => re.test(name))?.[1];

function hasTrackingCookie(s: ScenarioView): boolean {
  return s.capture.cookies.before.some((c) => cookieTool(c.name)) || s.capture.cookies.after.some((c) => cookieTool(c.name));
}

// Cookies de mesure déposés avant tout choix : UN constat par outil, qui liste ses cookies.
export function trackingCookieBeforeConsent(view: PageView): Finding[] {
  const byTool = new Map<string, { names: Set<string>; evidence: Evidence[] }>();
  for (const s of view.scenarios) {
    for (const c of s.capture.cookies.before) {
      const tool = cookieTool(c.name);
      if (!tool) continue;
      const entry = byTool.get(tool) ?? { names: new Set<string>(), evidence: [] };
      entry.names.add(c.name);
      entry.evidence.push({ scenario: s.capture.scenario, kind: 'cookie', description: `${c.name} sur ${c.domain} (${c.session ? 'session' : 'persistant'})` });
      byTool.set(tool, entry);
    }
  }
  const out = new Collector('tracking-cookie-before-consent', view.page.url);
  for (const [tool, { names, evidence }] of byTool) {
    const list = [...names].join(', ');
    // Piano propose un mode de mesure d'audience « exempté » de consentement : impossible à
    // vérifier de l'extérieur, d'où une gravité basse et une mention explicite.
    const exemptable = tool.startsWith('Piano');
    for (const e of evidence) {
      out.add(
        tool,
        {
          title: `Cookies ${tool} déposés avant tout choix (${names.size})`,
          classification: 'fait',
          severity: exemptable ? 'low' : 'high',
          confidence: 'high',
          summary:
            `Avant toute réponse à la bannière, ${names.size} cookie(s) ${tool} sont présents : ${list}.` +
            (exemptable
              ? " Piano peut fonctionner en mode « exempté » de consentement (mesure d'audience strictement limitée) : ce réglage n'est pas vérifiable depuis l'extérieur."
              : ''),
        },
        e,
      );
    }
  }
  return out.results();
}

// Audit incomplet (erreurs de chargement, accès refusé, limite de redirections) : UN constat par page.
export function auditIncomplete(view: PageView): Finding[] {
  const failed = view.scenarios.filter((s) => s.capture.error || s.capture.redirectLimitHits.length > 0);
  if (failed.length === 0) return [];
  const all = failed.length === view.scenarios.length;
  const firstError = failed[0].capture.error ?? 'limite de redirections atteinte';
  const out = new Collector('audit-incomplete', view.page.url);
  for (const s of failed) {
    const c = s.capture;
    out.add(
      'page',
      {
        title: all ? `Audit impossible : ${firstError.split(' : ')[0]}` : 'Page auditée partiellement',
        classification: 'invérifiable',
        severity: 'info',
        confidence: 'high',
        summary: all
          ? `Aucun scénario n'a pu être mené sur cette page (${firstError}). Aucune conclusion n'est tirée.`
          : `${failed.length} scénario(s) sur ${view.scenarios.length} n'ont pas pu aller au bout ; leurs constats peuvent être incomplets.`,
      },
      { scenario: c.scenario, kind: 'error', description: c.error ?? `limite de redirections atteinte : ${c.redirectLimitHits.join(', ')}` },
    );
  }
  return out.results();
}

// Finalités IAB TCF v2.2, en version courte.
const TCF_PURPOSES: Record<number, string> = {
  1: 'stocker/lire des informations sur l’appareil',
  2: 'publicité limitée',
  3: 'profils publicitaires',
  4: 'publicité personnalisée',
  5: 'profils de contenu',
  6: 'contenu personnalisé',
  7: 'mesure de la publicité',
  8: 'mesure du contenu',
  9: 'études d’audience',
  10: 'amélioration des services',
  11: 'contenu limité',
};
const purposes = (ids: number[]) => ids.map((id) => `${id} (${TCF_PURPOSES[id] ?? '?'})`).join(', ');

// Signal TCF (transmis aux partenaires publicitaires) incohérent avec le choix fait sur la bannière.
export function tcfSignal(view: PageView): Finding[] {
  const out = new Collector('tcf-signal', view.page.url);
  for (const s of view.scenarios) {
    const c = s.capture;
    const before = c.tcf?.before;
    const after = c.tcf?.after;
    if (before && !before.error && before.purposeConsents.length > 0) {
      out.add(
        'before',
        {
          title: 'Signal TCF : consentement présent avant tout choix',
          classification: 'fait',
          severity: 'high',
          confidence: 'high',
          summary: `Dans un navigateur neuf, avant toute réponse à la bannière, le signal TCF transmis aux partenaires indique déjà un consentement pour les finalités ${purposes(before.purposeConsents)}.`,
        },
        { scenario: c.scenario, kind: 'consent', description: `finalités consenties : ${before.purposeConsents.join(', ')} · ${before.vendorConsents} partenaire(s)` },
      );
    }
    if (c.consent.status !== 'done' || !after || after.error) continue;
    if (c.scenario === 'refuse' && after.purposeConsents.length > 0) {
      out.add(
        'after-refusal',
        {
          title: 'Signal TCF : consentement transmis malgré un refus',
          classification: 'fait',
          severity: 'high',
          confidence: 'high',
          summary: `Après un clic sur « Refuser », le signal TCF transmis aux partenaires publicitaires indique encore un consentement pour les finalités ${purposes(after.purposeConsents)} (${after.vendorConsents} partenaire(s)).`,
        },
        { scenario: c.scenario, kind: 'consent', description: `finalités consenties après refus : ${after.purposeConsents.join(', ')}` },
      );
    }
    if (c.scenario === 'accept' && after.purposeConsents.length === 0) {
      out.add(
        'empty-after-accept',
        {
          title: 'Signal TCF : aucun consentement transmis après acceptation',
          classification: 'probable',
          severity: 'medium',
          confidence: 'medium',
          summary: "Après un clic sur « Accepter », le signal TCF ne contient aucune finalité consentie : les partenaires publicitaires qui lisent ce signal peuvent se comporter comme si le visiteur avait refusé.",
        },
        { scenario: c.scenario, kind: 'consent', description: `statut TCF : ${after.eventStatus ?? 'inconnu'} · aucune finalité consentie` },
      );
    }
  }
  return out.results();
}

export function auditInterrupted(capture: AuditCapture): Finding[] {
  if (!capture.interrupted) return [];
  return [
    {
      key: 'audit-incomplete|(audit)|interrupted',
      rule: 'audit-incomplete',
      title: "Audit interrompu : durée maximale atteinte",
      classification: 'invérifiable',
      severity: 'info',
      confidence: 'high',
      page: '(audit)',
      summary: `L'audit a dépassé ${capture.limits.auditTimeoutMs / 1000} s et a été arrêté. Les pages ou scénarios manquants ne sont pas couverts.`,
      evidence: [{ scenario: 'audit', kind: 'error', description: `${capture.pages.length} page(s) commencée(s) avant l'arrêt` }],
    },
  ];
}

export const PAGE_RULES = [
  trackingBeforeConsent,
  consentModePing,
  trackingAfterRefusal,
  consentActionUnverified,
  duplicateTransaction,
  duplicateEvent,
  missingEcommerceParam,
  htmlInDataLayer,
  piiInTracking,
  trackingCookieBeforeConsent,
  tcfSignal,
  auditIncomplete,
];
