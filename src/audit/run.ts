import { launchGuardedBrowser } from '../browser/launch.js';
import { collectScenario } from '../collect/collector.js';
import type { AuditCapture, Scenario } from '../collect/types.js';
import { maskUrl } from '../privacy/mask.js';
import { AuditTimeoutError, LIMITS, planPages, withDeadline, type Limits } from './limits.js';

export const DEFAULT_SCENARIOS: Scenario[] = ['initial', 'refuse', 'accept'];

export interface AuditOptions {
  urls: string[];
  // Mode test explicite : seul http://127.0.0.1:<port> est autorisé.
  testMode?: { port: number };
  scenarios?: Scenario[];
  limits?: Limits;
  visible?: boolean;
}

// Collecte complète : chaque page × chaque scénario, dans un navigateur protégé,
// avec une durée maximale. Si la durée est dépassée, le résultat partiel est rendu
// avec interrupted = true (jamais présenté comme complet).
export async function runAudit(options: AuditOptions): Promise<AuditCapture> {
  const limits = options.limits ?? LIMITS;
  const pages = planPages(options.urls, limits);
  if (options.testMode) {
    for (const p of pages) {
      if (p.hostname !== '127.0.0.1' || Number(p.port) !== options.testMode.port) {
        throw new Error(`Mode test : seule l'adresse http://127.0.0.1:${options.testMode.port} est autorisée`);
      }
    }
  }

  const started = Date.now();
  const guarded = await launchGuardedBrowser({ testMode: options.testMode, visible: options.visible });
  const capture: AuditCapture = {
    tool: 'ichnaea',
    startedAt: new Date(started).toISOString(),
    durationMs: 0,
    testMode: !!options.testMode,
    interrupted: false,
    limits,
    pages: [],
    blocked: [],
  };

  try {
    await withDeadline(
      limits.auditTimeoutMs,
      async () => {
        for (const url of pages) {
          const page = { url: maskUrl(url.href).url, scenarios: [] as AuditCapture['pages'][number]['scenarios'] };
          capture.pages.push(page);
          for (const scenario of options.scenarios ?? DEFAULT_SCENARIOS) {
            page.scenarios.push(
              await collectScenario(guarded.browser, url, scenario, {
                limits,
                testMode: !!options.testMode,
                userAgent: guarded.userAgent,
              }),
            );
          }
        }
      },
      () => guarded.close(),
    );
  } catch (e) {
    if (!(e instanceof AuditTimeoutError)) throw e;
    capture.interrupted = true;
  } finally {
    capture.blocked = [...guarded.proxy.blocked];
    capture.durationMs = Date.now() - started;
    await guarded.close().catch(() => undefined);
  }
  return capture;
}
