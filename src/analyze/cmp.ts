import type { CapturedRequest } from '../collect/types.js';

// Présence d'une plateforme de consentement (CMP) déduite des requêtes réseau.
// autoconsent ne sait pas piloter toutes les bannières (maison, ou non couvertes) :
// sans ce signal, Ichnaea affirmerait à tort « aucune bannière » (bannière maison ou non couverte).

const CMP_HOSTS: Array<[RegExp, string]> = [
  [/(^|\.)privacy-center\.org$/, 'Didomi'],
  [/(^|\.)cookielaw\.org$|(^|\.)onetrust\.com$/, 'OneTrust'],
  [/(^|\.)axept\.io$/, 'Axeptio'],
  [/(^|\.)cookiebot\.com$/, 'Cookiebot'],
  [/(^|\.)usercentrics\.eu$/, 'Usercentrics'],
  [/(^|\.)consentframework\.com$/, 'Sirdata'],
  [/(^|\.)quantcast\.com$/, 'Quantcast'],
  [/(^|\.)trustcommander\.net$/, 'TrustCommander'],
  [/(^|\.)tarteaucitron\.io$/, 'tarteaucitron'],
  [/(^|\.)appconsent\.io$/, 'AppConsent'],
  [/(^|\.)iubenda\.com$/, 'iubenda'],
  [/(^|\.)consentmanager\.net$/, 'consentmanager'],
  [/(^|\.)cdn-cookieyes\.com$/, 'CookieYes'],
  [/(^|\.)privacy-mgmt\.com$/, 'Sourcepoint'],
  [/^cmp\./, 'CMP du site'],
];

export function cmpSignals(requests: CapturedRequest[]): string[] {
  const found = new Set<string>();
  for (const r of requests) {
    const host = r.host.split(':')[0];
    const match = CMP_HOSTS.find(([re]) => re.test(host));
    if (match) found.add(match[1] === 'CMP du site' ? `CMP du site (${host})` : match[1]);
  }
  return [...found];
}
