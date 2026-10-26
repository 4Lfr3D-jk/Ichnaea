import type { BlockEvent } from '../net/proxy.js';
import type { PiiKind } from '../privacy/mask.js';
import type { Limits } from '../audit/limits.js';

// Ce que la collecte enregistre. Toutes les URL et valeurs sont DÉJÀ masquées.

// initial : aucune interaction ; refuse / accept : choix fait via la bannière.
export type Scenario = 'initial' | 'refuse' | 'accept';

// Une requête part-elle avant ou après le clic sur la bannière ?
export type Phase = 'before-choice' | 'after-choice';

export interface CapturedRequest {
  url: string;
  host: string;
  method: string;
  resourceType: string;
  mainFrame: boolean;
  phase: Phase;
  tMs: number;
  postLines: string[];
  pii: PiiKind[];
  status?: number;
  failed?: string;
}

export interface ConsentOutcome {
  requested: 'none' | 'optIn' | 'optOut';
  status: 'not-requested' | 'popup-not-found' | 'done' | 'failed' | 'timeout';
  cmp: string | null;
  tMs?: number;
}

export interface CookieSummary {
  name: string;
  domain: string;
  path: string;
  session: boolean;
  httpOnly: boolean;
  secure: boolean;
  sameSite: string;
  valueLength: number;
}

// Signal de consentement standard IAB TCF v2 (lu via window.__tcfapi), sans la chaîne elle-même.
export interface TcfSnapshot {
  cmpId?: number;
  gdprApplies?: boolean;
  eventStatus?: string;
  purposeConsents: number[];
  vendorConsents: number;
  error?: string;
}

export interface ScenarioCapture {
  scenario: Scenario;
  url: string;
  finalUrl?: string;
  status?: number;
  error?: string;
  consent: ConsentOutcome;
  cmpDetected: string[];
  requests: CapturedRequest[];
  dataLayer: { before: unknown[] | null; after: unknown[] | null };
  cookies: { before: CookieSummary[]; after: CookieSummary[] };
  // Absent quand la page n'expose pas __tcfapi (pas de CMP compatible TCF).
  tcf?: { before: TcfSnapshot | null; after: TcfSnapshot | null };
  pii: PiiKind[];
  redirectLimitHits: string[];
}

export interface PageCapture {
  url: string;
  scenarios: ScenarioCapture[];
}

export interface AuditCapture {
  tool: 'ichnaea';
  startedAt: string;
  durationMs: number;
  testMode: boolean;
  interrupted: boolean;
  limits: Limits;
  pages: PageCapture[];
  blocked: BlockEvent[];
}
