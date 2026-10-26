import type { Browser, BrowserContext, Page, Request } from 'playwright';
import { openAuditPage, type Limits } from '../audit/limits.js';
import { maskBody, maskDeep, maskUrl, type PiiKind } from '../privacy/mask.js';
import { attachAutoconsent } from './autoconsent.js';
import type { CapturedRequest, CookieSummary, Phase, Scenario, ScenarioCapture, TcfSnapshot } from './types.js';

// Déroule UN scénario sur UNE page, dans un contexte jetable :
// 1. chargement, puis observation SANS aucun choix (phase before-choice) ;
// 2. pour refuse/accept : autoconsent clique, et tout ce qui part ensuite est after-choice.

// Délais d'observation. Les minimums existent parce que les balises se chargent souvent par
// étapes (GTM, puis gtag.js, puis l'envoi) : un réseau « calme » une seconde ne suffit pas.
// Mesuré sur de vrais sites : après un clic « Accepter », les envois peuvent suivre de plusieurs secondes.
const IDLE_MS = 1_500;
const OBSERVE_MIN_MS = 2_000;
const OBSERVE_MAX_MS = 6_000;
const POPUP_WAIT_MS = 12_000;
const ACT_TIMEOUT_MS = 8_000;
const AFTER_MIN_MS = 4_000;
const AFTER_MAX_MS = 10_000;
const MAX_REQUESTS = 2_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Attend que le réseau soit calme (aucune requête en cours depuis idleMs), avec un plafond.
function trackInflight(page: Page) {
  let inflight = 0;
  let last = Date.now();
  page.on('request', () => {
    inflight += 1;
    last = Date.now();
  });
  const done = () => {
    inflight = Math.max(0, inflight - 1);
    last = Date.now();
  };
  page.on('requestfinished', done);
  page.on('requestfailed', done);
  return async (idleMs: number, maxMs: number) => {
    const end = Date.now() + maxMs;
    while (Date.now() < end) {
      if (inflight === 0 && Date.now() - last >= idleMs) return true;
      await sleep(100);
    }
    return false;
  };
}

// Copie JSON du dataLayer, bornée (profondeur, taille) pour qu'une page ne puisse pas nous saturer.
// Écrit en texte brut : tsx réécrit les fonctions TypeScript (ajout de __name), ce qui
// casse le code envoyé dans la page.
const SNAPSHOT_DATALAYER = `(() => {
  var dl = window.dataLayer;
  if (!Array.isArray(dl)) return null;
  var seen = new WeakSet();
  function clone(v, depth) {
    if (depth > 6) return '[profondeur max]';
    if (typeof v === 'string') return v.slice(0, 500);
    if (v === null || typeof v === 'number' || typeof v === 'boolean') return v;
    if (typeof v === 'function') return '[fonction]';
    if (typeof v === 'object') {
      if (seen.has(v)) return '[référence circulaire]';
      seen.add(v);
      if (typeof Node !== 'undefined' && v instanceof Node) return '[élément de la page]';
      if (Array.isArray(v) || Object.prototype.toString.call(v) === '[object Arguments]') {
        return Array.prototype.slice.call(v, 0, 50).map(function (x) { return clone(x, depth + 1); });
      }
      var out = {};
      Object.keys(v).slice(0, 50).forEach(function (k) { out[k] = clone(v[k], depth + 1); });
      return out;
    }
    return String(v);
  }
  return dl.slice(0, 200).map(function (e) { return clone(e, 0); });
})()`;

async function snapshotDataLayer(page: Page, pii: Set<PiiKind>): Promise<unknown[] | null> {
  const raw = await page.evaluate(SNAPSHOT_DATALAYER).catch(() => null);
  return Array.isArray(raw) ? (maskDeep(raw, pii) as unknown[]) : null;
}

// Lecture du signal TCF v2 : finalités consenties et nombre de partenaires, jamais la chaîne brute.
const READ_TCF = `new Promise(function (resolve) {
  if (typeof window.__tcfapi !== 'function') return resolve(null);
  var timer = setTimeout(function () { resolve({ purposeConsents: [], vendorConsents: 0, error: 'pas de réponse' }); }, 2000);
  try {
    window.__tcfapi('getTCData', 2, function (d, ok) {
      clearTimeout(timer);
      if (!ok || !d) return resolve({ purposeConsents: [], vendorConsents: 0, error: 'échec' });
      var pc = (d.purpose && d.purpose.consents) || {};
      var vc = (d.vendor && d.vendor.consents) || {};
      resolve({
        cmpId: d.cmpId, gdprApplies: d.gdprApplies, eventStatus: d.eventStatus,
        purposeConsents: Object.keys(pc).filter(function (k) { return pc[k] === true; }).map(Number),
        vendorConsents: Object.keys(vc).filter(function (k) { return vc[k] === true; }).length
      });
    });
  } catch (e) { clearTimeout(timer); resolve({ purposeConsents: [], vendorConsents: 0, error: String(e).slice(0, 100) }); }
})`;

// La réponse vient de la page (donc d'un site potentiellement hostile) : types forcés, tailles bornées.
async function readTcf(page: Page): Promise<TcfSnapshot | null> {
  const raw = (await page.evaluate(READ_TCF).catch(() => null)) as Partial<TcfSnapshot> | null;
  if (!raw || typeof raw !== 'object') return null;
  const purposes = Array.isArray(raw.purposeConsents) ? raw.purposeConsents : [];
  return {
    cmpId: Number.isFinite(Number(raw.cmpId)) ? Number(raw.cmpId) : undefined,
    gdprApplies: typeof raw.gdprApplies === 'boolean' ? raw.gdprApplies : undefined,
    eventStatus: raw.eventStatus === undefined ? undefined : String(raw.eventStatus).slice(0, 40),
    purposeConsents: [...new Set(purposes.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 24))].sort((a, b) => a - b),
    vendorConsents: Math.max(0, Math.min(100_000, Math.floor(Number(raw.vendorConsents) || 0))),
    error: raw.error === undefined ? undefined : String(raw.error).slice(0, 100),
  };
}

async function cookieSummary(context: BrowserContext): Promise<CookieSummary[]> {
  return (await context.cookies().catch(() => [])).map((c) => ({
    name: c.name,
    domain: c.domain,
    path: c.path,
    session: c.expires === -1,
    httpOnly: c.httpOnly,
    secure: c.secure,
    sameSite: c.sameSite,
    valueLength: c.value.length, // jamais la valeur elle-même
  }));
}

export function httpErrorMessage(status: number): string {
  if ([401, 403, 429, 503].includes(status)) {
    return `Accès refusé par le site (HTTP ${status}) : il bloque probablement les navigateurs automatisés`;
  }
  return `La page a répondu par une erreur (HTTP ${status})`;
}

// Les messages d'erreur de Playwright peuvent contenir des URL : on les masque aussi.
export function maskError(e: unknown): string {
  const first = String(e instanceof Error ? e.message : e).split('\n')[0];
  return first.replace(/https?:\/\/[^\s'"<>]+/g, (u) => maskUrl(u).url).slice(0, 300);
}

export async function collectScenario(
  browser: Browser,
  url: URL,
  scenario: Scenario,
  options: { limits: Limits; testMode: boolean; userAgent?: string },
): Promise<ScenarioCapture> {
  const { context, page, redirectLimitHits } = await openAuditPage(browser, options.limits, options.userAgent);
  const consent = await attachAutoconsent(page, { includeTestRule: options.testMode });
  const quiet = trackInflight(page);
  const pii = new Set<PiiKind>();
  const capture: ScenarioCapture = {
    scenario,
    url: maskUrl(url.href).url,
    consent: { requested: 'none', status: 'not-requested', cmp: null },
    cmpDetected: [],
    requests: [],
    dataLayer: { before: null, after: null },
    cookies: { before: [], after: [] },
    pii: [],
    redirectLimitHits: [],
  };

  let phase: Phase = 'before-choice';
  const t0 = Date.now();
  const records = new Map<Request, CapturedRequest>();

  page.on('request', (req) => {
    if (capture.requests.length >= MAX_REQUESTS) return;
    const masked = maskUrl(req.url());
    const body = req.postData();
    const post = body ? maskBody(body) : { lines: [], pii: [] };
    const found = [...new Set([...masked.pii, ...post.pii])];
    found.forEach((k) => pii.add(k));
    let host = '';
    try {
      host = new URL(req.url()).host;
    } catch {
      // URL non standard (data:, blob:) : pas d'hôte
    }
    const record: CapturedRequest = {
      url: masked.url,
      host,
      method: req.method(),
      resourceType: req.resourceType(),
      mainFrame: req.frame() === page.mainFrame(),
      phase,
      tMs: Date.now() - t0,
      postLines: post.lines,
      pii: found,
    };
    records.set(req, record);
    capture.requests.push(record);
  });
  page.on('requestfinished', async (req) => {
    const record = records.get(req);
    if (record) record.status = (await req.response().catch(() => null))?.status();
  });
  page.on('requestfailed', (req) => {
    const record = records.get(req);
    if (record) record.failed = req.failure()?.errorText ?? 'échec';
  });

  try {
    const response = await page.goto(url.href, { waitUntil: 'load' });
    capture.status = response?.status();
    capture.finalUrl = maskUrl(page.url()).url;
    // Page refusée par le garde-fou (HTTP en clair : le proxy répond 403 + X-Ichnaea-Blocked).
    // Sans ce contrôle, la page de blocage serait analysée comme une page vide « sans défaut ».
    const blockedBy = response?.headers()['x-ichnaea-blocked'];
    if (blockedBy) throw new Error(`Page bloquée par le garde-fou réseau (${blockedBy})`);
    // Page d'erreur ou de blocage anti-robot : l'analyser donnerait des conclusions fausses.
    if (capture.status !== undefined && capture.status >= 400) throw new Error(httpErrorMessage(capture.status));
    await consent.inject();
    await sleep(OBSERVE_MIN_MS);
    await quiet(IDLE_MS, OBSERVE_MAX_MS);
    capture.dataLayer.before = await snapshotDataLayer(page, pii);
    capture.cookies.before = await cookieSummary(context);
    const tcfBefore = await readTcf(page);
    if (tcfBefore) capture.tcf = { before: tcfBefore, after: null };

    if (scenario !== 'initial') {
      const action = scenario === 'accept' ? 'optIn' : 'optOut';
      if (await consent.waitForPopup(POPUP_WAIT_MS)) {
        phase = 'after-choice';
        const tMs = Date.now() - t0;
        capture.consent = { ...(await consent.act(action, ACT_TIMEOUT_MS)), tMs };
      } else {
        capture.consent = { requested: action, status: 'popup-not-found', cmp: null };
      }
      await sleep(AFTER_MIN_MS);
      await quiet(IDLE_MS, AFTER_MAX_MS);
      capture.dataLayer.after = await snapshotDataLayer(page, pii);
      capture.cookies.after = await cookieSummary(context);
      const tcfAfter = await readTcf(page);
      if (tcfAfter) capture.tcf = { before: capture.tcf?.before ?? null, after: tcfAfter };
    }
  } catch (e) {
    capture.error = maskError(e);
  } finally {
    capture.cmpDetected = [...consent.cmpDetected];
    capture.redirectLimitHits = redirectLimitHits.map((u) => maskUrl(u).url);
    capture.pii = [...pii];
    await context.close().catch(() => undefined);
  }
  return capture;
}
