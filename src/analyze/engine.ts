import type { AuditCapture } from '../collect/types.js';
import { auditInterrupted, buildPageView, PAGE_RULES } from './rules.js';
import type { AnalysisResult, Classification, Finding, Severity } from './types.js';

export const ENGINE_VERSION = '0.1.0';

const SEVERITY_ORDER: Record<Severity, number> = { high: 0, medium: 1, low: 2, info: 3 };
const CLASS_ORDER: Record<Classification, number> = { fait: 0, probable: 1, invérifiable: 2 };

// Moteur déterministe : applique toutes les règles, puis trie de façon stable
// (gravité, classe, règle, page, clé). Aucune part d'aléatoire, aucun LLM.
export function analyze(capture: AuditCapture): AnalysisResult {
  const findings: Finding[] = [...auditInterrupted(capture)];
  for (const page of capture.pages) {
    const view = buildPageView(page);
    for (const rule of PAGE_RULES) findings.push(...rule(view));
  }
  findings.sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      CLASS_ORDER[a.classification] - CLASS_ORDER[b.classification] ||
      a.rule.localeCompare(b.rule) ||
      a.page.localeCompare(b.page) ||
      a.key.localeCompare(b.key),
  );
  const counts: Record<Classification, number> = { fait: 0, probable: 0, invérifiable: 0 };
  for (const f of findings) counts[f.classification] += 1;
  return { engineVersion: ENGINE_VERSION, findings, counts };
}
