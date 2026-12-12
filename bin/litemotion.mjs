#!/usr/bin/env node
/**
 * LiteMotion CLI — Zero-build programmatic motion video engine
 *
 * Commands:
 *   litemotion build [args...]               Assemble single-file preview_all.html & per-scene previews
 *   litemotion render [args...]              Render 1080p MP4 via headless Chrome + FFmpeg
 *   litemotion audit [args...]               Run 1080p DOM geometry, luma & anti-PPT visual audit
 *   litemotion styles [args...]              Manage local custom visual styles
 *   litemotion validate-script [args...]     Validate narration lines JSON
 *   litemotion validate-storyboard [args...] Validate storyboard spec JSON
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const [, , cmd, ...rest] = process.argv;

const ROUTES = {
  build: { bin: process.execPath, script: path.join(ROOT, 'cli/build_scene_preview.mjs') },
  preview: { bin: process.execPath, script: path.join(ROOT, 'cli/build_live_preview.mjs') },
  render: { bin: process.execPath, script: path.join(ROOT, 'cli/render_director_incremental.mjs') },
  audit: { bin: process.execPath, script: path.join(ROOT, 'cli/audit_asset_and_geometry.mjs') },
  styles: { bin: process.execPath, script: path.join(ROOT, 'cli/manage_styles.mjs') },
  'validate-script': { bin: 'python3', script: path.join(ROOT, 'validators/validate_script.py') },
  'validate-storyboard': { bin: 'python3', script: path.join(ROOT, 'validators/validate_storyboard.py') },
};

if (!cmd || cmd === '-h' || cmd === '--help' || !ROUTES[cmd]) {
  console.log(`LiteMotion CLI v0.1.0 — Zero-build programmatic video engine

Usage:
  litemotion <command> [options]

Commands:
  build                Assemble modular scene .js files into standalone preview_all.html
  preview              Build interactive preview from an assembled director.html
  render               Render deterministic 1080p MP4 via headless Chrome + FFmpeg
  audit                Run 1080p headless Chrome DOM geometry, luma & contact-sheet QA
  styles               List/create/import local visual style presets
  validate-script      Validate narration script JSON (Python)
  validate-storyboard  Validate storyboard spec JSON (Python)

Example:
  npm run demo:validate
  npm run demo`);
  process.exit(cmd && !ROUTES[cmd] ? 2 : 0);
}

const route = ROUTES[cmd];
const res = spawnSync(route.bin, [route.script, ...rest], { stdio: 'inherit' });
process.exit(res.status ?? 1);
