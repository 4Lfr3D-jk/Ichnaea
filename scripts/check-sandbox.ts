import { execSync } from 'node:child_process';
import { chromium, type Browser } from 'playwright';
import { launchGuardedBrowser } from '../src/browser/launch.js';

// Preuve que le sandbox est actif : on lit les arguments réels des processus Chromium.
// Le drapeau --no-sandbox ne doit apparaître nulle part avec le lanceur d'Ichnaea.
async function inspect(label: string, browser: Browser, close: () => Promise<void>): Promise<boolean> {
  await (await browser.newContext()).newPage();
  const ps = execSync('ps -axo command', { encoding: 'utf8' });
  const procs = ps.split('\n').filter((l) => l.includes('ms-playwright') && l.includes('--remote-debugging'));
  const noSandbox = procs.some((l) => l.includes('--no-sandbox'));
  console.log(`${label}: ${procs.length} processus principal(aux), --no-sandbox présent : ${noSandbox}`);
  await close();
  return noSandbox;
}

const guarded = await launchGuardedBrowser();
const withSandbox = await inspect('lanceur Ichnaea        ', guarded.browser, guarded.close);
const raw = await chromium.launch({ chromiumSandbox: false });
const control = await inspect('chromiumSandbox:false (témoin)', raw, () => raw.close());

if (!withSandbox && control) {
  console.log('OK : le sandbox est actif avec notre configuration, et le test détecte bien son absence sur le témoin.');
} else {
  console.log('ÉCHEC : résultat inattendu, ne pas considérer le sandbox comme prouvé.');
  process.exitCode = 1;
}
