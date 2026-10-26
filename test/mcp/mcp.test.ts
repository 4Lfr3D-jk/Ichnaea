import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

// Test de bout en bout : un vrai client MCP lance le serveur comme le ferait Claude Desktop.

const reports = mkdtempSync(path.join(os.tmpdir(), 'ichnaea-mcp-'));
let client: Client;

before(async () => {
  client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', 'src/mcp.ts'],
      env: { ...process.env, ICHNAEA_REPORTS_DIR: reports } as Record<string, string>,
    }),
  );
});

after(async () => {
  await client.close();
  rmSync(reports, { recursive: true, force: true });
});

const text = (r: Awaited<ReturnType<Client['callTool']>>) =>
  (r.content as Array<{ type: string; text: string }>).map((c) => c.text).join('\n');

test('le serveur expose un seul outil, audit_site, en lecture seule', async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name), ['audit_site']);
  assert.equal(tools[0].annotations?.readOnlyHint, true);
});

test('URL file:// refusée proprement (erreur lisible, pas de plantage)', async () => {
  const r = await client.callTool({ name: 'audit_site', arguments: { urls: ['file:///etc/passwd'] } });
  assert.equal(r.isError, true);
  assert.match(text(r), /Protocole refusé/);
});

test('plus de 3 URL refusées par le schéma', async () => {
  const r = await client.callTool({ name: 'audit_site', arguments: { urls: ['https://a.fr/1', 'https://a.fr/2', 'https://a.fr/3', 'https://a.fr/4'] } });
  assert.equal(r.isError, true);
});

test('adresse interne : garde-fou actif via MCP, résumé avec avertissement « non fiable »', async () => {
  const r = await client.callTool({ name: 'audit_site', arguments: { urls: ['http://192.168.1.1/'] } });
  const out = text(r);
  assert.match(out, /^NOTICE: Untrusted content/);
  assert.match(out, /Audit impossible : Page bloquée par le garde-fou réseau/);
  assert.match(out, /aucun verdict juridique/);
  assert.ok(out.includes(reports), 'chemin du rapport indiqué');
});
