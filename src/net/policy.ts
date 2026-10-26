import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { classifyIp } from './ip.js';

// Décide si Ichnaea a le droit de contacter un hôte. Appelé pour CHAQUE requête
// et CHAQUE étape de redirection par le proxy de garde (voir proxy.ts).

export type BlockReason =
  | 'blocked-ip'
  | 'blocked-hostname'
  | 'blocked-port'
  | 'blocked-scheme'
  | 'dns-failure'
  | 'test-mode-only'
  | 'invalid-target';

export type Decision =
  | { allowed: true; ip: string }
  | { allowed: false; reason: BlockReason; detail: string };

export type Resolver = (host: string) => Promise<string[]>;

export interface GuardPolicy {
  // Mode test explicite : seul le site de test local (127.0.0.1:port) est autorisé, rien d'autre.
  testMode?: { host: '127.0.0.1'; port: number };
}

export const ALLOWED_PORTS = new Set([80, 443]);

const BLOCKED_SUFFIXES = ['.localhost', '.local', '.localdomain', '.internal', '.home.arpa', '.lan', '.intranet', '.corp'];

export const systemResolver: Resolver = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

export function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

const block = (reason: BlockReason, detail: string): Decision => ({ allowed: false, reason, detail });

export async function decide(
  host: string,
  port: number,
  policy: GuardPolicy,
  resolve: Resolver = systemResolver,
): Promise<Decision> {
  const h = normalizeHost(host);
  if (!h || !Number.isInteger(port) || port < 1 || port > 65535) return block('invalid-target', `${host}:${port}`);

  if (policy.testMode) {
    if (h === policy.testMode.host && port === policy.testMode.port) return { allowed: true, ip: h };
    return block('test-mode-only', `${h}:${port} hors du site de test`);
  }

  if (isIP(h.split('%')[0])) {
    const verdict = classifyIp(h);
    if (verdict.blocked) return block('blocked-ip', `${h} : ${verdict.reason}`);
  } else if (h === 'localhost' || !h.includes('.') || BLOCKED_SUFFIXES.some((s) => h.endsWith(s))) {
    return block('blocked-hostname', `${h} : nom réservé au réseau local`);
  }

  if (!ALLOWED_PORTS.has(port)) return block('blocked-port', `port ${port} (seuls 80 et 443 sont autorisés)`);

  if (isIP(h.split('%')[0])) return { allowed: true, ip: h };

  let ips: string[];
  try {
    ips = await resolve(h);
  } catch {
    return block('dns-failure', `${h} : résolution DNS impossible`);
  }
  if (ips.length === 0) return block('dns-failure', `${h} : aucune adresse`);

  // Si UNE SEULE des adresses est interdite, on refuse tout : un domaine qui mélange
  // IP publiques et privées est suspect.
  for (const ip of ips) {
    const verdict = classifyIp(ip);
    if (verdict.blocked) return block('blocked-ip', `${h} → ${ip} : ${verdict.reason}`);
  }
  return { allowed: true, ip: ips[0] };
}
