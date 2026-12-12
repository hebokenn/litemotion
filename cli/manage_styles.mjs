#!/usr/bin/env node
/**
 * manage_styles.mjs — v11.4.0 Local Custom Visual Style Manager
 *
 * Manages user-extensible artistic rendering styles persisted locally on this machine
 * at ~/.local/share/kgxc-course/styles/ (override with LITEMOTION_STYLES_DIR).
 *
 * Local custom styles survive Skill upgrades and are automatically discovered by:
 *   - build_live_preview.mjs (HUD style bar + live preview)
 *   - audit_live_preview.mjs (automated DOM & overlap audit)
 *   - render_director_incremental.mjs (final 60fps MP4 render)
 *
 * Usage:
 *   node manage_styles.mjs dir
 *   node manage_styles.mjs list [--json]
 *   node manage_styles.mjs create --id oil-painting --name "古典油画风" --from hand-drawn \
 *        [--medium "厚涂画布肌理"] [--canvas "#F4ECDC"] [--ink "#241B14"] [--accent "#9E2A2B"]
 *   node manage_styles.mjs import ~/Downloads/oil-painting.json [--overwrite]
 *   node manage_styles.mjs remove --id oil-painting
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const SKILL_DIR = path.resolve(__dirname, '..');

export function getLocalStylesDir() {
  if (process.env.LITEMOTION_STYLES_DIR) {
    return path.resolve(process.env.LITEMOTION_STYLES_DIR);
  }
  return path.join(os.homedir(), '.local', 'share', 'litemotion', 'styles');
}

export function ensureLocalStylesDir(dir = getLocalStylesDir()) {
  fs.mkdirSync(dir, { recursive: true });
  const readmePath = path.join(dir, 'README.txt');
  if (!fs.existsSync(readmePath)) {
    fs.writeFileSync(
      readmePath,
      [
        'LiteMotion — 本机自定义视觉风格库',
        '========================================',
        '本目录保存用户自行拓展的视觉风格配置（*.json），升级 Skill 不会覆盖或删除。',
        '',
        '新增风格方式（任选一种）：',
        '1. 在浏览器打开任意课程的 live_preview.html → 点击底部「+ 拓展风格」→ 实时调好后导出 .json 放到本目录。',
        '2. 命令行导入：node <skill>/scripts/manage_styles.mjs import ~/Downloads/<风格>.json',
        '3. 直接对 AI 说：「帮我新增一个 XX 风格（如油画/木刻/建筑蓝图/拼贴剪纸）并保存到本机风格库」。',
        '',
        '所有保存在本目录的 *.json 风格都会在下次预览和渲染时自动加载。',
      ].join('\n') + '\n',
      'utf8',
    );
  }
  return dir;
}

export function sanitizeStyleId(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function loadBuiltinStyles(skillDir = SKILL_DIR) {
  const presetsPath = path.join(skillDir, 'runtime', 'style-presets.json');
  if (!fs.existsSync(presetsPath)) return [];
  const parsed = JSON.parse(fs.readFileSync(presetsPath, 'utf8'));
  return Array.isArray(parsed.presets) ? parsed.presets.map(p => ({ ...p, custom: false })) : [];
}

export function loadLocalCustomStyles(dir = getLocalStylesDir()) {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir).filter(f => f.endsWith('.json') && !f.startsWith('.') && !f.startsWith('_')).sort();
  const out = [];
  for (const file of entries) {
    const full = path.join(dir, file);
    try {
      const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
      const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.presets) ? parsed.presets : [parsed]);
      for (const item of list) {
        if (!item || typeof item !== 'object' || !item.id) continue;
        out.push({
          ...item,
          id: sanitizeStyleId(item.id) || String(item.id).trim(),
          name: item.name || item.id,
          short_name: item.short_name || item.name || item.id,
          custom: true,
          _source_file: full,
        });
      }
    } catch (err) {
      console.error(`[manage_styles] Skip invalid JSON ${full}: ${err.message}`);
    }
  }
  return out;
}

export function loadAllStyles(skillDir = SKILL_DIR, localDir = getLocalStylesDir()) {
  const builtin = loadBuiltinStyles(skillDir);
  const custom = loadLocalCustomStyles(localDir);
  const byId = new Map();
  for (const p of builtin) byId.set(p.id, p);
  for (const p of custom) byId.set(p.id, p);
  return {
    localDir,
    builtin,
    custom,
    all: Array.from(byId.values()),
  };
}

function parseArgs(argv) {
  const cmd = argv[2] || 'list';
  const flags = {};
  const positional = [];
  for (let i = 3; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      positional.push(a);
    }
  }
  return { cmd, flags, positional };
}

function main() {
  const { cmd, flags, positional } = parseArgs(process.argv);
  const localDir = getLocalStylesDir();

  if (cmd === 'dir') {
    ensureLocalStylesDir(localDir);
    console.log(localDir);
    return;
  }

  if (cmd === 'list') {
    const data = loadAllStyles(SKILL_DIR, localDir);
    if (flags.json) {
      console.log(JSON.stringify({
        local_styles_dir: data.localDir,
        builtin_count: data.builtin.length,
        custom_count: data.custom.length,
        builtin: data.builtin.map(s => ({ id: s.id, name: s.name, medium: s.medium })),
        custom: data.custom.map(s => ({ id: s.id, name: s.name, base: s.base, medium: s.medium, file: s._source_file })),
      }, null, 2));
      return;
    }
    console.log(`Built-in artistic media (${data.builtin.length}):`);
    for (const s of data.builtin) {
      console.log(`  - ${s.id.padEnd(20)} ${s.name}  (${s.medium || ''})`);
    }
    console.log(`\nLocal custom styles (${data.custom.length}) in ${data.localDir}:`);
    if (data.custom.length === 0) {
      console.log('  (none yet — create via `manage_styles.mjs create ...` or the "+ 拓展风格" button in live_preview.html)');
    } else {
      for (const s of data.custom) {
        console.log(`  - ${s.id.padEnd(20)} ${s.name}  [base: ${s.base || 'editorial-print'}] (${path.basename(s._source_file)})`);
      }
    }
    return;
  }

  if (cmd === 'create') {
    const id = sanitizeStyleId(flags.id);
    if (!id) {
      console.error('Missing required --id <style-id>');
      process.exit(2);
    }
    const builtin = loadBuiltinStyles(SKILL_DIR);
    if (builtin.some(b => b.id === id)) {
      console.error(`Style id "${id}" collides with a built-in style. Choose a new custom id.`);
      process.exit(2);
    }
    const baseId = flags.from || flags.base || 'editorial-print';
    const base = builtin.find(b => b.id === baseId) || builtin.find(b => b.id === 'editorial-print');
    ensureLocalStylesDir(localDir);
    const outPath = path.join(localDir, `${id}.json`);
    if (fs.existsSync(outPath) && !flags.overwrite) {
      console.error(`Style already exists: ${outPath} (pass --overwrite to replace)`);
      process.exit(1);
    }
    const light = { ...(base?.light || {}) };
    const dark = { ...(base?.dark || {}) };
    if (flags.canvas) { light.canvas = flags.canvas; light.stage_bg = flags.canvas; }
    if (flags.surface) light.surface = flags.surface;
    if (flags.ink) light.ink = flags.ink;
    if (flags['dark-canvas']) { dark.canvas = flags['dark-canvas']; dark.stage_bg = flags['dark-canvas']; }
    const spec = {
      schema: 'kgxc-custom-style/1',
      id,
      name: flags.name || id,
      short_name: flags.short || (flags.name ? String(flags.name).slice(0, 6) : id),
      base: base ? base.id : 'editorial-print',
      medium: flags.medium || `基于 ${base?.name || baseId} 拓展的本机自定义视觉媒介`,
      chrome_mode: flags['chrome-mode'] || base?.chrome_mode || 'course',
      caption_style: flags['caption-style'] || base?.caption_style || 'editorial',
      accent: flags.accent || undefined,
      fontDisplay: flags.font || undefined,
      light,
      dark,
      tokens: { ...(base?.tokens || {}) },
      css: flags.css || '',
      svgDefs: flags['svg-defs'] || '',
      created_at: new Date().toISOString(),
    };
    fs.writeFileSync(outPath, JSON.stringify(spec, null, 2) + '\n', 'utf8');
    console.log(JSON.stringify({ ok: true, id, file: outPath, base: spec.base }, null, 2));
    return;
  }

  if (cmd === 'import') {
    const src = positional[0] || flags.file;
    if (!src || !fs.existsSync(src)) {
      console.error(`File not found: ${src || '(missing path)'}`);
      process.exit(2);
    }
    const parsed = JSON.parse(fs.readFileSync(src, 'utf8'));
    const id = sanitizeStyleId(parsed.id || path.basename(src, '.json'));
    if (!id) {
      console.error('Imported style JSON must contain a valid "id" field.');
      process.exit(2);
    }
    const builtin = loadBuiltinStyles(SKILL_DIR);
    if (builtin.some(b => b.id === id)) {
      console.error(`Style id "${id}" collides with a built-in style.`);
      process.exit(2);
    }
    ensureLocalStylesDir(localDir);
    const outPath = path.join(localDir, `${id}.json`);
    if (fs.existsSync(outPath) && !flags.overwrite) {
      console.error(`Style already exists: ${outPath} (pass --overwrite to replace)`);
      process.exit(1);
    }
    const normalized = { schema: 'kgxc-custom-style/1', ...parsed, id };
    fs.writeFileSync(outPath, JSON.stringify(normalized, null, 2) + '\n', 'utf8');
    console.log(JSON.stringify({ ok: true, id, imported_from: path.resolve(src), file: outPath }, null, 2));
    return;
  }

  if (cmd === 'remove') {
    const id = sanitizeStyleId(flags.id || positional[0]);
    if (!id) {
      console.error('Missing --id <style-id>');
      process.exit(2);
    }
    const target = path.join(localDir, `${id}.json`);
    if (!fs.existsSync(target)) {
      console.error(`Local custom style not found: ${target}`);
      process.exit(1);
    }
    fs.unlinkSync(target);
    console.log(JSON.stringify({ ok: true, removed: target }, null, 2));
    return;
  }

  console.error(`Unknown command: ${cmd}. Expected one of: dir, list, create, import, remove`);
  process.exit(2);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
