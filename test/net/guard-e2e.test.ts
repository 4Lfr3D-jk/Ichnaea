import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { launchGuardedBrowser } from '../../src/browser/launch.js';
import type { Resolver } from '../../src/net/policy.js';
import { startServer } from '../../test-site/server.js';

// Tests de bout en bout dans un vrai Chromium. Un faux « site public » tourne en
// local : le résolveur DNS de test dit que public.example = 93.184.215.14 (IP publique,
// donc autorisée), et le « dial » de test redirige cette IP vers notre serveur local.

const PUBLIC_IP = '93.184.215.14';
let site: http.Server;
let sitePort: number;
let fake: http.Server;
let fakePort: number;

before(async () => {
  site = await startServer(0);
  sitePort = (site.address() as AddressInfo).port;
  fake = http.createServer((req, res) => {
    if (req.url === '/redirect-metadata') {
      res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' }).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html' }).end('<h1>public</h1>');
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', () => r()));
  fakePort = (fake.address() as AddressInfo).port;
});

after(() => {
  site.close();
  fake.close();
});

const publicDns: Resolver = async (host) => {
  if (host === 'public.example') return [PUBLIC_IP];
  throw new Error('ENOTFOUND');
};

function fakeDial(dialed: string[]) {
  return (ip: string, _port: number) => {
    dialed.push(ip);
    return net.connect(fakePort, '127.0.0.1');
  };
}

async function withBrowser(
  opts: Parameters<typeof launchGuardedBrowser>[0],
  fn: (g: Awaited<ReturnType<typeof launchGuardedBrowser>>) => Promise<void>,
) {
  const g = await launchGuardedBrowser(opts);
  try {
    await fn(g);
  } finally {
    await g.close();
  }
}

test('mode normal : le site local 127.0.0.1 est bloqué (navigation directe)', async () => {
  await withBrowser({ resolve: publicDns }, async (g) => {
    const page = await (await g.browser.newContext()).newPage();
    const res = await page.goto(`http://127.0.0.1:${sitePort}/`);
    assert.equal(res?.status(), 403);
    assert.equal(res?.headers()['x-ichnaea-blocked'], 'blocked-ip');
    assert.ok(g.proxy.blocked.some((b) => b.host === '127.0.0.1' && b.port === sitePort));
  });
});

test('mode normal : localhost est bloqué', async () => {
  await withBrowser({ resolve: publicDns }, async (g) => {
    const page = await (await g.browser.newContext()).newPage();
    const res = await page.goto(`http://localhost:${sitePort}/`);
    assert.equal(res?.status(), 403);
    assert.ok(g.proxy.blocked.some((b) => b.host === 'localhost' && b.reason === 'blocked-hostname'));
  });
});

test('redirection d’un site public vers les métadonnées cloud bloquée', async () => {
  const dialed: string[] = [];
  await withBrowser({ resolve: publicDns, dial: fakeDial(dialed) }, async (g) => {
    const page = await (await g.browser.newContext()).newPage();
    const res = await page.goto('http://public.example/redirect-metadata');
    assert.equal(res?.url(), 'http://169.254.169.254/latest/meta-data/');
    assert.equal(res?.status(), 403);
    assert.ok(g.proxy.blocked.some((b) => b.host === '169.254.169.254' && b.reason === 'blocked-ip'));
    assert.ok(dialed.every((ip) => ip === PUBLIC_IP), `connexions ouvertes vers : ${dialed}`);
  });
});

test('requêtes cachées dans une page (fetch HTTP et HTTPS) vers le réseau local bloquées', async () => {
  const dialed: string[] = [];
  await withBrowser({ resolve: publicDns, dial: fakeDial(dialed) }, async (g) => {
    const page = await (await g.browser.newContext()).newPage();
    assert.equal((await page.goto('http://public.example/'))?.status(), 200);
    await page.evaluate(async (port) => {
      const tries = [`http://127.0.0.1:${port}/`, 'https://localhost/', 'http://192.168.1.1/', 'https://[::1]/'];
      await Promise.all(tries.map((u) => fetch(u, { mode: 'no-cors' }).catch(() => null)));
    }, sitePort);
    const hosts = g.proxy.blocked.map((b) => `${b.host}:${b.port}`);
    for (const expected of [`127.0.0.1:${sitePort}`, 'localhost:443', '192.168.1.1:80', '[::1]:443']) {
      assert.ok(hosts.includes(expected), `${expected} absent de ${hosts}`);
    }
    assert.ok(dialed.every((ip) => ip === PUBLIC_IP), `connexions ouvertes vers : ${dialed}`);
  });
});

test('DNS rebinding : chaque requête est revérifiée, aucune connexion vers l’IP interne', async () => {
  let calls = 0;
  const rebindingDns: Resolver = async (host) => {
    if (host !== 'public.example') throw new Error('ENOTFOUND');
    calls += 1;
    return calls === 1 ? [PUBLIC_IP] : ['127.0.0.1'];
  };
  const dialed: string[] = [];
  await withBrowser({ resolve: rebindingDns, dial: fakeDial(dialed) }, async (g) => {
    const page = await (await g.browser.newContext()).newPage();
    assert.equal((await page.goto('http://public.example/'))?.status(), 200);
    const second = await page.goto('http://public.example/again');
    assert.equal(second?.status(), 403);
    assert.ok(g.proxy.blocked.some((b) => b.host === 'public.example' && b.detail.includes('127.0.0.1')));
    assert.deepEqual([...new Set(dialed)], [PUBLIC_IP]);
  });
});

test('mode test : le site de test est joignable, tout le reste est bloqué', async () => {
  await withBrowser({ testMode: { port: sitePort }, resolve: publicDns }, async (g) => {
    const page = await (await g.browser.newContext()).newPage();
    assert.equal((await page.goto(`http://127.0.0.1:${sitePort}/`))?.status(), 200);
    assert.equal((await page.goto(`http://localhost:${sitePort}/`))?.status(), 403);
    assert.equal((await page.goto('http://public.example/'))?.status(), 403);
    assert.ok(g.proxy.blocked.every((b) => b.reason === 'test-mode-only'));
  });
});
