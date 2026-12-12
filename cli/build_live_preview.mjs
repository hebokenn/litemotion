#!/usr/bin/env node
/**
 * build_live_preview.mjs — v11.0.0 Interactive 60fps HTML Motion Preview Builder
 *
 * Packages any director_v11_dom_base.html / director_v10_dom_base.html scene file into a
 * single self-contained HTML page you can double-click in Chrome/Safari to preview real-time
 * animations, spring physics, Dark Keynote theme, and DOM dual-stage Magic Move transitions
 * BEFORE running headless Chrome + FFmpeg video encoding.
 *
 * Usage:
 *   node build_live_preview.mjs \
 *     --html <director.html> \
 *     --out <pilot_preview.html> \
 *     [--audio-dir <dir>] \
 *     [--meta-json <meta.json>] \
 *     [--blueprint <visual-blueprint.json>] \
 *     [--fps 30] [--embed-audio]
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { loadAllStyles } from './manage_styles.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SKILL_DIR = path.resolve(__dirname, '..');

function parseSrt(srtPath) {
  if (!srtPath || !fs.existsSync(srtPath)) return [];
  const raw = fs.readFileSync(srtPath, 'utf8').replace(/\r\n/g, '\n');
  const blocks = raw.split(/\n\n+/);
  const subs = [];
  const toSec = ts => {
    const m = String(ts).trim().match(/(\d+):(\d+):(\d+)[,.](\d+)/);
    if (!m) return 0;
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
  };
  for (const blk of blocks) {
    const ls = blk.split('\n').map(s => s.trim()).filter(Boolean);
    const arrowIdx = ls.findIndex(l => l.includes('-->'));
    if (arrowIdx < 0) continue;
    const [a, b] = ls[arrowIdx].split('-->');
    const text = ls.slice(arrowIdx + 1).join(' ').trim();
    if (text) subs.push({ start: toSec(a), end: toSec(b), text });
  }
  return subs;
}

function loadDirectorStageInNode(directorJs) {
  const sandbox = { window: {}, Math, Number, String, Array, Object, Set, Map, JSON, Date, console };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(directorJs, sandbox);
  return sandbox.window.DirectorStage || sandbox.DirectorStage;
}

function buildPreviewOverlayCode(previewPayloadJson) {
  return `
<style id="kgxc-live-preview-style">
  html, body {
    width: 100vw !important;
    height: 100vh !important;
    margin: 0 !important;
    padding: 0 !important;
    overflow: hidden !important;
    background: #070B14 !important;
    display: flex !important;
    align-items: center !important;
    justify-content: center !important;
    font-family: "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  }
  #kgxc-preview-viewport {
    position: relative;
    width: 1920px;
    height: 1080px;
    flex: 0 0 auto;
    overflow: hidden;
    border-radius: 0;
    box-shadow: none;
    transform-origin: center center;
    transition: transform 0.18s ease, margin 0.18s ease;
  }
  body.mode-wall {
    background: #F4F6FA !important;
    overflow-y: auto !important;
    display: block !important;
  }
  body.mode-wall > #kgxc-preview-viewport,
  body.mode-wall #kgxc-preview-hud,
  body.mode-wall #kgxc-hud-hint {
    display: none !important;
  }
  .kgxc-wall-thumb #kgxc-preview-viewport {
    position: absolute !important;
    left: 0 !important;
    top: 0 !important;
    transform-origin: top left !important;
    z-index: 4 !important;
    display: block !important;
  }
  .kgxc-mini-stage-wrap {
    position: absolute;
    left: 0; top: 0;
    width: 1920px; height: 1080px;
    transform-origin: top left;
    pointer-events: none;
    overflow: hidden;
  }
  .kgxc-mini-stage-wrap .dom-stage-layer {
    position: absolute; inset: 0; width: 1920px; height: 1080px;
  }
  .kgxc-mini-sub {
    position: absolute; left: 50%; bottom: 82px; transform: translateX(-50%);
    padding: 10px 28px; border-radius: 14px;
    background: rgba(18, 22, 32, 0.84); color: #FAFAFC;
    font-size: 38px; font-weight: 800; white-space: nowrap; z-index: 8;
  }
  .kgxc-wall-card.is-inline-playing {
    border-color: #2563EB;
    box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.35), 0 14px 36px rgba(37, 99, 235, 0.16);
  }
  .kgxc-wall-card.is-inline-playing .kgxc-wall-play-overlay,
  .kgxc-wall-card.is-inline-playing .kgxc-wall-dur,
  .kgxc-wall-card.is-inline-playing .kgxc-mini-stage-wrap {
    display: none !important;
  }
  .kgxc-inline-ctrl {
    display: none; align-items: center; gap: 8px;
    padding: 8px 12px; background: #0F172A; color: #F8FAFC;
    font-size: 12px; font-weight: 700;
  }
  .kgxc-wall-card.is-inline-playing .kgxc-inline-ctrl { display: flex; }
  .kgxc-inline-ctrl input[type="range"] {
    flex: 1; min-width: 60px; accent-color: #38BDF8; cursor: pointer;
  }
  .kgxc-inline-btn {
    border: 1px solid rgba(148, 163, 184, 0.32); background: rgba(30, 41, 59, 0.9);
    color: #F8FAFC; border-radius: 6px; padding: 4px 8px; font-size: 12px; font-weight: 800;
    cursor: pointer; white-space: nowrap;
  }
  .kgxc-inline-btn:hover { background: rgba(51, 65, 85, 0.95); }
  .kgxc-inline-btn.is-accent { background: #2563EB; border-color: #3B82F6; }
  #kgxc-wall-root {
    display: none;
    min-height: 100vh;
    padding: 20px 28px 44px;
    box-sizing: border-box;
    color: #141824;
  }
  body.mode-wall #kgxc-wall-root { display: block; }
  .kgxc-wall-top {
    position: sticky; top: 0; z-index: 50;
    display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap;
    padding: 14px 20px; margin: -20px -28px 22px;
    background: rgba(244, 246, 250, 0.92); backdrop-filter: blur(14px);
    border-bottom: 1px solid rgba(15, 23, 42, 0.08);
  }
  .kgxc-wall-title { font-size: 20px; font-weight: 900; color: #111827; display: flex; align-items: center; gap: 10px; }
  .kgxc-wall-sub { font-size: 13px; font-weight: 700; color: #64748B; }
  .kgxc-wall-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .kgxc-wall-playall {
    border: 0; border-radius: 10px; padding: 9px 18px; cursor: pointer;
    background: #2563EB; color: #FFFFFF; font-size: 14px; font-weight: 800;
    box-shadow: 0 6px 18px rgba(37, 99, 235, 0.28);
  }
  .kgxc-wall-playall:hover { background: #1D4ED8; }
  .kgxc-wall-styles { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .kgxc-wall-style-btn {
    border: 1px solid #CBD5E1; background: #FFFFFF; color: #334155;
    border-radius: 999px; padding: 5px 11px; font-size: 12px; font-weight: 700; cursor: pointer;
  }
  .kgxc-wall-style-btn.is-active { background: #1E293B; color: #FFFFFF; border-color: #1E293B; }
  .kgxc-wall-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(380px, 1fr));
    gap: 22px;
    width: 100%;
  }
  .kgxc-wall-card {
    background: #FFFFFF; border-radius: 16px; overflow: hidden;
    border: 1px solid rgba(15, 23, 42, 0.08);
    box-shadow: 0 6px 20px rgba(15, 23, 42, 0.06);
    display: flex; flex-direction: column;
    transition: transform 0.16s ease, box-shadow 0.16s ease;
    cursor: pointer;
  }
  .kgxc-wall-card:hover {
    transform: translateY(-3px);
    box-shadow: 0 14px 32px rgba(15, 23, 42, 0.12);
  }
  .kgxc-wall-thumb {
    position: relative; width: 100%; aspect-ratio: 16 / 9;
    background: #E2E8F0; overflow: hidden;
  }
  .kgxc-wall-thumb img {
    width: 100%; height: 100%; object-fit: cover; display: block;
  }
  .kgxc-wall-play-overlay {
    position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
    background: rgba(15, 23, 42, 0.14); opacity: 0; transition: opacity 0.15s ease;
  }
  .kgxc-wall-card:hover .kgxc-wall-play-overlay { opacity: 1; }
  .kgxc-wall-play-circle {
    width: 58px; height: 58px; border-radius: 999px;
    background: rgba(37, 99, 235, 0.94); color: #FFFFFF;
    display: flex; align-items: center; justify-content: center;
    font-size: 24px; padding-left: 4px;
    box-shadow: 0 10px 26px rgba(37, 99, 235, 0.45);
  }
  .kgxc-wall-dur {
    position: absolute; right: 10px; bottom: 10px;
    padding: 3px 9px; border-radius: 6px;
    background: rgba(15, 23, 42, 0.78); color: #F8FAFC;
    font-size: 12px; font-weight: 800; font-variant-numeric: tabular-nums;
  }
  .kgxc-wall-idx {
    position: absolute; left: 10px; top: 10px;
    padding: 3px 9px; border-radius: 6px;
    background: rgba(37, 99, 235, 0.90); color: #FFFFFF;
    font-size: 12px; font-weight: 900;
  }
  .kgxc-wall-meta {
    padding: 13px 16px 14px; display: flex; flex-direction: column; gap: 8px;
  }
  .kgxc-wall-card-title {
    font-size: 16px; font-weight: 900; color: #111827; line-height: 1.3;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .kgxc-wall-card-foot {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
  }
  .kgxc-wall-card-id { font-size: 12px; font-weight: 700; color: #64748B; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .kgxc-wall-card-btns { display: flex; gap: 6px; flex-shrink: 0; }
  .kgxc-wall-mini-btn {
    border: 1px solid #CBD5E1; background: #F8FAFC; color: #1E293B;
    border-radius: 8px; padding: 4px 9px; font-size: 12px; font-weight: 800; cursor: pointer;
    white-space: nowrap; flex-shrink: 0;
  }
  .kgxc-wall-mini-btn:hover { background: #E2E8F0; }
  .kgxc-wall-mini-btn.is-primary { background: #EFF6FF; border-color: #93C5FD; color: #1D4ED8; }
  #kgxc-preview-hud {
    position: fixed;
    left: 50%;
    bottom: 18px;
    transform: translateX(-50%);
    width: min(1120px, calc(100vw - 32px));
    padding: 12px 18px 14px;
    border-radius: 18px;
    background: rgba(15, 23, 42, 0.86);
    backdrop-filter: blur(18px);
    -webkit-backdrop-filter: blur(18px);
    border: 1px solid rgba(148, 163, 184, 0.24);
    box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45);
    color: #F8FAFC;
    z-index: 9999;
    user-select: none;
    transition: opacity 0.2s ease, transform 0.2s ease;
  }
  #kgxc-preview-hud.is-hidden {
    opacity: 0;
    pointer-events: none;
    transform: translate(-50%, 16px);
  }
  .kgxc-hud-row {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .kgxc-hud-row + .kgxc-hud-row { margin-top: 9px; }
  .kgxc-btn {
    border: 1px solid rgba(148, 163, 184, 0.28);
    background: rgba(30, 41, 59, 0.82);
    color: #F8FAFC;
    border-radius: 10px;
    padding: 6px 12px;
    font-size: 13px;
    font-weight: 700;
    cursor: pointer;
    line-height: 1.2;
  }
  .kgxc-btn:hover { background: rgba(51, 65, 85, 0.92); }
  .kgxc-btn.is-primary {
    background: #2563EB;
    border-color: #3B82F6;
    min-width: 78px;
  }
  .kgxc-btn.is-active {
    background: rgba(59, 130, 246, 0.28);
    border-color: #60A5FA;
    color: #93C5FD;
  }
  .kgxc-time {
    font-variant-numeric: tabular-nums;
    font-size: 13px;
    font-weight: 700;
    color: #CBD5E1;
    min-width: 118px;
  }
  .kgxc-scrubber-wrap {
    position: relative;
    flex: 1;
    min-width: 220px;
    height: 24px;
    display: flex;
    align-items: center;
  }
  #kgxc-scrubber {
    width: 100%;
    accent-color: #3B82F6;
    cursor: pointer;
    margin: 0;
  }
  .kgxc-chips {
    display: flex;
    align-items: center;
    gap: 6px;
    overflow-x: auto;
    flex: 1;
    padding-bottom: 2px;
  }
  .kgxc-chip {
    border: 1px solid rgba(148, 163, 184, 0.24);
    background: rgba(30, 41, 59, 0.65);
    color: #CBD5E1;
    border-radius: 999px;
    padding: 4px 11px;
    font-size: 12px;
    font-weight: 700;
    white-space: nowrap;
    cursor: pointer;
  }
  .kgxc-chip.is-active {
    background: #3B82F6;
    border-color: #60A5FA;
    color: #FFFFFF;
  }
  .kgxc-badge {
    font-size: 11px;
    font-weight: 800;
    padding: 3px 8px;
    border-radius: 999px;
    background: rgba(52, 211, 153, 0.16);
    color: #34D399;
    border: 1px solid rgba(52, 211, 153, 0.35);
    white-space: nowrap;
  }
  #kgxc-hud-hint {
    position: fixed;
    top: 12px;
    right: 16px;
    z-index: 9998;
    font-size: 12px;
    font-weight: 700;
    color: rgba(203, 213, 225, 0.72);
    background: rgba(15, 23, 42, 0.68);
    padding: 5px 11px;
    border-radius: 999px;
    border: 1px solid rgba(148, 163, 184, 0.2);
    cursor: pointer;
  }
  .kgxc-style-add-btn {
    border: 1px dashed rgba(96, 165, 250, 0.72) !important;
    color: #93C5FD !important;
    background: rgba(37, 99, 235, 0.14) !important;
  }
  .kgxc-style-add-btn:hover { background: rgba(37, 99, 235, 0.28) !important; color: #FFFFFF !important; }
  #kgxc-style-modal-backdrop {
    position: fixed; inset: 0; z-index: 100020; display: none;
    align-items: center; justify-content: center;
    background: rgba(2, 6, 23, 0.72); backdrop-filter: blur(10px);
    font-family: "PingFang SC", "Helvetica Neue", sans-serif;
  }
  #kgxc-style-modal-backdrop.is-open { display: flex; }
  #kgxc-style-modal {
    width: 560px; max-width: calc(100vw - 32px); max-height: calc(100vh - 48px); overflow-y: auto;
    background: #0F172A; color: #F8FAFC; border: 1px solid rgba(148, 163, 184, 0.26);
    border-radius: 18px; padding: 22px 24px; box-shadow: 0 28px 80px rgba(0, 0, 0, 0.65);
  }
  #kgxc-style-modal h3 { font-size: 18px; font-weight: 800; margin: 0 0 6px; }
  #kgxc-style-modal .kgxc-m-sub { font-size: 12px; color: #94A3B8; line-height: 1.5; margin-bottom: 14px; }
  #kgxc-style-modal .kgxc-m-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px 12px; }
  #kgxc-style-modal label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: #CBD5E1; font-weight: 600; }
  #kgxc-style-modal input, #kgxc-style-modal select, #kgxc-style-modal textarea {
    background: #1E293B; color: #F8FAFC; border: 1px solid rgba(148, 163, 184, 0.26);
    border-radius: 8px; padding: 7px 10px; font-size: 13px; font-family: inherit;
  }
  #kgxc-style-modal input[type="color"] { padding: 2px 4px; height: 34px; cursor: pointer; }
  #kgxc-style-modal .kgxc-m-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; justify-content: flex-end; }
  #kgxc-style-modal .kgxc-m-cmd {
    margin-top: 12px; padding: 10px 12px; border-radius: 10px;
    background: rgba(15, 23, 42, 0.9); border: 1px solid rgba(56, 189, 248, 0.28);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: #7DD3FC;
    word-break: break-all; display: none;
  }
</style>
<script id="kgxc-live-preview-boot">
(() => {
  const PREVIEW = ${previewPayloadJson};
  window.__LIVE_PREVIEW__ = true;
  window.__DATA__ = PREVIEW.renderData;

  function boot() {
    // Register local custom styles bundled from ~/.local/share/kgxc-course/styles/
    const LS_KEY = 'kgxc_custom_styles_v1';
    let browserCustomStyles = [];
    try {
      const saved = JSON.parse(localStorage.getItem(LS_KEY) || '[]');
      if (Array.isArray(saved)) browserCustomStyles = saved;
    } catch {}
    const initialCustom = []
      .concat(Array.isArray(PREVIEW.renderData?.customStylePresets) ? PREVIEW.renderData.customStylePresets : [])
      .concat(browserCustomStyles);
    const customMap = new Map();
    initialCustom.forEach(cs => {
      if (cs && cs.id) {
        customMap.set(cs.id, cs);
        if (typeof window.registerCustomStylePreset === 'function') window.registerCustomStylePreset(cs);
      }
    });

    // 1. Wrap stage layers into a responsive 1920x1080 viewport box
    const vp = document.createElement('div');
    vp.id = 'kgxc-preview-viewport';
    const layerIds = ['store-canvas', 'dom-stage', 'dom-stage-in', 'dom-magic-layer', 'chrome-canvas', 'dom-progress-bar'];
    for (const id of layerIds) {
      const node = document.getElementById(id);
      if (node) vp.appendChild(node);
    }
    vp.addEventListener('click', (e) => {
      const target = e.target && e.target.closest ? e.target.closest('[data-seek-t]') : null;
      if (!target) return;
      const tSeek = parseFloat(target.getAttribute('data-seek-t'));
      if (Number.isFinite(tSeek)) seekTo(tSeek);
    });
    document.body.prepend(vp);

    function fitViewport() {
      if (document.body.classList.contains('mode-wall')) return;
      const hudEl = document.getElementById('kgxc-preview-hud');
      const hintEl = document.getElementById('kgxc-hud-hint');
      const hudVisible = Boolean(hudEl && !hudEl.classList.contains('is-hidden') && hudEl.style.display !== 'none');
      if (hudVisible) {
        const topPad = (hintEl && hintEl.style.display !== 'none') ? (hintEl.offsetHeight || 28) + 20 : 12;
        const bottomPad = (hudEl.offsetHeight || 168) + 32;
        const availW = Math.max(320, window.innerWidth - 24);
        const availH = Math.max(180, window.innerHeight - topPad - bottomPad);
        const s = Math.min(availW / 1920, availH / 1080);
        vp.style.transform = 'scale(' + Math.max(0.18, s).toFixed(4) + ')';
        vp.style.marginTop = topPad + 'px';
        vp.style.marginBottom = bottomPad + 'px';
      } else {
        // Full-viewport edge-to-edge 16:9 fill when HUD is hidden
        const s = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
        vp.style.transform = 'scale(' + Math.max(0.18, s).toFixed(4) + ')';
        vp.style.marginTop = '0px';
        vp.style.marginBottom = '0px';
      }
    }

    // 2. Build interactive HUD (auto-hides during playback so full screen stays clean)
    const hint = document.createElement('div');
    hint.id = 'kgxc-hud-hint';
    hint.textContent = '一屏铺满动效预览 · 空格播放 · Esc 返回全景墙 · H 控制条';
    document.body.appendChild(hint);

    const hud = document.createElement('div');
    hud.id = 'kgxc-preview-hud';
    const builtinStyleOptions = Array.isArray(PREVIEW.builtinStyles) && PREVIEW.builtinStyles.length
      ? PREVIEW.builtinStyles
      : [
          { id: 'hand-drawn', label: '手绘素描' },
          { id: 'apple-liquid-glass', label: '液态玻璃' },
          { id: 'editorial-print', label: '纯中文纸刊' },
          { id: 'bold-poster', label: '丝网海报' },
          { id: 'watercolor', label: '水彩插画' },
          { id: 'chalkboard', label: '粉笔黑板' },
          { id: 'ink-wash', label: '宣纸水墨' },
          { id: 'cinema-film', label: '胶片电影' },
        ];
    hud.innerHTML =
      '<div class="kgxc-hud-row">' +
        '<button id="kgxc-back-wall" class="kgxc-btn" title="返回全景分镜墙 (Esc)">⊞ 全景墙</button>' +
        '<button id="kgxc-play" class="kgxc-btn is-primary">▶ 播放</button>' +
        '<button id="kgxc-prev-seg" class="kgxc-btn" title="上一段">⏮</button>' +
        '<button id="kgxc-next-seg" class="kgxc-btn" title="下一段">⏭</button>' +
        '<span id="kgxc-time" class="kgxc-time">00:00.0 / 00:00.0</span>' +
        '<div class="kgxc-scrubber-wrap"><input id="kgxc-scrubber" type="range" min="0" max="1000" value="0" step="1" /></div>' +
        '<button id="kgxc-speed" class="kgxc-btn">1.0×</button>' +
        '<button id="kgxc-loop" class="kgxc-btn" title="单段循环 / 连播切换">🔁 单段循环</button>' +
        '<button id="kgxc-kA" class="kgxc-btn" title="本场开场">S</button>' +
        '<button id="kgxc-kB" class="kgxc-btn" title="本场中段">B</button>' +
        '<button id="kgxc-kC" class="kgxc-btn" title="本场收尾">C</button>' +
        '<span id="kgxc-state-badge" class="kgxc-badge">LIVE</span>' +
      '</div>' +
      '<div class="kgxc-hud-row">' +
        '<div id="kgxc-chips" class="kgxc-chips"></div>' +
      '</div>' +
      '<div class="kgxc-hud-row" style="gap:6px;">' +
        '<span style="font-size:11px;color:#94A3B8;font-weight:700;flex:0 0 auto;">视觉风格</span>' +
        '<div id="kgxc-style-bar" class="kgxc-chips" style="gap:5px;"></div>' +
        '<button id="kgxc-add-style" class="kgxc-chip kgxc-style-add-btn" title="在本机拓展并保存自定义视觉风格">+ 拓展风格</button>' +
      '</div>';
    document.body.appendChild(hud);

    // Build "+ 拓展风格" Local Style Workshop Modal
    const modalBackdrop = document.createElement('div');
    modalBackdrop.id = 'kgxc-style-modal-backdrop';
    const localDirHint = PREVIEW.localStylesDir || '~/.local/share/kgxc-course/styles';
    modalBackdrop.innerHTML =
      '<div id="kgxc-style-modal">' +
        '<h3>本机自定义风格拓展工坊</h3>' +
        '<div class="kgxc-m-sub">选择一种视觉媒介基底并自定义材质配色，可立即在本页实时预览；导出 JSON 保存到本机目录 <code>' + localDirHint + '</code> 后，后续所有课程预览与 MP4 渲染都会自动识别，升级 Skill 也不会丢失。</div>' +
        '<div class="kgxc-m-grid">' +
          '<label>风格标识 (英文/短横线)<input id="kgcs-id" placeholder="如 oil-painting" value="my-custom-style" /></label>' +
          '<label>风格中文名<input id="kgcs-name" placeholder="如 古典油画风" value="自定义风格" /></label>' +
          '<label>视觉媒介基底（继承滤镜与材质）<select id="kgcs-base">' +
            builtinStyleOptions.map(s => '<option value="' + s.id + '">' + s.label + ' (' + s.id + ')</option>').join('') +
          '</select></label>' +
          '<label>标题字体<select id="kgcs-font">' +
            '<option value="">继承默认现代黑体（PingFang SC）</option>' +
            '<option value="&quot;SF Pro Display&quot;, &quot;PingFang SC&quot;, sans-serif">苹果黑体（SF Pro / PingFang）</option>' +
            '<option value="&quot;Songti SC&quot;, &quot;STSong&quot;, serif">经典宋体（出版/国风可选）</option>' +
          '</select></label>' +
          '<label>画布底色<input id="kgcs-canvas" type="color" value="#F6EFE2" /></label>' +
          '<label>卡片表面色<input id="kgcs-surface" type="color" value="#FFFDF8" /></label>' +
          '<label>主文字墨色<input id="kgcs-ink" type="color" value="#1F1B16" /></label>' +
          '<label>核心强调色<input id="kgcs-accent" type="color" value="#A82A2A" /></label>' +
        '</div>' +
        '<label style="margin-top:10px;">可选：自定义 CSS 扩展（可叠加特殊边框/颗粒/渐变）<textarea id="kgcs-css" rows="3" placeholder="例如：.dom-stage-layer[data-style-preset=&quot;oil-painting&quot;] .wm-node-card { border-width: 2px; }"></textarea></label>' +
        '<div id="kgcs-cmd" class="kgxc-m-cmd"></div>' +
        '<div class="kgxc-m-actions">' +
          '<button id="kgcs-close" class="kgxc-btn">关闭</button>' +
          '<button id="kgcs-apply" class="kgxc-btn is-primary">立即预览并暂存</button>' +
          '<button id="kgcs-export" class="kgxc-btn" style="background:#0F766E;color:#fff;border-color:#14B8A6;">导出保存到本机 (.json)</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(modalBackdrop);

    const playBtn = document.getElementById('kgxc-play');
    const timeEl = document.getElementById('kgxc-time');
    const scrubber = document.getElementById('kgxc-scrubber');
    const speedBtn = document.getElementById('kgxc-speed');
    const badgeEl = document.getElementById('kgxc-state-badge');
    const chipsEl = document.getElementById('kgxc-chips');

    const totalDur = Math.max(0.1, Number(PREVIEW.renderData.totalDuration) || 1);
    const fps = PREVIEW.fps || 30;
    const segments = PREVIEW.segments || [];
    const bridges = PREVIEW.bridges || [];
    const totalFrames = Math.max(1, Math.round(totalDur * fps));
    const audioOffset = Math.max(0, Number(PREVIEW.audioOffset) || 0);

    // Synced audio with metadata-ready seek queue (prevents audio starting at 0.0s before loadedmetadata)
    let audio = null;
    let pendingAudioSeek = null;
    function syncAudioClock(sceneSec, shouldPlay) {
      if (!audio) return;
      const target = Math.max(0, audioOffset + Math.max(0, Math.min(totalDur - 0.001, sceneSec)));
      pendingAudioSeek = target;
      if (audio.readyState >= 1) {
        try {
          if (Math.abs((audio.currentTime || 0) - target) > 0.03) {
            audio.currentTime = target;
          }
          pendingAudioSeek = null;
        } catch {}
      }
      if (shouldPlay && audio.paused) {
        try { audio.play().catch(() => {}); } catch {}
      }
    }
    if (PREVIEW.audioSrc) {
      audio = new Audio(PREVIEW.audioSrc);
      audio.preload = 'auto';
      const flushPendingSeek = () => {
        if (pendingAudioSeek !== null && audio.readyState >= 1) {
          const target = pendingAudioSeek;
          pendingAudioSeek = null;
          try { audio.currentTime = target; } catch {}
          if (playing && audio.paused) {
            try { audio.play().catch(() => {}); } catch {}
          }
        }
      };
      audio.addEventListener('loadedmetadata', flushPendingSeek);
      audio.addEventListener('canplay', flushPendingSeek);
      audio.addEventListener('seeked', () => { pendingAudioSeek = null; });
    }

    const chipButtons = segments.map((seg, idx) => {
      const btn = document.createElement('button');
      btn.className = 'kgxc-chip';
      btn.textContent = (idx + 1) + '. ' + seg.scene_id;
      btn.addEventListener('click', () => seekTo(seg.startFrame / fps + 0.01));
      chipsEl.appendChild(btn);
      return { seg, btn };
    });

    const speeds = [0.5, 1.0, 1.5];
    let speedIdx = 1;
    let playing = false;
    let loopSegment = segments.length <= 1;
    let hudAutoHideTimer = null;
    let curT = 0;
    let lastRaf = 0;
    let lastRenderedKey = '';
    const loopBtn = document.getElementById('kgxc-loop');
    const backWallBtn = document.getElementById('kgxc-back-wall');
    if (loopBtn) loopBtn.classList.toggle('is-primary', loopSegment);

    // 2.5 Build Storyboard Gallery Wall (live style-reactive DOM cards + inline mini-player + optional fullscreen)
    const wallMeta = PREVIEW.sceneCards || [];
    const hasWall = segments.length > 1 && PREVIEW.defaultView === 'wall';
    const wallRoot = document.createElement('div');
    wallRoot.id = 'kgxc-wall-root';
    document.body.appendChild(wallRoot);

    let inlineIdx = -1;

    function fitWallMiniStages() {
      wallRoot.querySelectorAll('.kgxc-wall-thumb').forEach(thumb => {
        const w = thumb.clientWidth || 380;
        const sc = (w / 1920).toFixed(5);
        const wrap = thumb.querySelector('.kgxc-mini-stage-wrap');
        if (wrap) wrap.style.transform = 'scale(' + sc + ')';
        if (thumb.contains(vp)) {
          vp.style.transform = 'scale(' + sc + ')';
          vp.style.marginTop = '0px';
          vp.style.marginBottom = '0px';
        }
      });
    }

    function detachInlinePlayer() {
      if (inlineIdx >= 0) {
        const prevCard = wallRoot.querySelector('.kgxc-wall-card[data-widx="' + inlineIdx + '"]');
        if (prevCard) prevCard.classList.remove('is-inline-playing');
      }
      inlineIdx = -1;
      if (vp.parentNode !== document.body) {
        document.body.prepend(vp);
      }
    }

    function openInlineAt(idx, autoPlay) {
      const seg = segments[idx];
      if (!seg) return;
      if (inlineIdx === idx) {
        setPlaying(!playing);
        return;
      }
      detachInlinePlayer();
      document.body.classList.add('mode-wall');
      const card = wallRoot.querySelector('.kgxc-wall-card[data-widx="' + idx + '"]');
      const thumb = card ? card.querySelector('.kgxc-wall-thumb') : null;
      if (!card || !thumb) {
        openPlayerAt(seg.startFrame / fps + 0.01, true, autoPlay);
        return;
      }
      inlineIdx = idx;
      card.classList.add('is-inline-playing');
      thumb.appendChild(vp);
      loopSegment = true;
      if (loopBtn) loopBtn.classList.toggle('is-primary', true);
      fitWallMiniStages();
      lastRenderedKey = '';
      seekTo(seg.startFrame / fps + 0.01);
      if (autoPlay !== false) setPlaying(true);
    }

    function openPlayerAt(tSec, soloLoop, autoPlay) {
      detachInlinePlayer();
      document.body.classList.remove('mode-wall');
      loopSegment = Boolean(soloLoop);
      if (loopBtn) loopBtn.classList.toggle('is-primary', loopSegment);
      fitViewport();
      lastRenderedKey = '';
      seekTo(tSec);
      if (autoPlay) setPlaying(true);
    }

    function openWallView() {
      setPlaying(false);
      detachInlinePlayer();
      document.body.classList.add('mode-wall');
      requestAnimationFrame(() => {
        fitWallMiniStages();
      });
    }

    function refreshWallThumbnails() {
      if (!segments.length || !wallRoot.children.length) return;
      const wasPlaying = playing;
      const savedIdx = inlineIdx;
      const savedT = curT;
      const domStageEl = document.getElementById('dom-stage');
      const domProgEl = document.getElementById('dom-progress-bar');
      if (!domStageEl) return;

      const subsArr = (window.__DATA__ && window.__DATA__.subs) || [];
      const findSub = (sec) => {
        for (let k = 0; k < subsArr.length; k++) {
          if (sec >= subsArr[k].start && sec <= subsArr[k].end) return subsArr[k].text;
        }
        return '';
      };

      for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        const sStart = seg.startFrame / fps;
        const sDur = Math.max(0.2, (seg.endFrame - seg.startFrame) / fps);
        const snapT = sStart + sDur * 0.86;
        const snapF = Math.max(0, Math.min(totalFrames - 1, Math.floor(snapT * fps)));
        try {
          window.renderFrame(snapF, snapT, window.__DATA__, { skipAudit: true });
        } catch {}
        const wrap = wallRoot.querySelector('.kgxc-wall-card[data-widx="' + i + '"] .kgxc-mini-stage-wrap');
        if (!wrap) continue;
        const stageClone = domStageEl.cloneNode(true);
        stageClone.removeAttribute('id');
        stageClone.style.display = 'flex';
        wrap.innerHTML = '';
        wrap.appendChild(stageClone);
        if (domProgEl && domProgEl.innerHTML) {
          const progClone = domProgEl.cloneNode(true);
          progClone.removeAttribute('id');
          progClone.style.display = 'block';
          progClone.style.position = 'absolute';
          progClone.style.left = '48px';
          progClone.style.right = '48px';
          progClone.style.bottom = '12px';
          progClone.style.height = '44px';
          progClone.style.zIndex = '6';
          wrap.appendChild(progClone);
        }
        const subTxt = findSub(snapT);
        if (subTxt) {
          const sb = document.createElement('div');
          sb.className = 'kgxc-mini-sub';
          sb.textContent = subTxt;
          wrap.appendChild(sb);
        }
      }
      fitWallMiniStages();
      lastRenderedKey = '';
      if (savedIdx >= 0 || !document.body.classList.contains('mode-wall')) {
        paintAt(savedT);
        if (wasPlaying) setPlaying(true);
      }
    }

    if (backWallBtn) {
      if (segments.length <= 1) backWallBtn.style.display = 'none';
      backWallBtn.addEventListener('click', openWallView);
    }

    function renderWall() {
      const epTitle = (window.__DATA__?.epMeta?.ep_label || '课程场景全景预览墙');
      const epSub = (window.__DATA__?.epMeta?.short_title || '') + ' · 共 ' + segments.length + ' 个独立片段 · 点击卡片原地小窗播放，也可点击全屏或从头连播';
      const styleBtnsHtml = builtinStyleOptions.map(s =>
        '<button class="kgxc-wall-style-btn' + (s.id === currentStyleId ? ' is-active' : '') + '" data-wstyle="' + s.id + '">' + s.label + '</button>'
      ).join('');
      const cardsHtml = segments.map((seg, idx) => {
        const meta = wallMeta.find(m => m.scene_id === seg.scene_id) || {};
        const dur = ((seg.endFrame - seg.startFrame) / fps).toFixed(1);
        const title = meta.title || seg.scene_id;
        return '<div class="kgxc-wall-card" data-widx="' + idx + '">' +
          '<div class="kgxc-wall-thumb">' +
            '<div class="kgxc-mini-stage-wrap"></div>' +
            '<span class="kgxc-wall-idx">' + String(idx + 1).padStart(2, '0') + '</span>' +
            '<span class="kgxc-wall-dur">' + dur + 's</span>' +
            '<div class="kgxc-wall-play-overlay"><div class="kgxc-wall-play-circle">▶</div></div>' +
          '</div>' +
          '<div class="kgxc-inline-ctrl" data-ctrl-idx="' + idx + '">' +
            '<button class="kgxc-inline-btn is-accent" data-in-toggle="' + idx + '">⏸</button>' +
            '<input type="range" min="0" max="1000" value="0" step="1" data-in-scrub="' + idx + '" />' +
            '<span data-in-time="' + idx + '" style="font-variant-numeric:tabular-nums;">0.0s</span>' +
            '<button class="kgxc-inline-btn" data-in-full="' + idx + '" title="放大到全屏播放">⛶ 全屏</button>' +
            '<button class="kgxc-inline-btn" data-in-close="' + idx + '" title="关闭小窗">✕</button>' +
          '</div>' +
          '<div class="kgxc-wall-meta">' +
            '<div class="kgxc-wall-card-title" title="' + title + '">' + title + '</div>' +
            '<div class="kgxc-wall-card-foot">' +
              '<span class="kgxc-wall-card-id">' + seg.scene_id + (meta.chapter ? ' · ' + meta.chapter : '') + '</span>' +
              '<div class="kgxc-wall-card-btns">' +
                '<button class="kgxc-wall-mini-btn is-primary" data-play-solo="' + idx + '">▶ 小窗播</button>' +
                '<button class="kgxc-wall-mini-btn" data-play-full="' + idx + '">⛶ 全屏</button>' +
                '<button class="kgxc-wall-mini-btn" data-play-from="' + idx + '">⏭ 连播</button>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>';
      }).join('');
      wallRoot.innerHTML =
        '<div class="kgxc-wall-top">' +
          '<div><div class="kgxc-wall-title">' + epTitle + '</div><div class="kgxc-wall-sub">' + epSub + '</div></div>' +
          '<div class="kgxc-wall-actions">' +
            '<div class="kgxc-wall-styles">' + styleBtnsHtml + '</div>' +
            '<button id="kgxc-wall-playall" class="kgxc-wall-playall">▶ 从头连播全篇</button>' +
          '</div>' +
        '</div>' +
        '<div class="kgxc-wall-grid">' + cardsHtml + '</div>';

      const playAllBtn = document.getElementById('kgxc-wall-playall');
      if (playAllBtn) playAllBtn.addEventListener('click', () => openPlayerAt(0.01, false, true));
      wallRoot.querySelectorAll('[data-wstyle]').forEach(b => {
        b.addEventListener('click', (ev) => {
          ev.stopPropagation();
          setStyle(b.getAttribute('data-wstyle'));
        });
      });
      wallRoot.querySelectorAll('.kgxc-wall-card').forEach(card => {
        card.addEventListener('click', () => {
          const i = parseInt(card.getAttribute('data-widx'), 10) || 0;
          openInlineAt(i, true);
        });
      });
      wallRoot.querySelectorAll('[data-play-solo]').forEach(btn => {
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const i = parseInt(btn.getAttribute('data-play-solo'), 10) || 0;
          openInlineAt(i, true);
        });
      });
      wallRoot.querySelectorAll('[data-play-full]').forEach(btn => {
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const i = parseInt(btn.getAttribute('data-play-full'), 10) || 0;
          openPlayerAt(segments[i].startFrame / fps + 0.01, true, true);
        });
      });
      wallRoot.querySelectorAll('[data-play-from]').forEach(btn => {
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const i = parseInt(btn.getAttribute('data-play-from'), 10) || 0;
          openPlayerAt(segments[i].startFrame / fps + 0.01, false, true);
        });
      });
      wallRoot.querySelectorAll('.kgxc-inline-ctrl').forEach(ctrl => {
        ctrl.addEventListener('click', ev => ev.stopPropagation());
      });
      wallRoot.querySelectorAll('[data-in-toggle]').forEach(btn => {
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          setPlaying(!playing);
        });
      });
      wallRoot.querySelectorAll('[data-in-scrub]').forEach(inp => {
        inp.addEventListener('input', (ev) => {
          ev.stopPropagation();
          const i = parseInt(inp.getAttribute('data-in-scrub'), 10) || 0;
          const sg = segments[i];
          if (!sg) return;
          const s0 = sg.startFrame / fps, sDur = Math.max(0.1, (sg.endFrame - sg.startFrame) / fps);
          seekTo(s0 + (Number(inp.value) / 1000) * sDur);
        });
      });
      wallRoot.querySelectorAll('[data-in-full]').forEach(btn => {
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          openPlayerAt(curT, true, true);
        });
      });
      wallRoot.querySelectorAll('[data-in-close]').forEach(btn => {
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          setPlaying(false);
          detachInlinePlayer();
        });
      });
    }

    function scheduleHudHide() {
      if (hudAutoHideTimer) clearTimeout(hudAutoHideTimer);
      if (!playing) return;
      hudAutoHideTimer = setTimeout(() => {
        if (playing && !hud.matches(':hover')) {
          hud.classList.add('is-hidden');
          hint.style.opacity = '0.35';
          fitViewport();
        }
      }, 2200);
    }
    function revealHud() {
      hud.classList.remove('is-hidden');
      hint.style.opacity = '1';
      fitViewport();
      scheduleHudHide();
    }
    window.addEventListener('mousemove', (e) => {
      if (e.clientY >= window.innerHeight - 170) revealHud();
    });

    function fmt(sec) {
      const s = Math.max(0, sec);
      const m = Math.floor(s / 60);
      const r = (s % 60).toFixed(1).padStart(4, '0');
      return String(m).padStart(2, '0') + ':' + r;
    }

    function findBridge(frameIdx) {
      for (let i = 0; i < bridges.length; i++) {
        const br = bridges[i];
        if (frameIdx >= br.startFrame && frameIdx < br.endFrame) return br;
      }
      return null;
    }

    function activeSegment(frameIdx) {
      for (let i = 0; i < segments.length; i++) {
        const sg = segments[i];
        if (frameIdx >= sg.startFrame && frameIdx < sg.endFrame) return sg;
      }
      return segments[segments.length - 1] || null;
    }

    function paintAt(t) {
      const clampedT = Math.max(0, Math.min(totalDur - 0.001, t));
      const frameIdx = Math.max(0, Math.min(totalFrames - 1, Math.floor(clampedT * fps)));
      const key = frameIdx + '@' + clampedT.toFixed(3);
      if (key !== lastRenderedKey) {
        lastRenderedKey = key;
        const br = findBridge(frameIdx);
        if (br && typeof window.renderDomBridge === 'function') {
          const DS = window.DirectorStage;
          const p = DS && typeof DS.bridgeProgress === 'function'
            ? DS.bridgeProgress(frameIdx, br)
            : (frameIdx - br.startFrame + 1) / (br.frameCount + 1);
          window.renderDomBridge(frameIdx, clampedT, br, p, fps, window.__DATA__);
          badgeEl.textContent = '转场: ' + (br.spec?.type || 'bridge');
        } else {
          window.renderFrame(frameIdx, clampedT, window.__DATA__, { skipAudit: true });
          const sg = activeSegment(frameIdx);
          badgeEl.textContent = sg ? sg.scene_id : 'LIVE';
        }
        if (window.WebMotion && typeof window.WebMotion.syncMediaElements === 'function') {
          window.WebMotion.syncMediaElements(vp);
        }
      }
      timeEl.textContent = fmt(clampedT) + ' / ' + fmt(totalDur);
      scrubber.value = String(Math.round((clampedT / totalDur) * 1000));
      const sg = activeSegment(frameIdx);
      chipButtons.forEach(item => {
        item.btn.classList.toggle('is-active', Boolean(sg && item.seg.scene_id === sg.scene_id));
      });
      if (inlineIdx >= 0 && segments[inlineIdx]) {
        const isg = segments[inlineIdx];
        const s0 = isg.startFrame / fps;
        const sDur = Math.max(0.1, (isg.endFrame - isg.startFrame) / fps);
        const rel = Math.max(0, Math.min(sDur, clampedT - s0));
        const inScrub = wallRoot.querySelector('[data-in-scrub="' + inlineIdx + '"]');
        const inTime = wallRoot.querySelector('[data-in-time="' + inlineIdx + '"]');
        if (inScrub) inScrub.value = String(Math.round((rel / sDur) * 1000));
        if (inTime) inTime.textContent = rel.toFixed(1) + 's / ' + sDur.toFixed(1) + 's';
      }
    }

    function seekTo(t) {
      curT = Math.max(0, Math.min(totalDur - 0.001, t));
      if (audio) syncAudioClock(curT, false);
      paintAt(curT);
    }

    function setPlaying(next) {
      playing = next;
      playBtn.textContent = playing ? '⏸ 暂停' : '▶ 播放';
      if (inlineIdx >= 0) {
        const inToggle = wallRoot.querySelector('[data-in-toggle="' + inlineIdx + '"]');
        if (inToggle) inToggle.textContent = playing ? '⏸' : '▶';
      }
      if (audio) {
        audio.playbackRate = speeds[speedIdx];
        if (playing) {
          syncAudioClock(curT, true);
        } else {
          try { audio.pause(); } catch {}
        }
      }
      if (playing) {
        lastRaf = performance.now();
        scheduleHudHide();
        requestAnimationFrame(tick);
      } else {
        revealHud();
      }
    }

    function tick(now) {
      if (!playing) return;
      const dt = Math.min(0.1, (now - lastRaf) / 1000) * speeds[speedIdx];
      lastRaf = now;
      const curSegBefore = activeSegment(Math.floor(curT * fps));
      if (audio && !audio.paused && !audio.seeking && pendingAudioSeek === null && audio.readyState >= 2 && Number.isFinite(audio.currentTime)) {
        curT = Math.max(0, audio.currentTime - audioOffset);
      } else {
        curT += dt;
      }
      if (loopSegment && curSegBefore && curT >= (curSegBefore.endFrame / fps) - 0.02) {
        curT = curSegBefore.startFrame / fps + 0.01;
        if (audio) syncAudioClock(curT, true);
      } else if (curT >= totalDur - 0.01) {
        curT = 0;
        if (audio) syncAudioClock(0, true);
      }
      paintAt(curT);
      requestAnimationFrame(tick);
    }

    playBtn.addEventListener('click', () => setPlaying(!playing));
    const stepSegment = (delta) => {
      if (!segments.length) return;
      const curSeg = activeSegment(Math.floor(curT * fps));
      const idx = curSeg ? segments.findIndex(s => s.scene_id === curSeg.scene_id) : 0;
      const nextIdx = (idx + delta + segments.length) % segments.length;
      seekTo(segments[nextIdx].startFrame / fps + 0.01);
    };
    const prevSegBtn = document.getElementById('kgxc-prev-seg');
    const nextSegBtn = document.getElementById('kgxc-next-seg');
    if (prevSegBtn) prevSegBtn.addEventListener('click', () => stepSegment(-1));
    if (nextSegBtn) nextSegBtn.addEventListener('click', () => stepSegment(1));
    if (loopBtn) {
      loopBtn.addEventListener('click', () => {
        loopSegment = !loopSegment;
        loopBtn.classList.toggle('is-primary', loopSegment);
      });
    }
    scrubber.addEventListener('input', () => {
      const nextT = (Number(scrubber.value) / 1000) * totalDur;
      seekTo(nextT);
    });
    speedBtn.addEventListener('click', () => {
      speedIdx = (speedIdx + 1) % speeds.length;
      speedBtn.textContent = speeds[speedIdx].toFixed(1) + '×';
      if (audio) audio.playbackRate = speeds[speedIdx];
    });
    const jumpFrac = frac => {
      const sg = activeSegment(Math.floor(curT * fps));
      if (!sg) return;
      const sStart = sg.startFrame / fps;
      const sDur = (sg.endFrame - sg.startFrame) / fps;
      seekTo(sStart + sDur * frac);
    };
    document.getElementById('kgxc-kA').addEventListener('click', () => jumpFrac(0.12));
    document.getElementById('kgxc-kB').addEventListener('click', () => jumpFrac(0.52));
    document.getElementById('kgxc-kC').addEventListener('click', () => jumpFrac(0.88));
    hint.addEventListener('click', () => {
      hud.classList.toggle('is-hidden');
      fitViewport();
    });

    window.addEventListener('keydown', e => {
      if (e.code === 'Escape' && segments.length > 1) { openWallView(); return; }
      if (document.body.classList.contains('mode-wall')) return;
      if (e.code === 'Space') { e.preventDefault(); setPlaying(!playing); }
      else if (e.code === 'ArrowRight') { e.preventDefault(); setPlaying(false); seekTo(curT + 1 / fps); }
      else if (e.code === 'ArrowLeft') { e.preventDefault(); setPlaying(false); seekTo(curT - 1 / fps); }
      else if (e.key === '[') { e.preventDefault(); stepSegment(-1); }
      else if (e.key === ']') { e.preventDefault(); stepSegment(1); }
      else if (e.key === 'h' || e.key === 'H') { hud.classList.toggle('is-hidden'); fitViewport(); }
    });
    const styleBarEl = document.getElementById('kgxc-style-bar');
    let currentStyleId = (window.__DATA__?.epMeta?.style_preset) || 'editorial-print';

    function renderStyleBar() {
      const allOpts = builtinStyleOptions.concat(
        Array.from(customMap.values()).map(cs => ({ id: cs.id, label: '★ ' + (cs.short_name || cs.name || cs.id) }))
      );
      styleBarEl.innerHTML = allOpts.map(s =>
        '<button class="kgxc-chip kgxc-style-btn' + (s.id === currentStyleId ? ' is-active' : '') + '" data-style-id="' + s.id + '">' + s.label + '</button>'
      ).join('');
      Array.from(styleBarEl.querySelectorAll('.kgxc-style-btn')).forEach(b => {
        b.addEventListener('click', () => setStyle(b.getAttribute('data-style-id')));
      });
    }
    function syncStyleBtns(activeId) {
      currentStyleId = activeId;
      Array.from(styleBarEl.querySelectorAll('.kgxc-style-btn')).forEach(b => {
        b.classList.toggle('is-active', b.getAttribute('data-style-id') === activeId);
      });
      Array.from(wallRoot.querySelectorAll('[data-wstyle]')).forEach(b => {
        b.classList.toggle('is-active', b.getAttribute('data-wstyle') === activeId);
      });
    }
    function setStyle(styleId) {
      if (!styleId) return;
      window.__STYLE_PRESET_OVERRIDE__ = styleId;
      if (window.__DATA__ && window.__DATA__.epMeta) {
        window.__DATA__.epMeta.style_preset = styleId;
      }
      if (typeof window.applyStylePreset === 'function') window.applyStylePreset(styleId);
      syncStyleBtns(styleId);
      if (segments.length > 1 && wallRoot.children.length) {
        refreshWallThumbnails();
      }
      lastRenderedKey = '';
      paintAt(curT);
    }
    renderStyleBar();

    // "+ 拓展风格" Modal handlers
    const addStyleBtn = document.getElementById('kgxc-add-style');
    const closeModalBtn = document.getElementById('kgcs-close');
    const applyCustomBtn = document.getElementById('kgcs-apply');
    const exportCustomBtn = document.getElementById('kgcs-export');
    const cmdBox = document.getElementById('kgcs-cmd');

    function readModalSpec() {
      const rawId = (document.getElementById('kgcs-id').value || 'custom-style').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'custom-style';
      const name = (document.getElementById('kgcs-name').value || rawId).trim();
      const base = document.getElementById('kgcs-base').value || 'editorial-print';
      const fontDisplay = document.getElementById('kgcs-font').value || undefined;
      const canvas = document.getElementById('kgcs-canvas').value || '#F6EFE2';
      const surface = document.getElementById('kgcs-surface').value || '#FFFDF8';
      const ink = document.getElementById('kgcs-ink').value || '#1F1B16';
      const accent = document.getElementById('kgcs-accent').value || '#A82A2A';
      const css = document.getElementById('kgcs-css').value || '';
      return {
        schema: 'kgxc-custom-style/1',
        id: rawId,
        name,
        short_name: name.slice(0, 6),
        base,
        medium: '用户本机拓展视觉风格（基于 ' + base + '）',
        accent,
        fontDisplay,
        light: { canvas, surface, ink, stage_bg: canvas },
        css,
        created_at: new Date().toISOString(),
      };
    }
    function persistAndApplyCustom(spec) {
      customMap.set(spec.id, spec);
      if (typeof window.registerCustomStylePreset === 'function') window.registerCustomStylePreset(spec);
      try {
        const list = Array.from(customMap.values()).filter(x => !x._source_file);
        localStorage.setItem(LS_KEY, JSON.stringify(list));
      } catch {}
      renderStyleBar();
      setStyle(spec.id);
    }
    addStyleBtn.addEventListener('click', () => {
      setPlaying(false);
      modalBackdrop.classList.add('is-open');
    });
    closeModalBtn.addEventListener('click', () => modalBackdrop.classList.remove('is-open'));
    modalBackdrop.addEventListener('click', e => { if (e.target === modalBackdrop) modalBackdrop.classList.remove('is-open'); });
    applyCustomBtn.addEventListener('click', () => {
      const spec = readModalSpec();
      persistAndApplyCustom(spec);
      modalBackdrop.classList.remove('is-open');
    });
    exportCustomBtn.addEventListener('click', () => {
      const spec = readModalSpec();
      persistAndApplyCustom(spec);
      const blob = new Blob([JSON.stringify(spec, null, 2) + '\\n'], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = spec.id + '.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      cmdBox.style.display = 'block';
      cmdBox.textContent = '已下载 ' + spec.id + '.json！保存到本机永久风格库（任选其一）：\\n1) 直接拖入目录：' + localDirHint + '\\n2) 终端导入：node "' + (PREVIEW.manageStylesScript || 'scripts/manage_styles.mjs') + '" import ~/Downloads/' + spec.id + '.json';
    });

    window.__PREVIEW_API__ = {
      seekTo,
      setStyle,
      registerCustomStyle(spec) { persistAndApplyCustom(spec); },
      setHudVisible(vis) {
        if (!vis) {
          detachInlinePlayer();
          document.body.classList.remove('mode-wall');
        }
        hud.classList.toggle('is-hidden', !vis);
        hud.style.display = vis ? '' : 'none';
        hint.style.display = vis ? '' : 'none';
        if (!vis) {
          vp.style.transition = 'none';
          vp.style.transform = 'none';
          vp.style.marginTop = '0px';
          vp.style.marginBottom = '0px';
          vp.style.borderRadius = '0px';
          vp.style.boxShadow = 'none';
        } else {
          vp.style.transition = '';
          fitViewport();
        }
      },
      openWall: openWallView,
      openPlayer: openPlayerAt,
      openInline: openInlineAt,
      segments,
      bridges,
      sourceAudit: PREVIEW.sourceAudit || null,
      fps,
      totalDur,
    };

    window.addEventListener('resize', () => {
      if (document.body.classList.contains('mode-wall')) fitWallMiniStages();
      else fitViewport();
    });
    if (segments.length > 1) {
      renderWall();
      if (hasWall) {
        document.body.classList.add('mode-wall');
      } else {
        fitViewport();
        requestAnimationFrame(fitViewport);
      }
      refreshWallThumbnails();
    } else {
      fitViewport();
      requestAnimationFrame(fitViewport);
      paintAt(0.2);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
</script>`;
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

const ROLE_PREFIX_RE_JS = /^(?:(?:旁白|讲师|主播|主持人|老师|店长|黑衣店长|店员|蓝衣店员|导购|销售|顾问|客服|顾客|客户|老板|采购|行政|财务|经理|主管|员工|新人|学员|路人|[甲乙丙丁AB]|小[\u4e00-\u9fff]|[\u4e00-\u9fff]{1,2}(?:工|总|姐|哥|叔|姨|经理|主管|店长|店员|老师|先生|女士|同学))(?:[（(][^）)]{1,14}[）)])?|[\u4e00-\u9fffA-Za-z0-9]{1,6}[（(][^）)]{1,14}[）)])\s*[：:]\s*/;

export function detectRolePrefixJs(text) {
  const m = String(text || '').trim().match(ROLE_PREFIX_RE_JS);
  return m ? m[0].trim() : null;
}

export function stripRolePrefixJs(text) {
  return String(text || '').trim().replace(ROLE_PREFIX_RE_JS, '').trim();
}

function formatCaptionChunkJs(text) {
  let s = stripRolePrefixJs(text);
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i], prev = i > 0 ? s[i - 1] : '', next = i + 1 < s.length ? s[i + 1] : '';
    if (ch === '%' || ch === '+') { out += ch; continue; }
    if ((ch === '.' || ch === ',') && /\d/.test(prev) && /\d/.test(next)) { out += ch; continue; }
    if (ch === '-' && /[A-Za-z0-9]/.test(prev) && /[A-Za-z0-9]/.test(next)) { out += ch; continue; }
    if (/[，、；：—–\/]/.test(ch)) { out += ' '; continue; }
    if (/[。！？!?"“”'‘’《》【】（）()\[\]]/.test(ch)) { out += /[。！？!?]/.test(ch) ? ' ' : ''; continue; }
    out += ch;
  }
  out = out.replace(/\s+/g, ' ').trim();
  out = out.replace(/([0-9%A-Za-z+])([\u4e00-\u9fff])/g, '$1 $2');
  out = out.replace(/([\u4e00-\u9fff])([0-9A-Za-z])/g, '$1 $2');
  return out.replace(/\s+/g, ' ').trim();
}

function visualEmLenJs(s) {
  let w = 0;
  for (const ch of String(s || '').replace(/\s+/g, '')) w += ch.charCodeAt(0) > 127 ? 1 : 0.55;
  return w;
}

function splitCaptionClauseJs(clause, maxEm = 16) {
  if (visualEmLenJs(clause) <= maxEm) return [clause];
  const tokens = clause.split(' ').filter(Boolean);
  if (tokens.length >= 2) {
    const total = tokens.reduce((a, t) => a + visualEmLenJs(t), 0);
    let acc = 0, bestIdx = 1, bestDiff = 999;
    for (let i = 1; i < tokens.length; i++) {
      acc += visualEmLenJs(tokens[i - 1]);
      const diff = Math.abs(acc - total / 2);
      if (diff < bestDiff) { bestDiff = diff; bestIdx = i; }
    }
    const left = tokens.slice(0, bestIdx).join(' ').trim();
    const right = tokens.slice(bestIdx).join(' ').trim();
    if (left && right) return [...splitCaptionClauseJs(left, maxEm), ...splitCaptionClauseJs(right, maxEm)];
  }
  const mid = Math.floor(clause.length / 2);
  for (let d = 0; d <= Math.max(2, Math.floor(clause.length / 3)); d++) {
    for (const pos of [mid + d, mid - d]) {
      if (pos >= 4 && pos <= clause.length - 4 && /[和与或但就再并把给向在的了]/.test(clause[pos - 1])) {
        return [clause.slice(0, pos).trim(), clause.slice(pos).trim()];
      }
    }
  }
  return [clause];
}

function splitCaptionsForBeatJs(text, start, duration, maxEm = 16) {
  const rawParts = String(text || '').trim().split(/(?<=[，。！？；：——])/).map(s => s.trim()).filter(Boolean);
  const cleanParts = [];
  for (const p of rawParts) {
    const cp = formatCaptionChunkJs(p);
    if (cp) cleanParts.push(...splitCaptionClauseJs(cp, maxEm));
  }
  const chunks = [];
  for (const cp of cleanParts) {
    if (chunks.length && (visualEmLenJs(chunks[chunks.length - 1]) <= 4 || visualEmLenJs(cp) <= 4) && (visualEmLenJs(chunks[chunks.length - 1]) + visualEmLenJs(cp) <= 15)) {
      chunks[chunks.length - 1] = `${chunks[chunks.length - 1]}  ${cp}`;
    } else {
      chunks.push(cp);
    }
  }
  while (chunks.length > 1) {
    const totalW = chunks.reduce((a, c) => a + Math.max(1, visualEmLenJs(c)), 0) || 1;
    const spans = chunks.map(c => duration * (Math.max(1, visualEmLenJs(c)) / totalW));
    let minI = 0;
    for (let i = 1; i < spans.length; i++) if (spans[i] < spans[minI]) minI = i;
    if (spans[minI] >= 0.62) break;
    const cands = [];
    if (minI > 0) cands.push([minI - 1, visualEmLenJs(chunks[minI - 1]) + visualEmLenJs(chunks[minI])]);
    if (minI + 1 < chunks.length) cands.push([minI, visualEmLenJs(chunks[minI]) + visualEmLenJs(chunks[minI + 1])]);
    cands.sort((a, b) => a[1] - b[1]);
    if (cands[0][1] > 18.5) break;
    const pos = cands[0][0];
    chunks.splice(pos, 2, `${chunks[pos]}  ${chunks[pos + 1]}`);
  }
  const finalChunks = chunks.length ? chunks : [formatCaptionChunkJs(text)].filter(Boolean);
  const totalW = finalChunks.reduce((a, c) => a + Math.max(1, visualEmLenJs(c)), 0) || 1;
  let cur = start;
  return finalChunks.map(c => {
    const sp = duration * (Math.max(1, visualEmLenJs(c)) / totalW);
    const cue = { start: Number(cur.toFixed(3)), end: Number((cur + sp).toFixed(3)), text: c };
    cur += sp;
    return cue;
  });
}

function synthesizeEstimatedTimelineFromLines(rawLines, filterScenes = null) {
  const allowSet = Array.isArray(filterScenes) && filterScenes.length ? new Set(filterScenes) : null;
  const rows = (Array.isArray(rawLines) ? rawLines : []).filter(ln => !allowSet || allowSet.has(ln.scene_id || ln.scene));
  const hasRealTimestamps = rows.length > 0 && rows.every(it => Number.isFinite(Number(it.start)) && Number.isFinite(Number(it.end)) && Number(it.end) > Number(it.start));
  const baseOffset = (hasRealTimestamps && allowSet && Number(rows[0].start) > 0.5)
    ? Math.max(0, Number(rows[0].start) - 0.18)
    : 0;
  let cur = 0.22;
  const lines = [];
  const subs = [];
  const rolePrefixViolations = [];
  for (let i = 0; i < rows.length; i++) {
    const it = rows[i];
    const rawTxt = String(it.text || '').trim();
    const hitPrefix = detectRolePrefixJs(rawTxt);
    if (hitPrefix) {
      rolePrefixViolations.push({
        scene_id: it.scene_id || it.scene || 'scene_01',
        beat_id: it.id || `est_${i + 1}`,
        prefix: hitPrefix,
        text: rawTxt.slice(0, 48),
        reason: `台词 text 中包含角色名前缀 "${hitPrefix}"，请移至 role / speaker_id 字段，严禁把角色名写入字幕或口播正文`,
      });
    }
    const txt = stripRolePrefixJs(rawTxt);
    let start, speechStart, speechEnd, end;
    if (hasRealTimestamps) {
      start = Number(Math.max(0, Number(it.start) - baseOffset).toFixed(3));
      end = Number(Math.max(start + 0.1, Number(it.end) - baseOffset).toFixed(3));
      speechStart = Number(Math.max(start, Number(it.speech_start ?? it.start) - baseOffset).toFixed(3));
      speechEnd = Number(Math.max(speechStart + 0.08, Number(it.speech_end ?? it.end) - baseOffset).toFixed(3));
    } else {
      const emLen = Math.max(4, visualEmLenJs(formatCaptionChunkJs(txt)));
      const speechDur = Number(it.est_dur) || Math.max(1.55, Math.min(7.2, emLen / 4.35 + 0.35));
      start = Number(cur.toFixed(3));
      speechStart = Number((cur + 0.08).toFixed(3));
      speechEnd = Number((speechStart + speechDur).toFixed(3));
      end = Number((speechEnd + 0.14).toFixed(3));
      cur = end + 0.22;
    }
    lines.push({
      ...it,
      id: it.id || `est_${i + 1}`,
      scene_id: it.scene_id || it.scene || 'scene_01',
      layout_kind: it.layout_kind || 'kinetic_metaphor',
      raw_text: hitPrefix ? rawTxt : undefined,
      text: txt,
      start,
      speech_start: speechStart,
      speech_end: speechEnd,
      end,
      duration: Number((end - start).toFixed(3)),
    });
    subs.push(...splitCaptionsForBeatJs(txt, speechStart, Math.max(0.4, speechEnd - speechStart), 16));
  }
  const lastEnd = lines.length ? lines[lines.length - 1].end : 0;
  const totalDuration = Number((lastEnd + 0.30).toFixed(3));
  return { manifest: { total_duration: totalDuration, lines, subtitle_role_prefix_violations: rolePrefixViolations }, subs, audioOffset: baseOffset };
}

export function buildLivePreview(options) {
  const {
    htmlPath,
    outPath,
    audioDir = null,
    linesJson = null,
    filterScenes = null,
    metaJson = null,
    blueprintPath = null,
    palettePath = null,
    logoPath = null,
    kgOrigPath = null,
    stylePreset = null,
    thumbsDir = null,
    defaultView = null,
    sourceAudit = null,
    fps = 30,
    embedAudio = false,
    skillDir = SKILL_DIR,
  } = options;

  const absHtml = path.resolve(htmlPath);
  const absOut = path.resolve(outPath);
  fs.mkdirSync(path.dirname(absOut), { recursive: true });

  const runtimeDir = path.join(skillDir, 'runtime');
  const actorsJs = fs.readFileSync(path.join(runtimeDir, 'actors_v3_cute.js'), 'utf8');
  const metaphorsJs = fs.readFileSync(path.join(runtimeDir, 'visual_metaphors.js'), 'utf8');
  const directorJs = fs.readFileSync(path.join(runtimeDir, 'director_stage.js'), 'utf8');
  const storeScenesDir = path.join(skillDir, 'assets/store_scenes');
  let storeScenesJs = '';
  if (fs.existsSync(storeScenesDir)) {
    const sceneFiles = fs.readdirSync(storeScenesDir)
      .filter(f => f.endsWith('.js'))
      .sort((a, b) => (a === 'index.js' ? 1 : (b === 'index.js' ? -1 : a.localeCompare(b))));
    storeScenesJs = sceneFiles.map(f => fs.readFileSync(path.join(storeScenesDir, f), 'utf8')).join('\n');
  }
  const webMotionPath = path.join(runtimeDir, 'web_motion_v10.js');
  const webMotionJs = fs.existsSync(webMotionPath) ? fs.readFileSync(webMotionPath, 'utf8') : '';
  const DS = loadDirectorStageInNode(directorJs);

  let html = fs.readFileSync(absHtml, 'utf8');
  html = html
    .replace('__ACTORS_CUTE_JS__', () => actorsJs)
    .replace('__VISUAL_METAPHORS_JS__', () => metaphorsJs)
    .replace('__DIRECTOR_STAGE_JS__', () => directorJs)
    .replace('__STORE_SCENES_JS__', () => storeScenesJs)
    .replace('__WEB_MOTION_V10_JS__', () => webMotionJs);

  const resolvedLogoPath = logoPath && fs.existsSync(logoPath) ? logoPath : null;
  const resolvedKgOrigPath = kgOrigPath && fs.existsSync(kgOrigPath) ? kgOrigPath : null;

  if (html.includes('__LOGO_DATA_URI__')) {
    html = html.replaceAll('__LOGO_DATA_URI__', resolvedLogoPath ? `data:image/png;base64,${fs.readFileSync(resolvedLogoPath).toString('base64')}` : '');
  }
  if (html.includes('__KG_ORIG_DATA_URI__')) {
    html = html.replaceAll('__KG_ORIG_DATA_URI__', resolvedKgOrigPath ? `data:image/png;base64,${fs.readFileSync(resolvedKgOrigPath).toString('base64')}` : '');
  }

  const epMeta = metaJson && fs.existsSync(metaJson)
    ? JSON.parse(fs.readFileSync(metaJson, 'utf8'))
    : { ep_id: 'pilot', ep_label: '样板动效预览', short_title: '实时 HTML 交互预演' };
  if (!epMeta.pal && !epMeta.palette) {
    const autoPal = discoverCoursePalette(palettePath, absHtml, audioDir, absOut);
    if (autoPal) epMeta.pal = autoPal;
  }

  let manifest = null;
  let subs = [];
  let audioSrc = null;
  let audioOffset = 0;
  if (audioDir && fs.existsSync(path.join(audioDir, 'audio_manifest.json'))) {
    manifest = JSON.parse(fs.readFileSync(path.join(audioDir, 'audio_manifest.json'), 'utf8'));
    // Resolve SRT dynamically: manifest.srt -> body.srt -> *_captions.srt / *.srt -> fallback from lines
    const srtCandidates = [];
    if (manifest.srt) srtCandidates.push(manifest.srt);
    if (manifest.captions_srt) srtCandidates.push(manifest.captions_srt);
    srtCandidates.push(path.join(audioDir, 'body.srt'));
    try {
      const dirSrts = fs.readdirSync(audioDir).filter(f => f.endsWith('.srt')).sort().map(f => path.join(audioDir, f));
      srtCandidates.push(...dirSrts);
    } catch {}
    const resolvedSrt = srtCandidates.find(p => p && fs.existsSync(p)) || null;
    subs = resolvedSrt ? parseSrt(resolvedSrt) : [];

    // Resolve WAV dynamically: manifest.mix_wav -> mix.wav -> *_narration.wav
    const wavCandidates = [];
    if (manifest.mix_wav) wavCandidates.push(manifest.mix_wav);
    wavCandidates.push(path.join(audioDir, 'mix.wav'));
    try {
      const dirWavs = fs.readdirSync(audioDir).filter(f => f.endsWith('_narration.wav')).sort().map(f => path.join(audioDir, f));
      wavCandidates.push(...dirWavs);
    } catch {}
    const wavPath = wavCandidates.find(p => p && fs.existsSync(p)) || null;
    if (wavPath && fs.existsSync(wavPath)) {
      if (embedAudio) {
        audioSrc = `data:audio/wav;base64,${fs.readFileSync(wavPath).toString('base64')}`;
      } else {
        audioSrc = 'file://' + encodeURI(path.resolve(wavPath));
      }
    }

    // Slice manifest + SRT + audioOffset when previewing a subset of scenes (e.g. per-scene preview)
    const allowSet = Array.isArray(filterScenes) && filterScenes.length ? new Set(filterScenes) : null;
    const allManifestScenes = new Set((manifest.lines || []).map(ln => ln.scene_id || ln.scene).filter(Boolean));
    const isSubset = allowSet && Array.from(allManifestScenes).some(sid => !allowSet.has(sid));
    if (isSubset) {
      const filtered = (manifest.lines || []).filter(ln => allowSet.has(ln.scene_id || ln.scene));
      if (filtered.length > 0) {
        const rawStart = Number(filtered[0].start || 0);
        const rawEnd = Number(filtered[filtered.length - 1].end || rawStart + 1);
        audioOffset = Number(Math.max(0, rawStart - 0.18).toFixed(3));
        const shiftedLines = filtered.map(ln => {
          const st = Number(Math.max(0, Number(ln.start || 0) - audioOffset).toFixed(3));
          const en = Number(Math.max(st + 0.1, Number(ln.end || st + 0.5) - audioOffset).toFixed(3));
          const ss = Number(Math.max(st, Number(ln.speech_start ?? ln.start ?? 0) - audioOffset).toFixed(3));
          const se = Number(Math.max(ss + 0.08, Number(ln.speech_end ?? ln.end ?? en) - audioOffset).toFixed(3));
          return { ...ln, start: st, end: en, speech_start: ss, speech_end: se, duration: Number((en - st).toFixed(3)) };
        });
        const winEnd = rawEnd + 0.30;
        const shiftedSubs = subs
          .filter(s => s.end > audioOffset && s.start < winEnd)
          .map(s => ({
            start: Number(Math.max(0, s.start - audioOffset).toFixed(3)),
            end: Number(Math.max(0.05, Math.min(winEnd, s.end) - audioOffset).toFixed(3)),
            text: s.text,
          }));
        manifest = {
          ...manifest,
          total_duration: Number((shiftedLines[shiftedLines.length - 1].end + 0.30).toFixed(3)),
          lines: shiftedLines,
        };
        subs = shiftedSubs;
      }
    }
    if (!subs.length && Array.isArray(manifest.lines) && manifest.lines.length) {
      for (const ln of manifest.lines) {
        const ss = Number(ln.speech_start ?? ln.start ?? 0);
        const se = Number(ln.speech_end ?? ln.end ?? ss + 1);
        subs.push(...splitCaptionsForBeatJs(ln.text || '', ss, Math.max(0.4, se - ss), 16));
      }
    }
  } else if (linesJson && fs.existsSync(linesJson)) {
    const rawLines = JSON.parse(fs.readFileSync(linesJson, 'utf8'));
    const est = synthesizeEstimatedTimelineFromLines(Array.isArray(rawLines) ? rawLines : (rawLines.lines || []), filterScenes);
    manifest = est.manifest;
    subs = est.subs;
    audioOffset = est.audioOffset || 0;
  } else {
    // Silent instant preview fallback: infer top-level scene IDs from SCENE_RENDERERS = { ... } (5s each)
    const keys = [];
    const srIdx = html.search(/\bSCENE_RENDERERS\s*=\s*\{/);
    if (srIdx >= 0) {
      const openIdx = html.indexOf('{', srIdx);
      let depth = 0, inStr = null, esc = false, lineStart = true, tok = '';
      for (let i = openIdx; i < html.length; i++) {
        const ch = html[i];
        if (inStr) {
          if (esc) esc = false;
          else if (ch === '\\') esc = true;
          else if (ch === inStr) inStr = null;
          continue;
        }
        if (ch === "'" || ch === '"' || ch === '`') { inStr = ch; continue; }
        if (ch === '{') { depth++; tok = ''; lineStart = false; continue; }
        if (ch === '}') { depth--; if (depth <= 0) break; tok = ''; continue; }
        if (depth === 1) {
          if (ch === '\n' || ch === ',') { lineStart = true; tok = ''; }
          else if (lineStart) {
            if (/[A-Za-z0-9_$]/.test(ch)) tok += ch;
            else if (ch === ':' && tok) { if (!keys.includes(tok)) keys.push(tok); tok = ''; lineStart = false; }
            else if (!/\s/.test(ch)) lineStart = false;
          }
        }
      }
    }
    const sceneIds = keys.length ? keys : ['scene_01'];
    const secPerScene = 5.0;
    const lines = [];
    sceneIds.forEach((sid, idx) => {
      const s0 = idx * secPerScene;
      lines.push({
        id: `P${idx + 1}_1`, scene_id: sid, layout_kind: 'kinetic_metaphor',
        start: s0, speech_start: s0 + 0.15, end: s0 + secPerScene * 0.5,
        text: `实时动效预览 ${sid} 前半段`, params: { step: 1 },
      });
      lines.push({
        id: `P${idx + 1}_2`, scene_id: sid, layout_kind: 'kinetic_metaphor',
        start: s0 + secPerScene * 0.5, speech_start: s0 + secPerScene * 0.5 + 0.1, end: s0 + secPerScene,
        text: `实时动效预览 ${sid} 后半段`, params: { step: 2 },
      });
    });
    manifest = { total_duration: sceneIds.length * secPerScene, lines };
    subs = lines.map(ln => ({ start: ln.speech_start, end: ln.end - 0.05, text: ln.text }));
  }

  const partition = DS.partitionSceneFrames(manifest.lines, manifest.total_duration, fps);
  let resolvedTransitions = epMeta?.transitions || null;
  if (!resolvedTransitions && blueprintPath && fs.existsSync(blueprintPath)) {
    const bp = JSON.parse(fs.readFileSync(blueprintPath, 'utf8'));
    if (Array.isArray(bp?.scenes)) resolvedTransitions = bp.scenes;
  }
  const transitionPlan = typeof DS.planSceneTransitions === 'function'
    ? DS.planSceneTransitions(partition.segments, {
      transitions: resolvedTransitions,
      auto: true,
      preserveChrome: true,
    })
    : { bridges: [] };

  const styleCatalog = loadAllStyles(skillDir);
  if (stylePreset) epMeta.style_preset = stylePreset;

  // Build Storyboard Wall metadata & optional embedded B-frame thumbnails from thumbsDir
  let bpScenes = [];
  if (blueprintPath && fs.existsSync(blueprintPath)) {
    try {
      const bpObj = JSON.parse(fs.readFileSync(blueprintPath, 'utf8'));
      if (Array.isArray(bpObj?.scenes)) bpScenes = bpObj.scenes;
    } catch {}
  }
  const thumbFiles = (thumbsDir && fs.existsSync(thumbsDir)) ? fs.readdirSync(thumbsDir) : [];
  const sceneCards = partition.segments.map((seg, idx) => {
    const bpRow = bpScenes.find(s => s.scene_id === seg.scene_id) || {};
    const matchName = thumbFiles.find(f => f.endsWith(`_${seg.scene_id}_C.jpg`))
      || thumbFiles.find(f => f.endsWith(`_${seg.scene_id}_B.jpg`))
      || thumbFiles.find(f => f.endsWith(`_${seg.scene_id}_S.jpg`));
    let thumb = '';
    if (matchName) {
      const buf = fs.readFileSync(path.join(thumbsDir, matchName));
      thumb = `data:image/jpeg;base64,${buf.toString('base64')}`;
    }
    return {
      scene_id: seg.scene_id,
      index: idx + 1,
      title: bpRow.l1_headline || seg.scene_id,
      chapter: bpRow.chapter || '',
      thumb,
    };
  });

  const mergedSourceAudit = {
    ...(sourceAudit || {}),
    subtitle_role_prefix_violations: [
      ...((sourceAudit && sourceAudit.subtitle_role_prefix_violations) || []),
      ...((manifest && manifest.subtitle_role_prefix_violations) || []),
    ],
  };

  const payload = {
    fps,
    audioSrc,
    audioOffset,
    segments: partition.segments,
    bridges: transitionPlan.bridges || [],
    defaultView: defaultView || (partition.segments.length > 1 ? 'wall' : 'player'),
    sceneCards,
    sourceAudit: mergedSourceAudit,
    localStylesDir: styleCatalog.localDir,
    manageStylesScript: path.join(skillDir, 'scripts', 'manage_styles.mjs'),
    builtinStyles: styleCatalog.builtin.map(s => ({ id: s.id, label: s.short_name || s.name || s.id })),
    renderData: {
      epMeta,
      totalDuration: manifest.total_duration,
      lines: manifest.lines,
      subs,
      customStylePresets: styleCatalog.custom,
    },
  };

  const safeJson = JSON.stringify(payload).replace(/<\/script>/gi, '<\\/script>');
  const overlay = buildPreviewOverlayCode(safeJson);
  const finalHtml = html.includes('</body>')
    ? html.replace('</body>', `${overlay}\n</body>`)
    : `${html}\n${overlay}`;

  fs.writeFileSync(absOut, finalHtml, 'utf8');
  return {
    out: absOut,
    scenes: partition.segments.length,
    bridges: (transitionPlan.bridges || []).length,
    duration: manifest.total_duration,
    fps,
    has_audio: Boolean(audioSrc),
    audio_offset: audioOffset,
    subs_count: subs.length,
  };
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--html') opts.htmlPath = argv[++i];
    else if (a === '--out') opts.outPath = argv[++i];
    else if (a === '--audio-dir') opts.audioDir = argv[++i];
    else if (a === '--lines-json') opts.linesJson = argv[++i];
    else if (a === '--scenes') opts.filterScenes = String(argv[++i] || '').split(',').map(s => s.trim()).filter(Boolean);
    else if (a === '--meta-json') opts.metaJson = argv[++i];
    else if (a === '--blueprint') opts.blueprintPath = argv[++i];
    else if (a === '--palette') opts.palettePath = argv[++i];
    else if (a === '--logo') opts.logoPath = argv[++i];
    else if (a === '--kg-orig') opts.kgOrigPath = argv[++i];
    else if (a === '--fps') opts.fps = parseInt(argv[++i], 10);
    else if (a === '--style') opts.stylePreset = argv[++i];
    else if (a === '--thumbs-dir') opts.thumbsDir = argv[++i];
    else if (a === '--default-view') opts.defaultView = argv[++i];
    else if (a === '--embed-audio') opts.embedAudio = true;
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const cli = parseArgs(process.argv.slice(2));
  if (!cli.htmlPath || !cli.outPath) {
    console.error('Usage: node build_live_preview.mjs --html <director.html> --out <pilot_preview.html> [--audio-dir <dir>] [--meta-json <meta.json>] [--blueprint <bp.json>] [--fps 30] [--embed-audio]');
    process.exit(2);
  }
  const summary = buildLivePreview(cli);
  console.log(JSON.stringify(summary, null, 2));
}
