import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { decide, systemResolver, type BlockReason, type GuardPolicy, type Resolver } from './policy.js';

// Proxy local par lequel passe TOUT le trafic de Chromium. Pour chaque requête,
// y compris chaque étape d'une redirection, il résout lui-même le nom de domaine,
// vérifie les IP, puis se connecte à l'IP vérifiée. Chromium ne choisit jamais
// l'adresse : un site ne peut pas répondre « IP publique » au contrôle puis
// « 127.0.0.1 » à la connexion (DNS rebinding).

export type Dialer = (ip: string, port: number) => net.Socket;

export interface BlockEvent {
  at: string;
  host: string;
  port: number;
  reason: BlockReason;
  detail: string;
}

export interface GuardProxy {
  url: string;
  blocked: BlockEvent[];
  close(): Promise<void>;
}

export interface GuardProxyOptions {
  policy?: GuardPolicy;
  resolve?: Resolver;
  // Remplaçable uniquement dans les tests, pour simuler un site « public » en local.
  dial?: Dialer;
}

const defaultDial: Dialer = (ip, port) => net.connect({ host: ip, port });
const UPSTREAM_TIMEOUT_MS = 30_000;
// Une page peut déclencher des milliers de requêtes bloquées : on n'en garde qu'un échantillon.
const MAX_BLOCK_EVENTS = 500;

export async function startGuardProxy(options: GuardProxyOptions = {}): Promise<GuardProxy> {
  const policy = options.policy ?? {};
  const resolve = options.resolve ?? systemResolver;
  const dial = options.dial ?? defaultDial;
  const blocked: BlockEvent[] = [];
  const sockets = new Set<net.Socket>();
  const track = (s: net.Socket) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  };

  const record = (event: BlockEvent) => {
    if (blocked.length < MAX_BLOCK_EVENTS) blocked.push({ ...event, host: event.host.slice(0, 255), detail: event.detail.slice(0, 300) });
  };

  async function check(host: string, port: number) {
    const d = await decide(host, port, policy, resolve);
    if (!d.allowed) record({ at: new Date().toISOString(), host, port, reason: d.reason, detail: d.detail });
    return d;
  }

  // Requêtes HTTP en clair : Chromium envoie l'URL complète au proxy.
  const server = http.createServer(async (req, res) => {
    let target: URL;
    try {
      target = new URL(req.url ?? '');
    } catch {
      res.writeHead(400).end();
      return;
    }
    const port = Number(target.port || 80);
    if (target.protocol !== 'http:') {
      record({ at: new Date().toISOString(), host: target.hostname, port, reason: 'blocked-scheme', detail: target.protocol });
      res.writeHead(403, { 'X-Ichnaea-Blocked': 'blocked-scheme' }).end();
      return;
    }
    const d = await check(target.hostname, port);
    if (!d.allowed) {
      res
        .writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Ichnaea-Blocked': d.reason })
        .end(`Blocked by Ichnaea: ${d.reason}`);
      return;
    }
    const headers = { ...req.headers };
    delete headers['proxy-connection'];
    delete headers['proxy-authorization'];
    const upstream = http.request(
      {
        method: req.method,
        path: target.pathname + target.search,
        headers,
        setHost: false,
        createConnection: () => dial(d.ip, port),
      },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      },
    );
    upstream.setTimeout(UPSTREAM_TIMEOUT_MS, () => upstream.destroy());
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
  });

  // HTTPS : Chromium demande un tunnel (CONNECT hôte:port). Le contenu reste chiffré,
  // mais le proxy choisit et vérifie l'IP de destination.
  server.on('connect', async (req: http.IncomingMessage, client: net.Socket, head: Buffer) => {
    track(client);
    client.on('error', () => client.destroy());
    let host: string;
    let port: number;
    try {
      const u = new URL(`http://${req.url ?? ''}`);
      host = u.hostname;
      port = Number(u.port || 80);
    } catch {
      client.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      return;
    }
    const d = await check(host, port);
    if (!d.allowed) {
      client.end(`HTTP/1.1 403 Forbidden\r\nX-Ichnaea-Blocked: ${d.reason}\r\n\r\n`);
      return;
    }
    const upstream = dial(d.ip, port);
    track(upstream);
    upstream.setTimeout(UPSTREAM_TIMEOUT_MS, () => upstream.destroy());
    upstream.once('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on('error', () => client.destroy());
    client.on('close', () => upstream.destroy());
  });

  server.on('connection', track);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    blocked,
    close: () =>
      new Promise<void>((r) => {
        for (const s of sockets) s.destroy();
        server.close(() => r());
      }),
  };
}
