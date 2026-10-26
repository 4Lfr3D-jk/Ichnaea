import type { Classification, Finding, RuleId, Severity } from './types.js';

// Compare les constats du moteur à une vérité terrain (ex. test-site/expected-findings.json).
// Correspondance stricte : même règle + même page ; puis même classe et même gravité.

export interface ExpectedFinding {
  id: string;
  rule: RuleId;
  page: string;
  title: string;
  classification: Classification;
  severity: Severity;
}

export interface Comparison {
  matched: Array<{ expected: ExpectedFinding; finding: Finding }>;
  wrong: Array<{ expected: ExpectedFinding; finding: Finding; problems: string[] }>;
  missing: ExpectedFinding[];
  unexpected: Finding[];
}

const pathOf = (page: string) => {
  try {
    return new URL(page).pathname;
  } catch {
    return page;
  }
};

export function compareWithGroundTruth(findings: Finding[], expected: ExpectedFinding[]): Comparison {
  const used = new Set<Finding>();
  const result: Comparison = { matched: [], wrong: [], missing: [], unexpected: [] };
  for (const e of expected) {
    const finding = findings.find((f) => !used.has(f) && f.rule === e.rule && pathOf(f.page) === e.page);
    if (!finding) {
      result.missing.push(e);
      continue;
    }
    used.add(finding);
    const problems: string[] = [];
    if (finding.classification !== e.classification) problems.push(`classe ${finding.classification} au lieu de ${e.classification}`);
    if (finding.severity !== e.severity) problems.push(`gravité ${finding.severity} au lieu de ${e.severity}`);
    if (problems.length) result.wrong.push({ expected: e, finding, problems });
    else result.matched.push({ expected: e, finding });
  }
  result.unexpected = findings.filter((f) => !used.has(f));
  return result;
}
