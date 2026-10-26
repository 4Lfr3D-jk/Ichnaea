import { BlockList, isIP } from 'node:net';

// Plages d'adresses qu'Ichnaea ne doit jamais contacter : la machine elle-même,
// le réseau local, le link-local (dont les métadonnées cloud 169.254.169.254)
// et les plages réservées. Toute adresse illisible est aussi bloquée (fail closed).
const RANGES: Array<[string, number, 'ipv4' | 'ipv6', string]> = [
  ['0.0.0.0', 8, 'ipv4', 'réseau "this host" (0.0.0.0/8)'],
  ['10.0.0.0', 8, 'ipv4', 'réseau privé (10.0.0.0/8)'],
  ['100.64.0.0', 10, 'ipv4', 'réseau partagé opérateur (100.64.0.0/10, dont métadonnées Alibaba)'],
  ['127.0.0.0', 8, 'ipv4', 'boucle locale (127.0.0.0/8)'],
  ['169.254.0.0', 16, 'ipv4', 'link-local / métadonnées cloud (169.254.0.0/16)'],
  ['172.16.0.0', 12, 'ipv4', 'réseau privé (172.16.0.0/12)'],
  ['192.0.0.0', 24, 'ipv4', 'plage IETF réservée (192.0.0.0/24, dont métadonnées Oracle)'],
  ['192.0.2.0', 24, 'ipv4', 'plage de documentation (192.0.2.0/24)'],
  ['192.88.99.0', 24, 'ipv4', 'relais 6to4 (192.88.99.0/24)'],
  ['192.168.0.0', 16, 'ipv4', 'réseau privé (192.168.0.0/16)'],
  ['198.18.0.0', 15, 'ipv4', 'plage de tests réseau (198.18.0.0/15)'],
  ['198.51.100.0', 24, 'ipv4', 'plage de documentation (198.51.100.0/24)'],
  ['203.0.113.0', 24, 'ipv4', 'plage de documentation (203.0.113.0/24)'],
  ['224.0.0.0', 4, 'ipv4', 'multicast (224.0.0.0/4)'],
  ['240.0.0.0', 4, 'ipv4', 'réservé / broadcast (240.0.0.0/4)'],
  ['::', 96, 'ipv6', 'IPv6 non spécifiée, boucle locale ou compatible IPv4 (::/96)'],
  ['::ffff:0:0', 96, 'ipv6', 'IPv4 encapsulée dans IPv6 (::ffff:0:0/96)'],
  ['64:ff9b::', 96, 'ipv6', 'traduction NAT64 (64:ff9b::/96)'],
  ['64:ff9b:1::', 48, 'ipv6', 'traduction NAT64 locale (64:ff9b:1::/48)'],
  ['100::', 64, 'ipv6', 'plage de rejet (100::/64)'],
  ['2001::', 32, 'ipv6', 'tunnel Teredo (2001::/32)'],
  ['2001:db8::', 32, 'ipv6', 'plage de documentation (2001:db8::/32)'],
  ['2002::', 16, 'ipv6', 'tunnel 6to4 (2002::/16)'],
  ['fc00::', 7, 'ipv6', 'réseau privé IPv6 (fc00::/7, dont métadonnées AWS fd00:ec2::254)'],
  ['fe80::', 10, 'ipv6', 'link-local IPv6 (fe80::/10)'],
  ['fec0::', 10, 'ipv6', 'site-local IPv6 obsolète (fec0::/10)'],
  ['ff00::', 8, 'ipv6', 'multicast IPv6 (ff00::/8)'],
];

const LISTS = RANGES.map(([network, prefix, type, label]) => {
  const list = new BlockList();
  list.addSubnet(network, prefix, type);
  return { list, type, label };
});

export type IpVerdict = { blocked: false } | { blocked: true; reason: string };

export function classifyIp(input: string): IpVerdict {
  // Retire les crochets d'IPv6 ([::1]) et l'identifiant de zone (fe80::1%en0).
  const ip = input.replace(/^\[|\]$/g, '').split('%')[0];
  const family = isIP(ip);
  if (family === 0) return { blocked: true, reason: 'adresse IP illisible' };
  const type = family === 4 ? 'ipv4' : 'ipv6';
  for (const { list, type: rangeType, label } of LISTS) {
    if (rangeType === type && list.check(ip, type)) return { blocked: true, reason: label };
  }
  return { blocked: false };
}
