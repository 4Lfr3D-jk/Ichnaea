import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Affiche le bloc de configuration à coller dans Claude Desktop (ou un autre client MCP),
// avec les chemins absolus de CETTE installation : rien à deviner pour l'utilisateur.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tsx = path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const server = path.join(root, 'src', 'mcp.ts');

if (!existsSync(tsx)) {
  console.error('tsx introuvable : lancez d’abord « npm install » dans le dossier d’Ichnaea.');
  process.exit(1);
}

const config = { mcpServers: { ichnaea: { command: process.execPath, args: [tsx, server] } } };
console.log(JSON.stringify(config, null, 2));
