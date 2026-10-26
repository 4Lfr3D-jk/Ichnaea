import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyIp } from '../../src/net/ip.js';

const BLOCKED = [
  '127.0.0.1', '127.255.255.254', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1',
  '169.254.169.254', '100.100.100.200', '192.0.0.192', '0.0.0.0', '255.255.255.255', '224.0.0.1',
  '::1', '::', '[::1]', 'fe80::1', 'fe80::1%en0', 'fc00::1', 'fd00:ec2::254',
  '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:169.254.169.254', '::127.0.0.1', '64:ff9b::7f00:1',
  '2002:7f00:1::', 'ff02::1', 'pas-une-ip', '',
];

const ALLOWED = [
  '93.184.215.14', '8.8.8.8', '1.1.1.1', '172.15.255.255', '172.32.0.1', '100.63.255.255',
  '100.128.0.1', '192.169.0.1', '2606:4700:4700::1111', '2a00:1450:4007:80b::200e',
];

for (const ip of BLOCKED) {
  test(`IP bloquée : ${ip || '(vide)'}`, () => assert.equal(classifyIp(ip).blocked, true));
}

for (const ip of ALLOWED) {
  test(`IP publique autorisée : ${ip}`, () => assert.equal(classifyIp(ip).blocked, false));
}
