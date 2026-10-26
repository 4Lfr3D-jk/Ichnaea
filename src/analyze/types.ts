import type { Phase, Scenario } from '../collect/types.js';

// Un constat est TECHNIQUE, jamais juridique. Il est décidé par des règles
// déterministes : mêmes données en entrée => mêmes constats. Le LLM ne décide rien.

// fait : observé directement ; probable : déduit d'indices forts ;
// invérifiable : le test n'a pas pu être mené jusqu'au bout.
export type Classification = 'fait' | 'probable' | 'invérifiable';
export type Severity = 'high' | 'medium' | 'low' | 'info';
export type Confidence = 'high' | 'medium' | 'low';

export type RuleId =
  | 'tracking-before-consent'
  | 'consent-mode-ping'
  | 'tracking-after-refusal'
  | 'consent-action-unverified'
  | 'no-tracking-observed'
  | 'tcf-signal'
  | 'duplicate-transaction'
  | 'duplicate-event'
  | 'missing-ecommerce-param'
  | 'html-in-datalayer'
  | 'pii-in-tracking'
  | 'tracking-cookie-before-consent'
  | 'audit-incomplete';

export interface Evidence {
  scenario: Scenario | 'audit';
  kind: 'request' | 'datalayer' | 'cookie' | 'consent' | 'error';
  description: string;
  url?: string;
  phase?: Phase;
  tMs?: number;
}

export interface Finding {
  key: string;
  rule: RuleId;
  title: string;
  classification: Classification;
  severity: Severity;
  confidence: Confidence;
  page: string;
  summary: string;
  evidence: Evidence[];
}

export interface AnalysisResult {
  engineVersion: string;
  findings: Finding[];
  counts: Record<Classification, number>;
}
