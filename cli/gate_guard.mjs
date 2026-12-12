#!/usr/bin/env node
/**
 * Executable stage-gate guard for Node scripts (BUG-013) + macOS PATH bootstrap (BUG-012).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const STAGE_PREREQUISITES = {
  '01_source': [],
  '02_outline': ['01_source'],
  '03_script': ['01_source', '02_outline'],
  '04_director': ['01_source', '02_outline', '03_script'],
  '04_director_style': ['01_source', '02_outline', '03_script'],
  '04_director_scenes': ['01_source', '02_outline', '03_script'],
  '05_audio': ['01_source', '02_outline', '03_script'],
  '05_render': ['01_source', '02_outline', '03_script', '04_director'],
  '05_delivery': ['01_source', '02_outline', '03_script', '04_director'],
};

export function ensureMacosPath(extraPaths = []) {
  const defaults = ['/opt/homebrew/bin', '/usr/local/bin'];
  const current = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const merged = [];
  for (const p of [...extraPaths, ...current, ...defaults]) {
    if (!p || merged.includes(p)) continue;
    if (defaults.includes(p) && !fs.existsSync(p)) continue;
    merged.push(p);
  }
  process.env.PATH = merged.join(path.delimiter);
  return process.env.PATH;
}

export function loadStateJson(statePath) {
  const resolved = path.resolve(statePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`state.json not found: ${resolved}`);
  }
  return JSON.parse(fs.readFileSync(resolved, 'utf8'));
}

export function checkGate(statePath, targetStage, { allowBypass = false } = {}) {
  const state = loadStateJson(statePath);
  if (!(targetStage in STAGE_PREREQUISITES)) {
    throw new Error(`Unknown target stage: ${targetStage}`);
  }
  const gates = state.gates || {};
  const required = [...STAGE_PREREQUISITES[targetStage]];
  const missing = [];
  for (const gateKey of required) {
    const entry = gates[gateKey];
    const status = entry && typeof entry === 'object' ? entry.status : entry;
    if (status !== 'approved') {
      missing.push({ gate: gateKey, status: status || 'missing' });
    }
  }
  if (targetStage === '04_director_scenes' && gates['04_director_style']) {
    const entry = gates['04_director_style'];
    const status = entry && typeof entry === 'object' ? entry.status : entry;
    if (status !== 'approved') {
      missing.push({ gate: '04_director_style', status: status || 'missing' });
    }
  }
  const ok = missing.length === 0 || Boolean(allowBypass);
  return {
    ok,
    bypassed: Boolean(allowBypass && missing.length > 0),
    state_json: path.resolve(statePath),
    course_name: state.course_name || null,
    version: state.version || null,
    target_stage: targetStage,
    required_gates: required,
    unapproved_gates: missing,
    state,
  };
}

export function enforceGate(statePath, targetStage, { allowBypass = false } = {}) {
  const report = checkGate(statePath, targetStage, { allowBypass });
  if (!report.ok) {
    const blocked = report.unapproved_gates.map((m) => `${m.gate}=${m.status}`).join(', ');
    throw new Error(
      `[GATE BLOCKED] Cannot enter stage '${targetStage}' for ${report.course_name} (${report.version}): prerequisite gate(s) not approved (${blocked}). Get user confirmation and update ${statePath} first.`
    );
  }
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  ensureMacosPath();
  const args = process.argv.slice(2);
  let stateJson = null;
  let targetStage = null;
  let allowBypass = false;
  let asJson = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--state-json') stateJson = args[++i];
    else if (args[i] === '--target-stage') targetStage = args[++i];
    else if (args[i] === '--allow-bypass') allowBypass = true;
    else if (args[i] === '--json') asJson = true;
  }
  if (!stateJson || !targetStage) {
    console.error('Usage: node gate_guard.mjs --state-json <path> --target-stage <stage> [--allow-bypass] [--json]');
    process.exit(2);
  }
  try {
    const report = checkGate(stateJson, targetStage, { allowBypass });
    const out = { ...report };
    delete out.state;
    if (asJson) {
      console.log(JSON.stringify(out, null, 2));
    } else if (report.ok) {
      console.log(`[GATE OK]${report.bypassed ? ' (BYPASSED)' : ''} ${targetStage} allowed for ${report.course_name} (${report.version})`);
    } else {
      const blocked = report.unapproved_gates.map((m) => `${m.gate}=${m.status}`).join(', ');
      console.error(`[GATE BLOCKED] Stage '${targetStage}' blocked: unapproved gates: ${blocked}`);
    }
    process.exit(report.ok ? 0 : 2);
  } catch (err) {
    console.error(err.message || String(err));
    process.exit(2);
  }
}
