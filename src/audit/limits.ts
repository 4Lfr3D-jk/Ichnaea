import type { Browser, BrowserContext, Page } from 'playwright';
import { validateAuditUrl } from '../net/url.js';

// Limites non négociables d'un audit (voir SECURITY.md).
export const LIMITS = {
  maxRedirects: 5,
  pageTimeoutMs: 30_000,
  auditTimeoutMs: 180_000,
  maxPages: 3,
} as const;

export type Limits = { [K in keyof typeof LIMITS]: number };

export class AuditTimeoutError extends Error {
  constructor(ms: number) {
    super(`Audit interrompu : durée maximale de ${ms / 1000} s dépassée`);
    this.name = 'AuditTimeoutError';
  }
}

// Valide et déduplique les pages à auditer ; refuse au-delà de la limite.
export function planPages(inputs: string[], limits: Limits = LIMITS): URL[] {
  const pages = new Map<string, URL>();
  for (const input of inputs) {
    const url = validateAuditUrl(input);
    pages.set(url.href, url);
  }
  if (pages.size === 0) throw new Error('Aucune page à auditer');
  if (pages.size > limits.maxPages) {
    throw new Error(`Trop de pages : ${pages.size} (maximum ${limits.maxPages})`);
  }
  return [...pages.values()];
}

// Exécute l'audit avec une durée maximale ; à l'échéance, onTimeout ferme le navigateur.
export async function withDeadline<T>(ms: number, run: () => Promise<T>, onTimeout: () => Promise<void>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onTimeout()
        .catch(() => undefined)
        .finally(() => reject(new AuditTimeoutError(ms)));
    }, ms);
  });
  try {
    return await Promise.race([run(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export interface AuditPage {
  context: BrowserContext;
  page: Page;
  redirectLimitHits: string[];
}

// Ouvre une page jetable avec les limites appliquées.
// Redirections : l'interception de Playwright ne voit que la première étape d'une
// redirection, donc on passe par le protocole interne de Chromium (CDP) qui met en
// pause chaque réponse de document et refuse la redirection n° maxRedirects + 1
// AVANT qu'elle soit suivie. Limite connue : les iframes d'autres sites (processus
// séparés) ne sont pas couvertes ; elles restent soumises au proxy de garde.
export async function openAuditPage(browser: Browser, limits: Limits = LIMITS, userAgent?: string): Promise<AuditPage> {
  // acceptDownloads: false — un site ne doit pas pouvoir écrire de fichiers sur le disque pendant l'audit.
  const context = await browser.newContext({ acceptDownloads: false, ...(userAgent ? { userAgent } : {}) });
  context.setDefaultTimeout(limits.pageTimeoutMs);
  context.setDefaultNavigationTimeout(limits.pageTimeoutMs);
  const page = await context.newPage();
  const redirectLimitHits: string[] = [];
  const hops = new Map<string, number>();
  const cdp = await context.newCDPSession(page);
  // Seule la page auditée compte pour la complétude : une iframe publicitaire qui enchaîne
  // les redirections (synchronisation de cookies entre régies) est bloquée, sans fausse alerte.
  const mainFrameId = ((await cdp.send('Page.getFrameTree')) as { frameTree: { frame: { id: string } } }).frameTree.frame.id;

  cdp.on('Fetch.requestPaused', async (event) => {
    const status = event.responseStatusCode ?? 0;
    try {
      if (status >= 300 && status < 400) {
        const key = event.networkId ?? event.requestId;
        const count = (hops.get(key) ?? 0) + 1;
        hops.set(key, count);
        if (count > limits.maxRedirects) {
          if (event.frameId === mainFrameId) redirectLimitHits.push(event.request.url);
          await cdp.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'BlockedByClient' });
          return;
        }
      }
      await cdp.send('Fetch.continueResponse', { requestId: event.requestId });
    } catch {
      // La page a pu être fermée entre-temps : rien à faire.
    }
  });
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Response' }] });

  return { context, page, redirectLimitHits };
}
