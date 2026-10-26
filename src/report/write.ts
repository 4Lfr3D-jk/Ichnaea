import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AnalysisResult } from '../analyze/types.js';
import type { AuditCapture } from '../collect/types.js';
import { buildJsonReport } from './json.js';
import { renderHtmlReport } from './render.js';

function slug(text: string) {
  return text.replace(/[^a-z0-9.-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'audit';
}

// Écrit report.html et report.json dans <baseDir>/<hôte>-<date>/ (en local uniquement).
export function writeReports(capture: AuditCapture, analysis: AnalysisResult, baseDir: string) {
  let host = 'audit';
  try {
    host = new URL(capture.pages[0]?.url ?? '').host;
  } catch {
    // pas de page : nom générique
  }
  const stamp = capture.startedAt.replace(/[:.]/g, '-').slice(0, 19);
  const dir = path.resolve(baseDir, `${slug(host)}-${stamp}`);
  mkdirSync(dir, { recursive: true });
  const html = path.join(dir, 'report.html');
  const json = path.join(dir, 'report.json');
  writeFileSync(html, renderHtmlReport(capture, analysis));
  writeFileSync(json, buildJsonReport(capture, analysis));
  return { dir, html, json };
}
