import { chromium, type Browser } from 'playwright';
import { startGuardProxy, type Dialer, type GuardProxy } from '../net/proxy.js';
import type { Resolver } from '../net/policy.js';

// SEUL point d'entrée autorisé pour lancer Chromium dans Ichnaea :
// sandbox actif + tout le trafic forcé à travers le proxy de garde.

export interface GuardedBrowser {
  browser: Browser;
  proxy: GuardProxy;
  // Identité de navigateur à utiliser pour chaque contexte d'audit (voir standardUserAgent).
  userAgent: string;
  close(): Promise<void>;
}

const PLATFORM_TOKEN: Record<string, string> = {
  darwin: 'Macintosh; Intel Mac OS X 10_15_7',
  win32: 'Windows NT 10.0; Win64; x64',
  linux: 'X11; Linux x86_64',
};

// Identité standard de Chrome, au format « réduit » qu'utilise Chrome lui-même.
// Sans cela, Chromium s'annonce « HeadlessChrome » et certaines bannières (ex. Didomi)
// se cachent aux robots : l'audit ne verrait pas ce que voit un vrai visiteur.
// Ce n'est PAS de la furtivité : aucune empreinte falsifiée, aucun contournement de protection.
export function standardUserAgent(browserVersion: string, platform: string = process.platform): string {
  const major = browserVersion.split('.')[0];
  const os = PLATFORM_TOKEN[platform] ?? PLATFORM_TOKEN.linux;
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

export interface LaunchOptions {
  // Mode test explicite : seul http://127.0.0.1:<port> est joignable.
  testMode?: { port: number };
  resolve?: Resolver;
  dial?: Dialer;
  // Navigateur visible à l'écran (utile pour auditer ses propres sites protégés).
  // Les protections restent identiques : sandbox, proxy de garde, limites.
  visible?: boolean;
}

export async function launchGuardedBrowser(options: LaunchOptions = {}): Promise<GuardedBrowser> {
  const proxy = await startGuardProxy({
    policy: options.testMode ? { testMode: { host: '127.0.0.1', port: options.testMode.port } } : {},
    resolve: options.resolve,
    dial: options.dial,
  });
  try {
    const browser = await chromium.launch({
      headless: !options.visible,
      chromiumSandbox: true,
      // <-loopback> : sans cette règle, Chromium contournerait le proxy pour 127.0.0.1 et localhost.
      proxy: { server: proxy.url, bypass: '<-loopback>' },
      args: [
        '--disable-quic',
        // WebRTC peut ouvrir des connexions UDP hors proxy : on les interdit.
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--disable-background-networking',
      ],
    });
    return {
      browser,
      proxy,
      userAgent: standardUserAgent(browser.version()),
      async close() {
        await browser.close();
        await proxy.close();
      },
    };
  } catch (e) {
    await proxy.close();
    throw e;
  }
}
