import type { AnalysisResult, Classification, Confidence, Finding, Severity } from '../analyze/types.js';
import type { AuditCapture, Phase, Scenario, ScenarioCapture } from '../collect/types.js';
import { parseHits } from '../analyze/vendors.js';
import { html, SafeHtml } from './html.js';

// Rapport HTML autonome : aucune ressource externe, aucun script, et une politique
// CSP qui interdit toute exécution même si une valeur échappait à l'échappement.

const SEVERITY: Record<Severity, string> = { high: 'Haute', medium: 'Moyenne', low: 'Basse', info: 'Info' };
const CLASS: Record<Classification, string> = { fait: 'Fait', probable: 'Probable', invérifiable: 'Invérifiable' };
const CONFIDENCE: Record<Confidence, string> = { high: 'élevée', medium: 'moyenne', low: 'faible' };
const SCENARIO: Record<Scenario | 'audit', string> = {
  initial: 'Sans interaction',
  refuse: 'Refus',
  accept: 'Acceptation',
  audit: 'Audit',
};
const PHASE: Record<Phase, string> = { 'before-choice': 'avant le choix', 'after-choice': 'après le choix' };
const CONSENT_STATUS: Record<ScenarioCapture['consent']['status'], string> = {
  'not-requested': 'aucun clic (observation seule)',
  'popup-not-found': 'bannière non reconnue',
  done: 'clic effectué',
  failed: 'clic en échec',
  timeout: 'clic sans confirmation',
};

const CSS = `
:root {
  --bg: #f7f7f5; --surface: #ffffff; --text: #1d1d1b; --muted: #5f5f5a; --border: #e2e1dc;
  --high: #b42318; --high-bg: #fdecea; --medium: #9a5b00; --medium-bg: #fff4e0;
  --low: #1f5fa8; --low-bg: #e8f1fb; --info: #55575c; --info-bg: #eeeff1; --accent: #2f5d50;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --bg: #151614; --surface: #1e1f1c; --text: #ecebe6; --muted: #a5a49d; --border: #33342f;
    --high: #ff8a7a; --high-bg: #3a1d1a; --medium: #f2b968; --medium-bg: #3a2c15;
    --low: #8fbaf0; --low-bg: #1a2a3d; --info: #b9bbc1; --info-bg: #2a2b2e; --accent: #8cc7b5;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 15px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 960px; margin: 0 auto; padding: 32px 16px 64px; }
h1 { font-size: 26px; margin: 0 0 4px; letter-spacing: -0.01em; }
h2 { font-size: 19px; margin: 40px 0 12px; }
h3 { font-size: 16px; margin: 0; }
h3.mono { margin: 24px 0 4px; }
.muted { color: var(--muted); }
.meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 8px 24px; margin: 16px 0; }
.meta div span { display: block; font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }
.notice { border-left: 3px solid var(--accent); background: var(--surface); padding: 12px 16px; border-radius: 6px; margin: 16px 0; }
.alert { border-left-color: var(--high); }
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 12px; }
.tile { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px; }
.tile b { display: block; font-size: 28px; line-height: 1.1; }
.finding { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 16px 18px; margin: 12px 0; }
.finding header { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 8px; }
.badge { font-size: 12px; font-weight: 600; padding: 2px 8px; border-radius: 999px; white-space: nowrap; }
.sev-high { color: var(--high); background: var(--high-bg); }
.sev-medium { color: var(--medium); background: var(--medium-bg); }
.sev-low { color: var(--low); background: var(--low-bg); }
.sev-info, .cls { color: var(--info); background: var(--info-bg); }
.page { font-size: 13px; color: var(--muted); word-break: break-all; }
details { margin-top: 10px; }
summary { cursor: pointer; color: var(--accent); font-weight: 600; }
.table-wrap { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 13px; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--border); vertical-align: top; }
th { color: var(--muted); font-weight: 600; }
code, .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; word-break: break-all; }
footer { margin-top: 48px; font-size: 13px; color: var(--muted); }
`;

// Constante du code, pas une donnée auditée : insérée telle quelle (voir html.ts).
const STYLE = new SafeHtml(CSS);

// Les URL publicitaires peuvent dépasser 1 000 caractères : tronquées à l'affichage (le JSON garde tout).
const short = (text: string, max = 220) => (text.length > max ? `${text.slice(0, max)}…` : text);

const fmtDate = (iso: string) => new Date(iso).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' });

function findingCard(f: Finding): SafeHtml {
  return html`<article class="finding">
    <header>
      <span class="badge sev-${f.severity}">Gravité ${SEVERITY[f.severity]}</span>
      <span class="badge cls">${CLASS[f.classification]}</span>
      <span class="muted">confiance ${CONFIDENCE[f.confidence]}</span>
    </header>
    <h3>${f.title}</h3>
    <p class="page">${f.page}</p>
    <p>${f.summary}</p>
    <details>
      <summary>Preuves (${f.evidence.length})</summary>
      <div class="table-wrap"><table>
        <thead><tr><th>Scénario</th><th>Moment</th><th>Constat</th></tr></thead>
        <tbody>${f.evidence.map(
          (e) => html`<tr>
            <td>${SCENARIO[e.scenario]}</td>
            <td>${e.phase ? PHASE[e.phase] : '—'}${e.tMs !== undefined ? html`<br><span class="muted">${e.tMs} ms</span>` : ''}</td>
            <td>${short(e.description, 400)}${e.url ? html`<br><span class="mono muted">${short(e.url)}</span>` : ''}</td>
          </tr>`,
        )}</tbody>
      </table></div>
    </details>
  </article>`;
}

function scenarioRow(s: ScenarioCapture): SafeHtml {
  const hits = s.requests.flatMap(parseHits);
  const before = hits.filter((h) => h.request.phase === 'before-choice').length;
  const after = hits.filter((h) => h.request.phase === 'after-choice').length;
  return html`<tr>
    <td>${SCENARIO[s.scenario]}</td>
    <td>${CONSENT_STATUS[s.consent.status]}${s.consent.cmp ? html`<br><span class="muted">${s.consent.cmp}</span>` : ''}</td>
    <td>${s.cmpDetected.join(', ') || '—'}</td>
    <td>${s.requests.length}</td>
    <td>${before} / ${after}</td>
    <td>${s.status ?? '—'}${s.error ? html`<br><span class="muted">${s.error}</span>` : ''}</td>
  </tr>`;
}

export function renderHtmlReport(capture: AuditCapture, analysis: AnalysisResult): string {
  const bySeverity = (sev: Severity) => analysis.findings.filter((f) => f.severity === sev).length;
  const doc = html`<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<title>Rapport Ichnaea</title>
<style>${STYLE}</style>
</head>
<body>
<main>
  <h1>Rapport d'audit Ichnaea</h1>
  <p class="muted">Audit externe du tracking marketing et du consentement</p>

  <div class="meta">
    <div><span>Date</span>${fmtDate(capture.startedAt)}</div>
    <div><span>Durée</span>${(capture.durationMs / 1000).toFixed(1)} s</div>
    <div><span>Pages</span>${capture.pages.length}</div>
    <div><span>Moteur</span>v${analysis.engineVersion}${capture.testMode ? ' · mode test' : ''}</div>
  </div>

  <div class="notice">Ce rapport présente des <strong>constats techniques</strong> observés depuis l'extérieur du site.
    Il ne constitue ni un avis juridique ni un verdict de conformité RGPD ou CNIL.
    Les données personnelles éventuelles ont été masquées avant tout enregistrement.</div>
  ${capture.interrupted ? html`<div class="notice alert"><strong>Audit interrompu</strong> : la durée maximale a été atteinte, les résultats sont partiels.</div>` : ''}

  <h2>Synthèse</h2>
  <div class="tiles">
    <div class="tile"><b>${analysis.findings.length}</b>constats</div>
    <div class="tile"><b>${bySeverity('high')}</b>gravité haute</div>
    <div class="tile"><b>${bySeverity('medium')}</b>gravité moyenne</div>
    <div class="tile"><b>${bySeverity('low') + bySeverity('info')}</b>basse ou info</div>
  </div>
  <p class="muted">${analysis.counts.fait} fait(s) observé(s) directement · ${analysis.counts.probable} probable(s) · ${analysis.counts['invérifiable']} invérifiable(s).</p>

  <h2>Constats</h2>
  ${analysis.findings.length ? analysis.findings.map(findingCard) : html`<p>Aucun constat sur les pages et scénarios testés.</p>`}

  <h2>Détail de la collecte</h2>
  ${capture.pages.map(
    (p) => html`<h3 class="mono">${p.url}</h3>
    <div class="table-wrap"><table>
      <thead><tr><th>Scénario</th><th>Bannière</th><th>Bannière détectée</th><th>Requêtes</th><th>Mesures avant / après</th><th>Statut</th></tr></thead>
      <tbody>${p.scenarios.map(scenarioRow)}</tbody>
    </table></div>`,
  )}
  ${capture.blocked.length
    ? html`<h3>Requêtes bloquées par le garde-fou réseau (${capture.blocked.length})</h3>
    <div class="table-wrap"><table>
      <thead><tr><th>Hôte</th><th>Port</th><th>Raison</th></tr></thead>
      <tbody>${capture.blocked.slice(0, 50).map((b) => html`<tr><td class="mono">${b.host}</td><td>${b.port}</td><td>${b.detail}</td></tr>`)}</tbody>
    </table></div>`
    : ''}

  <footer>
    <p><strong>Fait</strong> : observé directement. <strong>Probable</strong> : déduit d'indices forts.
      <strong>Invérifiable</strong> : le test n'a pas pu aller au bout, aucune conclusion n'est tirée.</p>
    <p>Généré par Ichnaea (ichnaea-audit), outil open source sous licence MIT. Aucune donnée de cet audit n'a été envoyée à un service externe.</p>
  </footer>
</main>
</body>
</html>`;
  return doc.value;
}
