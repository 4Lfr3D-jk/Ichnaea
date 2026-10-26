import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Frame, Page } from 'playwright';
import type { ConsentOutcome } from './types.js';

// Pilote @duckduckgo/autoconsent (licence MPL-2.0, utilisé sans modification).
// autoAction: null => autoconsent détecte la bannière mais n'agit PAS seul :
// c'est Ichnaea qui commande « refuser » ou « accepter », au moment choisi, ce qui
// permet d'observer d'abord ce qui part AVANT tout choix.

const require = createRequire(import.meta.url);
const RULES_PATH = require.resolve('@duckduckgo/autoconsent/rules/rules.json');
// Le script Playwright n'est pas exporté officiellement : même paquet, dossier dist/.
const CONTENT_SCRIPT = readFileSync(path.join(path.dirname(RULES_PATH), '..', 'dist', 'autoconsent.playwright.js'), 'utf8');
const RULES = JSON.parse(readFileSync(RULES_PATH, 'utf8')).autoconsent as unknown[];

// Règle pour la bannière du site de test, chargée UNIQUEMENT en mode test.
export const TEST_SITE_RULE = {
  name: 'ichnaea-test-site',
  runContext: { urlPattern: '^http://127\\.0\\.0\\.1:' },
  detectCmp: [{ exists: "#banner[aria-label='Consentement aux cookies']" }],
  detectPopup: [{ visible: '#banner' }],
  optIn: [{ waitForThenClick: '#accept' }],
  optOut: [{ waitForThenClick: '#refuse' }],
};

// Règles ajoutées par Ichnaea, placées APRÈS celles d'autoconsent (une règle propre à un site
// garde la priorité). Les boutons sont reconnus à leur TEXTE, jamais à leur numéro : chez
// TrustCommander, « button_2 » veut dire « refuser » sur un site et « accepter » sur un autre.
const LOWER = "translate(normalize-space(.),'ABCDEFGHIJKLMNOPQRSTUVWXYZÀÂÉÈÊ','abcdefghijklmnopqrstuvwxyzàâéèê')";
const has = (word: string) => `contains(${LOWER},'${word}')`;
const REFUSE_TEXT = ['refuser', 'continuer sans accepter', 'reject', 'decline', 'deny', 'without accepting'].map(has).join(' or ');
const ACCEPT_TEXT = `(${has('accepter')} or ${has('accept')}) and not(${has('sans')}) and not(${has('without')})`;

export const ICHNAEA_RULES = [
  {
    name: 'ichnaea-trustcommander',
    detectCmp: [{ exists: '#tc-privacy-wrapper' }],
    detectPopup: [{ visible: '#footer_tc_privacy, #popin_tc_privacy', check: 'any' }],
    optIn: [{ waitForThenClick: `xpath///div[@id='tc-privacy-wrapper']//button[${ACCEPT_TEXT}]` }],
    optOut: [{ waitForThenClick: `xpath///div[@id='tc-privacy-wrapper']//button[${REFUSE_TEXT}]` }],
  },
];

const CONFIG = {
  enabled: true,
  autoAction: null,
  disabledCmps: [],
  enablePrehide: false,
  enableCosmeticRules: false, // une règle « cosmétique » masque la bannière sans faire de choix
  enableGeneratedRules: true,
  detectRetries: 40, // bannières lentes (Didomi parfois) : on cherche plus longtemps
  isMainWorld: false,
  prehideTimeout: 2000,
  enableHeuristicDetection: false, // déterministe : seulement des règles connues
  enablePopupMutationObserver: true,
  visualTest: false,
  logs: { lifecycle: false, rulesteps: false, detectionsteps: false, evals: false, errors: false, messages: false, waits: false },
};

export function buildInitResponse(includeTestRule: boolean): string {
  const rules = includeTestRule ? [TEST_SITE_RULE, ...RULES, ...ICHNAEA_RULES] : [...RULES, ...ICHNAEA_RULES];
  return JSON.stringify({ type: 'initResp', config: CONFIG, rules: { autoconsent: rules } });
}

type Message = { type?: unknown; [k: string]: unknown };

export interface ConsentDriver {
  readonly cmpDetected: string[];
  inject(): Promise<void>;
  waitForPopup(ms: number): Promise<boolean>;
  act(action: 'optIn' | 'optOut', ms: number): Promise<ConsentOutcome>;
}

export async function attachAutoconsent(page: Page, options: { includeTestRule: boolean }): Promise<ConsentDriver> {
  const initResponse = buildInitResponse(options.includeTestRule);
  const cmpDetected: string[] = [];
  // Une page peut appeler la passerelle autant qu'elle veut : chaque réponse « init » pèse ~1 Mo.
  // Plafonds pour qu'un site ne puisse pas saturer la mémoire ou le processeur.
  const initsPerFrame = new WeakMap<Frame, number>();
  const MAX_INITS_PER_FRAME = 10;
  const MAX_CMP_NAMES = 10;
  const cmpName = (v: unknown) => String(v).slice(0, 80);
  let popup: { cmp: string; frame: Frame } | null = null;
  const listeners = new Set<(m: Message) => void>();

  const send = (frame: Frame, message: string) =>
    frame
      .evaluate(`window.autoconsentReceiveMessage && window.autoconsentReceiveMessage(${message})`)
      .catch(() => undefined);

  // Les messages peuvent aussi être envoyés par la page elle-même : on ne fait confiance
  // à aucun contenu. Le seul effet possible est un « eval » DANS la page (même droits que la page).
  await page.exposeBinding('autoconsentSendMessage', async ({ frame }, raw: unknown) => {
    if (!raw || typeof raw !== 'object') return;
    const msg = raw as Message;
    switch (msg.type) {
      case 'init': {
        const count = (initsPerFrame.get(frame) ?? 0) + 1;
        initsPerFrame.set(frame, count);
        if (count <= MAX_INITS_PER_FRAME) await send(frame, initResponse);
        break;
      }
      case 'eval': {
        let result: unknown = false;
        try {
          result = await frame.evaluate(String(msg.code));
        } catch {
          // frame détachée ou code en erreur
        }
        await send(frame, JSON.stringify({ type: 'evalResp', id: String(msg.id), result }));
        break;
      }
      case 'cmpDetected':
        if (cmpDetected.length < MAX_CMP_NAMES && !cmpDetected.includes(cmpName(msg.cmp))) cmpDetected.push(cmpName(msg.cmp));
        break;
      case 'popupFound':
        if (!popup) popup = { cmp: cmpName(msg.cmp), frame };
        break;
    }
    for (const l of listeners) l(msg);
  });

  const injectInto = (frame: Frame) => frame.evaluate(CONTENT_SCRIPT).catch(() => undefined);

  function waitFor(predicate: (m: Message) => boolean, ms: number): Promise<Message | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        listeners.delete(listener);
        resolve(null);
      }, ms);
      const listener = (m: Message) => {
        if (!predicate(m)) return;
        clearTimeout(timer);
        listeners.delete(listener);
        resolve(m);
      };
      listeners.add(listener);
    });
  }

  return {
    cmpDetected,
    async inject() {
      page.on('framenavigated', (f) => void injectInto(f));
      await Promise.all(page.frames().map(injectInto));
    },
    async waitForPopup(ms) {
      if (popup) return true;
      return (await waitFor((m) => m.type === 'popupFound', ms)) !== null;
    },
    async act(action, ms) {
      if (!popup) return { requested: action, status: 'popup-not-found', cmp: null };
      const resultType = action === 'optIn' ? 'optInResult' : 'optOutResult';
      const pending = waitFor((m) => m.type === resultType, ms);
      await send(popup.frame, JSON.stringify({ type: action }));
      const result = await pending;
      if (!result) return { requested: action, status: 'timeout', cmp: popup.cmp };
      return { requested: action, status: result.result === true ? 'done' : 'failed', cmp: popup.cmp };
    },
  };
}
