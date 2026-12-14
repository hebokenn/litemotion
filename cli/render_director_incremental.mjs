#!/usr/bin/env node
/**
 * DirectorStage v9.0.0 Incremental & Parallel Scene Render Engine.
 *
 * Key capabilities:
 * 1. Integer-frame scene partitioning (`DirectorStage.partitionSceneFrames`) so every
 *    scene maps to an exact, non-overlapping `[startFrame, endFrame)` span.
 * 2. Automatic per-scene cache invalidation via SHA-256 over shared libraries/helpers,
 *    the specific scene's renderer source, its beats/subtitles, and timeline metadata.
 * 3. Parallel multi-tab headless Chrome CDP rendering (`--workers N`, default 3).
 * 4. Lossless H.264 segment concatenation (`ffmpeg -f concat -c:v copy`) + audio/SFX mux
 *    + exact merged `render_audit.json` (`DirectorStage.mergeFrameAudits`) with 100% Gate A parity.
 *
 * CLI usage:
 *   node render_director_incremental.mjs \
 *     --html ep_director.html \
 *     --audio-dir ./audio/ep06 \
 *     --out-dir ./delivery/ep06 \
 *     --tmp-dir ./work/ep06_tmp \
 *     --meta-json ./work/ep06_meta.json \
 *     [--intro intro.mp4 --outro outro.mp4] \
 *     [--logo kgxc-logo.png] [--workers 3] [--port 9388] [--force] [--skip-cover]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { loadLocalCustomStyles } from './manage_styles.mjs';
import { ensureMacosPath, enforceGate } from './gate_guard.mjs';
import { buildModularScenePreviews, resolveSceneFiles } from './build_scene_preview.mjs';

ensureMacosPath();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SKILL_DIR = path.resolve(__dirname, '..');

const DEFAULT_CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

function findChromePath(explicitPath) {
  if (explicitPath && fs.existsSync(explicitPath)) return explicitPath;
  for (const p of DEFAULT_CHROME_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('Could not find Chrome/Chromium binary. Pass --chrome or set CHROME_PATH.');
}

function discoverCoursePalette(explicitPath, ...hints) {
  const candidates = [];
  if (explicitPath) candidates.push(path.resolve(explicitPath));
  for (const h of hints) {
    if (!h) continue;
    let cur = path.resolve(h);
    if (fs.existsSync(cur) && fs.statSync(cur).isFile()) cur = path.dirname(cur);
    for (let d = 0; d < 4; d++) {
      candidates.push(path.join(cur, 'palette-plan.json'));
      candidates.push(path.join(cur, 'project', 'palette-plan.json'));
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      try {
        const obj = JSON.parse(fs.readFileSync(p, 'utf8'));
        const pal = obj?.palette || (obj?.canvas && obj?.accent ? obj : null);
        if (pal && pal.canvas && pal.accent) return pal;
      } catch {}
    }
  }
  return null;
}

function sha256(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function safeSlug(s) {
  return String(s || 'scene').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 48);
}

function findBalancedBlockEnd(text, openBraceIdx) {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;
  for (let i = openBraceIdx; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') { inBlockComment = false; i++; }
      continue;
    }
    if (inSingle) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '`') inTemplate = false;
      continue;
    }
    if (ch === '/' && next === '/') { inLineComment = true; i++; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; i++; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

function collectIdentifiers(code) {
  const ids = new Set();
  const re = /\b([A-Za-z_$][A-Za-z0-9_$]*)\b/g;
  let m;
  while ((m = re.exec(code)) !== null) ids.add(m[1]);
  return ids;
}

const RESERVED_GLOBAL_HELPERS = new Set(['renderFrame', 'initAudit', 'finalizeAudit', 'renderCover']);

/**
 * Extract named scene renderer functions (`function renderScXX(...)`), explicit
 * `// @scene:start <name>` blocks, `renderCover`, and episode-local helper functions
 * so editing the cover invalidates 0 body scenes and editing a helper (e.g. `drawDeskPhone`)
 * only invalidates scenes whose transitive call closure references that helper.
 */
export function extractSceneSourceBlocks(htmlText) {
  const sceneBlocks = {};
  const helperBlocks = {};
  let coverBlock = '';
  const ranges = [];
  const overlapsExisting = (start, end = start + 1) => ranges.some(r => start < r.end && end > r.start);

  // 1. Explicit marker blocks: // @scene:start <name> ... // @scene:end <name>
  const markerRe = /\/\/\s*@scene:start\s+([A-Za-z0-9_$-]+)[\s\S]*?\/\/\s*@scene:end\s+\1/g;
  let m;
  while ((m = markerRe.exec(htmlText)) !== null) {
    const name = m[1];
    ranges.push({ start: m.index, end: m.index + m[0].length, name, kind: 'scene' });
    sceneBlocks[name] = m[0];
  }

  // 2. Named top-level scene functions: `function renderScXX(...) { ... }` or `function scene_XX(...) { ... }`
  const fnHeadRe = /\bfunction\s+((?:renderSc|render_sc|scene_)[A-Za-z0-9_$]*)\s*\([^)]*\)\s*\{/g;
  while ((m = fnHeadRe.exec(htmlText)) !== null) {
    const start = m.index;
    if (overlapsExisting(start)) continue;
    const name = m[1];
    const end = findBalancedBlockEnd(htmlText, m.index + m[0].length - 1);
    if (end > start) {
      ranges.push({ start, end, name, kind: 'scene' });
      sceneBlocks[name] = htmlText.slice(start, end);
    }
  }

  // 3. Isolate `window.renderCover = ... { ... }` or `function renderCover(...) { ... }`
  const coverRe = /(?:window\.renderCover\s*=\s*(?:function\s*\([^)]*\)|\([^)]*\)\s*=>|[A-Za-z_$][A-Za-z0-9_$]*\s*=>)|\bfunction\s+renderCover\s*\([^)]*\))\s*\{/g;
  while ((m = coverRe.exec(htmlText)) !== null) {
    const start = m.index;
    if (overlapsExisting(start)) continue;
    let end = findBalancedBlockEnd(htmlText, m.index + m[0].length - 1);
    if (end > start) {
      if (htmlText[end] === ';') end++;
      ranges.push({ start, end, name: 'renderCover', kind: 'cover' });
      coverBlock += htmlText.slice(start, end);
    }
  }

  // 4. Isolate unique episode-local helper functions inside <script> blocks that host scenes
  //    (never extracting from inlined motion library scripts).
  const scriptRe = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  const hostScriptSpans = [];
  while ((m = scriptRe.exec(htmlText)) !== null) {
    const sStart = m.index;
    const sEnd = m.index + m[0].length;
    if (ranges.some(r => r.kind === 'scene' && r.start >= sStart && r.end <= sEnd)) {
      hostScriptSpans.push({ start: sStart, end: sEnd });
    }
  }
  const helperRe = /\bfunction\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\([^)]*\)\s*\{/g;
  for (const span of hostScriptSpans) {
    const candidates = [];
    const nameCounts = new Map();
    const slice = htmlText.slice(span.start, span.end);
    helperRe.lastIndex = 0;
    while ((m = helperRe.exec(slice)) !== null) {
      const name = m[1];
      nameCounts.set(name, (nameCounts.get(name) || 0) + 1);
      candidates.push({ name, absStart: span.start + m.index, openBrace: span.start + m.index + m[0].length - 1 });
    }
    for (const c of candidates) {
      if (RESERVED_GLOBAL_HELPERS.has(c.name)) continue;
      if ((nameCounts.get(c.name) || 0) !== 1) continue;
      if (overlapsExisting(c.absStart)) continue;
      const end = findBalancedBlockEnd(htmlText, c.openBrace);
      if (end > c.absStart && !overlapsExisting(c.absStart, end)) {
        ranges.push({ start: c.absStart, end, name: c.name, kind: 'helper' });
        helperBlocks[c.name] = htmlText.slice(c.absStart, end);
      }
    }
  }

  ranges.sort((a, b) => a.start - b.start);
  let sharedBase = '';
  let sharedBaseScan = '';
  let cursor = 0;
  for (const r of ranges) {
    if (r.start < cursor) continue;
    const chunk = htmlText.slice(cursor, r.start);
    sharedBase += chunk;
    sharedBaseScan += chunk;
    sharedBase += r.kind === 'cover'
      ? '/* COVER_BLOCK */'
      : `/* ${r.kind === 'helper' ? 'HELPER_BLOCK' : 'SCENE_BLOCK'}:${r.name} */`;
    cursor = r.end;
  }
  const tail = htmlText.slice(cursor);
  sharedBase += tail;
  sharedBaseScan += tail;

  // 5. Static mapping fallback for IIFE-scoped `SCENE_RENDERERS = { scene_id: renderScXX, ... }`
  const staticSceneFnMap = {};
  const regRe = /\bSCENE_RENDERERS\s*=\s*\{([\s\S]*?)\}/g;
  while ((m = regRe.exec(sharedBase)) !== null) {
    const body = m[1];
    const entryRe = /['"]?([A-Za-z0-9_$-]+)['"]?\s*:\s*([A-Za-z0-9_$]+)\b/g;
    let em;
    while ((em = entryRe.exec(body)) !== null) {
      staticSceneFnMap[em[1]] = em[2];
    }
  }

  // 6. Precompute global helper deps referenced directly by sharedBase (e.g. inside window.renderFrame)
  const sharedIds = collectIdentifiers(sharedBaseScan);
  const sharedHelperDeps = new Set();
  for (const hName of Object.keys(helperBlocks)) {
    if (sharedIds.has(hName)) sharedHelperDeps.add(hName);
  }

  return {
    sharedBase,
    sceneBlocks,
    helperBlocks,
    coverBlock,
    sharedHelperDeps: Array.from(sharedHelperDeps).sort(),
    staticSceneFnMap,
  };
}

/**
 * Resolve the exact transitive helper dependency closure & deterministic code hash for 1 scene.
 */
export function computeSceneCodeHash(extracted, blockKey, sharedBaseHash = null) {
  const { sharedBase, sceneBlocks, helperBlocks = {}, coverBlock = '', sharedHelperDeps = [] } = extracted;
  const sceneCode = sceneBlocks[blockKey];
  const baseHash = sharedBaseHash || sha256(sharedBase);
  const visited = new Set();
  const queue = [];

  for (const h of sharedHelperDeps) {
    if (Object.prototype.hasOwnProperty.call(helperBlocks, h) && !visited.has(h)) {
      visited.add(h);
      queue.push(h);
    }
  }
  const sceneIds = collectIdentifiers(sceneCode);
  for (const h of Object.keys(helperBlocks)) {
    if (sceneIds.has(h) && !visited.has(h)) {
      visited.add(h);
      queue.push(h);
    }
  }
  while (queue.length > 0) {
    const cur = queue.shift();
    const ids = collectIdentifiers(helperBlocks[cur]);
    for (const h of Object.keys(helperBlocks)) {
      if (ids.has(h) && !visited.has(h)) {
        visited.add(h);
        queue.push(h);
      }
    }
  }

  const helperDeps = Array.from(visited).sort();
  const parts = [baseHash, blockKey, sceneCode];
  for (const h of helperDeps) {
    parts.push(`helper:${h}:${helperBlocks[h]}`);
  }
  if (coverBlock && sceneIds.has('renderCover')) {
    parts.push(`cover:${coverBlock}`);
  }
  return {
    codeHash: sha256(parts.join('\n---\n')),
    helperDeps,
  };
}

function loadDirectorStageInNode(directorJsCode) {
  const sandbox = { console, Math, Object, Array, Number, String, Boolean, Error, Map, Set, RegExp, Infinity, JSON };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(directorJsCode, sandbox, { filename: 'director_stage.js' });
  return sandbox.DirectorStage;
}

function probeDuration(file) {
  return parseFloat(execFileSync('ffprobe', [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file,
  ], { encoding: 'utf8' }).trim());
}

function parseSrt(srtPath) {
  if (!srtPath || !fs.existsSync(srtPath)) return [];
  const txt = fs.readFileSync(srtPath, 'utf8').replace(/^\uFEFF/, '').trim();
  if (!txt) return [];
  const toSec = ts => {
    const [h, m, s, ms] = ts.split(/[:,]/).map(Number);
    return h * 3600 + m * 60 + s + ms / 1000;
  };
  return txt.split(/\n\s*\n/).map(block => {
    const lines = block.split(/\r?\n/);
    if (lines.length < 2 || !lines[1].includes(' --> ')) return null;
    const [a, b] = lines[1].split(' --> ');
    return { start: toSec(a), end: toSec(b), text: lines.slice(2).join(' ') };
  }).filter(Boolean);
}

function fmtSrt(sec) {
  const ms = Math.max(0, Math.round(sec * 1000));
  return `${String(Math.floor(ms / 3600000)).padStart(2, '0')}:${String(Math.floor(ms % 3600000 / 60000)).padStart(2, '0')}:${String(Math.floor(ms % 60000 / 1000)).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
}

export function loadSfxCatalog(skillDir, projectSfxDir = null) {
  const catalog = {};
  const nativeDir = path.join(skillDir, 'assets/sfx/teaching-native-v1');
  if (fs.existsSync(path.join(nativeDir, 'ding.wav'))) {
    catalog.ding = { path: path.join(nativeDir, 'ding.wav'), gain: 0.24, durationSec: 0.65, source: 'builtin' };
  }
  if (fs.existsSync(path.join(nativeDir, 'dudong.wav'))) {
    catalog.dudong = { path: path.join(nativeDir, 'dudong.wav'), gain: 0.28, durationSec: 0.45, source: 'builtin' };
  }
  const editorialDir = path.join(skillDir, 'assets/sfx/course-editorial-v1');
  const palPath = path.join(editorialDir, 'palette.json');
  if (fs.existsSync(palPath)) {
    const pal = JSON.parse(fs.readFileSync(palPath, 'utf8'));
    for (const a of pal.assets || []) {
      const f = path.join(editorialDir, a.path || '');
      if (a.id && fs.existsSync(f)) {
        catalog[String(a.id).toLowerCase()] = {
          path: f,
          gain: Number(a.defaultGain ?? 0.20),
          durationSec: Number(a.durationSec ?? 0.25),
          source: 'builtin',
        };
      }
    }
  }
  // BUG-011: Load project-specific SFX directory (e.g. versions/vX/05_audio/sfx/)
  if (projectSfxDir && fs.existsSync(projectSfxDir) && fs.statSync(projectSfxDir).isDirectory()) {
    const projPal = path.join(projectSfxDir, 'palette.json');
    if (fs.existsSync(projPal)) {
      try {
        const pal = JSON.parse(fs.readFileSync(projPal, 'utf8'));
        for (const a of pal.assets || []) {
          const f = path.resolve(projectSfxDir, a.path || '');
          if (a.id && fs.existsSync(f)) {
            catalog[String(a.id).toLowerCase()] = {
              path: f,
              gain: Number(a.defaultGain ?? 0.24),
              durationSec: Number(a.durationSec ?? 0.35),
              source: 'project',
            };
          }
        }
      } catch {}
    }
    for (const fname of fs.readdirSync(projectSfxDir)) {
      const ext = path.extname(fname).toLowerCase();
      if (!['.wav', '.mp3', '.m4a', '.ogg', '.flac'].includes(ext)) continue;
      const full = path.join(projectSfxDir, fname);
      const stem = path.basename(fname, ext).toLowerCase();
      if (!catalog[stem] || catalog[stem].source !== 'project') {
        catalog[stem] = { path: full, gain: 0.24, durationSec: 0.35, source: 'project' };
      }
      catalog[fname.toLowerCase()] = catalog[stem];
    }
  }
  return catalog;
}

export function mixBodyAudio(manifest, outWav, skillDir, opts = {}) {
  const catalog = loadSfxCatalog(skillDir, opts.projectSfxDir || null);
  const fps = Math.max(1, Number(opts.fps || 30));
  const bridges = Array.isArray(opts.bridges) ? opts.bridges : [];
  const segments = Array.isArray(opts.segments) ? opts.segments : [];
  const enableTransitionSfx = opts.enableTransitionSfx !== false;
  const bgmPath = opts.bgmPath && fs.existsSync(opts.bgmPath) ? path.resolve(opts.bgmPath) : null;
  const bgmGain = Number(opts.bgmGain ?? 0.18);
  const useLoudnorm = opts.loudnorm !== false;

  // BUG-10: Resolve manifest.mix_wav relative to audioDir if cwd-relative path does not exist
  let resolvedMixWav = manifest.mix_wav;
  if (resolvedMixWav && !fs.existsSync(resolvedMixWav) && opts.audioDir) {
    const alt1 = path.resolve(opts.audioDir, resolvedMixWav);
    const alt2 = path.resolve(opts.audioDir, path.basename(resolvedMixWav));
    if (fs.existsSync(alt1)) resolvedMixWav = alt1;
    else if (fs.existsSync(alt2)) resolvedMixWav = alt2;
  }
  const args = ['-v', 'error', '-y', '-i', resolvedMixWav];
  const filters = bgmPath
    ? ['[0:a]aresample=48000,aformat=channel_layouts=stereo,asplit=2[base][narr_sc]']
    : ['[0:a]aresample=48000,aformat=channel_layouts=stereo[base]'];
  const mixInputs = ['[base]'];
  const applied = [];
  const skippedTransitions = [];
  let idx = 1;

  if (bgmPath) {
    args.push('-stream_loop', '-1', '-i', bgmPath);
    filters.push(
      `[${idx}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${bgmGain.toFixed(3)}[bgm_pre]`,
      `[bgm_pre][narr_sc]sidechaincompress=threshold=0.03:ratio=4:attack=30:release=300[bgm_ducked]`,
    );
    mixInputs.push('[bgm_ducked]');
    idx++;
  }

  // 1. Line-level SFX (`ding`, `dudong`, editorial micro-SFX, plus project-level custom SFX)
  for (const ln of manifest.lines || []) {
    const sfx = String(ln.sfx || 'none').trim().toLowerCase();
    if (sfx && sfx !== 'none' && catalog[sfx]) {
      const entry = catalog[sfx];
      args.push('-i', entry.path);
      const gain = ln.sfx_gain != null ? Number(ln.sfx_gain) : entry.gain;
      const leadShift = Number(ln.audio_lead_sec || 0);
      const ms = Math.max(0, Math.round(((ln.speech_start ?? ln.start ?? 0) - leadShift) * 1000));
      filters.push(`[${idx}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${gain.toFixed(3)},adelay=${ms}|${ms}[s${idx}]`);
      mixInputs.push(`[s${idx}]`);
      applied.push({ kind: 'line', id: ln.id, sfx, source: entry.source, at_sec: Number((ms / 1000).toFixed(3)), gain });
      idx++;
    }
  }

  // 2. Explicit extra SFX cue events (`manifest.sfx_events` + optional `05_audio/sfx_plan.json`, BUG-011)
  const extraEvents = [...(manifest.sfx_events || [])];
  if (opts.sfxPlanPath && fs.existsSync(opts.sfxPlanPath)) {
    try {
      const planRaw = JSON.parse(fs.readFileSync(opts.sfxPlanPath, 'utf8'));
      const planList = Array.isArray(planRaw) ? planRaw : (planRaw.events || planRaw.sfx_events || []);
      for (const ev of planList) extraEvents.push(ev);
    } catch {}
  }
  for (const ev of extraEvents) {
    const sfx = String(ev?.sfx || 'none').trim().toLowerCase();
    let resolvedPath = null;
    let defaultGain = 0.24;
    let source = 'project';
    if (ev?.file && fs.existsSync(ev.file)) {
      resolvedPath = path.resolve(ev.file);
    } else if (sfx && sfx !== 'none' && catalog[sfx]) {
      resolvedPath = catalog[sfx].path;
      defaultGain = catalog[sfx].gain;
      source = catalog[sfx].source;
    }
    if (resolvedPath) {
      args.push('-i', resolvedPath);
      const gain = ev.gain != null ? Number(ev.gain) : defaultGain;
      const ms = Math.max(0, Math.round(Number(ev.at || 0) * 1000));
      filters.push(`[${idx}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${gain.toFixed(3)},adelay=${ms}|${ms}[s${idx}]`);
      mixInputs.push(`[s${idx}]`);
      applied.push({ kind: 'event', id: ev.label || ev.id || `ev_${idx}`, sfx: sfx || path.basename(resolvedPath), source, at_sec: Number((ms / 1000).toFixed(3)), gain });
      idx++;
    }
  }

  // 3. Inter-scene transition SFX: tucked into pre-cut silence (`F_cut - sfxDur`), auto-muted if next scene starts with a teaching SFX
  if (enableTransitionSfx && bridges.length > 0) {
    const segById = new Map(segments.map(s => [s.scene_id, s]));
    for (const br of bridges) {
      const sfx = String(br?.spec?.sfx || 'none').trim().toLowerCase();
      if (!sfx || sfx === 'none' || !catalog[sfx]) continue;
      const nextSeg = segById.get(br.to_scene_id);
      const firstLine = nextSeg && manifest.lines ? manifest.lines[nextSeg.firstBeatIdx] : null;
      const nextLineSfx = String(firstLine?.sfx || 'none').trim().toLowerCase();
      if (nextLineSfx && nextLineSfx !== 'none') {
        skippedTransitions.push({
          from: br.from_scene_id,
          to: br.to_scene_id,
          sfx,
          reason: `mutex_with_line_sfx:${nextLineSfx}`,
        });
        continue;
      }
      const entry = catalog[sfx];
      const cutSec = br.cutFrame / fps;
      const bridgeStartSec = br.startFrame / fps;
      const startSec = Math.max(0, Math.max(bridgeStartSec - 0.05, cutSec - entry.durationSec));
      const ms = Math.max(0, Math.round(startSec * 1000));
      const gain = br.spec.sfxGain != null ? Number(br.spec.sfxGain) : entry.gain;
      args.push('-i', entry.path);
      filters.push(`[${idx}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${gain.toFixed(3)},adelay=${ms}|${ms}[s${idx}]`);
      mixInputs.push(`[s${idx}]`);
      applied.push({
        kind: 'transition',
        from: br.from_scene_id,
        to: br.to_scene_id,
        type: br.spec.type,
        sfx,
        source: entry.source,
        at_sec: Number((ms / 1000).toFixed(3)),
        gain,
      });
      idx++;
    }
  }

  // BUG-006 & BUG-11: Apply broadcast loudness normalization (-14 LUFS, -1.0 dBTP) and apad tail
  // so loudnorm's ~40ms lookahead trimming never causes -shortest to drop final video frames.
  const targetDurSec = Math.max(Number(manifest.total_duration || 0), Number(opts.targetDurationSec || 0));
  // alimiter defaults to level=true, which auto-renormalises the signal back up to the
  // ceiling and silently undoes loudnorm's -14 LUFS gain (measured: -13.1 LUFS / -0.2 dBTP
  // instead of the declared -14.0 / -1.0). level=false keeps loudnorm's gain intact and
  // only clips the peaks that exceed the ceiling.
  const postChain = useLoudnorm
    ? `loudnorm=I=-14.0:TP=-1.5:LRA=11,alimiter=limit=0.891:level=false,apad=whole_dur=${(targetDurSec + 0.08).toFixed(3)}`
    : `alimiter=limit=0.95:level=false,apad=whole_dur=${(targetDurSec + 0.08).toFixed(3)}`;
  filters.push(`${mixInputs.join('')}amix=inputs=${mixInputs.length}:duration=first:normalize=0,${postChain}[out]`);
  args.push(
    '-filter_complex', filters.join(';'),
    '-map', '[out]',
    '-t', targetDurSec.toFixed(3),
    '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s24le', outWav,
  );
  execFileSync('ffmpeg', args, { stdio: 'inherit' });
  return {
    applied,
    skippedTransitions,
    bgm_ducking: Boolean(bgmPath),
    loudnorm_target: useLoudnorm ? 'I=-14.0:TP=-1.5:LRA=11' : null,
  };
}

class CDPClient {
  constructor(wsUrl, defaultTimeoutMs = 60000) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.defaultTimeoutMs = defaultTimeoutMs;
    this.closed = false;
    this.pending = new Map();
    const failPending = err => {
      this.closed = true;
      for (const [id, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.rej(err);
        this.pending.delete(id);
      }
    };
    this.ready = new Promise((res, rej) => {
      let settled = false;
      this.ws.onopen = () => { settled = true; res(); };
      this.ws.onerror = ev => {
        const err = new Error(`CDP WebSocket error: ${ev?.message || 'connection error'}`);
        if (!settled) { settled = true; rej(err); }
        failPending(err);
      };
      this.ws.onclose = ev => {
        const err = new Error(`CDP WebSocket closed unexpectedly (code=${ev?.code ?? 'unknown'})`);
        if (!settled) { settled = true; rej(err); }
        failPending(err);
      };
    });
    this.ws.onmessage = ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { res, rej, timer } = this.pending.get(msg.id);
        clearTimeout(timer);
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      }
    };
  }
  send(method, params = {}, timeoutMs = this.defaultTimeoutMs) {
    if (this.closed || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`CDP socket not open when calling ${method}`));
    }
    const id = ++this.id;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          rej(new Error(`CDP timeout after ${timeoutMs}ms on ${method}`));
        }
      }, timeoutMs);
      this.pending.set(id, { res, rej, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        rej(err);
      }
    });
  }
  close() {
    this.closed = true;
    try { this.ws.close(); } catch {}
  }
}

async function launchChrome(chromePath, port, userDir) {
  fs.mkdirSync(userDir, { recursive: true });
  const args = [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDir}`,
    '--window-size=1920,1080',
    '--disable-gpu-sandbox',
    '--disable-dev-shm-usage',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
  ];
  if (process.platform === 'linux') {
    args.push('--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu');
  }
  args.push('about:blank');
  const proc = spawn(chromePath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderrTail = '';
  proc.stderr?.on('data', chunk => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-800);
  });
  for (let i = 0; i < 100; i++) {
    if (proc.exitCode !== null) break;
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return { proc, firstPage: page };
    } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  try { proc.kill('SIGKILL'); } catch {}
  throw new Error(`Failed to start Chrome CDP on port ${port}${stderrTail ? `: ${stderrTail.trim()}` : ''}`);
}

async function initWorkerTab(wsUrl, inlinedHtmlPath, renderData) {
  const cdp = new CDPClient(wsUrl);
  await cdp.ready;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false,
  });
  await cdp.send('Page.navigate', { url: 'file://' + encodeURI(inlinedHtmlPath) });
  // Wait until document is fully loaded and webfonts/images are ready
  for (let i = 0; i < 60; i++) {
    const ev = await cdp.send('Runtime.evaluate', {
      expression: 'document.readyState === "complete" && typeof window.renderFrame === "function"',
      returnByValue: true,
    });
    if (ev?.result?.value === true) break;
    await new Promise(r => setTimeout(r, 100));
  }
  await cdp.send('Runtime.evaluate', {
    expression: `(async () => {
      if (document.fonts) await document.fonts.ready;
      const imgs = [];
      if (typeof LOGO_IMG !== 'undefined' && LOGO_IMG) imgs.push(LOGO_IMG);
      if (typeof KG_ORIG !== 'undefined' && KG_ORIG) imgs.push(KG_ORIG);
      for (const img of imgs) {
        if (!img.complete) {
          await new Promise(res => { img.onload = res; img.onerror = res; setTimeout(res, 2000); });
        }
        if (img.decode) {
          try { await img.decode(); } catch {}
        }
      }
      return true;
    })()`,
    awaitPromise: true,
    returnByValue: true,
  });
  await new Promise(r => setTimeout(r, 150));
  const injectEv = await cdp.send('Runtime.evaluate', {
    expression: `window.__DATA__ = ${JSON.stringify(renderData)}; true;`,
    returnByValue: true,
  });
  if (injectEv.exceptionDetails) {
    throw new Error(`Failed to inject __DATA__: ${injectEv.exceptionDetails.text}`);
  }
  return cdp;
}

function writeFfmpegFrame(ff, buf, label) {
  return new Promise((resolve, reject) => {
    if (ff.exitCode !== null || ff.killed) {
      return reject(new Error(`ffmpeg ${label} already exited (code=${ff.exitCode})`));
    }
    const onDrain = () => { cleanup(); resolve(); };
    const onErr = err => { cleanup(); reject(err); };
    const onClose = code => { cleanup(); reject(new Error(`ffmpeg ${label} closed early (code=${code})`)); };
    const cleanup = () => {
      ff.stdin.off('drain', onDrain);
      ff.stdin.off('error', onErr);
      ff.off('close', onClose);
    };
    ff.stdin.once('error', onErr);
    ff.once('close', onClose);
    if (ff.stdin.write(buf)) {
      cleanup();
      resolve();
    } else {
      ff.stdin.once('drain', onDrain);
    }
  });
}

async function renderSceneSegment(cdp, seg, outMp4, outAuditJson, fps, jpegQuality, logPrefix) {
  const t0 = Date.now();
  const rStart = seg.renderStartFrame ?? seg.startFrame;
  const rEnd = seg.renderEndFrame ?? seg.endFrame;
  const rCount = rEnd - rStart;
  const tmpMp4 = `${outMp4}.tmp.${process.pid}.${seg.index}.mp4`;
  const tmpAudit = `${outAuditJson}.tmp.${process.pid}.${seg.index}.json`;

  const initEv = await cdp.send('Runtime.evaluate', {
    expression: 'if (typeof window.initAudit === "function") window.initAudit(); true;',
    returnByValue: true,
  });
  if (initEv.exceptionDetails) {
    throw new Error(`${seg.scene_id} initAudit failed: ${initEv.exceptionDetails.exception?.description || initEv.exceptionDetails.text}`);
  }

  const ff = spawn('ffmpeg', [
    '-v', 'error', '-y',
    '-f', 'image2pipe', '-vcodec', 'mjpeg', '-r', String(fps), '-i', '-',
    '-vf', 'scale=1920:1080:in_range=full:out_range=tv,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-bf', '0',
    '-pix_fmt', 'yuv420p', '-color_range', 'tv',
    '-r', String(fps), '-video_track_timescale', String(fps * 1000),
    '-an', tmpMp4,
  ], { stdio: ['pipe', 'inherit', 'inherit'] });
  const ffDone = new Promise((res, rej) => {
    ff.on('error', rej);
    ff.on('close', code => (code === 0 ? res() : rej(new Error(`ffmpeg segment ${seg.scene_id} exit ${code}`))));
  });

  try {
    for (let f = rStart; f < rEnd; f++) {
      const t = f / fps;
      const ev = await cdp.send('Runtime.evaluate', {
        expression: `(async () => { window.renderFrame(${f}, ${t.toFixed(6)}, window.__DATA__); if (typeof window.__WAIT_FRAME_READY__ === "function") await window.__WAIT_FRAME_READY__(); return true; })()`,
        awaitPromise: true,
      });
      if (ev.exceptionDetails) {
        throw new Error(`${seg.scene_id} f=${f}: ${ev.exceptionDetails.exception?.description || ev.exceptionDetails.text}`);
      }
      const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: jpegQuality });
      await writeFfmpegFrame(ff, Buffer.from(shot.data, 'base64'), `segment ${seg.scene_id}`);
    }
    ff.stdin.end();
    await ffDone;

    const auditEv = await cdp.send('Runtime.evaluate', {
      expression: 'typeof window.finalizeAudit === "function" ? JSON.stringify(window.finalizeAudit()) : "null"',
      returnByValue: true,
    });
    if (auditEv.exceptionDetails) {
      throw new Error(`${seg.scene_id} finalizeAudit failed: ${auditEv.exceptionDetails.exception?.description || auditEv.exceptionDetails.text}`);
    }
    const auditObj = JSON.parse(auditEv.result.value);
    fs.writeFileSync(tmpAudit, JSON.stringify(auditObj, null, 2), 'utf8');
    fs.renameSync(tmpMp4, outMp4);
    fs.renameSync(tmpAudit, outAuditJson);

    const elapsedSec = Number(((Date.now() - t0) / 1000).toFixed(2));
    console.log(`[${logPrefix}] Rendered scene #${seg.index} ${seg.scene_id} (${rCount}f, [${rStart}..${rEnd})) in ${elapsedSec}s`);
    return { audit: auditObj, elapsedSec };
  } catch (err) {
    try { ff.stdin.end(); } catch {}
    try { ff.kill('SIGKILL'); } catch {}
    try { if (fs.existsSync(tmpMp4)) fs.unlinkSync(tmpMp4); } catch {}
    try { if (fs.existsSync(tmpAudit)) fs.unlinkSync(tmpAudit); } catch {}
    throw err;
  }
}

const BRIDGE_HELPER_JS = `(() => {
  if (typeof window.__renderBridgeFrame === 'function') return true;
  const ensureBuf = (key, w, h) => {
    let c = window[key];
    if (!c || c.width !== w || c.height !== h) {
      c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      window[key] = c;
    }
    return c;
  };
  window.__renderBridgeFrame = (frameIdx, t, bridge, fps, data) => {
    const DS = window.DirectorStage;
    const p = DS && typeof DS.bridgeProgress === 'function'
      ? DS.bridgeProgress(frameIdx, bridge)
      : (frameIdx - bridge.startFrame + 1) / (bridge.frameCount + 1);

    // v10.0.0 DOM/HTML+SVG hybrid stage path: never require a #stage Canvas bitmap merge
    if (window.__DOM_STAGE__ || typeof window.renderDomBridge === 'function') {
      if (typeof window.renderDomBridge === 'function') {
        window.renderDomBridge(frameIdx, t, bridge, p, fps, data);
      } else {
        window.renderFrame(frameIdx, t, data, { bridge, bridgeProgress: p });
      }
      return true;
    }

    const main = document.getElementById('stage') || document.querySelector('canvas');
    if (!main) {
      window.renderFrame(frameIdx, t, data, { bridge, bridgeProgress: p });
      return true;
    }
    const ctx = main.getContext('2d');
    const W = main.width || 1920;
    const H = main.height || 1080;
    const bufA = ensureBuf('__bridgeBufA', W, H);
    const bufB = ensureBuf('__bridgeBufB', W, H);
    const ctxA = bufA.getContext('2d');
    const ctxB = bufB.getContext('2d');
    const splitChrome = Boolean(window.__STAGE_CHROME_SPLIT__) && bridge.spec && bridge.spec.preserveChrome !== false;
    const auditSide = frameIdx < bridge.cutFrame ? 'A' : 'B';

    const runFrame = (f, tm, opts) => {
      const prevSkip = Boolean(window.__BRIDGE_SKIP_AUDIT__);
      window.__BRIDGE_SKIP_AUDIT__ = Boolean(opts && opts.skipAudit);
      try {
        return window.renderFrame(f, tm, data, opts);
      } finally {
        window.__BRIDGE_SKIP_AUDIT__ = prevSkip;
      }
    };

    // 1. Render outgoing stage A (live up to cutFrame - 1, then frozen on cutFrame - 1)
    const fA = Math.min(frameIdx, bridge.cutFrame - 1);
    const tA = fA / fps;
    runFrame(fA, tA, { stageOnly: splitChrome, skipAudit: auditSide !== 'A' });
    ctxA.clearRect(0, 0, W, H);
    ctxA.drawImage(main, 0, 0, W, H);

    // 2. If post-cut, record canonical single-canvas audit at real frameIdx before painting frozen settle frame B
    if (auditSide === 'B' && frameIdx !== bridge.freezeBFrame) {
      runFrame(frameIdx, t, { stageOnly: splitChrome, skipAudit: false });
    }

    // 3. Render incoming settle frame B (exact first live frame of next body segment for zero stutter)
    const fB = bridge.freezeBFrame;
    const tB = fB / fps;
    runFrame(fB, tB, {
      stageOnly: splitChrome,
      skipAudit: !(auditSide === 'B' && frameIdx === fB),
    });
    ctxB.clearRect(0, 0, W, H);
    ctxB.drawImage(main, 0, 0, W, H);

    // 4. Composite transition or custom per-element Magic Move handoff on full stage
    const VM = window.VisualMetaphors;
    const pal = window.__COURSE_PAL__ || (data && data.epMeta && data.epMeta.pal) || {};
    ctx.clearRect(0, 0, W, H);
    let customHandled = false;
    if (typeof window.renderHandoffBridge === 'function') {
      customHandled = Boolean(window.renderHandoffBridge(ctx, bridge, p, fps, data, { bufA, bufB, splitChrome, pal }));
    }
    if (!customHandled) {
      if (VM && typeof VM.drawSceneTransition === 'function') {
        VM.drawSceneTransition(ctx, bufA, bufB, p, bridge.spec || {}, pal);
      } else {
        ctx.drawImage(p < 0.5 ? bufA : bufB, 0, 0, W, H);
      }
    }

    // 5. Overlay fixed chrome (top bar, current subtitle, segmented progress bar) on top
    if (splitChrome) {
      runFrame(frameIdx, t, { chromeOnly: true, skipAudit: true });
    }
    return true;
  };
  return true;
})();`;

async function renderBridgeSegment(cdp, bridge, outMp4, outAuditJson, fps, jpegQuality, logPrefix) {
  const t0 = Date.now();
  const tag = `${bridge.from_scene_id}->${bridge.to_scene_id}`;
  const tmpMp4 = `${outMp4}.tmp.${process.pid}.br${bridge.index}.mp4`;
  const tmpAudit = `${outAuditJson}.tmp.${process.pid}.br${bridge.index}.json`;

  const helperEv = await cdp.send('Runtime.evaluate', { expression: BRIDGE_HELPER_JS, returnByValue: true });
  if (helperEv.exceptionDetails) {
    throw new Error(`bridge ${tag} helper install failed: ${helperEv.exceptionDetails.exception?.description || helperEv.exceptionDetails.text}`);
  }
  const initEv = await cdp.send('Runtime.evaluate', {
    expression: 'if (typeof window.initAudit === "function") window.initAudit(); true;',
    returnByValue: true,
  });
  if (initEv.exceptionDetails) {
    throw new Error(`bridge ${tag} initAudit failed: ${initEv.exceptionDetails.exception?.description || initEv.exceptionDetails.text}`);
  }

  const ff = spawn('ffmpeg', [
    '-v', 'error', '-y',
    '-f', 'image2pipe', '-vcodec', 'mjpeg', '-r', String(fps), '-i', '-',
    '-vf', 'scale=1920:1080:in_range=full:out_range=tv,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-bf', '0',
    '-pix_fmt', 'yuv420p', '-color_range', 'tv',
    '-r', String(fps), '-video_track_timescale', String(fps * 1000),
    '-an', tmpMp4,
  ], { stdio: ['pipe', 'inherit', 'inherit'] });
  const ffDone = new Promise((res, rej) => {
    ff.on('error', rej);
    ff.on('close', code => (code === 0 ? res() : rej(new Error(`ffmpeg bridge ${tag} exit ${code}`))));
  });

  const bridgeJson = JSON.stringify(bridge);
  try {
    for (let f = bridge.startFrame; f < bridge.endFrame; f++) {
      const t = f / fps;
      const ev = await cdp.send('Runtime.evaluate', {
        expression: `(async () => { window.__renderBridgeFrame(${f}, ${t.toFixed(6)}, ${bridgeJson}, ${fps}, window.__DATA__); if (typeof window.__WAIT_FRAME_READY__ === "function") await window.__WAIT_FRAME_READY__(); return true; })()`,
        awaitPromise: true,
      });
      if (ev.exceptionDetails) {
        throw new Error(`bridge ${tag} f=${f}: ${ev.exceptionDetails.exception?.description || ev.exceptionDetails.text}`);
      }
      const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: jpegQuality });
      await writeFfmpegFrame(ff, Buffer.from(shot.data, 'base64'), `bridge ${tag}`);
    }
    ff.stdin.end();
    await ffDone;

    const auditEv = await cdp.send('Runtime.evaluate', {
      expression: 'typeof window.finalizeAudit === "function" ? JSON.stringify(window.finalizeAudit()) : "null"',
      returnByValue: true,
    });
    if (auditEv.exceptionDetails) {
      throw new Error(`bridge ${tag} finalizeAudit failed: ${auditEv.exceptionDetails.exception?.description || auditEv.exceptionDetails.text}`);
    }
    const auditObj = JSON.parse(auditEv.result.value);
    fs.writeFileSync(tmpAudit, JSON.stringify(auditObj, null, 2), 'utf8');
    fs.renameSync(tmpMp4, outMp4);
    fs.renameSync(tmpAudit, outAuditJson);

    const elapsedSec = Number(((Date.now() - t0) / 1000).toFixed(2));
    console.log(`[${logPrefix}] Rendered bridge #${bridge.index} ${tag} (${bridge.spec.type}, ${bridge.frameCount}f, [${bridge.startFrame}..${bridge.endFrame})) in ${elapsedSec}s`);
    return { audit: auditObj, elapsedSec };
  } catch (err) {
    try { ff.stdin.end(); } catch {}
    try { ff.kill('SIGKILL'); } catch {}
    try { if (fs.existsSync(tmpMp4)) fs.unlinkSync(tmpMp4); } catch {}
    try { if (fs.existsSync(tmpAudit)) fs.unlinkSync(tmpAudit); } catch {}
    throw err;
  }
}

function probeVideoFrameCount(file) {
  const out = execFileSync('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=nb_frames', '-of', 'default=nw=1:nk=1', file,
  ], { encoding: 'utf8' }).trim();
  const n = parseInt(out, 10);
  if (Number.isFinite(n) && n > 0) return n;
  const counted = execFileSync('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0', '-count_packets',
    '-show_entries', 'stream=nb_read_packets', '-of', 'default=nw=1:nk=1', file,
  ], { encoding: 'utf8' }).trim();
  return parseInt(counted, 10) || 0;
}

export async function renderDirectorIncremental(options) {
  const {
    htmlPath = null,
    audioDir,
    outDir,
    tmpDir,
    epMeta,
    skillDir = SKILL_DIR,
    logoPath = null,
    kgOrigPath = null,
    introMp4 = null,
    outroMp4 = null,
    blueprintPath = null,
    palettePath = null,
    stateJson = null,
    allowBypassGate = false,
    scenesDir = null,
    alignedTimelinePath = null,
    projectSfxDir = null,
    sfxPlanPath = null,
    bgmPath = null,
    bgmGain = 0.18,
    loudnorm = true,
    transitions = null,
    autoTransitions = true,
    enableTransitionSfx = true,
    preserveChrome = true,
    fps = 30,
    jpegQuality = 94,
    workers = 3,
    port = 9388,
    force = false,
    skipCover = false,
    chromePath = null,
  } = options;

  const tStart = Date.now();
  // BUG-013: Enforce 05_render stage gate when state.json is provided
  let loadedState = null;
  let versionDir = null;
  if (stateJson) {
    const gateReport = enforceGate(stateJson, '05_render', { allowBypass: allowBypassGate });
    loadedState = gateReport.state;
    versionDir = path.dirname(path.resolve(stateJson));
  }

  const absAudioDir = path.resolve(audioDir);
  const absOutDir = path.resolve(outDir);
  const absTmpDir = path.resolve(tmpDir);
  fs.mkdirSync(absOutDir, { recursive: true });
  fs.mkdirSync(absTmpDir, { recursive: true });
  const cacheDir = path.join(absTmpDir, 'scene_cache');
  fs.mkdirSync(cacheDir, { recursive: true });

  const epId = epMeta?.ep_id || 'ep';
  const stem = epMeta?.stem || epId;

  // BUG-002: Auto-assemble director HTML from selected scene_versions in state.json when --html is omitted
  let resolvedHtmlPath = htmlPath ? path.resolve(htmlPath) : null;
  let resolvedSceneVersions = null;
  if (!resolvedHtmlPath && (scenesDir || versionDir)) {
    const targetScenesDir = scenesDir ? path.resolve(scenesDir) : path.join(versionDir, '04_director', 'scenes');
    const assembledDir = path.join(absTmpDir, 'assembled_director');
    // resolveSceneFiles() returns { sharedFile, sceneIds, fileMap, versionMap } — not an array.
    // Previously `.map()` on it threw "resMap.map is not a function" for every
    // --state-json run without --html (i.e. the documented default invocation).
    const resMap = resolveSceneFiles(targetScenesDir, loadedState);
    resolvedSceneVersions = Object.fromEntries(
      Object.entries(resMap.versionMap || {}).map(([sid, rec]) => [sid, (rec && rec.selected) || 'v1']),
    );
    // buildModularScenePreviews() reads opts.stateJson / opts.metaJson / opts.alignedTimeline
    // and returns snake_case { director_html }. The previous call passed *JsonPath /
    // *TimelinePath names, so state was never loaded and director_html came back undefined,
    // making the documented `--state-json` invocation always fail with "required".
    const buildRes = buildModularScenePreviews({
      scenesDir: targetScenesDir,
      outDir: assembledDir,
      stateJson: stateJson || null,
      allowBypassGate: true,
      metaJson: options.metaJson || null,
      alignedTimeline: alignedTimelinePath || null,
      skillDir,
    });
    resolvedHtmlPath = buildRes.director_html;
  }
  if (!resolvedHtmlPath) {
    throw new Error('renderDirectorIncremental: --html or --state-json (with 04_director/scenes) is required.');
  }
  const absHtmlPath = resolvedHtmlPath;
  const chrome = findChromePath(chromePath);

  // 1. Inline motion libraries & brand assets if placeholders are present
  const readFirstExisting = (candidates, required = false, label = '') => {
    const found = candidates.find(p => p && fs.existsSync(p));
    if (found) return fs.readFileSync(found, 'utf8');
    if (required) throw new Error(`renderDirectorIncremental: missing required runtime file ${label} (checked: ${candidates.join(', ')})`);
    return '';
  };
  const skillsRoot = path.resolve(skillDir, '..');
  const actorsJs = readFirstExisting([
    path.join(skillDir, 'runtime/actors_v3_cute.js'),
    path.join(skillDir, 'workbench/motion/actors_v3_cute.js'),
  ], false, 'actors_v3_cute.js');
  const metaphorsJs = readFirstExisting([
    path.join(skillDir, 'runtime/visual_metaphors.js'),
    path.join(skillDir, 'workbench/motion/visual_metaphors.js'),
  ], false, 'visual_metaphors.js');
  const directorJs = readFirstExisting([
    path.join(skillDir, 'runtime/director_stage.js'),
    path.join(skillDir, 'workbench/motion/director_stage.js'),
  ], true, 'director_stage.js');
  const storeScenesDir = path.join(skillDir, 'assets/store_scenes');
  let storeScenesJs = '';
  if (fs.existsSync(storeScenesDir)) {
    const sceneFiles = fs.readdirSync(storeScenesDir)
      .filter(f => f.endsWith('.js'))
      .sort((a, b) => (a === 'index.js' ? 1 : (b === 'index.js' ? -1 : a.localeCompare(b))));
    storeScenesJs = sceneFiles.map(f => fs.readFileSync(path.join(storeScenesDir, f), 'utf8')).join('\n');
  }
  const webMotionJs = readFirstExisting([
    path.join(skillDir, 'runtime/web_motion_v10.js'),
    path.join(skillDir, 'workbench/motion/web_motion_v10.js'),
  ], false, 'web_motion_v10.js');
  const aestheticsCss = readFirstExisting([
    path.join(skillDir, 'runtime/layout-aesthetics.css'),
    path.join(skillsRoot, 'video-layout-aesthetics/assets/layout-aesthetics.css'),
  ], false, 'layout-aesthetics.css');
  const motionChoreoJs = readFirstExisting([
    path.join(skillDir, 'runtime/motion_primitives.js'),
    path.join(skillsRoot, 'video-motion-choreography/lib/motion_primitives.js'),
  ], false, 'motion_primitives.js');
  const DS = loadDirectorStageInNode(directorJs);

  let inlinedHtml = fs.readFileSync(absHtmlPath, 'utf8');
  inlinedHtml = inlinedHtml
    .replace('/* __VIDEO_LAYOUT_AESTHETICS_CSS__ */', () => aestheticsCss)
    .replace('/* __VIDEO_MOTION_CHOREO_JS__ */', () => motionChoreoJs)
    .replace('__ACTORS_CUTE_JS__', () => actorsJs)
    .replace('__VISUAL_METAPHORS_JS__', () => metaphorsJs)
    .replace('__DIRECTOR_STAGE_JS__', () => directorJs)
    .replace('__STORE_SCENES_JS__', () => storeScenesJs)
    .replace('__WEB_MOTION_V10_JS__', () => webMotionJs);
  const resolvedLogoPath = [
    logoPath,
    path.join(skillDir, 'assets/brand/kgxc-logo-cropped.png'),
    path.join(skillDir, 'assets/brand/kgxc/kgxc-logo.png'),
    path.join(skillDir, 'assets/brand/kgxc-logo.png'),
    path.join(skillDir, 'assets/profiles/kgxc/kgxc-logo.png'),
  ].find(p => p && fs.existsSync(p)) || null;
  const resolvedKgOrigPath = [
    kgOrigPath,
    path.join(skillDir, 'assets/profiles/kgxc/kg-original.png'),
  ].find(p => p && fs.existsSync(p)) || null;

  if (inlinedHtml.includes('__LOGO_DATA_URI__')) {
    if (!resolvedLogoPath) {
      throw new Error(`renderDirectorIncremental: HTML requires __LOGO_DATA_URI__ but no logo file was found under ${skillDir}`);
    }
    const b64 = fs.readFileSync(resolvedLogoPath).toString('base64');
    inlinedHtml = inlinedHtml.replaceAll('__LOGO_DATA_URI__', `data:image/png;base64,${b64}`);
  }
  if (inlinedHtml.includes('__KG_ORIG_DATA_URI__')) {
    if (!resolvedKgOrigPath) {
      throw new Error(`renderDirectorIncremental: HTML requires __KG_ORIG_DATA_URI__ but no kg-original.png was found under ${skillDir}`);
    }
    const b64 = fs.readFileSync(resolvedKgOrigPath).toString('base64');
    inlinedHtml = inlinedHtml.replaceAll('__KG_ORIG_DATA_URI__', `data:image/png;base64,${b64}`);
  }
  const inlinedHtmlPath = path.resolve(absTmpDir, `${epId}_director_inlined.html`);
  fs.writeFileSync(inlinedHtmlPath, inlinedHtml, 'utf8');

  // 2. Load audio manifest, aligned_timeline (BUG-007), subtitles, course palette, and optional blueprint transition plan
  const manifest = JSON.parse(fs.readFileSync(path.join(absAudioDir, 'audio_manifest.json'), 'utf8'));
  const autoAligned = alignedTimelinePath
    || [path.join(absAudioDir, 'aligned_timeline.json'), versionDir ? path.join(versionDir, '05_audio', 'aligned_timeline.json') : null]
      .find((p) => p && fs.existsSync(p)) || null;
  if (autoAligned && fs.existsSync(autoAligned)) {
    try {
      const aligned = JSON.parse(fs.readFileSync(autoAligned, 'utf8'));
      const byId = new Map((aligned.lines || []).map((l) => [l.id, l]));
      for (const ln of manifest.lines || []) {
        const a = byId.get(ln.id);
        if (!a) continue;
        if (a.start != null) ln.start = a.start;
        if (a.end != null) ln.end = a.end;
        if (a.speech_start != null) ln.speech_start = a.speech_start;
        if (a.speech_end != null) ln.speech_end = a.speech_end;
        if (a.audio_lead_sec != null) ln.audio_lead_sec = a.audio_lead_sec;
        if (a.anchors && Object.keys(a.anchors).length) ln.anchors = a.anchors;
      }
      if (aligned.total_duration) manifest.total_duration = aligned.total_duration;
    } catch {}
  }
  const subs = parseSrt(path.join(absAudioDir, 'body.srt'));
  const effectiveEpMeta = (epMeta && typeof epMeta === 'object') ? { ...epMeta } : {};
  if (loadedState?.specs?.director_preferences) {
    const prefs = loadedState.specs.director_preferences;
    if (prefs.bottom_progress_bar !== undefined && effectiveEpMeta.bottom_progress_bar === undefined) {
      effectiveEpMeta.bottom_progress_bar = Boolean(prefs.bottom_progress_bar);
      effectiveEpMeta.show_progress_bar = Boolean(prefs.bottom_progress_bar);
    }
    if (prefs.style_preset && !effectiveEpMeta.style_preset) effectiveEpMeta.style_preset = prefs.style_preset;
    if (prefs.tone && !effectiveEpMeta.tone) effectiveEpMeta.tone = prefs.tone;
  }
  if (!effectiveEpMeta.pal && !effectiveEpMeta.palette) {
    const autoPal = discoverCoursePalette(palettePath, absHtmlPath, absAudioDir, absOutDir);
    if (autoPal) effectiveEpMeta.pal = autoPal;
  }
  const renderData = {
    epMeta: effectiveEpMeta,
    totalDuration: manifest.total_duration,
    lines: manifest.lines,
    subs,
    customStylePresets: loadLocalCustomStyles(),
    resolvedSceneVersions,
  };
  const partition = DS.partitionSceneFrames(manifest.lines, manifest.total_duration, fps);
  const { segments, totalFrames } = partition;

  let resolvedTransitions = transitions || epMeta?.transitions || null;
  if (!resolvedTransitions && blueprintPath && fs.existsSync(blueprintPath)) {
    const bp = JSON.parse(fs.readFileSync(blueprintPath, 'utf8'));
    if (Array.isArray(bp?.scenes)) {
      resolvedTransitions = bp.scenes;
    }
  }
  const transitionPlan = typeof DS.planSceneTransitions === 'function'
    ? DS.planSceneTransitions(segments, {
      transitions: resolvedTransitions,
      auto: autoTransitions,
      preserveChrome,
    })
    : {
      enabled: false,
      preserveChrome,
      bodySegments: segments.map(s => ({ ...s, renderStartFrame: s.startFrame, renderEndFrame: s.endFrame, renderFrameCount: s.frameCount, inPostFrames: 0, outPreFrames: 0 })),
      bridges: [],
      timelinePieces: segments.map((s, i) => ({ kind: 'body', sceneIndex: i, scene_id: s.scene_id, startFrame: s.startFrame, endFrame: s.endFrame, frameCount: s.frameCount, segment: s })),
    };

  // 3. Mix narration + teaching/project SFX + tucked transition SFX + BGM ducking + loudnorm (-14 LUFS)
  const resolvedProjectSfxDir = projectSfxDir
    || [path.join(absAudioDir, 'sfx'), versionDir ? path.join(versionDir, '05_audio', 'sfx') : null]
      .find((p) => p && fs.existsSync(p)) || null;
  const resolvedSfxPlanPath = sfxPlanPath
    || [path.join(absAudioDir, 'sfx_plan.json'), versionDir ? path.join(versionDir, '05_audio', 'sfx_plan.json') : null]
      .find((p) => p && fs.existsSync(p)) || null;
  const mixedWav = path.join(absTmpDir, `${epId}_mixed.wav`);
  const sfxMixSummary = mixBodyAudio(manifest, mixedWav, skillDir, {
    fps,
    audioDir: absAudioDir,
    targetDurationSec: totalFrames / fps,
    segments,
    bridges: transitionPlan.bridges,
    enableTransitionSfx,
    projectSfxDir: resolvedProjectSfxDir,
    sfxPlanPath: resolvedSfxPlanPath,
    bgmPath,
    bgmGain,
    loudnorm,
  });

  // 4. Launch headless Chrome & probe SCENE_RENDERERS mapping on tab 0
  const userDir = path.join(absTmpDir, `chrome_pool_${port}`);
  const { proc, firstPage } = await launchChrome(chrome, port, userDir);
  const workerTabs = [];

  try {
    const tab0 = await initWorkerTab(firstPage.webSocketDebuggerUrl, inlinedHtmlPath, renderData);
    workerTabs.push(tab0);

    // Probe scene_id -> renderer function name mapping & chrome-split capability
    const probeEv = await tab0.send('Runtime.evaluate', {
      expression: `(() => {
        try {
          const reg = (typeof SCENE_RENDERERS !== 'undefined' && SCENE_RENDERERS) || window.SCENE_RENDERERS || null;
          const out = {};
          if (reg && typeof reg === 'object') {
            for (const [k, fn] of Object.entries(reg)) {
              out[k] = typeof fn === 'function' ? (fn.name || '') : '';
            }
          }
          return { sceneFnMap: out, stageChromeSplit: Boolean(window.__STAGE_CHROME_SPLIT__) };
        } catch { return { sceneFnMap: {}, stageChromeSplit: false }; }
      })()`,
      returnByValue: true,
    });
    const probeVal = probeEv?.result?.value || {};
    const sceneFnMap = (probeVal.sceneFnMap && typeof probeVal.sceneFnMap === 'object') ? probeVal.sceneFnMap : {};
    const stageChromeSplit = Boolean(probeVal.stageChromeSplit);

    // 5. Compute deterministic per-scene & per-bridge cache hashes (transition specs isolated from body hashes)
    const extracted = extractSceneSourceBlocks(inlinedHtml);
    const { sharedBase, sceneBlocks, staticSceneFnMap } = extracted;
    const mergedSceneFnMap = { ...staticSceneFnMap, ...sceneFnMap };
    const sharedBaseHash = sha256(sharedBase);
    const fullHtmlHash = sha256(inlinedHtml);
    const bodyEpMeta = effectiveEpMeta && typeof effectiveEpMeta === 'object'
      ? { ...effectiveEpMeta, cover: undefined, transitions: undefined }
      : effectiveEpMeta;
    const globalMetaHash = sha256(JSON.stringify({
      version: DS.VERSION,
      fps,
      jpegQuality,
      totalDuration: manifest.total_duration,
      totalFrames,
      epMeta: bodyEpMeta,
      // Include scene timing boundaries so progress bar segment shifts always invalidate cleanly
      sceneBoundaries: segments.map(s => [s.scene_id, s.startFrame, s.endFrame]),
    }));

    const bodyPlan = transitionPlan.bodySegments.map(seg => {
      const fnName = mergedSceneFnMap[seg.scene_id] || '';
      const hasIsolatedBlock = Boolean(
        (fnName && Object.prototype.hasOwnProperty.call(sceneBlocks, fnName))
        || Object.prototype.hasOwnProperty.call(sceneBlocks, seg.scene_id),
      );
      const blockKey = (fnName && Object.prototype.hasOwnProperty.call(sceneBlocks, fnName))
        ? fnName
        : seg.scene_id;
      const depInfo = hasIsolatedBlock
        ? computeSceneCodeHash(extracted, blockKey, sharedBaseHash)
        : { codeHash: fullHtmlHash, helperDeps: [] };
      const codeHash = depInfo.codeHash;

      const sceneLines = seg.beatIndices.map(bi => manifest.lines[bi]);
      const sceneSubs = subs.filter(s => s.end >= seg.startTime - 0.1 && s.start <= seg.endTime + 0.1);
      const sceneHash = sha256(JSON.stringify({
        codeHash,
        globalMetaHash,
        scene_id: seg.scene_id,
        startFrame: seg.startFrame,
        endFrame: seg.endFrame,
        renderStartFrame: seg.renderStartFrame,
        renderEndFrame: seg.renderEndFrame,
        sceneLines,
        sceneSubs,
      }));
      const hash16 = sceneHash.slice(0, 16);
      const baseName = `${String(seg.index).padStart(2, '0')}_${safeSlug(seg.scene_id)}_${hash16}`;
      const mp4Path = path.join(cacheDir, `${baseName}.mp4`);
      const auditPath = path.join(cacheDir, `${baseName}.audit.json`);
      const isHit = seg.renderFrameCount === 0 || (!force && fs.existsSync(mp4Path) && fs.statSync(mp4Path).size > 0 && fs.existsSync(auditPath));
      return {
        kind: 'body',
        key: `body:${seg.index}`,
        seg,
        codeHash,
        sceneLines,
        hash: sceneHash,
        hash16,
        mp4Path,
        auditPath,
        isHit,
        isolated: hasIsolatedBlock,
        helperDeps: depInfo.helperDeps,
      };
    });

    const bridgePlan = transitionPlan.bridges.map((bridge, bi) => {
      const fromItem = bodyPlan[bridge.from_index];
      const toItem = bodyPlan[bridge.to_index];
      const brStartSec = bridge.startFrame / fps;
      const brEndSec = bridge.endFrame / fps;
      const bridgeSubs = subs.filter(s => s.end >= brStartSec - 0.1 && s.start <= brEndSec + 0.1);
      const bridgeHash = sha256(JSON.stringify({
        fromCodeHash: fromItem.codeHash,
        toCodeHash: toItem.codeHash,
        globalMetaHash,
        stageChromeSplit,
        bridge: {
          from_scene_id: bridge.from_scene_id,
          to_scene_id: bridge.to_scene_id,
          cutFrame: bridge.cutFrame,
          startFrame: bridge.startFrame,
          endFrame: bridge.endFrame,
          freezeBFrame: bridge.freezeBFrame,
          spec: { ...bridge.spec, sfx: undefined, sfxGain: undefined },
        },
        fromLines: fromItem.sceneLines,
        toLines: toItem.sceneLines,
        bridgeSubs,
      }));
      const hash16 = bridgeHash.slice(0, 16);
      const baseName = `TR_${String(bridge.index).padStart(2, '0')}_${safeSlug(bridge.from_scene_id)}__${safeSlug(bridge.to_scene_id)}_${hash16}`;
      const mp4Path = path.join(cacheDir, `${baseName}.mp4`);
      const auditPath = path.join(cacheDir, `${baseName}.audit.json`);
      const isHit = !force && fs.existsSync(mp4Path) && fs.statSync(mp4Path).size > 0 && fs.existsSync(auditPath);
      return {
        kind: 'bridge',
        key: `bridge:${bi}`,
        bridgeIndex: bi,
        bridge,
        hash: bridgeHash,
        hash16,
        mp4Path,
        auditPath,
        isHit,
      };
    });

    const allTasks = [...bodyPlan, ...bridgePlan];
    const dirtyTasks = allTasks.filter(item => !item.isHit);
    const hitTasks = allTasks.filter(item => item.isHit);
    const dirtyFrames = dirtyTasks.reduce(
      (s, x) => s + (x.kind === 'bridge' ? x.bridge.frameCount : x.seg.renderFrameCount),
      0,
    );
    console.log(
      `[${epId}] Cache plan: ${bodyPlan.filter(x => x.isHit).length}/${bodyPlan.length} scene hit(s), ` +
      `${bridgePlan.filter(x => x.isHit).length}/${bridgePlan.length} bridge hit(s) ` +
      `(${dirtyFrames}/${totalFrames} frames to render, workers=${workers}, chromeSplit=${stageChromeSplit})`,
    );

    // 6. Render cover PNG on tab 0 (BUG-12 default fallback + BUG-13 full-bleed zero-padding cover)
    let coverOut = null;
    if (!skipCover) {
      coverOut = path.join(outDir, `${stem}-封面.png`);
      const covEv = await tab0.send('Runtime.evaluate', {
        expression: `(() => {
          const meta = ${JSON.stringify(effectiveEpMeta)};
          if (typeof window.applyCoursePalette === "function" && (meta.pal || meta.palette)) {
            window.applyCoursePalette(meta.pal || meta.palette);
          }
          const ds = document.getElementById('dom-stage');
          if (typeof window.applyStylePreset === "function") {
            const active = window.applyStylePreset(meta.style_preset || window.__STYLE_PRESET_OVERRIDE__ || 'editorial-print');
            if (ds && active) {
              ds.dataset.stylePreset = active.id;
              ds.dataset.styleBase = active.base || active.id;
              ds.classList.remove('store-mode', 'stage-theater', 'bridge-transparent-bg');
              const inherentlyDark = active.id === 'chalkboard' || active.base === 'chalkboard' || active.id === 'cinema-film' || active.base === 'cinema-film';
              ds.classList.toggle('theme-dark', inherentlyDark);
            }
          }
          const pb = document.getElementById('dom-progress-bar');
          if (pb) pb.style.display = 'none';
          const cc = document.getElementById('chrome-canvas');
          // Built-in default renderCover fallback (BUG-12)
          const coverFn = typeof window.renderCover === "function"
            ? window.renderCover
            : (m) => {
                const title = (m && (m.title || m.course_title || m.ep_title)) || '企业实战培训课程';
                const sub = (m && (m.subtitle || m.ep_label)) || '酷果星创 · 门店标准实战课';
                return '<div style="width:1920px;height:1080px;display:flex;flex-direction:column;justify-content:center;padding:0 128px;box-sizing:border-box;background:linear-gradient(135deg,#18212F 0%,#263449 100%);color:#FFFFFF;font-family:sans-serif;">' +
                  '<div style="font-size:28px;letter-spacing:0.12em;color:#F3C262;margin-bottom:24px;font-weight:700;">' + sub + '</div>' +
                  '<div style="font-size:78px;line-height:1.18;font-weight:900;max-width:1400px;">' + title + '</div>' +
                  '</div>';
              };
          const out = coverFn(meta);
          if (typeof out === 'string' && ds) {
            // BUG-13: Strip stage padding/margin so cover renders full-bleed with zero white border.
            // These are INLINE styles on the shared #dom-stage, so they must be put back after the
            // capture — otherwise the first scene later rendered on this tab loses its 68px top
            // padding and its header collides with the brand bar (observed on sc04).
            ds.dataset.prevPad = ds.style.padding || '';
            ds.dataset.prevMargin = ds.style.margin || '';
            ds.dataset.prevInset = ds.style.inset || '';
            ds.style.padding = '0';
            ds.style.margin = '0';
            ds.style.inset = '0';
            ds.innerHTML = out;
            if (cc) cc.style.display = 'none';
            return true;
          }
          return out !== false;
        })()`,
        returnByValue: true,
      });
      if (covEv.exceptionDetails) {
        throw new Error(`renderCover failed: ${covEv.exceptionDetails.exception?.description || covEv.exceptionDetails.text}`);
      }
      if (covEv.result.value === true) {
        await new Promise(r => setTimeout(r, 60));
        const covShot = await tab0.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(coverOut, Buffer.from(covShot.data, 'base64'));
        console.log(`[${epId}] Cover saved -> ${coverOut}`);
      } else {
        coverOut = null;
      }
      // Restore the stage inline styles consumed by the cover pass so scene rendering on this
      // tab still sees the CSS padding/margin (see BUG-13 note above).
      await tab0.send('Runtime.evaluate', {
        expression: `(() => {
          const ds = document.getElementById('dom-stage');
          if (!ds) return false;
          ds.style.padding = ds.dataset.prevPad || '';
          ds.style.margin = ds.dataset.prevMargin || '';
          ds.style.inset = ds.dataset.prevInset || '';
          ds.innerHTML = '';
          delete ds.dataset.prevPad; delete ds.dataset.prevMargin; delete ds.dataset.prevInset;
          return true;
        })()`,
        returnByValue: true,
      });
    }

    // 7. Spawn extra worker tabs (up to min(workers, dirtyTasks.length)) and render dirty scenes & bridges in parallel
    const targetWorkers = Math.max(1, Math.min(Number(workers) || 1, Math.max(1, dirtyTasks.length)));
    if (targetWorkers > 1) {
      const createdIds = [];
      for (let w = 1; w < targetWorkers; w++) {
        let res;
        try {
          res = await tab0.send('Target.createTarget', {
            url: 'about:blank',
            newWindow: true,
            width: 1920,
            height: 1080,
          });
        } catch {
          res = await tab0.send('Target.createTarget', { url: 'about:blank' });
        }
        createdIds.push(res.targetId);
      }
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const extraTabs = await Promise.all(createdIds.map(tid => {
        const target = targets.find(t => t.id === tid && t.webSocketDebuggerUrl);
        if (!target) throw new Error(`Worker target ${tid} missing webSocketDebuggerUrl`);
        return initWorkerTab(target.webSocketDebuggerUrl, inlinedHtmlPath, renderData);
      }));
      workerTabs.push(...extraTabs);
    }

    const taskResults = new Map();
    for (const hit of hitTasks) {
      const audit = hit.kind === 'body' && hit.seg.renderFrameCount === 0
        ? null
        : JSON.parse(fs.readFileSync(hit.auditPath, 'utf8'));
      taskResults.set(hit.key, { status: 'hit', elapsed_sec: 0, audit });
    }

    if (dirtyTasks.length > 0) {
      let nextIdx = 0;
      const runWorker = async tab => {
        while (true) {
          const i = nextIdx++;
          if (i >= dirtyTasks.length) break;
          const item = dirtyTasks[i];
          const res = item.kind === 'bridge'
            ? await renderBridgeSegment(tab, item.bridge, item.mp4Path, item.auditPath, fps, jpegQuality, epId)
            : await renderSceneSegment(tab, item.seg, item.mp4Path, item.auditPath, fps, jpegQuality, epId);
          taskResults.set(item.key, {
            status: 'miss',
            elapsed_sec: res.elapsedSec,
            audit: res.audit,
          });
        }
      };
      await Promise.all(workerTabs.slice(0, targetWorkers).map(runWorker));
    }

    // 8. Build chronological piece list (`body -> bridge -> body -> ...`) & merge canonical render_audit.json
    const orderedPieces = transitionPlan.timelinePieces.map(piece => (
      piece.kind === 'bridge' ? bridgePlan[piece.bridgeIndex] : bodyPlan[piece.sceneIndex]
    ));
    const orderedAudits = orderedPieces.map(item => taskResults.get(item.key)?.audit).filter(Boolean);
    const mergedAudit = orderedAudits.length ? DS.mergeFrameAudits(orderedAudits) : null;
    const auditPath = path.join(tmpDir, `${epId}_render_audit.json`);
    if (mergedAudit) {
      fs.writeFileSync(auditPath, JSON.stringify(mergedAudit, null, 2), 'utf8');
    }

    // 9. Losslessly concat scene + bridge MP4 segments + mux mixed audio into bodyMp4
    const concatListPath = path.join(tmpDir, `${epId}_scenes_concat.txt`);
    fs.writeFileSync(
      concatListPath,
      orderedPieces.map(item => `file '${item.mp4Path.replace(/'/g, "'\\''")}'`).join('\n') + '\n',
      'utf8',
    );
    const bodyMp4 = path.join(tmpDir, `${epId}_body.mp4`);
    execFileSync('ffmpeg', [
      '-v', 'error', '-y',
      '-f', 'concat', '-safe', '0', '-i', concatListPath,
      '-i', mixedWav,
      '-map', '0:v:0', '-map', '1:a:0',
      '-c:v', 'copy',
      '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '192k',
      '-shortest', '-movflags', '+faststart', bodyMp4,
    ], { stdio: 'inherit' });

    const bodyFramesActual = probeVideoFrameCount(bodyMp4);
    if (bodyFramesActual && Math.abs(bodyFramesActual - totalFrames) > 10) {
      throw new Error(`Concatenated bodyMp4 frame mismatch: got ${bodyFramesActual}, expected ${totalFrames}`);
    }

    // 10. Package final video (optional frame0 cover + intro/outro bookends + attached_pic)
    const hasBookends = Boolean(introMp4 && outroMp4 && fs.existsSync(introMp4) && fs.existsSync(outroMp4));
    const frame0Dur = 1 / fps;
    let bodyOffset = 0;
    const finalMp4 = path.join(outDir, `${stem}.mp4`);

    if (hasBookends && coverOut) {
      const introDur = probeDuration(introMp4);
      const outroDur = probeDuration(outroMp4);
      bodyOffset = frame0Dur + introDur;
      const outroFadeStart = Math.max(0.5, outroDur - 0.36);

      const frame0Mp4 = path.join(tmpDir, `${epId}_frame0.mp4`);
      execFileSync('ffmpeg', [
        '-v', 'error', '-y', '-loop', '1', '-i', coverOut,
        '-f', 'lavfi', '-i', `anullsrc=r=48000:cl=stereo:d=${frame0Dur.toFixed(6)}`,
        '-frames:v', '1', '-r', String(fps),
        '-vf', 'scale=1920:1080:in_range=full:out_range=tv,format=yuv420p',
        '-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-pix_fmt', 'yuv420p', '-color_range', 'tv',
        '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '192k', '-shortest', frame0Mp4,
      ], { stdio: 'inherit' });

      const concatMp4 = path.join(tmpDir, `${epId}_concat.mp4`);
      execFileSync('ffmpeg', [
        '-v', 'error', '-y', '-i', frame0Mp4, '-i', introMp4, '-i', bodyMp4, '-i', outroMp4,
        '-filter_complex',
        `[0:v]fps=${fps},scale=1920:1080:out_range=tv,setsar=1,format=yuv420p[v0];` +
        `[1:v]fps=${fps},scale=1920:1080:out_range=tv,setsar=1,format=yuv420p[v1];` +
        `[2:v]fps=${fps},scale=1920:1080:out_range=tv,setsar=1,format=yuv420p[v2];` +
        `[3:v]fps=${fps},scale=1920:1080:out_range=tv,setsar=1,format=yuv420p[v3];` +
        '[0:a]aresample=48000,aformat=channel_layouts=stereo[a0];' +
        '[1:a]aresample=48000,aformat=channel_layouts=stereo[a1];' +
        '[2:a]aresample=48000,aformat=channel_layouts=stereo[a2];' +
        `[3:a]aresample=48000,aformat=channel_layouts=stereo,afade=t=out:st=${outroFadeStart.toFixed(2)}:d=0.36[a3];` +
        '[v0][a0][v1][a1][v2][a2][v3][a3]concat=n=4:v=1:a=1[v][a]',
        '-map', '[v]', '-map', '[a]',
        '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-r', String(fps),
        '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '192k', '-movflags', '+faststart', concatMp4,
      ], { stdio: 'inherit' });

      execFileSync('ffmpeg', [
        '-v', 'error', '-y', '-i', concatMp4, '-i', coverOut,
        '-map', '0:v:0', '-map', '0:a:0', '-map', '1:v:0',
        '-c:v:0', 'copy', '-c:a:0', 'copy', '-c:v:1', 'png',
        '-disposition:v:1', 'attached_pic', '-movflags', '+faststart', finalMp4,
      ], { stdio: 'inherit' });
    } else if (coverOut) {
      execFileSync('ffmpeg', [
        '-v', 'error', '-y', '-i', bodyMp4, '-i', coverOut,
        '-map', '0:v:0', '-map', '0:a:0', '-map', '1:v:0',
        '-c:v:0', 'copy', '-c:a:0', 'copy', '-c:v:1', 'png',
        '-disposition:v:1', 'attached_pic', '-movflags', '+faststart', finalMp4,
      ], { stdio: 'inherit' });
    } else {
      fs.copyFileSync(bodyMp4, finalMp4);
    }

    // 11. Write final SRT, timeline.json, and render_cache_report.json
    const finalSrt = path.join(outDir, `${stem}.srt`);
    fs.writeFileSync(
      finalSrt,
      subs.map((s, i) => `${i + 1}\n${fmtSrt(s.start + bodyOffset)} --> ${fmtSrt(s.end + bodyOffset)}\n${s.text}\n\n`).join(''),
      'utf8',
    );

    const timelinePath = path.join(tmpDir, `${epId}_timeline.json`);
    fs.writeFileSync(timelinePath, JSON.stringify({
      ep_id: epId,
      body_offset: bodyOffset,
      timeline: manifest.lines.map(l => ({
        id: l.id,
        scene_id: l.scene_id,
        layout_kind: l.layout_kind,
        start: Number((Number(l.start) + bodyOffset).toFixed(3)),
        end: Number((Number(l.end) + bodyOffset).toFixed(3)),
        text: l.text,
      })),
    }, null, 2), 'utf8');

    const totalElapsedSec = Number(((Date.now() - tStart) / 1000).toFixed(2));
    const sceneHits = bodyPlan.filter(x => x.isHit).length;
    const bridgeHits = bridgePlan.filter(x => x.isHit).length;
    const cacheReport = {
      schema: 'kgxc-render-cache-report/1',
      version: DS.VERSION,
      ep_id: epId,
      workers: targetWorkers,
      stage_chrome_split: stageChromeSplit,
      transitions_enabled: transitionPlan.enabled,
      total_scenes: bodyPlan.length,
      total_bridges: bridgePlan.length,
      cache_hits: sceneHits,
      cache_misses: bodyPlan.length - sceneHits,
      bridge_hits: bridgeHits,
      bridge_misses: bridgePlan.length - bridgeHits,
      cached_frames: totalFrames - dirtyFrames,
      rendered_frames: dirtyFrames,
      total_frames: totalFrames,
      body_frames_verified: bodyFramesActual,
      elapsed_sec: totalElapsedSec,
      output_mp4: finalMp4,
      render_audit: auditPath,
      timeline: timelinePath,
      sfx_mix: sfxMixSummary,
      scenes: bodyPlan.map(item => {
        const res = taskResults.get(item.key);
        return {
          index: item.seg.index,
          scene_id: item.seg.scene_id,
          start_frame: item.seg.startFrame,
          end_frame: item.seg.endFrame,
          render_start_frame: item.seg.renderStartFrame,
          render_end_frame: item.seg.renderEndFrame,
          frames: item.seg.renderFrameCount,
          hash: item.hash16,
          isolated_source: item.isolated,
          helper_deps: item.helperDeps || [],
          status: res?.status || 'miss',
          elapsed_sec: res?.elapsed_sec ?? 0,
        };
      }),
      bridges: bridgePlan.map(item => {
        const res = taskResults.get(item.key);
        return {
          index: item.bridge.index,
          from_scene_id: item.bridge.from_scene_id,
          to_scene_id: item.bridge.to_scene_id,
          type: item.bridge.spec.type,
          sfx: item.bridge.spec.sfx || 'none',
          cut_frame: item.bridge.cutFrame,
          start_frame: item.bridge.startFrame,
          end_frame: item.bridge.endFrame,
          frames: item.bridge.frameCount,
          hash: item.hash16,
          status: res?.status || 'miss',
          elapsed_sec: res?.elapsed_sec ?? 0,
        };
      }),
    };
    const cacheReportPath = path.join(tmpDir, `${epId}_render_cache_report.json`);
    fs.writeFileSync(cacheReportPath, JSON.stringify(cacheReport, null, 2), 'utf8');
    console.log(
      `[${epId}] COMPLETE in ${totalElapsedSec}s (scenes ${sceneHits}/${bodyPlan.length} cached, bridges ${bridgeHits}/${bridgePlan.length} cached, ${bodyFramesActual}f) -> ${finalMp4}`,
    );
    return cacheReport;
  } finally {
    for (const tab of workerTabs) tab.close();
    try { proc.kill('SIGTERM'); } catch {}
  }
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--html') opts.htmlPath = argv[++i];
    else if (a === '--audio-dir') opts.audioDir = argv[++i];
    else if (a === '--out-dir') opts.outDir = argv[++i];
    else if (a === '--tmp-dir') opts.tmpDir = argv[++i];
    else if (a === '--meta-json') opts.metaJson = argv[++i];
    else if (a === '--blueprint') opts.blueprintPath = argv[++i];
    else if (a === '--palette') opts.palettePath = argv[++i];
    else if (a === '--state-json') opts.stateJson = argv[++i];
    else if (a === '--allow-bypass-gate') opts.allowBypassGate = true;
    else if (a === '--scenes-dir') opts.scenesDir = argv[++i];
    else if (a === '--aligned-timeline') opts.alignedTimelinePath = argv[++i];
    else if (a === '--project-sfx-dir') opts.projectSfxDir = argv[++i];
    else if (a === '--sfx-plan') opts.sfxPlanPath = argv[++i];
    else if (a === '--bgm') opts.bgmPath = argv[++i];
    else if (a === '--bgm-gain') opts.bgmGain = parseFloat(argv[++i]);
    else if (a === '--no-loudnorm') opts.loudnorm = false;
    else if (a === '--intro') opts.introMp4 = argv[++i];
    else if (a === '--outro') opts.outroMp4 = argv[++i];
    else if (a === '--logo') opts.logoPath = argv[++i];
    else if (a === '--kg-orig') opts.kgOrigPath = argv[++i];
    else if (a === '--chrome') opts.chromePath = argv[++i];
    else if (a === '--workers') opts.workers = parseInt(argv[++i], 10);
    else if (a === '--port') opts.port = parseInt(argv[++i], 10);
    else if (a === '--fps') opts.fps = parseInt(argv[++i], 10);
    else if (a === '--quality') opts.jpegQuality = parseInt(argv[++i], 10);
    else if (a === '--auto-transitions') opts.autoTransitions = true;
    else if (a === '--no-transitions') opts.autoTransitions = false;
    else if (a === '--no-transition-sfx') opts.enableTransitionSfx = false;
    else if (a === '--no-preserve-chrome') opts.preserveChrome = false;
    else if (a === '--force') opts.force = true;
    else if (a === '--skip-cover') opts.skipCover = true;
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const cli = parseCliArgs(process.argv.slice(2));
  if ((!cli.htmlPath && !cli.stateJson) || !cli.audioDir || !cli.outDir || !cli.tmpDir) {
    console.error('Usage: node render_director_incremental.mjs (--html <file> | --state-json <state.json>) --audio-dir <dir> --out-dir <dir> --tmp-dir <dir> [--meta-json <file>] [--blueprint <json>] [--bgm <audio>] [--project-sfx-dir <dir>] [--sfx-plan <json>] [--aligned-timeline <json>] [--intro <mp4> --outro <mp4>] [--workers 3] [--force]');
    process.exit(2);
  }
  const epMeta = cli.metaJson ? JSON.parse(fs.readFileSync(cli.metaJson, 'utf8')) : { ep_id: 'ep', stem: 'episode' };
  renderDirectorIncremental({ ...cli, epMeta })
    .then(() => process.exit(0))
    .catch(err => {
      console.error(err);
      process.exit(1);
    });
}
