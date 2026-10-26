import type { CapturedRequest } from '../collect/types.js';

// Reconnaissance des requêtes de mesure par leur SIGNATURE (chemin + paramètres),
// indépendamment du domaine : une requête GA4 relayée par un serveur first-party
// (server-side GTM) reste une requête GA4.

export type Vendor = 'ga4' | 'ua' | 'meta' | 'google-ads' | 'piano' | 'tiktok' | 'linkedin' | 'criteo' | 'clarity' | 'bing';

export const VENDOR_LABEL: Record<Vendor, string> = {
  ga4: 'GA4',
  ua: 'Universal Analytics',
  meta: 'Meta Pixel',
  'google-ads': 'Google Ads',
  piano: 'Piano Analytics (AT Internet)',
  tiktok: 'TikTok Pixel',
  linkedin: 'LinkedIn Insight',
  criteo: 'Criteo',
  clarity: 'Microsoft Clarity',
  bing: 'Microsoft Ads (Bing UET)',
};

// Outils reconnus à un couple hôte + chemin d'ENVOI (le simple chargement d'un script
// comme fbevents.js ou bat.js n'est pas une mesure et n'est jamais compté).
const SIMPLE_SIGNATURES: Array<{ vendor: Vendor; host: RegExp; path: RegExp; event: (q: Record<string, string>, body: unknown) => string }> = [
  { vendor: 'piano', host: /(^|\.)xiti\.com$/, path: /\/hit\.xiti$/, event: (q) => q.p ?? 'hit' },
  { vendor: 'piano', host: /(^|\.)pa-cd\.com$/, path: /^\/(event|hit\.xiti)/, event: (q) => q.p ?? 'event' },
  { vendor: 'tiktok', host: /^analytics\.tiktok\.com$/, path: /^\/api\/v2\/pixel/, event: (_q, b) => jsonField(b, 'event') ?? 'pixel' },
  { vendor: 'linkedin', host: /^px\.ads\.linkedin\.com$/, path: /^\/(collect|wa\/|attribution_trigger)/, event: (q) => (q.conversionId ? 'conversion' : 'insight') },
  { vendor: 'criteo', host: /^sslwidget\.criteo\.com$/, path: /^\/event/, event: () => 'event' },
  { vendor: 'clarity', host: /^[a-z]\.clarity\.ms$/, path: /^\/collect/, event: () => 'collect' },
  { vendor: 'bing', host: /^bat\.bing\.com$/, path: /^\/action\//, event: (q) => q.evt ?? 'action' },
];

function jsonField(body: unknown, key: string): string | undefined {
  return body && typeof body === 'object' && typeof (body as Record<string, unknown>)[key] === 'string'
    ? ((body as Record<string, unknown>)[key] as string)
    : undefined;
}

function parseJsonBody(request: CapturedRequest): unknown {
  const first = request.postLines[0];
  if (!first || !first.startsWith('{')) return undefined;
  try {
    return JSON.parse(first);
  } catch {
    return undefined;
  }
}

export interface Hit {
  vendor: Vendor;
  event: string;
  params: Record<string, string>;
  request: CapturedRequest;
  // Consent Mode Google : requête « sans cookie » envoyée avec le stockage refusé.
  consentModeDenied: boolean;
}

const GOOGLE_ADS_HOSTS = new Set([
  'googleadservices.com',
  'www.googleadservices.com',
  'googleads.g.doubleclick.net',
  'www.google.com',
  'google.com',
  'pagead2.googlesyndication.com',
]);

// Paramètre gcs du Consent Mode : « G1 » + ad_storage (0/1) + analytics_storage (0/1).
function storageDenied(gcs: string | undefined, position: 2 | 3): boolean {
  return !!gcs && /^G1[01]{2}$/.test(gcs) && gcs[position] === '0';
}

export function parseHits(request: CapturedRequest): Hit[] {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return [];
  }
  const query = Object.fromEntries(url.searchParams);
  const firstBody = Object.fromEntries(new URLSearchParams(request.postLines[0] ?? ''));

  // GA4 : /g/collect, v=2, tid=G-… ; en POST, une ligne de corps par événement.
  if (url.pathname.endsWith('/g/collect') && query.v === '2' && /^G-/.test(query.tid ?? '')) {
    const lines = request.postLines.length ? request.postLines : [''];
    return lines.map((line) => {
      const params = { ...query, ...Object.fromEntries(new URLSearchParams(line)) };
      return {
        vendor: 'ga4' as const,
        event: params.en ?? '(sans nom)',
        params,
        request,
        consentModeDenied: storageDenied(params.gcs, 3),
      };
    });
  }

  // Meta Pixel : /tr ou /tr/ avec id et ev (en GET, ou en POST formulaire).
  if (/^\/tr\/?$/.test(url.pathname)) {
    const params = { ...firstBody, ...query };
    if (params.id && params.ev) {
      return [{ vendor: 'meta', event: params.ev, params, request, consentModeDenied: false }];
    }
  }

  // Universal Analytics (ancien Google Analytics) : /collect, v=1, tid=UA-…
  if (/(^|\.)google-analytics\.com$/.test(url.hostname) && /^\/(r\/)?collect$/.test(url.pathname)) {
    const lines = request.postLines.length ? request.postLines : [''];
    const hits = lines
      .map((line) => ({ ...query, ...Object.fromEntries(new URLSearchParams(line)) }))
      .filter((params) => params.v === '1' && /^UA-/.test(params.tid ?? ''));
    if (hits.length) {
      return hits.map((params) => ({ vendor: 'ua' as const, event: params.t ?? '(sans type)', params, request, consentModeDenied: false }));
    }
  }

  // Google Ads : conversions, remarketing, et mesure du Google tag (/ccm/collect).
  const ads = url.pathname.match(/^\/pagead\/(conversion|1p-conversion|viewthroughconversion)\//);
  if (GOOGLE_ADS_HOSTS.has(url.hostname) && ads) {
    return [{ vendor: 'google-ads', event: ads[1], params: query, request, consentModeDenied: storageDenied(query.gcs, 2) }];
  }
  if (GOOGLE_ADS_HOSTS.has(url.hostname) && url.pathname === '/ccm/collect') {
    return [{ vendor: 'google-ads', event: query.en ?? 'ccm', params: query, request, consentModeDenied: storageDenied(query.gcs, 2) }];
  }

  const simple = SIMPLE_SIGNATURES.find((s) => s.host.test(url.hostname) && s.path.test(url.pathname));
  if (simple) {
    const body = parseJsonBody(request);
    return [{ vendor: simple.vendor, event: simple.event(query, body), params: query, request, consentModeDenied: false }];
  }

  return [];
}
