// Masquage des données personnelles dans les URL, appliqué AU MOMENT DE LA CAPTURE :
// la valeur n'est jamais stockée, mais on garde la trace du type de donnée trouvée
// (utile au moteur d'analyse : « un e-mail a été envoyé à Meta »).

// identifier : identifiant technique (session, ID utilisateur interne). Masqué par prudence,
// mais ce n'est pas en soi une fuite : GA4 envoie par exemple `sid` dans chaque requête.
// page-data : métadonnées de la page recopiées par un outil (ex. `json_ld` chez TikTok), qui
// contiennent souvent l'e-mail de contact PUBLIC de l'entreprise. Masqué, mais pas une donnée de visiteur.
// long-value : valeur trop longue pour être analysée sans risque de lenteur : masquée d'office.
export type PiiKind = 'email' | 'phone' | 'hash' | 'sensitive-key' | 'identifier' | 'page-data' | 'long-value';

// Au-delà, une valeur n'est pas analysée mais masquée entièrement (sécurité : les expressions de
// détection deviennent lentes sur des textes géants, et un site pourrait figer l'audit).
const MAX_VALUE_CHARS = 2_000;
const MAX_JSON_BODY_CHARS = 200_000;
const MAX_DEPTH = 20;

// Test d'e-mail borné : présence de « @ » d'abord (rapide), puis expression sur un texte limité.
function hasEmail(text: string): boolean {
  return text.includes('@') && EMAIL.test(text.length > MAX_VALUE_CHARS ? text.slice(0, MAX_VALUE_CHARS) : text);
}

const PAGE_DATA_KEYS = /^(json_?ld|ld_?json|schema|structured_?data|metadata|og_[a-z_]+)$/;

export interface MaskedUrl {
  url: string;
  pii: PiiKind[];
}

// Clés dont la valeur est toujours masquée (comparaison exacte).
const EXACT_KEYS = new Set([
  'em', 'ph', 'fn', 'ln', 'ge', 'db', 'ct', 'st', 'zp', 'tel', 'pwd', 'pass', 'user',
  'name', 'login', 'zip', 'dob', 'auth', 'mobile', 'city',
]);
// Identifiants techniques : valeur masquée, type « identifier ».
const IDENTIFIER_KEYS = new Set(['sid', 'uid', 'cid', 'session', 'sessionid', 'session_id', 'user_id', 'userid', 'external_id']);
// Suffixes d'identifiants (ex. « buyeruid » des régies publicitaires, « visitor_id », « client_id »).
const IDENTIFIER_SUFFIX = /(uid|user_?id|visitor_?id|client_?id|device_?id)$/;
// Mots qui, présents dans une clé, suffisent à masquer la valeur.
const KEY_WORDS = ['email', 'mail', 'phone', 'password', 'passwd', 'token', 'secret', 'ssn', 'iban',
  'address', 'firstname', 'first_name', 'lastname', 'last_name', 'surname', 'birth', 'postcode', 'postal',
  'username', 'user_name', 'fullname', 'full_name', 'street', 'gender', 'passport'];

const EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const PHONE = /^(\+|00|0)[1-9][\d\s.\-()]{7,16}$/;
const SHA256 = /^[a-f0-9]{64}$/i;

// Candidats de nom de clé : « ud[em] » → « em », « ep.user_email » → « user_email ».
function keyCandidates(key: string): string[] {
  const k = key.toLowerCase();
  const inner = k.match(/\[([^\]]+)\]$/)?.[1];
  const last = k.split('.').pop() ?? k;
  return [k, inner, last].filter((x): x is string => !!x);
}

export function piiInValue(key: string, value: string): PiiKind | null {
  if (!value) return null;
  if (value.length > MAX_VALUE_CHARS) return 'long-value';
  const keys = keyCandidates(key);
  if (keys.some((k) => PAGE_DATA_KEYS.test(k))) return hasEmail(value) ? 'page-data' : null;
  // La valeur prime : un e-mail glissé dans n'importe quel champ (même `uid`) reste un e-mail.
  if (hasEmail(value)) return 'email';
  if (keys.some((k) => IDENTIFIER_KEYS.has(k) || IDENTIFIER_SUFFIX.test(k))) return 'identifier';
  if (keys.some((k) => EXACT_KEYS.has(k) || KEY_WORDS.some((w) => k.includes(w)))) return 'sensitive-key';
  const trimmed = value.trim();
  if (trimmed.length <= 25 && PHONE.test(trimmed)) {
    const digits = trimmed.replace(/\D/g, '').length;
    if (digits >= 9 && digits <= 15) return 'phone';
  }
  if (SHA256.test(value)) return 'hash';
  return null;
}

function maskParams(raw: string, found: Set<PiiKind>): string {
  const params = new URLSearchParams(raw);
  const parts: string[] = [];
  for (const [key, value] of params) {
    const kind = piiInValue(key, value);
    if (kind) found.add(kind);
    parts.push(`${encodeURIComponent(key)}=${kind ? `[masqué:${kind}]` : encodeURIComponent(value)}`);
  }
  return parts.join('&');
}

export function maskUrl(raw: string): MaskedUrl {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { url: '[URL illisible]', pii: [] };
  }
  const found = new Set<PiiKind>();

  const path = url.pathname
    .split('/')
    .map((segment) => {
      if (segment.length > MAX_VALUE_CHARS) {
        found.add('long-value');
        return '[masqué:long-value]';
      }
      if (hasEmail(decodeSafe(segment))) {
        found.add('email');
        return '[masqué:email]';
      }
      return segment;
    })
    .join('/');

  const query = url.search ? `?${maskParams(url.search.slice(1), found)}` : '';

  // Le fragment (#...) peut contenir des jetons (#access_token=...) : masqué selon les mêmes règles.
  let hash = '';
  if (url.hash) {
    const h = url.hash.slice(1);
    if (h.includes('=')) hash = `#${maskParams(h, found)}`;
    else if (h.length > MAX_VALUE_CHARS) {
      found.add('long-value');
      hash = '#[masqué:long-value]';
    } else if (hasEmail(decodeSafe(h))) {
      found.add('email');
      hash = '#[masqué:email]';
    } else hash = url.hash;
  }

  return { url: `${url.protocol}//${url.host}${path}${query}${hash}`, pii: [...found] };
}

// Corps de requête au format « clé=valeur&... », une ligne par événement (format GA4 en POST).
export function maskQueryLines(body: string, maxLines = 20): { lines: string[]; pii: PiiKind[] } {
  const found = new Set<PiiKind>();
  const lines = body
    .split('\n')
    .filter((l) => l.trim())
    .slice(0, maxLines)
    .map((l) => maskParams(l, found));
  return { lines, pii: [...found] };
}

const MAX_BODY_CHARS = 4_000;

// Corps de requête quelconque : JSON (TikTok, Clarity…) masqué champ par champ ;
// « clé=valeur » masqué paramètre par paramètre ; tout autre format n'est JAMAIS conservé
// (son contenu pourrait contenir des données personnelles qu'on ne sait pas repérer).
export function maskBody(body: string): { lines: string[]; pii: PiiKind[] } {
  const text = body.trim();
  if (text.length > MAX_JSON_BODY_CHARS) {
    return { lines: [`[corps non conservé : ${text.length} caractères, trop volumineux]`], pii: [] };
  }
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      const found = new Set<PiiKind>();
      const masked = JSON.stringify(maskDeep(JSON.parse(text), found));
      return { lines: [masked.length > MAX_BODY_CHARS ? `${masked.slice(0, MAX_BODY_CHARS)}…` : masked], pii: [...found] };
    } catch {
      // JSON invalide : traité comme un format inconnu ci-dessous
    }
  } else if (/^[^\s=&]+=/.test(text)) {
    return maskQueryLines(text);
  }
  return { lines: [`[corps non conservé : ${text.length} caractères, format non structuré]`], pii: [] };
}

// Masque récursivement les valeurs d'une structure JSON (ex. dataLayer).
export function maskDeep(value: unknown, found: Set<PiiKind> = new Set(), key = '', depth = 0): unknown {
  // Profondeur bornée : un JSON imbriqué à l'extrême ferait déborder la pile et planter l'audit.
  if (depth > MAX_DEPTH) return '[profondeur max]';
  if (typeof value === 'string') {
    const kind = piiInValue(key, value);
    if (kind) {
      found.add(kind);
      return `[masqué:${kind}]`;
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((v) => maskDeep(v, found, key, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, maskDeep(v, found, k, depth + 1)]));
  }
  return value;
}

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
