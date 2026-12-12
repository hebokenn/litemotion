/**
 * DirectorStage v9.4.0 — Element-Driven Motion & Continuous Stage Director Engine.
 *
 * Core principles:
 * 1. Dual-Layer Timeline (Scene vs Beat): continuous `sceneT` never resets across sub-beats.
 * 2. Locked Framing + Discrete Shot Cuts (v9.4.0): bans slow push-in, lateral pan drift, and
 *    aimless camera swaying; visual momentum comes from element motion, morphing, reflow, and
 *    crisp discrete shot framing cuts (`evalShotCuts` — wide / medium / prop close-up).
 * 3. Cross-Scene Visual Continuity (v9.4.0): Magic Move shared-anchor handoff (`evalSharedAnchor`),
 *    steady-canvas morph bridges (`shared_canvas_morph`), and multi-phase element chains
 *    (`evalTransformChain`, `evalSceneExit`) eliminate PPT slide fragmentation.
 * 4. Runtime Grounding, Liveness & Collision Telemetry: blocks floating walk, text-actor overlap,
 *    gratuitous camera drift/push/sway, dead/static element scenes, and template recycling.
 * 5. Integer-Frame Scene Partitioning & Audit Merging: incremental & parallel rendering with 100%
 *    Gate A telemetry parity.
 */
(function (global) {
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * clamp(t);
  const EASERS = {
    linear: t => clamp(t),
    easeOut: t => 1 - Math.pow(1 - clamp(t), 3),
    easeInOut: t => { const u = clamp(t); return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2; },
    easeInOutQuart: t => { const u = clamp(t); return u < 0.5 ? 8 * u * u * u * u : 1 - Math.pow(-2 * u + 2, 4) / 2; },
    easeOutQuint: t => 1 - Math.pow(1 - clamp(t), 5),
    easeOutExpo: t => { const u = clamp(t); return u >= 1 ? 1 : 1 - Math.pow(2, -10 * u); },
  };

  function overlapArea(a, b) {
    if (!a || !b) return 0;
    const x1 = Math.max(a.x, b.x);
    const y1 = Math.max(a.y, b.y);
    const x2 = Math.min(a.x + a.w, b.x + b.w);
    const y2 = Math.min(a.y + a.h, b.y + b.h);
    return (x2 > x1 && y2 > y1) ? (x2 - x1) * (y2 - y1) : 0;
  }

  /**
   * Group consecutive beats that share the same `scene_id` into continuous scene spans.
   * Each beat retains its own `beatT`, while `sceneT` advances monotonically across the whole scene.
   */
  function buildSceneIndex(lines = []) {
    const scenes = [];
    const beatToScene = new Array(lines.length);
    let cur = null;
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      const sid = ln.scene_id || `${ln.scene || 'scene'}_${i}`;
      if (!cur || cur.scene_id !== sid) {
        cur = {
          scene_id: sid,
          scene: ln.scene || '',
          layout_kind: ln.layout_kind || 'kinetic_metaphor',
          start: Number(ln.start || 0),
          end: Number(ln.end || 0),
          firstBeatIdx: i,
          lastBeatIdx: i,
          beatIndices: [i],
        };
        scenes.push(cur);
      } else {
        cur.end = Math.max(cur.end, Number(ln.end || 0));
        cur.lastBeatIdx = i;
        cur.beatIndices.push(i);
      }
      beatToScene[i] = scenes.length - 1;
    }
    return { scenes, beatToScene };
  }

  /**
   * Resolve current timestamp `t` into both Beat-level and continuous Scene-level timing.
   */
  function resolveTimeline(lines = [], t = 0) {
    if (!lines.length) {
      throw new Error('DirectorStage.resolveTimeline: lines array is empty.');
    }
    const { scenes, beatToScene } = buildSceneIndex(lines);
    let beatIdx = 0;
    for (let i = 0; i < lines.length; i++) {
      const inSpan = i === lines.length - 1 ? (t >= lines[i].start && t <= lines[i].end) : (t >= lines[i].start && t < lines[i].end);
      if (inSpan) { beatIdx = i; break; }
      if (t >= lines[i].start) beatIdx = i;
    }
    const beat = lines[beatIdx];
    const scene = scenes[beatToScene[beatIdx]];
    const beatStart = Number(beat.start || 0);
    const beatEnd = Number(beat.end || beatStart + 0.1);
    const beatDur = Math.max(0.1, beatEnd - beatStart);
    const beatT = Math.max(0, t - beatStart);
    const speechStart = Number(beat.speech_start ?? beatStart);
    const speechEnd = Math.max(speechStart + 0.08, Number(beat.speech_end ?? beatEnd));
    const speechT = Math.max(0, t - speechStart);
    const speechDur = Math.max(0.08, speechEnd - speechStart);
    const sceneDur = Math.max(0.1, scene.end - scene.start);
    const sceneT = Math.max(0, t - scene.start);
    const sceneBeatIndex = beatIdx - scene.firstBeatIdx;
    return {
      t,
      beatIdx,
      beat,
      beatId: beat.id || `beat_${beatIdx}`,
      beatT,
      beatDur,
      beatU: clamp(beatT / beatDur),
      speechStart,
      speechEnd,
      speechT,
      speechDur,
      speechU: clamp(speechT / speechDur),
      sceneId: scene.scene_id,
      sceneName: scene.scene,
      layoutKind: beat.layout_kind || scene.layout_kind || 'kinetic_metaphor',
      sceneStart: scene.start,
      sceneEnd: scene.end,
      sceneT,
      sceneDur,
      sceneU: clamp(sceneT / sceneDur),
      isSceneEntry: sceneBeatIndex === 0,
      sceneBeatIndex,
      sceneBeatCount: scene.beatIndices.length,
    };
  }

  /**
   * Locate the speaking timestamp of `phrase` inside `beat` (in sceneT coordinates when sceneStart > 0).
   * Guarantees the returned trigger is never earlier than the beat's actual vocal onset (`speech_start`).
   */
  function phraseTime(beat, phrase = '', sceneStart = 0, leadPad = 0) {
    if (!beat) return 0;
    const sStart = Number(beat.speech_start ?? beat.start ?? 0);
    const sEnd = Math.max(sStart + 0.08, Number(beat.speech_end ?? beat.end ?? sStart + 0.5));
    const floorT = Math.max(0, sStart - sceneStart);
    const ph = String(phrase || '').trim();
    if (!ph) return Math.max(floorT, sStart - sceneStart + leadPad);
    if (beat.anchors && beat.anchors[ph] != null) {
      return Math.max(floorT, Number(beat.anchors[ph]) - sceneStart + leadPad);
    }
    const raw = String(beat.text || '');
    const weights = [];
    const cleanChars = [];
    const cleanToRaw = [];
    const majorPunct = new Set(['，', '。', '！', '？', '；', '：', '—', ',', '.', '!', '?', ';', ':']);
    const punctRe = /[\p{P}\p{S}]/u;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (/\s/.test(ch)) {
        weights.push(0.15);
      } else if (punctRe.test(ch)) {
        weights.push(majorPunct.has(ch) ? 0.75 : 0.25);
      } else {
        weights.push(1.0);
        cleanChars.push(ch.toLowerCase());
        cleanToRaw.push(i);
      }
    }
    const totalW = weights.reduce((a, b) => a + b, 0) || 1;
    const cum = [];
    let acc = 0;
    for (const w of weights) {
      cum.push(acc / totalW);
      acc += w;
    }
    const cleanPh = ph.replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
    const pos = cleanPh ? cleanChars.join('').indexOf(cleanPh) : -1;
    if (pos < 0) return Math.max(floorT, sStart - sceneStart + leadPad);
    const rawIdx = cleanToRaw[pos];
    const absT = sStart + (sEnd - sStart) * cum[rawIdx] + leadPad;
    return Math.max(floorT, absT - sceneStart);
  }

  const INTENTIONAL_CAMERA_MODES = Object.freeze([
    'ken_burns', 'slow_push_in', 'unified_canvas_pan', 'camera_rig', 'intentional_glide',
  ]);
  const INTENTIONAL_CAMERA_SET = new Set(INTENTIONAL_CAMERA_MODES);

  /**
   * Explicit rock-steady camera (zero push-in, zero pan drift, zero sway) — v9.4.0 default for all scenes.
   */
  function steadyCamera() {
    return { x: 0, y: 0, zoom: 1, rot: 0, steady: true };
  }

  /**
   * Declared Ken Burns / Slow Push-in camera (BUG-003 whitelist for 4C/4E store photos & establishing shots).
   */
  function kenBurnsCamera(sceneT = 0, sceneDur = 10, opts = {}) {
    const dur = Math.max(0.1, Number(sceneDur) || 10);
    const easeFn = EASERS[opts.ease || 'linear'] || EASERS.linear;
    const u = easeFn(clamp(Number(sceneT || 0) / dur));
    return {
      x: lerp(Number(opts.fromX ?? 0), Number(opts.toX ?? 0), u),
      y: lerp(Number(opts.fromY ?? 0), Number(opts.toY ?? 0), u),
      zoom: lerp(Number(opts.fromZoom ?? 1.0), Number(opts.toZoom ?? 1.05), u),
      rot: 0,
      intent: String(opts.intent || 'ken_burns'),
    };
  }

  /**
   * v9.4.0: Discrete locked-camera shot framing switcher (Wide -> Close-up on prop -> Medium).
   * Zero smooth push-in or lateral drift: every shot is rock-steady and switches instantaneously at `at`.
   * Shot shape: { at: seconds, id?, label?, x?, y?, zoom?, focusX?, focusY?, screenX?, screenY? }
   */
  function evalShotCuts(shots = [], sceneT = 0) {
    if (!Array.isArray(shots) || shots.length === 0) {
      return steadyCamera();
    }
    const sorted = shots
      .map((s, i) => ({ ...s, _idx: i, at: Number(s && s.at != null ? s.at : 0) }))
      .sort((a, b) => (a.at - b.at) || (a._idx - b._idx));
    let active = sorted[0];
    for (let i = 0; i < sorted.length; i++) {
      if (sceneT >= sorted[i].at) active = sorted[i];
      else break;
    }
    const zoom = Number(active.zoom ?? 1);
    let x = active.x != null ? Number(active.x) : null;
    let y = active.y != null ? Number(active.y) : null;
    if (x == null && y == null && (active.focusX != null || active.focusY != null)) {
      const fx = active.focusX != null ? Number(active.focusX) : 960;
      const fy = active.focusY != null ? Number(active.focusY) : 540;
      const sx = active.screenX != null ? Number(active.screenX) : 960;
      const sy = active.screenY != null ? Number(active.screenY) : 540;
      const weight = active.weight != null ? Number(active.weight) : 1.0;
      const rawX = (fx - 960) - (sx - 960) / Math.max(0.5, zoom);
      const rawY = (fy - 540) - (sy - 540) / Math.max(0.5, zoom);
      x = Number(clamp(rawX * weight, -480, 480).toFixed(1));
      y = Number(clamp(rawY * weight, -270, 270).toFixed(1));
    }
    return {
      x: x || 0,
      y: y || 0,
      zoom,
      rot: 0,
      steady: true,
      shotCut: true,
      shotId: String(active.id || active.label || `shot_${active._idx + 1}`),
    };
  }

  /**
   * v9.4.0: Multi-phase continuous transform chain for any animated element (zero camera needed).
   * Stop shape: { at, x, y, w?, h?, scale?, rot?, alpha?, ease?, hold?, holdUntil? }
   */
  function evalTransformChain(stops = [], sceneT = 0) {
    if (!Array.isArray(stops) || stops.length === 0) {
      return { x: 0, y: 0, w: 0, h: 0, scale: 1, rot: 0, alpha: 1, phaseIdx: 0 };
    }
    const rawSorted = stops.slice().sort((a, b) => Number(a.at || 0) - Number(b.at || 0));
    const sorted = [];
    for (let i = 0; i < rawSorted.length; i++) {
      const k = rawSorted[i];
      const at = Number(k.at || 0);
      sorted.push({ ...k, at, _phaseIdx: i });
      let holdEnd = null;
      if (k.holdUntil != null && Number(k.holdUntil) > at + 0.001) holdEnd = Number(k.holdUntil);
      else if (k.hold != null && Number(k.hold) > 0.001) holdEnd = at + Number(k.hold);
      if (holdEnd != null) {
        const nextAt = i + 1 < rawSorted.length ? Number(rawSorted[i + 1].at || 0) : Infinity;
        const clampedEnd = Math.min(holdEnd, nextAt - 0.001);
        if (clampedEnd > at + 0.001) {
          sorted.push({ ...k, at: clampedEnd, ease: 'linear', _phaseIdx: i });
        }
      }
    }
    const pack = (k) => ({
      x: Number(k.x ?? 0),
      y: Number(k.y ?? 0),
      w: Number(k.w ?? 0),
      h: Number(k.h ?? 0),
      scale: Number(k.scale ?? 1),
      rot: Number(k.rot ?? 0),
      alpha: Number(k.alpha ?? 1),
      phaseIdx: k._phaseIdx || 0,
    });
    if (sceneT <= sorted[0].at) return pack(sorted[0]);
    const last = sorted[sorted.length - 1];
    if (sceneT >= last.at) return pack(last);
    let a = sorted[0], b = sorted[1];
    for (let i = 0; i < sorted.length - 1; i++) {
      if (sceneT >= sorted[i].at && sceneT <= sorted[i + 1].at) {
        a = sorted[i];
        b = sorted[i + 1];
        break;
      }
    }
    const span = Math.max(0.001, b.at - a.at);
    const easeFn = EASERS[b.ease || 'easeInOutQuart'] || EASERS.easeInOutQuart;
    const u = easeFn((sceneT - a.at) / span);
    return {
      x: lerp(Number(a.x ?? 0), Number(b.x ?? 0), u),
      y: lerp(Number(a.y ?? 0), Number(b.y ?? 0), u),
      w: lerp(Number(a.w ?? 0), Number(b.w ?? 0), u),
      h: lerp(Number(a.h ?? 0), Number(b.h ?? 0), u),
      scale: lerp(Number(a.scale ?? 1), Number(b.scale ?? 1), u),
      rot: lerp(Number(a.rot ?? 0), Number(b.rot ?? 0), u),
      alpha: lerp(Number(a.alpha ?? 1), Number(b.alpha ?? 1), u),
      phaseIdx: u >= 0.5 ? (b._phaseIdx || 0) : (a._phaseIdx || 0),
    };
  }

  /**
   * v9.4.0: Unified scene-end exit envelope so non-carried elements retract cleanly before handoff.
   */
  function evalSceneExit(sceneT = 0, sceneDur = 10, opts = {}) {
    const exitDur = Math.max(0.12, Number(opts.exitDur ?? 0.42));
    const shiftPx = Number(opts.shiftPx ?? 28);
    const startAt = Math.max(0, Number(sceneDur || 0) - exitDur);
    if (sceneT <= startAt) {
      return { exiting: false, exitP: 0, alpha: 1, shiftY: 0, scale: 1 };
    }
    const raw = clamp((sceneT - startAt) / exitDur);
    const p = (EASERS[opts.ease || 'easeInOutQuart'] || EASERS.easeInOutQuart)(raw);
    return {
      exiting: true,
      exitP: p,
      alpha: clamp(1 - p),
      shiftY: -p * shiftPx,
      scale: lerp(1, Number(opts.endScale ?? 0.96), p),
    };
  }

  /**
   * v9.4.0: Magic Move interpolation for a shared visual anchor carried across two scenes.
   */
  function evalSharedAnchor(anchorA, anchorB, p = 0, opts = {}) {
    if (!anchorA && !anchorB) return null;
    if (!anchorB) return { ...anchorA, p: 0 };
    if (!anchorA) return { ...anchorB, p: 1 };
    const easeFn = EASERS[opts.ease || 'easeInOutQuart'] || EASERS.easeInOutQuart;
    const u = easeFn(clamp(Number(p) || 0));
    const x = lerp(Number(anchorA.x ?? 0), Number(anchorB.x ?? 0), u);
    const y = lerp(Number(anchorA.y ?? 0), Number(anchorB.y ?? 0), u);
    const w = lerp(Number(anchorA.w ?? 0), Number(anchorB.w ?? 0), u);
    const h = lerp(Number(anchorA.h ?? 0), Number(anchorB.h ?? 0), u);
    return {
      x, y, w, h,
      cx: x + w / 2,
      cy: y + h / 2,
      scale: lerp(Number(anchorA.scale ?? 1), Number(anchorB.scale ?? 1), u),
      rot: lerp(Number(anchorA.rot ?? 0), Number(anchorB.rot ?? 0), u),
      p: u,
    };
  }

  /**
   * Evaluate a multi-keyframe cinematic camera track at `sceneT`.
   * Keyframe shape: { at: seconds, x, y, zoom, rot?, ease?, hold?, holdUntil?, shakeAmp?, shakeFreq? }
   * Use `hold` or `holdUntil` so the camera glides purposefully into place and then locks steady during reading.
   */
  function evalCamera(keyframes = [], sceneT = 0, globalT = sceneT, opts = {}) {
    if (!Array.isArray(keyframes) || keyframes.length === 0) {
      return { x: 0, y: 0, zoom: 1, rot: 0 };
    }
    const intent = String((opts && (opts.intent || opts.camera_intent)) || keyframes.find(k => k && (k.intent || k.camera_intent))?.intent || keyframes.find(k => k && k.camera_intent)?.camera_intent || '').trim().toLowerCase() || undefined;
    const rawSorted = keyframes.slice().sort((a, b) => (a.at || 0) - (b.at || 0));
    const sorted = [];
    for (let i = 0; i < rawSorted.length; i++) {
      const k = rawSorted[i];
      const at = Number(k.at || 0);
      sorted.push(k);
      let holdEnd = null;
      if (k.holdUntil != null && Number(k.holdUntil) > at + 0.001) {
        holdEnd = Number(k.holdUntil);
      } else if (k.hold != null && Number(k.hold) > 0.001) {
        holdEnd = at + Number(k.hold);
      }
      if (holdEnd != null) {
        const nextAt = i + 1 < rawSorted.length ? Number(rawSorted[i + 1].at || 0) : Infinity;
        const clampedEnd = Math.min(holdEnd, nextAt - 0.001);
        if (clampedEnd > at + 0.001) {
          sorted.push({
            at: clampedEnd,
            x: k.x || 0,
            y: k.y || 0,
            zoom: k.zoom ?? 1,
            rot: k.rot || 0,
            ease: 'linear',
            shakeAmp: 0,
          });
        }
      }
    }
    const attachIntent = (res) => (intent ? { ...res, intent } : res);
    if (sceneT <= (sorted[0].at || 0)) {
      const k = sorted[0];
      return attachIntent({ x: k.x || 0, y: k.y || 0, zoom: k.zoom ?? 1, rot: k.rot || 0 });
    }
    const last = sorted[sorted.length - 1];
    if (sceneT >= (last.at || 0)) {
      return attachIntent({ x: last.x || 0, y: last.y || 0, zoom: last.zoom ?? 1, rot: last.rot || 0 });
    }
    let a = sorted[0], b = sorted[1];
    for (let i = 0; i < sorted.length - 1; i++) {
      if (sceneT >= (sorted[i].at || 0) && sceneT <= (sorted[i + 1].at || 0)) {
        a = sorted[i];
        b = sorted[i + 1];
        break;
      }
    }
    const span = Math.max(0.001, (b.at || 0) - (a.at || 0));
    const easeFn = EASERS[b.ease || 'easeInOut'] || EASERS.easeInOut;
    const u = easeFn((sceneT - (a.at || 0)) / span);
    const shakeAmp = b.shakeAmp || 0;
    const shake = shakeAmp > 0 ? Math.sin(globalT * (b.shakeFreq || 26)) * shakeAmp * Math.sin(u * Math.PI) : 0;
    return attachIntent({
      x: lerp(a.x || 0, b.x || 0, u) + shake,
      y: lerp(a.y || 0, b.y || 0, u),
      zoom: lerp(a.zoom ?? 1, b.zoom ?? 1, u),
      rot: lerp(a.rot || 0, b.rot || 0, u),
    });
  }

  /**
   * Build continuous chapter navigation segments directly from `lines` audio timeline.
   * Each spec: { id?, label, scenes: ['sc01_...', ...] } (or explicit start/end).
   * Eliminates hardcoded percentages or mismatched segment boundaries.
   */
  function buildNavSegments(lines = [], chapterSpecs = [], totalDuration = null) {
    if (!Array.isArray(chapterSpecs) || chapterSpecs.length < 1) {
      throw new Error('DirectorStage.buildNavSegments: chapterSpecs must contain at least 1 chapter segment.');
    }
    const { scenes } = buildSceneIndex(lines);
    const byScene = new Map(scenes.map(sc => [sc.scene_id, sc]));
    const lastLineEnd = lines.length ? Number(lines[lines.length - 1].end || 0) : 0;
    const total = Number(totalDuration ?? lastLineEnd) || lastLineEnd || 1;
    const raw = chapterSpecs.map((spec, idx) => {
      let start = spec.start != null ? Number(spec.start) : Infinity;
      let end = spec.end != null ? Number(spec.end) : -Infinity;
      if (Array.isArray(spec.scenes) && spec.scenes.length) {
        for (const sid of spec.scenes) {
          const sc = byScene.get(sid);
          if (sc) {
            start = Math.min(start, sc.start);
            end = Math.max(end, sc.end);
          }
        }
      }
      if (!Number.isFinite(start) || !Number.isFinite(end)) {
        throw new Error(`DirectorStage.buildNavSegments: segment "${spec.label || idx}" matched no scenes in lines.`);
      }
      return {
        id: spec.id || `seg_${idx + 1}`,
        label: String(spec.label || `第${idx + 1}段`),
        start: Number(start.toFixed(3)),
        end: Number(end.toFixed(3)),
      };
    });
    // Stitch small inter-scene gaps cleanly so `t` always belongs unambiguously to one segment
    raw[0].start = 0;
    for (let i = 1; i < raw.length; i++) {
      raw[i - 1].end = raw[i].start;
    }
    raw[raw.length - 1].end = Math.max(raw[raw.length - 1].end, total);
    return raw;
  }

  const ALLOWED_BUSINESS_ENGLISH = new Set([
    'iphone', 'ipad', 'mac', 'macbook', 'imac', 'apple', 'applecare', 'airpods', 'watch',
    'mycoach', 'nps', 'wow', 'sop', 'kpi', 'vip', 'smb', 'a4', 'kg', 'kgxc', 'qr',
    'app', 'apps', 'ai', 'crm', 'pos', 'sku', 'o2o', 'b2b', 'b2c', 'ios', 'macos', 'ipados',
    'usb', 'usb-c', 'srt', 'mp4', 'pdf', 'ppt', 'pptx', 'docx', 'html', 'wcag', 'tts',
    'ceo', 'hr', 'it', 'ok', 'vs', 'pro', 'max', 'mini', 'plus', 'air', 'ultra', 'studio',
    'icloud', 'facetime', 'imessage', 'airdrop', 'siri', 'id', 'appleid', 'live', 'photo',
    'livephoto', 'qwen', 'qwen3', 'r5', 'r8', 'oled', 'hdmi', 'wifi', 'wi-fi', 'esim',
  ]);

  const DECORATIVE_ENGLISH_TEMPLATE_WORDS = new Set([
    'step', 'layer', 'pillar', 'drill', 'handout', 'workbook', 'checklist', 'summary',
    'insight', 'insights', 'takeaway', 'takeaways', 'roadmap', 'playbook', 'framework',
    'overview', 'module', 'section', 'chapter', 'agenda', 'cadence', 'fulcrum',
    'roleplay', 'transparency', 'highlight', 'highlights', 'principle', 'principles',
  ]);

  const SMALL_FONT_EXEMPT_KINDS = new Set([
    'progress_bar', 'badge', 'micro', 'footnote', 'axis', 'prop_ui',
  ]);

  /**
   * Detect decorative ALL-CAPS English headers/labels in Chinese training visuals
   * (e.g. "TRANSPARENCY KEYS", "ROOT CAUSE", "DRILL 01", "PILLAR 01", "STEP 02"),
   * while allowing legitimate product/feature names ("True Tone", "Find My", "Genius Bar")
   * and technical/business acronyms ("OLED", "HDMI", "NPS", "WOW", "AppleCare+").
   */
  function detectDecorativeEnglish(text, allowTerms = []) {
    const raw = String(text || '').trim();
    if (!raw) return [];
    const allowed = new Set(ALLOWED_BUSINESS_ENGLISH);
    for (const term of Array.isArray(allowTerms) ? allowTerms : []) {
      const k = String(term || '').trim().toLowerCase();
      if (k) allowed.add(k);
    }
    const found = [];
    // 1. Multi-word ALL-CAPS phrases (e.g. "TRANSPARENCY KEYS", "ROOT CAUSE", "HIGH-SCORE SCRIPT", "20-MINUTE ROLEPLAY DECK")
    const capsSpans = raw.match(/[A-Z0-9][A-Z0-9+'-]*(?:\s+[A-Z0-9][A-Z0-9+'-]*)+/g) || [];
    for (const sp of capsSpans) {
      const words = sp.split(/\s+/).filter(w => /[A-Z]{2,}/.test(w));
      const nonAllowed = words.filter(w => !allowed.has(w.toLowerCase().replace(/\+$/, '')));
      if (nonAllowed.length >= 2) found.push(sp.trim());
    }
    // 2. Single ALL-CAPS layout-template boilerplate labels (e.g. "STEP 02", "DRILL 01", "PILLAR 01", "HANDOUT")
    const caps = raw.match(/\b[A-Z]{4,}\b/g) || [];
    for (const tok of caps) {
      const low = tok.toLowerCase();
      if (DECORATIVE_ENGLISH_TEMPLATE_WORDS.has(low) && !allowed.has(low) && !found.some(f => f.includes(tok))) {
        found.push(tok);
      }
    }
    return Array.from(new Set(found));
  }

  /**
   * v9.3.1: Detect missing-glyph tofu boxes or abnormal spaces inside Chinese clauses
   * (e.g. "让 定的体验" / "再考  重提").
   */
  function detectMissingGlyphHole(text, allowCjkSpaces = false) {
    const raw = String(text || '');
    if (!raw) return null;
    if (/[\uFFFD\u25A1\u25AF]/.test(raw)) {
      return '检测到缺字替换符（/□），请检查字体字形覆盖或文本编码';
    }
    if (!allowCjkSpaces && /[\u4e00-\u9fff](?:[ ]{2,}|\u3000+)[\u4e00-\u9fff]/.test(raw)) {
      const m = raw.match(/[\u4e00-\u9fff](?:[ ]{2,}|\u3000+)[\u4e00-\u9fff]/);
      return `检测到中文词句中存在异常空格白洞（"${m ? m[0] : ''}"，疑似缺字形漏渲染）`;
    }
    return null;
  }

  /**
   * v9.3.1: Shared episode-wide real-photo / screenshot reuse & low-res upscale evaluator.
   */
  function evaluateMediaReuseViolations(mediaEntries = []) {
    const violations = [];
    const scenesByAsset = new Map();
    let prevScene = null;
    let prevAssets = new Set();

    for (const entry of mediaEntries) {
      if (!entry || !entry.scene_id) continue;
      const curAssets = new Set();
      for (const a of (entry.assets || [])) {
        if (!a || !a.asset_id) continue;
        const aid = String(a.asset_id).trim().toLowerCase();
        curAssets.add(aid);
        const list = scenesByAsset.get(aid) || [];
        if (!list.includes(entry.scene_id)) list.push(entry.scene_id);
        scenesByAsset.set(aid, list);
        if (a.nat_w > 0 && a.draw_w > 0 && ((a.draw_w / a.nat_w) >= 2.0 || (a.draw_w > 1280 && a.nat_w < 1280))) {
          violations.push({
            scene_id: entry.scene_id,
            asset_id: aid,
            nat_w: a.nat_w,
            draw_w: a.draw_w,
            scale_ratio: Number((a.draw_w / a.nat_w).toFixed(2)),
            reason: `素材 "${aid}" 原生宽度仅 ${a.nat_w}px 却被拉伸至 ${a.draw_w}px（放大 ${(a.draw_w / a.nat_w).toFixed(2)}x 易发糊），请改用高清原图、设备框/画中画或高保真重绘 UI`,
          });
        }
      }
      if (prevScene && curAssets.size && prevAssets.size) {
        for (const aid of curAssets) {
          if (prevAssets.has(aid)) {
            violations.push({
              scene_id: entry.scene_id,
              prev_scene_id: prevScene,
              asset_id: aid,
              reason: `相邻场景 ${prevScene} → ${entry.scene_id} 连续复用同一实拍/截图素材 "${aid}"，请切换素材或改用原创信息图/情境演绎`,
            });
          }
        }
      }
      prevScene = curAssets.size ? entry.scene_id : null;
      prevAssets = curAssets;
    }

    for (const [aid, sids] of scenesByAsset.entries()) {
      if (sids.length > 3) {
        violations.push({
          asset_id: aid,
          count: sids.length,
          scenes: sids,
          reason: `同一实拍/截图素材 "${aid}" 在整集重复出现 ${sids.length} 次（上限 3 次：${sids.join(', ')}），禁止拿少量门店照/截图当循环墙纸`,
        });
      }
    }
    return violations;
  }

  /**
   * Shared episode-wide visual diversity & anti-rigidity evaluator (used by both finalize & mergeFrameAudits).
   */
  function evaluateVisualPatternViolations(patternEntries = []) {
    const BUILTIN_SINGLE_USE_CHARTS = new Set([
      'sculpture_bar', 'vertical_bar', 'horizontal_bars', 'horizontal_spotlight_bars',
      'pictogram_grid', 'journey_funnel', 'kpi_rail', 'pie_chart', 'donut_chart',
    ]);
    const violations = [];
    const counts = new Map();
    const skeletonCounts = new Map();
    let nonStoreWithSkeleton = 0;
    let prevNonStore = null;
    let consecSkeleton = '';
    let consecSkeletonScenes = [];

    for (const entry of patternEntries) {
      if (!entry || !entry.pattern) continue;
      const p = String(entry.pattern).toLowerCase();
      const sk = String(entry.skeleton || '').toLowerCase();
      const isCustom = p.startsWith('custom:') || p.startsWith('custom_');
      if (!isCustom && BUILTIN_SINGLE_USE_CHARTS.has(p)) {
        const seen = counts.get(p) || [];
        seen.push(entry.scene_id);
        counts.set(p, seen);
      }
      if (entry.layout_kind !== 'cinematic_store') {
        if (
          prevNonStore
          && prevNonStore.scene_id !== entry.scene_id
          && prevNonStore.pattern === p
          && sk
          && prevNonStore.skeleton === sk
        ) {
          violations.push({
            kind: 'adjacent_template_clone',
            scene_id: entry.scene_id,
            prev_scene_id: prevNonStore.scene_id,
            pattern: p,
            skeleton: sk,
            reason: `相邻非实景场景 ${prevNonStore.scene_id} 与 ${entry.scene_id} 复用了完全相同的构图骨架(${sk})与主视觉形态(${p})`,
          });
        }
        if (sk) {
          nonStoreWithSkeleton++;
          const skList = skeletonCounts.get(sk) || [];
          skList.push(entry.scene_id);
          skeletonCounts.set(sk, skList);
          if (sk === consecSkeleton) {
            consecSkeletonScenes.push(entry.scene_id);
            if (consecSkeletonScenes.length === 3) {
              violations.push({
                kind: 'consecutive_skeleton_limit',
                skeleton: sk,
                scene_ids: consecSkeletonScenes.slice(),
                reason: `非实景场景连续 3 场复用同一版式骨架 "${sk}"（${consecSkeletonScenes.join(', ')}），请切换居中留白/全宽流程/上下分层/镜像分工等构图避免画面死板`,
              });
            }
          } else {
            consecSkeleton = sk;
            consecSkeletonScenes = [entry.scene_id];
          }
        } else {
          consecSkeleton = '';
          consecSkeletonScenes = [];
        }
        prevNonStore = entry;
      }
    }
    for (const [pattern, sceneIds] of counts.entries()) {
      if (sceneIds.length > 1) {
        violations.push({
          kind: 'chart_repeat_limit',
          pattern,
          scene_ids: sceneIds,
          count: sceneIds.length,
          reason: `同一集内内置图表原语 "${pattern}" 重复出现 ${sceneIds.length} 次（上限 1 次）：${sceneIds.join(', ')}，请改用其他数据图形或按业务定制原生图形`,
        });
      }
    }
    if (nonStoreWithSkeleton >= 4) {
      for (const [sk, sceneIds] of skeletonCounts.entries()) {
        if (sceneIds.length / nonStoreWithSkeleton > 0.5) {
          violations.push({
            kind: 'skeleton_dominance_limit',
            skeleton: sk,
            scene_ids: sceneIds,
            ratio: Number((sceneIds.length / nonStoreWithSkeleton).toFixed(3)),
            reason: `版式骨架 "${sk}" 在非实景场景中占比过高（${sceneIds.length}/${nonStoreWithSkeleton} > 50%），请在居中留白、全宽流程、上下分层与左右交替间切换构图`,
          });
        }
      }
    }
    return violations;
  }

  /**
   * v9.1.0: Summarize per-scene spatial motion spans of tracked choreographed elements.
   */
  function summarizeSceneMotion(sceneId, layoutKind, choreography, elements = []) {
    let maxShift = 0;
    let maxSizeChange = 0;
    let maxScaleSpan = 0;
    for (const el of elements) {
      const shift = Math.hypot((el.max_x || 0) - (el.min_x || 0), (el.max_y || 0) - (el.min_y || 0));
      const sizeChg = Math.max(Math.abs((el.max_w || 0) - (el.min_w || 0)), Math.abs((el.max_h || 0) - (el.min_h || 0)));
      const scaleSpan = Math.abs((el.max_scale ?? 1) - (el.min_scale ?? 1));
      if (shift > maxShift) maxShift = shift;
      if (sizeChg > maxSizeChange) maxSizeChange = sizeChg;
      if (scaleSpan > maxScaleSpan) maxScaleSpan = scaleSpan;
    }
    const hasSpatialMotion = maxShift >= 24 || maxSizeChange >= 24 || maxScaleSpan >= 0.04;
    return {
      scene_id: sceneId,
      layout_kind: layoutKind || 'kinetic_metaphor',
      choreography: choreography || '',
      tracked_elements: elements.length,
      max_shift_px: Number(maxShift.toFixed(1)),
      max_size_change_px: Number(maxSizeChange.toFixed(1)),
      max_scale_span: Number(maxScaleSpan.toFixed(4)),
      has_spatial_motion: hasSpatialMotion,
      elements,
    };
  }

  /**
   * v2.1.0: Detect DOM "light-up PPT" regression where a scene pre-renders >= 55% of cards upfront at
   * dim opacity (0.06..0.65) and later only brightens opacity without spatial choreography or rig action.
   */
  function evaluateOpacityLightupViolations(domProcessSummary = [], motionSummary = [], evalOpts = {}) {
    const minFrames = Number(evalOpts.minFrames ?? 72);
    const motionByScene = new Map((motionSummary || []).map(m => [m.scene_id, m]));
    const violations = [];
    for (const dp of (domProcessSummary || [])) {
      if (!dp || !dp.scene_id) continue;
      if (dp.layout_kind === 'cinematic_store' || dp.layout_kind === 'summary_board') continue;
      if (Number(dp.frames || 0) < minFrames || Number(dp.total_beats || 0) < 2) continue;
      if (dp.has_active_rig) continue;
      const cards = Array.isArray(dp.cards) ? dp.cards.filter(c => !c.has_rig_parent) : [];
      if (cards.length < 3) continue;
      const dimStaticCards = cards.filter(c => {
        const shift = Math.hypot((c.max_x || 0) - (c.min_x || 0), (c.max_y || 0) - (c.min_y || 0));
        const sizeChg = Math.max(Math.abs((c.max_w || 0) - (c.min_w || 0)), Math.abs((c.max_h || 0) - (c.min_h || 0)));
        return c.early_dim && (c.max_opacity || 0) >= 0.72 && shift < 16 && sizeChg < 16;
      });
      const ms = motionByScene.get(dp.scene_id);
      const hasSpatial = Boolean(ms && ms.has_spatial_motion);
      if (dimStaticCards.length >= 2 && (dimStaticCards.length / cards.length) >= 0.5 && !hasSpatial) {
        violations.push({
          scene_id: dp.scene_id,
          layout_kind: dp.layout_kind || 'kinetic_metaphor',
          dim_card_count: dimStaticCards.length,
          total_cards: cards.length,
          reason: `场景 ${dp.scene_id} 在开场已提前排满 ${dimStaticCards.length}/${cards.length} 张半透明占位卡片（先灰后亮），后续仅靠改 opacity 点亮且无位移/形变/实体动作演进，属换壳 PPT 退化；请改用 WM 动作舞台或单焦点进退场重排`,
        });
      }
    }
    return violations;
  }

  /**
   * v9.4.0+: Block static PPT grid builds where >= 3 tracked content cards never move, resize, or
   * scale across a multi-second info scene (unless driven by an active progressive WM rig).
   */
  function evaluateStaticPptGridViolations(motionSummary = [], cameraSummary = [], domProcessSummary = [], evalOpts = {}) {
    const minFrames = Number(evalOpts.minFrames ?? 72);
    const camByScene = new Map((cameraSummary || []).map(c => [c.scene_id, c]));
    const domByScene = new Map((domProcessSummary || []).map(d => [d.scene_id, d]));
    const violations = [];
    for (const ms of (motionSummary || [])) {
      if (!ms || !ms.scene_id) continue;
      if (ms.layout_kind === 'cinematic_store' || ms.layout_kind === 'summary_board') continue;
      if (ms.choreography === 'steady_board' || ms.choreography === 'actor_staging') continue;
      if (Number(ms.tracked_elements || 0) < 3) continue;
      const cam = camByScene.get(ms.scene_id);
      if (cam && Number(cam.frames || 0) < minFrames) continue;
      const dp = domByScene.get(ms.scene_id);
      if (dp && dp.has_active_rig) continue;
      if (!ms.has_spatial_motion) {
        violations.push({
          scene_id: ms.scene_id,
          layout_kind: ms.layout_kind,
          choreography: ms.choreography || 'none',
          tracked_elements: ms.tracked_elements,
          max_shift_px: ms.max_shift_px,
          max_size_change_px: ms.max_size_change_px,
          max_scale_span: ms.max_scale_span,
          reason: `信息场景 ${ms.scene_id} 的 ${ms.tracked_elements} 个内容卡片全程原地静态展示（最大位移 ${ms.max_shift_px}px / 形变 ${ms.max_size_change_px}px / 缩放 ${ms.max_scale_span}），禁止静态多列网格冒充动效，请改用 WM 实体隐喻组件或 DS.evalReflowCards / DS.evalStageSplit 动作编排`,
        });
      }
    }
    return violations;
  }

  /**
   * v9.5.0: Verify sustained element-level liveness across dynamic scenes (replaces dead_cams).
   * Blocks: (1) omitting motion telemetry on multi-beat dynamic scenes, (2) static tracked elements
   * (cannot be excused by fake recordMotionBeat or camera motion), and (3) "moves on beat 1, frozen rest".
   */
  function evaluateSceneLivenessViolations(livenessSummary = [], motionSummary = [], cameraSummary = [], domProcessSummary = [], evalOpts = {}) {
    const minFrames = Number(evalOpts.minFrames ?? 72);
    const motionByScene = new Map((motionSummary || []).map(m => [m.scene_id, m]));
    const camByScene = new Map((cameraSummary || []).map(c => [c.scene_id, c]));
    const domByScene = new Map((domProcessSummary || []).map(d => [d.scene_id, d]));
    const violations = [];
    for (const lv of (livenessSummary || [])) {
      if (!lv || !lv.scene_id) continue;
      const lk = lv.layout_kind || 'kinetic_metaphor';
      if (lk !== 'kinetic_metaphor' && lk !== 'data_sculpture' && lk !== 'cinematic_store') continue;
      const cam = camByScene.get(lv.scene_id);
      const frames = Number(lv.frames || (cam && cam.frames) || 0);
      if (frames < minFrames) continue;
      const dp = domByScene.get(lv.scene_id);
      if (dp && dp.has_active_rig) continue;
      const totalBeats = Number(lv.total_beats || 0);
      const activeBeats = Number(lv.active_beat_count || 0);
      const actorMotionFrames = Number(lv.actor_motion_frames || 0);
      const explicitMotionBeats = Number(lv.explicit_motion_beats || 0);
      const ms = motionByScene.get(lv.scene_id);
      const tracked = Number(ms ? ms.tracked_elements : 0);
      const hasSpatial = Boolean(ms && ms.has_spatial_motion);
      const shotCuts = Number((cam && cam.shot_cut_count) || 0);
      const hasAnyTelemetry = tracked > 0 || explicitMotionBeats > 0 || actorMotionFrames > 0 || activeBeats > 0 || shotCuts > 0;

      if (totalBeats >= 2 && !hasAnyTelemetry) {
        violations.push({
          scene_id: lv.scene_id,
          layout_kind: lk,
          total_beats: totalBeats,
          active_beat_count: 0,
          tracked_elements: 0,
          reason: `动态场景 ${lv.scene_id} 未上报任何元素动画/演进遥测（recordMotionElement / recordMotionBeat / 接地角色动作 / 分镜切景），严禁以不埋点或静态大白框绕过动画门禁`,
        });
      } else if (tracked >= 2 && !hasSpatial && actorMotionFrames < 12 && shotCuts === 0) {
        violations.push({
          scene_id: lv.scene_id,
          layout_kind: lk,
          total_beats: totalBeats,
          active_beat_count: activeBeats,
          tracked_elements: tracked,
          reason: `动态场景 ${lv.scene_id} 的 ${tracked} 个内容卡片/元素全程无实质位移/形变/缩放，禁止静态白框原地铺满，请用 DS.evalTransformChain / DS.evalReflowCards / DS.evalStageSplit 驱动动画`,
        });
      } else if (tracked === 1 && !hasSpatial && actorMotionFrames === 0 && explicitMotionBeats === 0 && shotCuts === 0) {
        violations.push({
          scene_id: lv.scene_id,
          layout_kind: lk,
          total_beats: totalBeats,
          active_beat_count: activeBeats,
          tracked_elements: tracked,
          reason: `动态场景 ${lv.scene_id} 的元素全程无实质位移/形变/缩放，请用元素动画推进画面`,
        });
      } else if (totalBeats >= 3 && activeBeats < Math.ceil(totalBeats * 0.5) && actorMotionFrames < 12 && shotCuts === 0) {
        violations.push({
          scene_id: lv.scene_id,
          layout_kind: lk,
          total_beats: totalBeats,
          active_beat_count: activeBeats,
          active_ratio: Number((activeBeats / totalBeats).toFixed(2)),
          reason: `动态场景 ${lv.scene_id} 仅 ${activeBeats}/${totalBeats} 个节拍存在元素演进（< 50%），存在“开头动一下后半段静止”问题，请为后续节拍安排元素重排/变形/生长或分镜切景`,
        });
      }
    }
    return violations;
  }

  /**
   * v9.5.0: Block "opening full-screen spoiler dump" where an AI pre-draws >= 85% of a multi-beat
   * scene's content cards on Beat 0 with zero spatial reflow just to inflate pixel fill density.
   */
  function evaluateOpeningSpoilerDumpViolations(livenessSummary = [], motionSummary = [], cameraSummary = [], domProcessSummary = [], evalOpts = {}) {
    const minFrames = Number(evalOpts.minSpoilerFrames ?? (evalOpts.minFrames != null ? evalOpts.minFrames : 144));
    const motionByScene = new Map((motionSummary || []).map(m => [m.scene_id, m]));
    const camByScene = new Map((cameraSummary || []).map(c => [c.scene_id, c]));
    const domByScene = new Map((domProcessSummary || []).map(d => [d.scene_id, d]));
    const violations = [];
    for (const lv of (livenessSummary || [])) {
      if (!lv || !lv.scene_id) continue;
      const lk = lv.layout_kind || 'kinetic_metaphor';
      if (lk !== 'kinetic_metaphor' && lk !== 'data_sculpture') continue;
      const cam = camByScene.get(lv.scene_id);
      const frames = Number(lv.frames || (cam && cam.frames) || 0);
      const totalBeats = Number(lv.total_beats || 0);
      if (frames < minFrames || totalBeats < 3) continue;
      const dp = domByScene.get(lv.scene_id);
      if (dp && dp.has_active_rig) continue;
      const totalCards = Number(lv.all_card_count || 0);
      const b0Cards = Number(lv.beat0_card_count || 0);
      const ms = motionByScene.get(lv.scene_id);
      const hasSpatial = Boolean(ms && ms.has_spatial_motion);
      if (totalCards >= 3 && (b0Cards / totalCards) >= 0.80 && !hasSpatial) {
        violations.push({
          scene_id: lv.scene_id,
          layout_kind: lk,
          total_beats: totalBeats,
          beat0_card_count: b0Cards,
          all_card_count: totalCards,
          ratio: Number((b0Cards / totalCards).toFixed(2)),
          reason: `场景 ${lv.scene_id} 在第 1 句（Beat 0）就一次性画出了 ${b0Cards}/${totalCards} 张内容卡片且全程零空间重排，属开场全屏剧透/为凑像素密度硬塞静态 PPT；请改为开场单主角居中（DS.evalHeroToHeader / DS.evalStageSplit / DS.evalReflowCards），讲到哪句再重排展开`,
        });
      }
    }
    return violations;
  }

  /**
   * Runtime frame auditor: collects actor motion, text-actor collisions, layout mix,
   * segmented progress bar telemetry, and camera trajectory for verify_delivery.py --render-audit.
   */
  function createFrameAuditor(opts = {}) {
    const overlapTolerancePx2 = opts.overlapTolerancePx2 ?? 64;
    const floatingMovePx = opts.floatingMovePx ?? 10;
    const captionTopY = opts.captionTopY ?? 942;
    const revealLeadToleranceSec = opts.revealLeadToleranceSec ?? 0.08;
    let cur = null;
    const prevActorsByScene = new Map();
    const floatingViolations = [];
    const overlapViolations = [];
    const replayViolations = [];
    const prematureRevealViolations = [];
    const infoOverwriteViolations = [];
    const floatingPropViolations = [];
    const rapidCardFlipViolations = [];
    const redundantDataViolations = [];
    const doubleHeadlineViolations = [];
    const decorativeEnglishViolations = [];
    const smallFontViolations = [];
    const translucentOverlayViolations = [];
    const skeletonPlaceholderViolations = [];
    const missingGlyphViolations = [];
    const domOverflowViolations = [];
    const mobileFontViolations = [];
    const seenPrematureKeys = new Set();
    const seenOverwriteKeys = new Set();
    const seenFloatingPropKeys = new Set();
    const seenRedundantDataKeys = new Set();
    const seenDoubleHeadlineKeys = new Set();
    const seenDecorativeEnglishKeys = new Set();
    const seenSmallFontKeys = new Set();
    const seenTranslucentOverlayKeys = new Set();
    const seenSkeletonPlaceholderKeys = new Set();
    const seenMissingGlyphKeys = new Set();
    const seenDomOverflowKeys = new Set();
    const seenMobileFontKeys = new Set();
    const seenMetricSlotsByScene = new Map();
    const seenPersistentTextsByScene = new Map();
    const panelTimelineByScene = new Map();
    const visualPatternsByScene = new Map();
    const mediaAssetsByScene = new Map();
    const motionElementsByScene = new Map();
    const choreographyByScene = new Map();
    const sceneLivenessByScene = new Map();
    const seenRevealVisibleByScene = new Map();
    const anchorsByScene = new Map();
    const domProcessByScene = new Map();
    const beatLayouts = new Map();
    const beatOrder = [];
    const sceneCameras = new Map();
    const lastSceneTByScene = new Map();
    let totalFrames = 0;
    let progressBarInfo = null;
    const visitedNavSegments = new Set();

    function ensureLiveness(sceneId, layoutKind) {
      let lv = sceneLivenessByScene.get(sceneId);
      if (!lv) {
        lv = {
          scene_id: sceneId,
          layout_kind: layoutKind || 'kinetic_metaphor',
          frames: 0,
          firstBeatId: null,
          beats: new Set(),
          activeBeats: new Set(),
          beat0Cards: new Set(),
          allCards: new Set(),
          actorMotionFrames: 0,
          explicitMotionBeats: 0,
        };
        sceneLivenessByScene.set(sceneId, lv);
      }
      return lv;
    }

    function flushFrame() {
      if (!cur) return;
      // 1. Check floating walk (horizontal displacement within same scene without grounded walkState)
      const prevMap = prevActorsByScene.get(cur.sceneId) || new Map();
      const nextMap = new Map();
      for (const act of cur.actors) {
        const prev = prevMap.get(act.id);
        if (prev) {
          const dx = Math.abs(act.x - prev.x);
          if (dx > floatingMovePx && !act.groundedWalk && !prev.groundedWalk) {
            floatingViolations.push({
              frame: cur.frame,
              t: Number(cur.t.toFixed(3)),
              scene_id: cur.sceneId,
              beat_id: cur.beatId,
              actor: act.id,
              dx: Number(dx.toFixed(1)),
              reason: 'Actor moved horizontally without grounded walkState (floating walk)',
            });
          }
        }
        nextMap.set(act.id, act);
      }
      prevActorsByScene.set(cur.sceneId, nextMap);

      // 2. Check text-actor overlap, caption-zone intrusion & bubble vocal-onset sync
      for (const txt of cur.texts) {
        if (txt.kind === 'bubble' && cur.speechStart != null && cur.t < cur.speechStart - revealLeadToleranceSec) {
          const key = `${cur.sceneId}|${cur.beatId}|bubble|${txt.id}`;
          if (!seenPrematureKeys.has(key)) {
            seenPrematureKeys.add(key);
            prematureRevealViolations.push({
              frame: cur.frame,
              t: Number(cur.t.toFixed(3)),
              target_t: Number(cur.speechStart.toFixed(3)),
              lead_sec: Number((cur.speechStart - cur.t).toFixed(3)),
              scene_id: cur.sceneId,
              beat_id: cur.beatId,
              item_id: txt.id,
              reason: 'Speaker bubble appeared before actual vocal onset (speech_start)',
            });
          }
        }
        for (const act of cur.actors) {
          const hitHead = overlapArea(txt.rect, act.headRect);
          const hitBody = overlapArea(txt.rect, act.bodyRect);
          if (hitHead > overlapTolerancePx2 || hitBody > overlapTolerancePx2) {
            overlapViolations.push({
              frame: cur.frame,
              t: Number(cur.t.toFixed(3)),
              scene_id: cur.sceneId,
              beat_id: cur.beatId,
              text_id: txt.id,
              text_kind: txt.kind,
              actor: act.id,
              overlap_px2: Math.round(Math.max(hitHead, hitBody)),
            });
          }
        }
        if (txt.kind !== 'caption' && txt.kind !== 'progress' && (txt.rect.y + txt.rect.h) > captionTopY) {
          overlapViolations.push({
            frame: cur.frame,
            t: Number(cur.t.toFixed(3)),
            scene_id: cur.sceneId,
            beat_id: cur.beatId,
            text_id: txt.id,
            text_kind: txt.kind,
            actor: 'caption_safe_zone',
            overlap_px2: Math.round((txt.rect.y + txt.rect.h - captionTopY) * txt.rect.w),
          });
        }
      }
      // 3. v9.0.0: Check same-frame duplicate data carriers (chart + repeating KPI cards) & double L1 headlines
      const byFingerprint = new Map();
      for (const dc of cur.dataCarriers) {
        if (!dc.fp) continue;
        const prev = byFingerprint.get(dc.fp);
        if (prev && prev.carrierId !== dc.carrierId) {
          const key = `${cur.sceneId}|redundant|${dc.fp}|${[prev.carrierId, dc.carrierId].sort().join('+')}`;
          if (!seenRedundantDataKeys.has(key)) {
            seenRedundantDataKeys.add(key);
            redundantDataViolations.push({
              frame: cur.frame,
              t: Number(cur.t.toFixed(3)),
              scene_id: cur.sceneId,
              beat_id: cur.beatId,
              carriers: [prev.carrierId, dc.carrierId],
              kinds: [prev.kind, dc.kind],
              fingerprint: dc.fp,
              reason: '同屏出现两套载体复述同一组数据（如主图与辅助卡片重复），请删除重复载体并改用主图居中留白或“证据 + 高一维洞察”分工（不限左右方位）',
            });
          }
        } else if (!prev) {
          byFingerprint.set(dc.fp, dc);
        }
      }
      if (cur.headlines.size >= 2) {
        const ids = Array.from(cur.headlines).sort();
        const key = `${cur.sceneId}|double_headline|${ids.join('+')}`;
        if (!seenDoubleHeadlineKeys.has(key)) {
          seenDoubleHeadlineKeys.add(key);
          doubleHeadlineViolations.push({
            frame: cur.frame,
            t: Number(cur.t.toFixed(3)),
            scene_id: cur.sceneId,
            beat_id: cur.beatId,
            headline_ids: ids,
            reason: '同屏叠加出现多套 L1 主标题，请保留唯一观点大标题 + 极简眉标',
          });
        }
      }
      cur = null;
    }

    function beginFrame(frameIndex, t, resolved, layoutKind, cam = null) {
      flushFrame();
      if (typeof window !== 'undefined' && window.__BRIDGE_SKIP_AUDIT__) { cur = null; return; }
      totalFrames++;
      const sceneId = resolved.sceneId;
      const beatId = resolved.beatId;
      const lk = layoutKind || resolved.layoutKind || 'kinetic_metaphor';

      // Detect sceneT resetting backward inside the same scene_id
      if (lastSceneTByScene.has(sceneId) && resolved.sceneT + 0.05 < lastSceneTByScene.get(sceneId)) {
        replayViolations.push({
          frame: frameIndex,
          t: Number(t.toFixed(3)),
          scene_id: sceneId,
          beat_id: beatId,
          reason: 'sceneT reset backward inside same scene_id (animation replay)',
        });
      }
      lastSceneTByScene.set(sceneId, resolved.sceneT);

      if (!beatLayouts.has(beatId)) {
        beatLayouts.set(beatId, lk);
        beatOrder.push({ beat_id: beatId, scene_id: sceneId, layout_kind: lk });
      }

      const lv = ensureLiveness(sceneId, lk);
      lv.frames++;
      if (!lv.firstBeatId) lv.firstBeatId = beatId;
      lv.beats.add(beatId);

      if (cam) {
        const cx = cam.x || 0;
        const cy = cam.y || 0;
        const cz = cam.zoom ?? 1;
        const camIntent = String(cam.intent || cam.camera_intent || cam.cameraIntent || '').trim().toLowerCase();
        const sc = sceneCameras.get(sceneId) || {
          scene_id: sceneId,
          layout_kind: lk,
          cameraIntent: camIntent || '',
          intentionalCamera: INTENTIONAL_CAMERA_SET.has(camIntent),
          minX: cx, maxX: cx,
          minY: cy, maxY: cy,
          minZoom: cz, maxZoom: cz,
          frames: 0,
          movingFrames: 0,
          curConsecMove: 0,
          maxConsecMove: 0,
          continuousDriftFrames: 0,
          shotCutCount: 0,
          prevX: cx, prevY: cy, prevZ: cz,
          anchorX: cx, dirX: 0, xReversals: 0,
          anchorY: cy, dirY: 0, yReversals: 0,
        };
        if (camIntent && !sc.cameraIntent) {
          sc.cameraIntent = camIntent;
          sc.intentionalCamera = INTENTIONAL_CAMERA_SET.has(camIntent);
        }
        sc.minX = Math.min(sc.minX, cx);
        sc.maxX = Math.max(sc.maxX, cx);
        sc.minY = Math.min(sc.minY, cy);
        sc.maxY = Math.max(sc.maxY, cy);
        sc.minZoom = Math.min(sc.minZoom, cz);
        sc.maxZoom = Math.max(sc.maxZoom, cz);
        if (sc.frames > 0) {
          const dx = cx - sc.prevX;
          const dy = cy - sc.prevY;
          const dz = cz - sc.prevZ;
          // v9.4.0: Sensitive step threshold catches slow Ken Burns push-ins (e.g. 0.045 over 15s = 0.000125/frame)
          const isStep = Math.abs(dx) > 0.05 || Math.abs(dy) > 0.05 || Math.abs(dz) > 0.00005;
          if (isStep) {
            sc.movingFrames++;
            sc.curConsecMove++;
            if (sc.curConsecMove > sc.maxConsecMove) sc.maxConsecMove = sc.curConsecMove;
          } else if (sc.curConsecMove > 0) {
            if (sc.curConsecMove === 1) sc.shotCutCount++;
            else if (sc.curConsecMove >= 3) sc.continuousDriftFrames += sc.curConsecMove;
            sc.curConsecMove = 0;
          }
          // Count meaningful direction reversals (>= 8px travel before reversing) to catch aimless swaying
          if (sc.dirX === 0) {
            if (Math.abs(cx - sc.anchorX) >= 8) { sc.dirX = cx > sc.anchorX ? 1 : -1; sc.anchorX = cx; }
          } else if (sc.dirX > 0) {
            if (cx > sc.anchorX) sc.anchorX = cx;
            else if (sc.anchorX - cx >= 8) { sc.xReversals++; sc.dirX = -1; sc.anchorX = cx; }
          } else {
            if (cx < sc.anchorX) sc.anchorX = cx;
            else if (cx - sc.anchorX >= 8) { sc.xReversals++; sc.dirX = 1; sc.anchorX = cx; }
          }
          if (sc.dirY === 0) {
            if (Math.abs(cy - sc.anchorY) >= 8) { sc.dirY = cy > sc.anchorY ? 1 : -1; sc.anchorY = cy; }
          } else if (sc.dirY > 0) {
            if (cy > sc.anchorY) sc.anchorY = cy;
            else if (sc.anchorY - cy >= 8) { sc.yReversals++; sc.dirY = -1; sc.anchorY = cy; }
          } else {
            if (cy < sc.anchorY) sc.anchorY = cy;
            else if (cy - sc.anchorY >= 8) { sc.yReversals++; sc.dirY = 1; sc.anchorY = cy; }
          }
        }
        sc.prevX = cx; sc.prevY = cy; sc.prevZ = cz;
        sc.frames++;
        sceneCameras.set(sceneId, sc);
      }

      cur = {
        frame: frameIndex,
        t,
        speechStart: resolved.speechStart ?? null,
        sceneId,
        beatId,
        layoutKind: lk,
        actors: [],
        texts: [],
        dataCarriers: [],
        headlines: new Set(),
      };
    }

    function recordActor(id, bounds, walkState = null) {
      if (!cur || !bounds) return;
      const groundedWalk = Boolean(walkState && (walkState.walking || walkState.walkWeight > 0));
      cur.actors.push({
        id: String(id),
        x: bounds.rootX,
        footY: bounds.footY,
        headRect: bounds.headRect,
        bodyRect: bounds.bodyRect,
        groundedWalk,
      });
      if (groundedWalk) {
        const lv = ensureLiveness(cur.sceneId, cur.layoutKind);
        lv.actorMotionFrames++;
        lv.activeBeats.add(cur.beatId);
      }
    }

    function recordText(id, rect, kind = 'label', meta = null) {
      if (!cur || !rect) return;
      cur.texts.push({ id: String(id), rect, kind });
      if (meta && typeof meta === 'object') {
        if (meta.text) {
          const badEn = detectDecorativeEnglish(meta.text, meta.allowEnglishTerms);
          if (badEn.length) {
            const key = `${cur.sceneId}|en|${id}|${badEn.join(',')}`;
            if (!seenDecorativeEnglishKeys.has(key)) {
              seenDecorativeEnglishKeys.add(key);
              decorativeEnglishViolations.push({
                frame: cur.frame,
                t: Number(cur.t.toFixed(3)),
                scene_id: cur.sceneId,
                beat_id: cur.beatId,
                text_id: String(id),
                tokens: badEn,
                text: String(meta.text).slice(0, 80),
                reason: `中文课程画面出现无业务意义的英文装饰词（${badEn.join(' / ')}），请改为清晰中文`,
              });
            }
          }
          const holeReason = detectMissingGlyphHole(meta.text, meta.allowCjkSpaces === true);
          if (holeReason) {
            const gKey = `${cur.sceneId}|glyph|${id}`;
            if (!seenMissingGlyphKeys.has(gKey)) {
              seenMissingGlyphKeys.add(gKey);
              missingGlyphViolations.push({
                frame: cur.frame,
                t: Number(cur.t.toFixed(3)),
                scene_id: cur.sceneId,
                beat_id: cur.beatId,
                text_id: String(id),
                text: String(meta.text).slice(0, 80),
                reason: holeReason,
              });
            }
          }
        }
        if (meta.fontSize != null && !SMALL_FONT_EXEMPT_KINDS.has(kind)) {
          const fs = Number(meta.fontSize);
          const minPx = (kind === 'sub' || kind === 'eyebrow' || kind === 'meta' || kind === 'caption') ? 18 : 22;
          if (Number.isFinite(fs) && fs < minPx) {
            const key = `${cur.sceneId}|font|${id}|${fs}`;
            if (!seenSmallFontKeys.has(key)) {
              seenSmallFontKeys.add(key);
              smallFontViolations.push({
                frame: cur.frame,
                t: Number(cur.t.toFixed(3)),
                scene_id: cur.sceneId,
                beat_id: cur.beatId,
                text_id: String(id),
                kind,
                font_size: fs,
                min_font_size: minPx,
                reason: `1080p 画布文字过小（${id}: ${fs}px < ${minPx}px 底线），请放大字号或精简单卡条目`,
              });
            }
          }
        }
        if (cur.layoutKind === 'cinematic_store') {
          const bgA = meta.bgAlpha != null ? Number(meta.bgAlpha) : null;
          const cardA = meta.cardAlpha != null ? Number(meta.cardAlpha) : null;
          if ((Number.isFinite(bgA) && bgA < 0.98) || (Number.isFinite(cardA) && cardA < 0.98)) {
            const key = `${cur.sceneId}|alpha|${id}`;
            if (!seenTranslucentOverlayKeys.has(key)) {
              seenTranslucentOverlayKeys.add(key);
              translucentOverlayViolations.push({
                frame: cur.frame,
                t: Number(cur.t.toFixed(3)),
                scene_id: cur.sceneId,
                beat_id: cur.beatId,
                text_id: String(id),
                bg_alpha: bgA,
                card_alpha: cardA,
                reason: '实景门店叠放信息卡禁止半透明底板或整卡降 globalAlpha（易透出背后货架糊住文字），请改用 100% 实底并用实色灰字退阶',
              });
            }
          }
        }
      }
      // v9.5.0: Auto-track content cards on info scenes so static white-box PPTs cannot bypass motion gates
      const isContentCard = (kind === 'card' || kind === 'choreo_card')
        && cur.layoutKind !== 'summary_board'
        && cur.layoutKind !== 'cinematic_store'
        && Number(rect.w || 0) >= 120
        && Number(rect.h || 0) >= 60;
      if (isContentCard || (meta && typeof meta === 'object' && meta.trackMotion)) {
        recordMotionElement(id, rect, { scale: (meta && typeof meta === 'object' ? meta.scale : null) ?? 1 });
      }
      if (kind === 'card' || kind === 'choreo_card' || kind === 'kpi' || kind === 'evidence') {
        const lvCard = ensureLiveness(cur.sceneId, cur.layoutKind);
        if (!lvCard.firstBeatId) lvCard.firstBeatId = cur.beatId;
        lvCard.allCards.add(String(id));
        if (cur.beatId === lvCard.firstBeatId) lvCard.beat0Cards.add(String(id));
      }
      // v8.2.0: detect distinct kpi/evidence items overwriting the exact same screen slot inside one scene
      if (kind === 'kpi' || kind === 'evidence') {
        const sMap = seenPersistentTextsByScene.get(cur.sceneId) || new Map();
        const curArea = Math.max(1, (rect.w || 0) * (rect.h || 0));
        for (const [prevId, prev] of sMap.entries()) {
          if (prevId === String(id)) continue;
          const ov = overlapArea(rect, prev.rect);
          const minA = Math.max(1, Math.min(curArea, (prev.rect.w || 0) * (prev.rect.h || 0)));
          if (ov / minA >= 0.72 && cur.frame > prev.lastFrame) {
            const key = `${cur.sceneId}|overwrite_text|${prevId}->${id}`;
            if (!seenOverwriteKeys.has(key)) {
              seenOverwriteKeys.add(key);
              infoOverwriteViolations.push({
                frame: cur.frame,
                t: Number(cur.t.toFixed(3)),
                scene_id: cur.sceneId,
                beat_id: cur.beatId,
                slot_id: `${prevId}->${id}`,
                prev_label: prevId,
                next_label: String(id),
                reason: '同类并列指标/事件卡片在同一坐标原地覆盖前一条，请改用 VM.drawKpiRail / VM.drawCumulativeStack 累进保留',
              });
            }
          }
        }
        sMap.set(String(id), { rect, lastFrame: cur.frame });
        seenPersistentTextsByScene.set(cur.sceneId, sMap);
      }
    }

    /**
     * v8.2.0: Record a named metric slot so in-place semantic label overwrites inside the same scene are blocked.
     */
    function recordMetricSlot(slotId, label, value = '', rect = null) {
      if (!cur || !slotId) return;
      const sid = cur.sceneId;
      const sMap = seenMetricSlotsByScene.get(sid) || new Map();
      const k = String(slotId);
      const lbl = String(label || '').trim();
      const prev = sMap.get(k);
      if (prev && prev.label && lbl && prev.label !== lbl) {
        const key = `${sid}|metric_slot|${k}|${prev.label}->${lbl}`;
        if (!seenOverwriteKeys.has(key)) {
          seenOverwriteKeys.add(key);
          infoOverwriteViolations.push({
            frame: cur.frame,
            t: Number(cur.t.toFixed(3)),
            scene_id: sid,
            beat_id: cur.beatId,
            slot_id: k,
            prev_label: prev.label,
            next_label: lbl,
            reason: '同一指标槽位在同场内原地改写不同指标项，请改用 VM.drawKpiRail 累进并列展示',
          });
        }
      }
      sMap.set(k, { label: lbl, value: String(value || ''), rect });
      seenMetricSlotsByScene.set(sid, sMap);
      if (rect) recordText(`${k}:${lbl}`, rect, 'kpi');
    }

    /**
     * v8.2.0: Record a scene prop so unattached/non-interactive floating props in cinematic_store are blocked.
     * opts: { attachment: 'hand' | 'table' | 'handover' | 'inset' | 'floating', interactive?: boolean }
     */
    function recordProp(id, rect = null, opts = {}) {
      if (!cur) return;
      const att = String(opts.attachment || 'floating');
      const interactive = Boolean(opts.interactive);
      const grounded = att === 'hand' || att === 'table' || att === 'handover' || att === 'inset';
      if (cur.layoutKind === 'cinematic_store' && (!grounded || (att === 'floating' && !interactive))) {
        const key = `${cur.sceneId}|prop|${id}`;
        if (!seenFloatingPropKeys.has(key)) {
          seenFloatingPropKeys.add(key);
          floatingPropViolations.push({
            frame: cur.frame,
            t: Number(cur.t.toFixed(3)),
            scene_id: cur.sceneId,
            beat_id: cur.beatId,
            prop_id: String(id),
            attachment: att,
            interactive,
            reason: 'cinematic_store 实景门店禁止摆放无接地、无手部绑定、无互动的悬空道具，请使用桌面展机、heldProp / drawHandoverProp 或 drawScreenInset',
          });
        }
      }
    }

    /**
     * v8.2.0: Record major container panels in kinetic_metaphor/data_sculpture scenes to block rapid PPT card flipping.
     * opts: { contentKey: string }
     */
    function recordPanel(id, rect, opts = {}) {
      if (!cur || !rect) return;
      if (cur.layoutKind !== 'kinetic_metaphor' && cur.layoutKind !== 'data_sculpture') return;
      const areaRatio = ((rect.w || 0) * (rect.h || 0)) / (1920 * 1080);
      if (areaRatio < 0.28) return;
      const pKey = `${cur.sceneId}|${id}`;
      const contentKey = String(opts.contentKey ?? cur.beatId);
      const list = panelTimelineByScene.get(pKey) || [];
      const last = list[list.length - 1];
      if (!last || last.contentKey !== contentKey) {
        list.push({
          scene_id: cur.sceneId,
          panel_id: String(id),
          contentKey,
          startT: cur.t,
          endT: cur.t,
          areaRatio: Number(areaRatio.toFixed(3)),
        });
      } else {
        last.endT = cur.t;
      }
      panelTimelineByScene.set(pKey, list);
    }

    /**
     * Record a spoken-reveal item so the auditor blocks visual elements appearing ahead of narration.
     * Pass `targetAbsTime` (or `resolved.sceneStart + targetSceneT`) when the item becomes visible.
     */
    function recordReveal(id, targetAbsTime, isVisible = true) {
      if (!cur || !isVisible || targetAbsTime == null) return;
      let seen = seenRevealVisibleByScene.get(cur.sceneId);
      if (!seen) { seen = new Set(); seenRevealVisibleByScene.set(cur.sceneId, seen); }
      const rk = String(id);
      if (!seen.has(rk)) {
        seen.add(rk);
        ensureLiveness(cur.sceneId, cur.layoutKind).activeBeats.add(cur.beatId);
      }
      const target = Number(targetAbsTime);
      if (Number.isFinite(target) && cur.t < target - revealLeadToleranceSec) {
        const key = `${cur.sceneId}|reveal|${id}`;
        if (!seenPrematureKeys.has(key)) {
          seenPrematureKeys.add(key);
          prematureRevealViolations.push({
            frame: cur.frame,
            t: Number(cur.t.toFixed(3)),
            target_t: Number(target.toFixed(3)),
            lead_sec: Number((target - cur.t).toFixed(3)),
            scene_id: cur.sceneId,
            beat_id: cur.beatId,
            item_id: String(id),
            reason: 'Visual element revealed ahead of narration anchor',
          });
        }
      }
    }

    function recordProgressBar(navInfo) {
      if (!navInfo) return;
      if (!progressBarInfo) {
        progressBarInfo = {
          mode: navInfo.mode || 'segmented',
          style: navInfo.style || 'inline_pill',
          segment_count: Number(navInfo.segment_count || 0),
          labels: Array.isArray(navInfo.labels) ? navInfo.labels.slice() : [],
          bar_top_y: navInfo.barTopY ?? null,
        };
      }
      if (navInfo.activeIdx != null) {
        visitedNavSegments.add(Number(navInfo.activeIdx));
      }
    }

    /**
     * v9.0.0: Record a data carrier with a semantic fingerprint (e.g. sorted metric keys/values)
     * so same-frame duplicate carriers (chart + repeating KPI rail) are blocked automatically.
     */
    function recordDataCarrier(carrierId, dataFingerprint, rect = null, kind = 'chart') {
      if (!cur || !carrierId) return;
      const fp = Array.isArray(dataFingerprint)
        ? dataFingerprint.map(x => String(x || '').trim().toLowerCase()).filter(Boolean).sort().join('|')
        : String(dataFingerprint || '').trim().toLowerCase();
      cur.dataCarriers.push({ carrierId: String(carrierId), fp, rect, kind: String(kind || 'chart') });
    }

    /**
     * v9.0.0: Record an L1 headline block so stacked double titles in the same frame are blocked.
     */
    function recordHeadline(headlineId, rect = null, meta = null) {
      if (!cur || !headlineId) return;
      cur.headlines.add(String(headlineId));
      if (rect) recordText(`headline:${headlineId}`, rect, 'headline', meta);
      else if (meta && meta.text) recordText(`headline:${headlineId}`, { x: 0, y: 0, w: 0, h: 0 }, 'headline', meta);
    }

    /**
     * v9.0.0: Record the primary visual pattern & layout skeleton for the current scene so Gate A
     * enforces single-episode chart variety and prevents adjacent template cloning.
     */
    function recordVisualPattern(patternKind, opts = {}) {
      if (!cur || !patternKind) return;
      const sid = cur.sceneId;
      if (!visualPatternsByScene.has(sid)) {
        visualPatternsByScene.set(sid, {
          scene_id: sid,
          layout_kind: cur.layoutKind,
          pattern: String(patternKind).trim().toLowerCase(),
          skeleton: String(opts.skeleton || '').trim().toLowerCase(),
        });
      }
    }

    /**
     * v9.3.1: Record external real-photo / screenshot media assets drawn in the current scene
     * so Gate A catches wallpaper recycling (>3 scenes or adjacent repeat) and blurry upscaling.
     */
    function recordMediaAsset(assetId, rect = null, opts = {}) {
      if (!cur || !assetId) return;
      const sid = cur.sceneId;
      const aid = String(assetId).trim().toLowerCase();
      let rec = mediaAssetsByScene.get(sid);
      if (!rec) {
        rec = { scene_id: sid, assets: new Map() };
        mediaAssetsByScene.set(sid, rec);
      }
      const drawW = rect ? Math.round(Number(rect.w || 0)) : Math.round(Number(opts.drawW || 0));
      const natW = Math.round(Number(opts.naturalWidth || opts.natW || 0));
      const prev = rec.assets.get(aid);
      if (!prev) {
        rec.assets.set(aid, { asset_id: aid, nat_w: natW, draw_w: drawW });
      } else {
        if (natW > 0) prev.nat_w = natW;
        if (drawW > prev.draw_w) prev.draw_w = drawW;
      }
    }

    /**
     * v9.1.0: Record a content card / diagram element's live bounds & scale so Gate A verifies
     * true spatial choreography (reflow, hero-to-dock, scale emphasis) rather than static PPT slots.
     */
    function recordMotionElement(id, rect, opts = {}) {
      if (!cur || !id || !rect) return;
      const sid = cur.sceneId;
      const eid = String(id);
      const x = Number(rect.x || 0);
      const y = Number(rect.y || 0);
      const w = Number(rect.w || 0);
      const h = Number(rect.h || 0);
      const scale = Number(opts.scale ?? 1);
      let sMap = motionElementsByScene.get(sid);
      if (!sMap) {
        sMap = { layout_kind: cur.layoutKind, elements: new Map() };
        motionElementsByScene.set(sid, sMap);
      }
      const lv = ensureLiveness(sid, cur.layoutKind);
      const prev = sMap.elements.get(eid);
      if (!prev) {
        sMap.elements.set(eid, {
          id: eid,
          min_x: x, max_x: x,
          min_y: y, max_y: y,
          min_w: w, max_w: w,
          min_h: h, max_h: h,
          min_scale: scale, max_scale: scale,
          last_x: x, last_y: y, last_w: w, last_h: h, last_scale: scale,
          frames: 1,
        });
        if (lv.beats.size > 1) lv.activeBeats.add(cur.beatId);
      } else {
        const stepShift = Math.hypot(x - prev.last_x, y - prev.last_y);
        const stepSize = Math.max(Math.abs(w - prev.last_w), Math.abs(h - prev.last_h));
        const stepScale = Math.abs(scale - prev.last_scale);
        if (stepShift >= 1.5 || stepSize >= 1.5 || stepScale >= 0.003) {
          lv.activeBeats.add(cur.beatId);
        }
        prev.min_x = Math.min(prev.min_x, x);
        prev.max_x = Math.max(prev.max_x, x);
        prev.min_y = Math.min(prev.min_y, y);
        prev.max_y = Math.max(prev.max_y, y);
        prev.min_w = Math.min(prev.min_w, w);
        prev.max_w = Math.max(prev.max_w, w);
        prev.min_h = Math.min(prev.min_h, h);
        prev.max_h = Math.max(prev.max_h, h);
        prev.min_scale = Math.min(prev.min_scale, scale);
        prev.max_scale = Math.max(prev.max_scale, scale);
        prev.last_x = x; prev.last_y = y; prev.last_w = w; prev.last_h = h; prev.last_scale = scale;
        prev.frames++;
      }
    }

    /**
     * v9.4.0: Record custom non-box element motion (path growth, morphing, prop action, chart evolution)
     * so scene_motion_liveness recognizes real content animation on locked-camera scenes.
     */
    function recordMotionBeat(kind = 'element_motion', magnitude = 1) {
      if (!cur) return;
      const lv = ensureLiveness(cur.sceneId, cur.layoutKind);
      if (!lv.activeBeats.has(cur.beatId)) {
        lv.activeBeats.add(cur.beatId);
        lv.explicitMotionBeats++;
      }
    }

    /**
     * v9.4.0: Record a named cross-scene visual anchor (Magic Move handoff token) for continuity telemetry.
     */
    function recordAnchor(token, rect, opts = {}) {
      if (!cur || !token || !rect) return;
      const sid = cur.sceneId;
      let aMap = anchorsByScene.get(sid);
      if (!aMap) { aMap = new Map(); anchorsByScene.set(sid, aMap); }
      aMap.set(String(token), {
        token: String(token),
        x: Number(rect.x || 0),
        y: Number(rect.y || 0),
        w: Number(rect.w || 0),
        h: Number(rect.h || 0),
        scale: Number(opts.scale ?? 1),
        side: String(opts.side || 'both'),
      });
    }

    /**
     * v9.1.0: Declare the active spatial choreography mode for the current scene.
     */
    function recordChoreography(mode) {
      if (!cur || !mode) return;
      if (!choreographyByScene.has(cur.sceneId)) {
        choreographyByScene.set(cur.sceneId, String(mode).trim().toLowerCase());
      }
    }

    /**
     * v9.1.0: Audit dashed wireframe skeleton placeholder boxes; banned by default in favor of
     * dynamic reflow / hero-to-dock unless `opts.allowPlaceholder === true` (e.g., workbook form).
     */
    function recordSkeletonPlaceholder(id, rect = null, opts = {}) {
      if (!cur || opts.allowPlaceholder === true) return;
      const key = `${cur.sceneId}|skel|${id}`;
      if (!seenSkeletonPlaceholderKeys.has(key)) {
        seenSkeletonPlaceholderKeys.add(key);
        skeletonPlaceholderViolations.push({
          frame: cur.frame,
          t: Number(cur.t.toFixed(3)),
          scene_id: cur.sceneId,
          beat_id: cur.beatId,
          placeholder_id: String(id),
          rect: rect || null,
          reason: '信息页禁止使用虚线灰条骨架占位槽（易显 PPT 填空感），请改用 DS.evalReflowCards 动态重排或主角入坞',
        });
      }
    }

    function finalize() {
      flushFrame();
      const layoutCounts = {};
      let maxConsecCard = 0, curConsecCard = 0;
      for (const b of beatOrder) {
        layoutCounts[b.layout_kind] = (layoutCounts[b.layout_kind] || 0) + 1;
        if (b.layout_kind === 'card_box') {
          curConsecCard++;
          if (curConsecCard > maxConsecCard) maxConsecCard = curConsecCard;
        } else {
          curConsecCard = 0;
        }
      }
      const totalBeats = Math.max(1, beatOrder.length);
      const cardBoxRatio = Number(((layoutCounts.card_box || 0) / totalBeats).toFixed(3));
      const summaryBoardRatio = Number(((layoutCounts.summary_board || 0) / totalBeats).toFixed(3));
      const cameraSwayViolations = [];
      const gratuitousCameraViolations = [];
      const cameraSummary = Array.from(sceneCameras.values()).map(sc => {
        // Flush any trailing consecutive move run
        let driftFrames = sc.continuousDriftFrames || 0;
        let shotCuts = sc.shotCutCount || 0;
        if (sc.curConsecMove === 1) shotCuts++;
        else if (sc.curConsecMove >= 3) driftFrames += sc.curConsecMove;

        const panSpan = Number(Math.hypot(sc.maxX - sc.minX, sc.maxY - sc.minY).toFixed(1));
        const zoomSpan = Number((sc.maxZoom - sc.minZoom).toFixed(4));
        const movingRatio = Number((sc.movingFrames / Math.max(1, sc.frames - 1)).toFixed(3));
        const reversals = sc.xReversals + sc.yReversals;
        if (sc.layout_kind === 'summary_board' || sc.layout_kind === 'card_box') {
          if (panSpan > 12 || zoomSpan > 0.025) {
            cameraSwayViolations.push({
              scene_id: sc.scene_id,
              layout_kind: sc.layout_kind,
              pan_span_px: panSpan,
              zoom_span: zoomSpan,
              reason: 'summary_board/card_box 信息总结板书禁止缩放平移晃动，请保持定机位并靠逐条揭示推进',
            });
          }
        } else if (
          (sc.layout_kind === 'kinetic_metaphor' || sc.layout_kind === 'data_sculpture' || sc.layout_kind === 'cinematic_store')
          && driftFrames >= 6
          && reversals >= 1
        ) {
          cameraSwayViolations.push({
            scene_id: sc.scene_id,
            layout_kind: sc.layout_kind,
            moving_ratio: movingRatio,
            direction_reversals: reversals,
            pan_span_px: panSpan,
            zoom_span: zoomSpan,
            reason: '场景镜头存在连续漂移与往返摇晃，禁止左右晃动运镜；请使用定机位（DS.steadyCamera）或分镜切景（DS.evalShotCuts）',
          });
        }
        // BUG-003: Allow explicitly declared intentional camera motion (ken_burns, slow_push_in,
        // unified_canvas_pan, camera_rig) when smooth without aimless back-and-forth swaying;
        // undeclared camera drift is still blocked.
        const isAllowedIntentional = Boolean(sc.intentionalCamera) && reversals === 0;
        if (driftFrames >= 4 && (zoomSpan > 0.008 || panSpan > 6) && !isAllowedIntentional) {
          gratuitousCameraViolations.push({
            scene_id: sc.scene_id,
            layout_kind: sc.layout_kind,
            camera_intent: sc.cameraIntent || null,
            continuous_drift_frames: driftFrames,
            max_consec_move: sc.maxConsecMove || 0,
            shot_cut_count: shotCuts,
            pan_span_px: panSpan,
            zoom_span: zoomSpan,
            reason: '检测到未声明的镜头漂移/缓慢推进；如需 4C/4E 合法运镜请显式声明 intent（ken_burns / slow_push_in / unified_canvas_pan / camera_rig），否则请保持定机位（DS.steadyCamera）或分镜切景（DS.evalShotCuts）',
          });
        }
        return {
          scene_id: sc.scene_id,
          layout_kind: sc.layout_kind,
          camera_intent: sc.cameraIntent || null,
          intentional_camera: Boolean(sc.intentionalCamera),
          pan_span_px: panSpan,
          zoom_span: zoomSpan,
          min_x: Number(sc.minX.toFixed(2)),
          max_x: Number(sc.maxX.toFixed(2)),
          min_y: Number(sc.minY.toFixed(2)),
          max_y: Number(sc.maxY.toFixed(2)),
          min_zoom: Number(sc.minZoom.toFixed(5)),
          max_zoom: Number(sc.maxZoom.toFixed(5)),
          moving_ratio: movingRatio,
          direction_reversals: reversals,
          continuous_drift_frames: driftFrames,
          max_consec_move: sc.maxConsecMove || 0,
          shot_cut_count: shotCuts,
          frames: sc.frames,
        };
      });
      // v8.2.0: finalize rapid PPT card-flip detection (>= 3 consecutive large panel swaps each < 5.0s)
      for (const [, spans] of panelTimelineByScene.entries()) {
        let fastRun = [];
        for (const sp of spans) {
          const dur = Math.max(0, sp.endT - sp.startT);
          if (dur < 5.0) {
            fastRun.push(sp);
          } else {
            if (fastRun.length >= 3) {
              rapidCardFlipViolations.push({
                scene_id: fastRun[0].scene_id,
                panel_id: fastRun[0].panel_id,
                swaps: fastRun.length,
                avg_sec: Number((fastRun.reduce((s, x) => s + (x.endT - x.startT), 0) / fastRun.length).toFixed(2)),
                area_ratio: fastRun[0].areaRatio,
                reason: 'kinetic_metaphor/data_sculpture 中出现大面积卡片高频翻页（每屏 <5s 连续 >=3 次），属伪装 PPT 快闪，请改用开放画布累进舞台（10-24s/主题）',
              });
            }
            fastRun = [];
          }
        }
        if (fastRun.length >= 3) {
          rapidCardFlipViolations.push({
            scene_id: fastRun[0].scene_id,
            panel_id: fastRun[0].panel_id,
            swaps: fastRun.length,
            avg_sec: Number((fastRun.reduce((s, x) => s + (x.endT - x.startT), 0) / fastRun.length).toFixed(2)),
            area_ratio: fastRun[0].areaRatio,
            reason: 'kinetic_metaphor/data_sculpture 中出现大面积卡片高频翻页（每屏 <5s 连续 >=3 次），属伪装 PPT 快闪，请改用开放画布累进舞台（10-24s/主题）',
          });
        }
      }

      const visualPatternSummary = Array.from(visualPatternsByScene.values());
      const visualPatternViolations = evaluateVisualPatternViolations(visualPatternSummary);
      const mediaAssetSummary = Array.from(mediaAssetsByScene.values()).map(r => ({
        scene_id: r.scene_id,
        assets: Array.from(r.assets.values()),
      }));
      const mediaReuseViolations = evaluateMediaReuseViolations(mediaAssetSummary);

      const motionSummary = [];
      for (const [sid, sData] of motionElementsByScene.entries()) {
        const elems = Array.from(sData.elements.values()).map(el => ({
          id: el.id,
          min_x: Number(el.min_x.toFixed(1)),
          max_x: Number(el.max_x.toFixed(1)),
          min_y: Number(el.min_y.toFixed(1)),
          max_y: Number(el.max_y.toFixed(1)),
          min_w: Number(el.min_w.toFixed(1)),
          max_w: Number(el.max_w.toFixed(1)),
          min_h: Number(el.min_h.toFixed(1)),
          max_h: Number(el.max_h.toFixed(1)),
          min_scale: Number(el.min_scale.toFixed(4)),
          max_scale: Number(el.max_scale.toFixed(4)),
          frames: el.frames,
        }));
        motionSummary.push(summarizeSceneMotion(sid, sData.layout_kind, choreographyByScene.get(sid) || '', elems));
      }
      const domProcessSummary = Array.from(domProcessByScene.values()).map(dp => {
        const rigs = Array.from(dp.rigs.values()).map(rg => {
          const stateCount = rg.states.size;
          const progressSpan = Number((rg.maxProgress - rg.minProgress).toFixed(4));
          return {
            id: rg.id,
            kind: rg.kind,
            state_count: stateCount,
            states: Array.from(rg.states).slice(0, 12),
            progress_span: progressSpan,
            progressive: rg.progressive,
            active: stateCount >= 2 || progressSpan >= 0.08,
          };
        });
        const cards = Array.from(dp.cards.values()).map(c => ({
          id: c.id,
          has_rig_parent: c.hasRigParent,
          early_dim: c.earlyDim,
          min_opacity: Number(c.minOpacity.toFixed(3)),
          max_opacity: Number(c.maxOpacity.toFixed(3)),
          min_x: Number(c.minX.toFixed(1)),
          max_x: Number(c.maxX.toFixed(1)),
          min_y: Number(c.minY.toFixed(1)),
          max_y: Number(c.maxY.toFixed(1)),
          min_w: Number(c.minW.toFixed(1)),
          max_w: Number(c.maxW.toFixed(1)),
          min_h: Number(c.minH.toFixed(1)),
          max_h: Number(c.maxH.toFixed(1)),
        }));
        const hasActiveRig = rigs.some(r => r.active);
        return {
          scene_id: dp.scene_id,
          layout_kind: dp.layout_kind,
          frames: dp.frames,
          total_beats: dp.beats.size,
          has_active_rig: hasActiveRig,
          rigs,
          cards,
        };
      });
      const evalOpts = opts.previewMode ? { minFrames: 2, minSpoilerFrames: 2 } : {};
      const staticPptGridViolations = evaluateStaticPptGridViolations(motionSummary, cameraSummary, domProcessSummary, evalOpts);
      const opacityLightupViolations = evaluateOpacityLightupViolations(domProcessSummary, motionSummary, evalOpts);
      const livenessSummary = Array.from(sceneLivenessByScene.values()).map(lv => ({
        scene_id: lv.scene_id,
        layout_kind: lv.layout_kind,
        frames: lv.frames,
        first_beat_id: lv.firstBeatId || null,
        beats: Array.from(lv.beats),
        active_beats: Array.from(lv.activeBeats),
        beat0_cards: Array.from(lv.beat0Cards),
        all_cards: Array.from(lv.allCards),
        beat0_card_count: lv.beat0Cards.size,
        all_card_count: lv.allCards.size,
        total_beats: lv.beats.size,
        active_beat_count: lv.activeBeats.size,
        actor_motion_frames: lv.actorMotionFrames,
        explicit_motion_beats: lv.explicitMotionBeats,
      }));
      const sceneLivenessViolations = evaluateSceneLivenessViolations(livenessSummary, motionSummary, cameraSummary, domProcessSummary, evalOpts);
      const openingSpoilerDumpViolations = evaluateOpeningSpoilerDumpViolations(livenessSummary, motionSummary, cameraSummary, domProcessSummary, evalOpts);
      const anchorSummary = Array.from(anchorsByScene.entries()).map(([sid, aMap]) => ({
        scene_id: sid,
        anchors: Array.from(aMap.values()),
      }));

      return {
        schema: 'kgxc-director-audit/1',
        total_frames: totalFrames,
        total_beats: beatOrder.length,
        beat_order: beatOrder.slice(),
        layout_kind_counts: layoutCounts,
        card_box_ratio: cardBoxRatio,
        summary_board_ratio: summaryBoardRatio,
        max_consecutive_card_box: maxConsecCard,
        floating_walk_violations: floatingViolations,
        text_actor_overlap_violations: overlapViolations,
        scene_replay_violations: replayViolations,
        camera_sway_violations: cameraSwayViolations,
        gratuitous_camera_motion_violations: gratuitousCameraViolations,
        scene_liveness_violations: sceneLivenessViolations,
        opening_spoiler_dump_violations: openingSpoilerDumpViolations,
        opacity_lightup_violations: opacityLightupViolations,
        premature_reveal_violations: prematureRevealViolations,
        info_overwrite_violations: infoOverwriteViolations,
        floating_prop_violations: floatingPropViolations,
        rapid_card_flip_violations: rapidCardFlipViolations,
        redundant_data_violations: redundantDataViolations,
        double_headline_violations: doubleHeadlineViolations,
        decorative_english_violations: decorativeEnglishViolations,
        small_font_violations: smallFontViolations,
        translucent_overlay_violations: translucentOverlayViolations,
        skeleton_placeholder_violations: skeletonPlaceholderViolations,
        missing_glyph_violations: missingGlyphViolations,
        dom_overflow_violations: domOverflowViolations,
        mobile_font_size_violations: mobileFontViolations,
        media_reuse_violations: mediaReuseViolations,
        media_asset_summary: mediaAssetSummary,
        static_ppt_grid_violations: staticPptGridViolations,
        visual_pattern_violations: visualPatternViolations,
        visual_pattern_summary: visualPatternSummary,
        motion_summary: motionSummary,
        liveness_summary: livenessSummary,
        dom_process_summary: domProcessSummary,
        anchor_summary: anchorSummary,
        progress_bar_summary: progressBarInfo ? {
          ...progressBarInfo,
          visited_segments: visitedNavSegments.size,
          visited_segment_indices: Array.from(visitedNavSegments).sort((a, b) => a - b),
        } : null,
        camera_summary: cameraSummary,
      };
    }

    /**
     * v2.1.0: Auto-record live DOM stage rig states & card visibility/opacity trajectories so
     * HTML/SVG courses cannot bypass anti-PPT, anti-spoiler, or liveness checks.
     */
    function recordDomSceneState(snapshot = {}) {
      if (!cur || !snapshot || typeof snapshot !== 'object') return;
      const sid = cur.sceneId;
      let dp = domProcessByScene.get(sid);
      if (!dp) {
        dp = {
          scene_id: sid,
          layout_kind: cur.layoutKind,
          frames: 0,
          firstBeatId: cur.beatId,
          beats: new Set(),
          rigs: new Map(),
          cards: new Map(),
        };
        domProcessByScene.set(sid, dp);
      }
      dp.frames++;
      dp.beats.add(cur.beatId);
      const isEarlyBeat = cur.beatId === dp.firstBeatId;
      const lv = ensureLiveness(sid, cur.layoutKind);
      if (!lv.firstBeatId) lv.firstBeatId = cur.beatId;

      for (const r of (snapshot.rigs || [])) {
        if (!r || !r.id) continue;
        const rid = String(r.id);
        let acc = dp.rigs.get(rid);
        const stateStr = String(r.state ?? '');
        const pVal = Number.isFinite(Number(r.progress)) ? Number(r.progress) : 0;
        if (!acc) {
          acc = {
            id: rid,
            kind: String(r.kind || 'rig'),
            states: new Set(stateStr ? [stateStr] : []),
            lastState: stateStr,
            minProgress: pVal,
            maxProgress: pVal,
            lastProgress: pVal,
            progressive: r.progressive !== false,
          };
          dp.rigs.set(rid, acc);
          if (!isEarlyBeat) lv.activeBeats.add(cur.beatId);
        } else {
          if (stateStr) acc.states.add(stateStr);
          if ((stateStr && stateStr !== acc.lastState) || Math.abs(pVal - acc.lastProgress) >= 0.04) {
            lv.activeBeats.add(cur.beatId);
            lv.explicitMotionBeats++;
          }
          acc.lastState = stateStr;
          acc.minProgress = Math.min(acc.minProgress, pVal);
          acc.maxProgress = Math.max(acc.maxProgress, pVal);
          acc.lastProgress = pVal;
        }
      }

      for (const c of (snapshot.cards || [])) {
        if (!c || !c.id) continue;
        const cid = String(c.id);
        const op = Number.isFinite(Number(c.opacity)) ? Number(c.opacity) : 1;
        const x = Number(c.x || 0), y = Number(c.y || 0), w = Number(c.w || 0), h = Number(c.h || 0);
        const hasRigParent = Boolean(c.hasRigParent);
        let acc = dp.cards.get(cid);
        if (!acc) {
          acc = {
            id: cid,
            hasRigParent,
            earlyDim: isEarlyBeat && op >= 0.06 && op <= 0.65,
            minOpacity: op,
            maxOpacity: op,
            minX: x, maxX: x, minY: y, maxY: y,
            minW: w, maxW: w, minH: h, maxH: h,
          };
          dp.cards.set(cid, acc);
        } else {
          acc.hasRigParent = acc.hasRigParent || hasRigParent;
          acc.minOpacity = Math.min(acc.minOpacity, op);
          acc.maxOpacity = Math.max(acc.maxOpacity, op);
          acc.minX = Math.min(acc.minX, x);
          acc.maxX = Math.max(acc.maxX, x);
          acc.minY = Math.min(acc.minY, y);
          acc.maxY = Math.max(acc.maxY, y);
          acc.minW = Math.min(acc.minW, w);
          acc.maxW = Math.max(acc.maxW, w);
          acc.minH = Math.min(acc.minH, h);
          acc.maxH = Math.max(acc.maxH, h);
        }
        if (!hasRigParent && op >= 0.06) {
          lv.allCards.add(cid);
          if (isEarlyBeat) lv.beat0Cards.add(cid);
          if (cur.layoutKind !== 'summary_board' && cur.layoutKind !== 'cinematic_store') {
            recordMotionElement(cid, { x, y, w, h }, { scale: Number(c.scale ?? 1) });
          }
        }
      }
    }

    function recordDomOverflow(itemId, detail = {}) {
      if (!cur) return;
      const reason = String(detail.reason || 'overflow');
      const key = `${cur.sceneId || ''}:${itemId || ''}:${reason}`;
      if (seenDomOverflowKeys.has(key)) return;
      seenDomOverflowKeys.add(key);
      domOverflowViolations.push({
        frame: cur.frame,
        t: Number(cur.t.toFixed(3)),
        scene_id: cur.sceneId,
        beat_id: cur.beatId,
        item_id: String(itemId || 'dom'),
        reason,
        ...detail,
      });
    }

    function recordMobileFontViolation(itemId, detail = {}) {
      if (!cur) return;
      const txtKey = String(detail.text || itemId || '').slice(0, 20);
      const key = `${cur.sceneId || ''}:${txtKey}:${detail.font_px || ''}`;
      if (seenMobileFontKeys.has(key)) return;
      seenMobileFontKeys.add(key);
      mobileFontViolations.push({
        frame: cur.frame,
        t: Number(cur.t.toFixed(3)),
        scene_id: cur.sceneId,
        beat_id: cur.beatId,
        item_id: String(itemId || 'dom_text'),
        reason: 'mobile_font_too_small',
        ...detail,
      });
    }

    return {
      beginFrame, recordActor, recordText, recordReveal, recordProgressBar,
      recordMetricSlot, recordProp, recordPanel,
      recordDataCarrier, recordHeadline, recordVisualPattern, recordMediaAsset,
      recordMotionElement, recordMotionBeat, recordAnchor, recordChoreography, recordSkeletonPlaceholder,
      recordDomOverflow, recordMobileFontViolation, recordDomSceneState,
      finalize,
    };
  }

  /**
   * v8.3.0: Partition `[0, totalFrames)` into contiguous, non-overlapping integer-frame
   * scene segments aligned with `resolveTimeline()` boundaries for incremental & parallel rendering.
   */
  function partitionSceneFrames(lines = [], totalDuration = null, fps = 24) {
    if (!Array.isArray(lines) || lines.length === 0) {
      throw new Error('DirectorStage.partitionSceneFrames: lines array is empty.');
    }
    const safeFps = Math.max(1, Number(fps) || 24);
    const { scenes } = buildSceneIndex(lines);
    const lastLineEnd = Number(lines[lines.length - 1].end || 0);
    const totalDur = Math.max(1 / safeFps, Number(totalDuration ?? lastLineEnd) || lastLineEnd || 1);
    const totalFrames = Math.max(1, Math.ceil(totalDur * safeFps));
    const segments = [];
    let cursor = 0;
    for (let i = 0; i < scenes.length; i++) {
      const sc = scenes[i];
      const startFrame = cursor;
      let endFrame;
      if (i === scenes.length - 1) {
        endFrame = totalFrames;
      } else {
        const nextStart = Number(scenes[i + 1].start || 0);
        endFrame = Math.min(totalFrames, Math.max(startFrame, Math.ceil(nextStart * safeFps - 1e-9)));
      }
      cursor = endFrame;
      if (endFrame > startFrame) {
        segments.push({
          index: segments.length,
          scene_id: sc.scene_id,
          scene: sc.scene,
          layout_kind: sc.layout_kind,
          startFrame,
          endFrame,
          frameCount: endFrame - startFrame,
          startTime: Number((startFrame / safeFps).toFixed(4)),
          endTime: Number((endFrame / safeFps).toFixed(4)),
          firstBeatIdx: sc.firstBeatIdx,
          lastBeatIdx: sc.lastBeatIdx,
          beatIndices: sc.beatIndices.slice(),
        });
      }
    }
    return {
      fps: safeFps,
      totalDuration: Number(totalDur.toFixed(4)),
      totalFrames,
      segments,
    };
  }

  /**
   * v8.3.0: Merge ordered per-scene `createFrameAuditor().finalize()` reports into a single
   * canonical `kgxc-director-audit/1` report with 100% Gate A parity against single-pass rendering.
   */
  function mergeFrameAudits(audits = []) {
    const list = (Array.isArray(audits) ? audits : []).filter(Boolean);
    let totalFrames = 0;
    const seenBeats = new Set();
    const mergedBeatOrder = [];
    const floatingViolations = [];
    const overlapViolations = [];
    const replayViolations = [];
    const cameraSwayViolations = [];
    const gratuitousCameraViolations = [];
    const prematureRevealViolations = [];
    const infoOverwriteViolations = [];
    const floatingPropViolations = [];
    const rapidCardFlipViolations = [];
    const redundantDataViolations = [];
    const doubleHeadlineViolations = [];
    const decorativeEnglishViolations = [];
    const smallFontViolations = [];
    const translucentOverlayViolations = [];
    const skeletonPlaceholderViolations = [];
    const missingGlyphViolations = [];
    const domOverflowViolations = [];
    const mobileFontViolations = [];
    const seenPatternScenes = new Set();
    const mergedPatternSummary = [];
    const mediaByScene = new Map();
    const mergedMediaOrder = [];
    const motionByScene = new Map();
    const livenessByScene = new Map();
    const domByScene = new Map();
    const anchorsByScene = new Map();
    const cameraByScene = new Map();
    const cameraSummary = [];
    let progressBarMeta = null;
    const visitedIndices = new Set();
    let fallbackVisitedMax = 0;

    for (const a of list) {
      totalFrames += Number(a.total_frames || 0);
      if (Array.isArray(a.beat_order) && a.beat_order.length) {
        for (const b of a.beat_order) {
          if (!seenBeats.has(b.beat_id)) {
            seenBeats.add(b.beat_id);
            mergedBeatOrder.push({
              beat_id: b.beat_id,
              scene_id: b.scene_id,
              layout_kind: b.layout_kind,
            });
          }
        }
      }
      if (Array.isArray(a.floating_walk_violations)) floatingViolations.push(...a.floating_walk_violations);
      if (Array.isArray(a.text_actor_overlap_violations)) overlapViolations.push(...a.text_actor_overlap_violations);
      if (Array.isArray(a.scene_replay_violations)) replayViolations.push(...a.scene_replay_violations);
      if (Array.isArray(a.camera_sway_violations)) cameraSwayViolations.push(...a.camera_sway_violations);
      if (Array.isArray(a.gratuitous_camera_motion_violations)) gratuitousCameraViolations.push(...a.gratuitous_camera_motion_violations);
      if (Array.isArray(a.premature_reveal_violations)) prematureRevealViolations.push(...a.premature_reveal_violations);
      if (Array.isArray(a.info_overwrite_violations)) infoOverwriteViolations.push(...a.info_overwrite_violations);
      if (Array.isArray(a.floating_prop_violations)) floatingPropViolations.push(...a.floating_prop_violations);
      if (Array.isArray(a.rapid_card_flip_violations)) rapidCardFlipViolations.push(...a.rapid_card_flip_violations);
      if (Array.isArray(a.redundant_data_violations)) redundantDataViolations.push(...a.redundant_data_violations);
      if (Array.isArray(a.double_headline_violations)) doubleHeadlineViolations.push(...a.double_headline_violations);
      if (Array.isArray(a.decorative_english_violations)) decorativeEnglishViolations.push(...a.decorative_english_violations);
      if (Array.isArray(a.small_font_violations)) smallFontViolations.push(...a.small_font_violations);
      if (Array.isArray(a.translucent_overlay_violations)) translucentOverlayViolations.push(...a.translucent_overlay_violations);
      if (Array.isArray(a.skeleton_placeholder_violations)) skeletonPlaceholderViolations.push(...a.skeleton_placeholder_violations);
      if (Array.isArray(a.missing_glyph_violations)) missingGlyphViolations.push(...a.missing_glyph_violations);
      if (Array.isArray(a.dom_overflow_violations)) domOverflowViolations.push(...a.dom_overflow_violations);
      if (Array.isArray(a.mobile_font_size_violations)) mobileFontViolations.push(...a.mobile_font_size_violations);
      if (Array.isArray(a.media_asset_summary)) {
        for (const ms of a.media_asset_summary) {
          if (!ms || !ms.scene_id) continue;
          let rec = mediaByScene.get(ms.scene_id);
          if (!rec) {
            rec = { scene_id: ms.scene_id, assets: new Map() };
            mediaByScene.set(ms.scene_id, rec);
            mergedMediaOrder.push(rec);
          }
          for (const item of (ms.assets || [])) {
            if (!item || !item.asset_id) continue;
            const prev = rec.assets.get(item.asset_id);
            if (!prev) {
              rec.assets.set(item.asset_id, { ...item });
            } else {
              if (item.nat_w > 0) prev.nat_w = item.nat_w;
              if (item.draw_w > prev.draw_w) prev.draw_w = item.draw_w;
            }
          }
        }
      }
      if (Array.isArray(a.motion_summary)) {
        for (const ms of a.motion_summary) {
          if (!ms || !ms.scene_id) continue;
          let acc = motionByScene.get(ms.scene_id);
          if (!acc) {
            acc = {
              scene_id: ms.scene_id,
              layout_kind: ms.layout_kind || 'kinetic_metaphor',
              choreography: ms.choreography || '',
              elements: new Map(),
            };
            motionByScene.set(ms.scene_id, acc);
          } else if (!acc.choreography && ms.choreography) {
            acc.choreography = ms.choreography;
          }
          for (const el of (ms.elements || [])) {
            if (!el || !el.id) continue;
            const prev = acc.elements.get(el.id);
            if (!prev) {
              acc.elements.set(el.id, { ...el });
            } else {
              prev.min_x = Number(Math.min(prev.min_x, el.min_x).toFixed(1));
              prev.max_x = Number(Math.max(prev.max_x, el.max_x).toFixed(1));
              prev.min_y = Number(Math.min(prev.min_y, el.min_y).toFixed(1));
              prev.max_y = Number(Math.max(prev.max_y, el.max_y).toFixed(1));
              prev.min_w = Number(Math.min(prev.min_w, el.min_w).toFixed(1));
              prev.max_w = Number(Math.max(prev.max_w, el.max_w).toFixed(1));
              prev.min_h = Number(Math.min(prev.min_h, el.min_h).toFixed(1));
              prev.max_h = Number(Math.max(prev.max_h, el.max_h).toFixed(1));
              prev.min_scale = Number(Math.min(prev.min_scale, el.min_scale).toFixed(4));
              prev.max_scale = Number(Math.max(prev.max_scale, el.max_scale).toFixed(4));
              prev.frames = Number(prev.frames || 0) + Number(el.frames || 0);
            }
          }
        }
      }
      if (Array.isArray(a.visual_pattern_summary)) {
        for (const vp of a.visual_pattern_summary) {
          if (vp && vp.scene_id && !seenPatternScenes.has(vp.scene_id)) {
            seenPatternScenes.add(vp.scene_id);
            mergedPatternSummary.push(vp);
          }
        }
      }
      if (Array.isArray(a.camera_summary)) {
        for (const c of a.camera_summary) {
          if (!c || !c.scene_id) continue;
          const prev = cameraByScene.get(c.scene_id);
          if (!prev) {
            const copy = { ...c };
            cameraByScene.set(c.scene_id, copy);
            cameraSummary.push(copy);
          } else {
            const prevF = Number(prev.frames || 0);
            const curF = Number(c.frames || 0);
            const sumF = prevF + curF;
            prev.frames = sumF;
            if (prev.min_x != null && c.min_x != null) {
              prev.min_x = Number(Math.min(Number(prev.min_x), Number(c.min_x)).toFixed(2));
              prev.max_x = Number(Math.max(Number(prev.max_x), Number(c.max_x)).toFixed(2));
              prev.min_y = Number(Math.min(Number(prev.min_y), Number(c.min_y)).toFixed(2));
              prev.max_y = Number(Math.max(Number(prev.max_y), Number(c.max_y)).toFixed(2));
              prev.min_zoom = Number(Math.min(Number(prev.min_zoom), Number(c.min_zoom)).toFixed(5));
              prev.max_zoom = Number(Math.max(Number(prev.max_zoom), Number(c.max_zoom)).toFixed(5));
              prev.pan_span_px = Number(Math.hypot(prev.max_x - prev.min_x, prev.max_y - prev.min_y).toFixed(1));
              prev.zoom_span = Number((prev.max_zoom - prev.min_zoom).toFixed(4));
            } else {
              prev.pan_span_px = Number(Math.max(Number(prev.pan_span_px || 0), Number(c.pan_span_px || 0)).toFixed(1));
              prev.zoom_span = Number(Math.max(Number(prev.zoom_span || 0), Number(c.zoom_span || 0)).toFixed(4));
            }
            prev.direction_reversals = Number(prev.direction_reversals || 0) + Number(c.direction_reversals || 0);
            prev.continuous_drift_frames = Number(prev.continuous_drift_frames || 0) + Number(c.continuous_drift_frames || 0);
            prev.max_consec_move = Math.max(Number(prev.max_consec_move || 0), Number(c.max_consec_move || 0));
            prev.shot_cut_count = Number(prev.shot_cut_count || 0) + Number(c.shot_cut_count || 0);
            if (!prev.camera_intent && c.camera_intent) prev.camera_intent = c.camera_intent;
            prev.intentional_camera = Boolean(prev.intentional_camera || c.intentional_camera);
            prev.moving_ratio = sumF > 0
              ? Number(((Number(prev.moving_ratio || 0) * prevF + Number(c.moving_ratio || 0) * curF) / sumF).toFixed(3))
              : Number(prev.moving_ratio || 0);
          }
        }
      }
      if (Array.isArray(a.liveness_summary)) {
        for (const lv of a.liveness_summary) {
          if (!lv || !lv.scene_id) continue;
          let acc = livenessByScene.get(lv.scene_id);
          if (!acc) {
            acc = {
              scene_id: lv.scene_id,
              layout_kind: lv.layout_kind || 'kinetic_metaphor',
              frames: 0,
              firstBeatId: lv.first_beat_id || null,
              beats: new Set(),
              activeBeats: new Set(),
              beat0Cards: new Set(),
              allCards: new Set(),
              actorMotionFrames: 0,
              explicitMotionBeats: 0,
            };
            livenessByScene.set(lv.scene_id, acc);
          }
          acc.frames += Number(lv.frames || 0);
          if (!acc.firstBeatId && lv.first_beat_id) acc.firstBeatId = lv.first_beat_id;
          for (const b of (lv.beats || [])) acc.beats.add(b);
          for (const b of (lv.active_beats || [])) acc.activeBeats.add(b);
          for (const c of (lv.all_cards || [])) acc.allCards.add(c);
          if (!lv.first_beat_id || lv.first_beat_id === acc.firstBeatId) {
            for (const c of (lv.beat0_cards || [])) acc.beat0Cards.add(c);
          }
          acc.actorMotionFrames += Number(lv.actor_motion_frames || 0);
          acc.explicitMotionBeats += Number(lv.explicit_motion_beats || 0);
        }
      }
      if (Array.isArray(a.dom_process_summary)) {
        for (const dp of a.dom_process_summary) {
          if (!dp || !dp.scene_id) continue;
          let acc = domByScene.get(dp.scene_id);
          if (!acc) {
            acc = {
              scene_id: dp.scene_id,
              layout_kind: dp.layout_kind || 'kinetic_metaphor',
              frames: 0,
              total_beats: 0,
              rigs: new Map(),
              cards: new Map(),
            };
            domByScene.set(dp.scene_id, acc);
          }
          acc.frames += Number(dp.frames || 0);
          acc.total_beats = Math.max(acc.total_beats, Number(dp.total_beats || 0));
          for (const rg of (dp.rigs || [])) {
            if (!rg || !rg.id) continue;
            let rAcc = acc.rigs.get(rg.id);
            if (!rAcc) {
              rAcc = {
                id: rg.id,
                kind: rg.kind || 'rig',
                states: new Set(rg.states || []),
                maxProgressSpan: Number(rg.progress_span || 0),
                progressive: rg.progressive !== false,
                active: Boolean(rg.active),
              };
              acc.rigs.set(rg.id, rAcc);
            } else {
              for (const s of (rg.states || [])) rAcc.states.add(s);
              rAcc.maxProgressSpan = Math.max(rAcc.maxProgressSpan, Number(rg.progress_span || 0));
              rAcc.active = rAcc.active || Boolean(rg.active) || rAcc.states.size >= 2;
            }
          }
          for (const c of (dp.cards || [])) {
            if (!c || !c.id) continue;
            const prev = acc.cards.get(c.id);
            if (!prev) {
              acc.cards.set(c.id, { ...c });
            } else {
              prev.has_rig_parent = prev.has_rig_parent || Boolean(c.has_rig_parent);
              prev.early_dim = prev.early_dim || Boolean(c.early_dim);
              prev.min_opacity = Number(Math.min(prev.min_opacity, c.min_opacity).toFixed(3));
              prev.max_opacity = Number(Math.max(prev.max_opacity, c.max_opacity).toFixed(3));
              prev.min_x = Number(Math.min(prev.min_x, c.min_x).toFixed(1));
              prev.max_x = Number(Math.max(prev.max_x, c.max_x).toFixed(1));
              prev.min_y = Number(Math.min(prev.min_y, c.min_y).toFixed(1));
              prev.max_y = Number(Math.max(prev.max_y, c.max_y).toFixed(1));
              prev.min_w = Number(Math.min(prev.min_w, c.min_w).toFixed(1));
              prev.max_w = Number(Math.max(prev.max_w, c.max_w).toFixed(1));
              prev.min_h = Number(Math.min(prev.min_h, c.min_h).toFixed(1));
              prev.max_h = Number(Math.max(prev.max_h, c.max_h).toFixed(1));
            }
          }
        }
      }
      if (Array.isArray(a.anchor_summary)) {
        for (const rec of a.anchor_summary) {
          if (!rec || !rec.scene_id) continue;
          let m = anchorsByScene.get(rec.scene_id);
          if (!m) { m = new Map(); anchorsByScene.set(rec.scene_id, m); }
          for (const anc of (rec.anchors || [])) {
            if (anc && anc.token) m.set(anc.token, { ...anc });
          }
        }
      }
      if (a.progress_bar_summary) {
        const pb = a.progress_bar_summary;
        if (!progressBarMeta) {
          progressBarMeta = {
            mode: pb.mode || 'segmented',
            style: pb.style || 'inline_pill',
            segment_count: Number(pb.segment_count || 0),
            labels: Array.isArray(pb.labels) ? pb.labels.slice() : [],
            bar_top_y: pb.bar_top_y ?? null,
          };
        }
        if (Array.isArray(pb.visited_segment_indices)) {
          for (const idx of pb.visited_segment_indices) visitedIndices.add(Number(idx));
        } else if (pb.visited_segments != null) {
          fallbackVisitedMax = Math.max(fallbackVisitedMax, Number(pb.visited_segments));
        }
      }
    }

    const layoutCounts = {};
    let maxConsecCard = 0, curConsecCard = 0;
    for (const b of mergedBeatOrder) {
      layoutCounts[b.layout_kind] = (layoutCounts[b.layout_kind] || 0) + 1;
      if (b.layout_kind === 'card_box') {
        curConsecCard++;
        if (curConsecCard > maxConsecCard) maxConsecCard = curConsecCard;
      } else {
        curConsecCard = 0;
      }
    }
    const totalBeats = Math.max(1, mergedBeatOrder.length);
    const cardBoxRatio = Number(((layoutCounts.card_box || 0) / totalBeats).toFixed(3));
    const summaryBoardRatio = Number(((layoutCounts.summary_board || 0) / totalBeats).toFixed(3));
    const visitedSorted = Array.from(visitedIndices).sort((a, b) => a - b);

    // Recompute episode-wide visual pattern limits across all merged scenes (100% single-pass parity)
    const visualPatternViolations = evaluateVisualPatternViolations(mergedPatternSummary);
    const mergedMediaSummary = mergedMediaOrder.map(r => ({
      scene_id: r.scene_id,
      assets: Array.from(r.assets.values()),
    }));
    const mediaReuseViolations = evaluateMediaReuseViolations(mergedMediaSummary);
    const mergedMotionSummary = Array.from(motionByScene.values()).map(acc =>
      summarizeSceneMotion(acc.scene_id, acc.layout_kind, acc.choreography, Array.from(acc.elements.values()))
    );
    const mergedLivenessSummary = Array.from(livenessByScene.values()).map(lv => ({
      scene_id: lv.scene_id,
      layout_kind: lv.layout_kind,
      frames: lv.frames,
      first_beat_id: lv.firstBeatId || null,
      beats: Array.from(lv.beats),
      active_beats: Array.from(lv.activeBeats),
      beat0_cards: Array.from(lv.beat0Cards),
      all_cards: Array.from(lv.allCards),
      beat0_card_count: lv.beat0Cards.size,
      all_card_count: lv.allCards.size,
      total_beats: lv.beats.size,
      active_beat_count: lv.activeBeats.size,
      actor_motion_frames: lv.actorMotionFrames,
      explicit_motion_beats: lv.explicitMotionBeats,
    }));
    const mergedDomProcessSummary = Array.from(domByScene.values()).map(dp => {
      const lvMatch = mergedLivenessSummary.find(x => x.scene_id === dp.scene_id);
      const rigs = Array.from(dp.rigs.values()).map(rg => ({
        id: rg.id,
        kind: rg.kind,
        state_count: rg.states.size,
        states: Array.from(rg.states).slice(0, 12),
        progress_span: rg.maxProgressSpan,
        progressive: rg.progressive,
        active: rg.active || rg.states.size >= 2 || rg.maxProgressSpan >= 0.08,
      }));
      return {
        scene_id: dp.scene_id,
        layout_kind: dp.layout_kind,
        frames: dp.frames,
        total_beats: lvMatch ? lvMatch.total_beats : dp.total_beats,
        has_active_rig: rigs.some(r => r.active),
        rigs,
        cards: Array.from(dp.cards.values()),
      };
    });
    const staticPptGridViolations = evaluateStaticPptGridViolations(mergedMotionSummary, cameraSummary, mergedDomProcessSummary);
    const opacityLightupViolations = evaluateOpacityLightupViolations(mergedDomProcessSummary, mergedMotionSummary);
    const sceneLivenessViolations = evaluateSceneLivenessViolations(mergedLivenessSummary, mergedMotionSummary, cameraSummary, mergedDomProcessSummary);
    const openingSpoilerDumpViolations = evaluateOpeningSpoilerDumpViolations(mergedLivenessSummary, mergedMotionSummary, cameraSummary, mergedDomProcessSummary);
    const mergedAnchorSummary = Array.from(anchorsByScene.entries()).map(([sid, m]) => ({
      scene_id: sid,
      anchors: Array.from(m.values()),
    }));

    return {
      schema: 'kgxc-director-audit/1',
      total_frames: totalFrames,
      total_beats: mergedBeatOrder.length,
      beat_order: mergedBeatOrder,
      layout_kind_counts: layoutCounts,
      card_box_ratio: cardBoxRatio,
      summary_board_ratio: summaryBoardRatio,
      max_consecutive_card_box: maxConsecCard,
      floating_walk_violations: floatingViolations,
      text_actor_overlap_violations: overlapViolations,
      scene_replay_violations: replayViolations,
      camera_sway_violations: cameraSwayViolations,
      gratuitous_camera_motion_violations: gratuitousCameraViolations,
      scene_liveness_violations: sceneLivenessViolations,
      opening_spoiler_dump_violations: openingSpoilerDumpViolations,
      opacity_lightup_violations: opacityLightupViolations,
      premature_reveal_violations: prematureRevealViolations,
      info_overwrite_violations: infoOverwriteViolations,
      floating_prop_violations: floatingPropViolations,
      rapid_card_flip_violations: rapidCardFlipViolations,
      redundant_data_violations: redundantDataViolations,
      double_headline_violations: doubleHeadlineViolations,
      decorative_english_violations: decorativeEnglishViolations,
      small_font_violations: smallFontViolations,
      translucent_overlay_violations: translucentOverlayViolations,
      skeleton_placeholder_violations: skeletonPlaceholderViolations,
      missing_glyph_violations: missingGlyphViolations,
      dom_overflow_violations: domOverflowViolations,
      mobile_font_size_violations: mobileFontViolations,
      media_reuse_violations: mediaReuseViolations,
      media_asset_summary: mergedMediaSummary,
      static_ppt_grid_violations: staticPptGridViolations,
      visual_pattern_violations: visualPatternViolations,
      visual_pattern_summary: mergedPatternSummary,
      motion_summary: mergedMotionSummary,
      liveness_summary: mergedLivenessSummary,
      dom_process_summary: mergedDomProcessSummary,
      anchor_summary: mergedAnchorSummary,
      progress_bar_summary: progressBarMeta ? {
        ...progressBarMeta,
        visited_segments: visitedSorted.length || fallbackVisitedMax,
        visited_segment_indices: visitedSorted,
      } : null,
      camera_summary: cameraSummary,
    };
  }

  /**
   * v9.4.0: Default semantic SFX & frame windows for continuous stage handoffs and editorial transitions.
   * Continuous modes (`shared_anchor`, `shared_canvas_morph`, `actor_carry`) keep backdrop rock-steady
   * while elements morph/reposition across scenes instead of PPT-style full-page sliding.
   */
  const TRANSITION_SFX_DEFAULTS = Object.freeze({
    cut: 'none',
    shot_cut: 'none',
    shared_anchor: 'none',
    shared_canvas_morph: 'none',
    unified_canvas_pan: 'none',
    actor_carry: 'none',
    magic_move: 'none',
    diagonal_wipe: 'wind_swoosh',
    push_slide: 'none',
    depth_zoom: 'zen_wake',
    glass_sweep: 'wind_swoosh',
    slide: 'none',
    paper_slide: 'paper_slide',
    card_flip: 'page_turn',
    wipe: 'wind_swoosh',
    iris: 'zen_wake',
    zoom_through: 'zen_wake',
  });

  const TRANSITION_FRAME_DEFAULTS = Object.freeze({
    shared_anchor: { pre: 10, post: 6 },
    shared_canvas_morph: { pre: 8, post: 6 },
    unified_canvas_pan: { pre: 10, post: 8 },
    actor_carry: { pre: 6, post: 4 },
    magic_move: { pre: 10, post: 8 },
    diagonal_wipe: { pre: 8, post: 5 },
    push_slide: { pre: 8, post: 5 },
    depth_zoom: { pre: 8, post: 6 },
    glass_sweep: { pre: 8, post: 6 },
  });

  const VALID_TRANSITION_TYPES = new Set([
    'cut', 'shot_cut', 'shared_anchor', 'shared_canvas_morph', 'unified_canvas_pan', 'actor_carry',
    'magic_move', 'diagonal_wipe', 'push_slide', 'depth_zoom', 'glass_sweep',
    'slide', 'paper_slide', 'card_flip', 'wipe', 'iris', 'zoom_through',
  ]);

  function normalizeTransitionSpec(raw) {
    if (!raw) return null;
    if (typeof raw === 'string') {
      const t = raw.trim().toLowerCase();
      if (!t || t === 'none' || t === 'cut') return { type: 'cut', sfx: 'none' };
      if (t === 'shot_cut') return { type: 'shot_cut', sfx: 'none' };
      return VALID_TRANSITION_TYPES.has(t)
        ? { type: t, sfx: TRANSITION_SFX_DEFAULTS[t] || 'none' }
        : null;
    }
    if (typeof raw === 'object') {
      const t = String(raw.type || '').trim().toLowerCase();
      if (!t || t === 'none' || t === 'cut') return { type: 'cut', sfx: 'none' };
      if (t === 'shot_cut') return { type: 'shot_cut', sfx: 'none' };
      if (!VALID_TRANSITION_TYPES.has(t)) return null;
      const spec = {
        type: t,
        sfx: raw.sfx != null ? String(raw.sfx).trim().toLowerCase() : (TRANSITION_SFX_DEFAULTS[t] || 'none'),
      };
      if (raw.dir != null) spec.dir = raw.dir;
      if (raw.axis != null) spec.axis = String(raw.axis).trim().toLowerCase();
      if (raw.anchor != null) spec.anchor = String(raw.anchor);
      if (raw.x != null && Number.isFinite(Number(raw.x))) spec.x = Number(raw.x);
      if (raw.y != null && Number.isFinite(Number(raw.y))) spec.y = Number(raw.y);
      if (Array.isArray(raw.cols) && raw.cols.length) spec.cols = raw.cols.slice(0, 3);
      if (raw.col) spec.col = String(raw.col);
      if (raw.ringCol) spec.ringCol = String(raw.ringCol);
      if (raw.bg) spec.bg = String(raw.bg);
      if (raw.preFrames != null) spec.preFrames = Math.max(0, Math.round(Number(raw.preFrames)));
      if (raw.postFrames != null) spec.postFrames = Math.max(0, Math.round(Number(raw.postFrames)));
      return spec;
    }
    return null;
  }

  function inferSceneTransition(prevSeg, nextSeg) {
    if (!prevSeg || !nextSeg) return { type: 'cut', sfx: 'none' };
    const prevStore = prevSeg.layout_kind === 'cinematic_store';
    const nextStore = nextSeg.layout_kind === 'cinematic_store';
    if (prevStore !== nextStore) {
      return {
        type: 'wipe',
        dir: nextStore ? 1 : -1,
        sfx: TRANSITION_SFX_DEFAULTS.wipe,
      };
    }
    if (prevStore && nextStore) {
      return {
        type: 'actor_carry',
        sfx: TRANSITION_SFX_DEFAULTS.actor_carry,
      };
    }
    return {
      type: 'shared_canvas_morph',
      sfx: TRANSITION_SFX_DEFAULTS.shared_canvas_morph,
    };
  }

  /**
   * Partition integer-frame scene segments into trimmed `bodySegments` and short inter-scene
   * `bridges` (`[F_cut - preFrames, F_cut + postFrames)`), guaranteeing exact `[0, totalFrames)`
   * coverage with zero gaps, zero overlaps, and front-loaded timing inside inter-scene silence.
   */
  function planSceneTransitions(segments = [], options = {}) {
    const list = Array.isArray(segments) ? segments : [];
    const defaultPre = Math.max(0, Math.round(Number(options.defaultPreFrames ?? 7)));
    const defaultPost = Math.max(0, Math.round(Number(options.defaultPostFrames ?? 2)));
    const auto = Boolean(options.auto);
    const preserveChrome = options.preserveChrome !== false;

    const specMap = new Map();
    const rawMap = options.transitions;
    if (Array.isArray(rawMap)) {
      for (const item of rawMap) {
        if (item && item.scene_id && item.transition_in != null) {
          specMap.set(String(item.scene_id), item.transition_in);
        }
      }
    } else if (rawMap && typeof rawMap === 'object') {
      for (const [k, v] of Object.entries(rawMap)) {
        specMap.set(String(k), v);
      }
    }

    const enabled = auto || specMap.size > 0;
    const preCut = new Array(list.length).fill(0);
    const postCut = new Array(list.length).fill(0);
    const chosenSpecs = new Array(Math.max(0, list.length - 1)).fill(null);

    if (enabled && list.length >= 2) {
      for (let i = 0; i < list.length - 1; i++) {
        const prevSeg = list[i];
        const nextSeg = list[i + 1];
        const hasExplicit = specMap.has(nextSeg.scene_id);
        const spec = hasExplicit
          ? normalizeTransitionSpec(specMap.get(nextSeg.scene_id))
          : (auto ? inferSceneTransition(prevSeg, nextSeg) : null);
        if (!spec || spec.type === 'cut' || spec.type === 'shot_cut') continue;

        const typeDef = TRANSITION_FRAME_DEFAULTS[spec.type];
        let pre = spec.preFrames != null ? spec.preFrames : (typeDef ? typeDef.pre : defaultPre);
        let post = spec.postFrames != null ? spec.postFrames : (typeDef ? typeDef.post : defaultPost);
        const maxPre = Math.floor(prevSeg.frameCount * 0.25);
        const maxPost = Math.floor(nextSeg.frameCount * 0.25);
        pre = Math.min(pre, maxPre);
        post = Math.min(post, maxPost);
        if (pre + post < 4) continue;

        preCut[i] = pre;
        postCut[i + 1] = post;
        chosenSpecs[i] = { ...spec, preFrames: pre, postFrames: post, preserveChrome };
      }

      // Guard: ensure every scene retains at least 4 un-bridged body frames
      for (let i = 0; i < list.length; i++) {
        if (list[i].frameCount - postCut[i] - preCut[i] < 4) {
          if (i > 0 && chosenSpecs[i - 1]) {
            preCut[i - 1] = 0;
            postCut[i] = 0;
            chosenSpecs[i - 1] = null;
          }
          if (list[i].frameCount - postCut[i] - preCut[i] < 4 && i < list.length - 1 && chosenSpecs[i]) {
            preCut[i] = 0;
            postCut[i + 1] = 0;
            chosenSpecs[i] = null;
          }
        }
      }
    }

    const bodySegments = list.map((seg, i) => {
      const renderStartFrame = seg.startFrame + postCut[i];
      const renderEndFrame = seg.endFrame - preCut[i];
      return {
        ...seg,
        inPostFrames: postCut[i],
        outPreFrames: preCut[i],
        renderStartFrame,
        renderEndFrame,
        renderFrameCount: Math.max(0, renderEndFrame - renderStartFrame),
      };
    });

    const bridges = [];
    const timelinePieces = [];
    for (let i = 0; i < bodySegments.length; i++) {
      const bSeg = bodySegments[i];
      if (bSeg.renderFrameCount > 0) {
        timelinePieces.push({
          kind: 'body',
          sceneIndex: i,
          scene_id: bSeg.scene_id,
          startFrame: bSeg.renderStartFrame,
          endFrame: bSeg.renderEndFrame,
          frameCount: bSeg.renderFrameCount,
          segment: bSeg,
        });
      }
      if (i < list.length - 1 && chosenSpecs[i]) {
        const spec = chosenSpecs[i];
        const cutFrame = list[i].endFrame;
        const startFrame = cutFrame - spec.preFrames;
        const endFrame = cutFrame + spec.postFrames;
        const bridge = {
          index: i,
          from_scene_id: list[i].scene_id,
          to_scene_id: list[i + 1].scene_id,
          from_index: i,
          to_index: i + 1,
          cutFrame,
          startFrame,
          endFrame,
          frameCount: endFrame - startFrame,
          preFrames: spec.preFrames,
          postFrames: spec.postFrames,
          freezeBFrame: endFrame,
          spec,
        };
        bridges.push(bridge);
        timelinePieces.push({
          kind: 'bridge',
          bridgeIndex: bridges.length - 1,
          from_scene_id: bridge.from_scene_id,
          to_scene_id: bridge.to_scene_id,
          startFrame: bridge.startFrame,
          endFrame: bridge.endFrame,
          frameCount: bridge.frameCount,
          bridge,
        });
      }
    }

    return {
      enabled: bridges.length > 0,
      preserveChrome,
      bodySegments,
      bridges,
      timelinePieces,
    };
  }

  function bridgeProgress(frameIdx, bridge) {
    const n = Math.max(1, Number(bridge?.frameCount || 1));
    const k = Number(frameIdx) - Number(bridge?.startFrame || 0);
    return Math.max(0, Math.min(1, (k + 1) / (n + 1)));
  }

  /**
   * v9.1.1: Canonical spatial choreography & visual stage archetypes that eliminate
   * static PPT grid builds, wireframe placeholders, and monotonous identical white cards.
   */
  const CHOREOGRAPHY_MODES = Object.freeze([
    'hero_to_dock',
    'center_grow_row',
    'full_to_split',
    'accordion_stack',
    'radial_cycle',
    'timeline_spotlight',
    'editorial_strip',
    'bespoke_metaphor',
    'custom_choreo',
    'camera_tour',
    'actor_staging',
    'steady_board',
  ]);

  /**
   * v9.1.1: Zero-overlap sequential phase swap (Exit-then-Enter).
   * Guarantees Phase A exits cleanly BEFORE Phase B enters, preventing mid-crossfade text collisions.
   * Returns { exitA: 0..1 (1=fully exited), alphaA: 0..1, shiftYA, enterB: 0..1 (1=fully entered), alphaB: 0..1, shiftYB, inA, inB }.
   */
  function evalPhaseSwap(sT, swapAt, opts = {}) {
    const exitDur = Math.max(0.08, Number(opts.exitDur ?? 0.24));
    const gap = Math.max(0.0, Number(opts.gap ?? 0.04));
    const enterDur = Math.max(0.10, Number(opts.enterDur ?? 0.40));
    const shiftPx = Number(opts.shiftPx ?? 36);
    const exitStart = Number(swapAt) - exitDur - gap;
    const exitEnd = Number(swapAt) - gap;
    const enterStart = Number(swapAt);

    const exitRaw = clamp((sT - exitStart) / exitDur);
    const exitP = EASERS.easeInOutQuart(exitRaw);
    const enterRaw = clamp((sT - enterStart) / enterDur);
    const enterP = EASERS.easeOutQuint(enterRaw);

    const inA = sT < exitEnd;
    const inB = sT >= enterStart;
    return {
      exitP,
      enterP,
      inA,
      inB,
      alphaA: inA ? clamp(1 - exitP) : 0,
      alphaB: inB ? clamp(enterP * 2.2) : 0,
      shiftYA: -exitP * shiftPx,
      shiftYB: (1 - enterP) * shiftPx,
    };
  }

  /**
   * v9.1.0: Opening Hero -> Docked Header interpolation (Apple Keynote Magic Move style).
   * Eliminates 5–6s blank opening whitespace by commanding center stage immediately and smoothly
   * docking upward when step/diagram breakdown begins.
   */
  function evalHeroToHeader(sT, dockAt, heroBox = {}, headerBox = {}, opts = {}) {
    const enterAt = Number(opts.enterAt ?? 0);
    const enterDur = Math.max(0.08, Number(opts.enterDur ?? 0.52));
    const dockDur = Math.max(0.12, Number(opts.dockDur ?? 0.64));
    const easeFn = EASERS[opts.ease || 'easeInOutQuart'] || EASERS.easeInOutQuart;
    const enterP = EASERS.easeOutQuint(clamp((sT - enterAt) / enterDur));
    const dockRaw = dockAt != null ? clamp((sT - Number(dockAt)) / dockDur) : 0;
    const dockP = easeFn(dockRaw);

    const hx = heroBox.x ?? 960;
    const hy = heroBox.y ?? 470;
    const hs = heroBox.scale ?? 1.24;
    const ha = heroBox.alpha ?? 1;

    const dx = headerBox.x ?? 960;
    const dy = headerBox.y ?? 206;
    const ds = headerBox.scale ?? 0.78;
    const da = headerBox.alpha ?? 1;

    return {
      x: lerp(hx, dx, dockP),
      y: lerp(hy, dy, dockP),
      scale: lerp(hs, ds, dockP),
      alpha: lerp(ha, da, dockP),
      enterP,
      dockP,
      docked: dockP >= 0.5,
    };
  }

  /**
   * v9.1.0: Primary visual Full-Bleed Center -> Docked Split Stage (Vox / 3Blue1Brown style).
   * Lets a bespoke metaphor (scale, funnel, system diagram) perform big at center stage first,
   * then smoothly shrink and slide aside to welcome insight cards without static wireframe holes.
   */
  function evalStageSplit(sT, splitAt, fullRect = {}, dockedRect = {}, opts = {}) {
    const dur = Math.max(0.12, Number(opts.dur ?? 0.66));
    const easeFn = EASERS[opts.ease || 'easeInOutQuart'] || EASERS.easeInOutQuart;
    const raw = splitAt != null ? clamp((sT - Number(splitAt)) / dur) : 0;
    const splitP = easeFn(raw);

    const fx = fullRect.x ?? 360;
    const fy = fullRect.y ?? 230;
    const fw = fullRect.w ?? 1200;
    const fh = fullRect.h ?? 620;
    const fs = fullRect.scale ?? 1.0;

    const dx = dockedRect.x ?? 120;
    const dy = dockedRect.y ?? 258;
    const dw = dockedRect.w ?? 680;
    const dh = dockedRect.h ?? 580;
    const ds = dockedRect.scale ?? 1.0;

    const x = lerp(fx, dx, splitP);
    const y = lerp(fy, dy, splitP);
    const w = lerp(fw, dw, splitP);
    const h = lerp(fh, dh, splitP);
    return {
      x, y, w, h,
      cx: x + w / 2,
      cy: y + h / 2,
      scale: lerp(fs, ds, splitP),
      splitP,
      isSplit: splitP >= 0.5,
    };
  }

  /**
   * v9.1.0: Jump-free C1-continuous FLIP layout engine for multi-item explanations.
   * Modes:
   * - 'center_grow_row': 1 card centered big -> 2 balanced -> 3..N smooth horizontal reflow
   * - 'hero_to_dock': active card owns Hero Stage, prior cards shrink & dock on left/top rail,
   *   then unfold cleanly into a unified row at optional `settleAt`
   * - 'accordion_stack': vertical insight stack where active card expands & centers, prior cards
   *   compact gracefully upward — zero dashed wireframe placeholders
   */
  function evalReflowCards(items = [], sT = 0, stageRect = {}, opts = {}) {
    if (!Array.isArray(items) || items.length === 0) return [];
    const N = items.length;
    const mode = String(opts.mode || 'center_grow_row').trim().toLowerCase();
    const sx = stageRect.x ?? 120;
    const sy = stageRect.y ?? 260;
    const sw = stageRect.w ?? 1680;
    const sh = stageRect.h ?? 580;
    const gap = Number(opts.gap ?? 24);
    const reflowDur = Math.max(0.12, Number(opts.reflowDur ?? 0.56));
    const enterDur = Math.max(0.10, Number(opts.enterDur ?? 0.42));
    const easeFn = EASERS[opts.ease || 'easeInOutQuart'] || EASERS.easeInOutQuart;
    const hasSettle = opts.settleAt != null && Number.isFinite(Number(opts.settleAt));
    const settleAt = hasSettle ? Number(opts.settleAt) : Infinity;
    const totalStates = hasSettle ? N + 1 : N;
    const dockSide = opts.dockSide === 'top' ? 'top' : 'left';

    function stateTime(stateNum) {
      if (stateNum <= N) return Number(items[stateNum - 1].at ?? 0);
      return settleAt;
    }

    function layoutForState(stateNum, idx) {
      const count = Math.min(stateNum, N);
      const isSettled = stateNum > N;

      if (mode === 'hero_to_dock') {
        if (isSettled) {
          const cardW = (sw - (N - 1) * gap) / N;
          const cardH = Number(opts.settledH ?? Math.min(sh * 0.48, 256));
          const y = sy + Number(opts.settledYOffset ?? 0);
          return {
            x: sx + idx * (cardW + gap),
            y,
            w: cardW,
            h: cardH,
            scale: 1.0,
            emphasis: 0.92,
            role: 'settled',
          };
        }
        if (count === 1) {
          const hw = Math.min(sw * 0.60, Number(opts.heroW ?? 920));
          const hh = Math.min(sh * 0.72, Number(opts.heroH ?? 390));
          return {
            x: sx + (sw - hw) / 2,
            y: sy + (sh - hh) / 2,
            w: hw,
            h: hh,
            scale: 1.02,
            emphasis: 1.0,
            role: 'hero',
          };
        }
        const dockCount = count - 1;
        if (dockSide === 'top') {
          const dockH = Number(opts.dockH ?? 116);
          const dockTotalW = Math.min(sw, dockCount * 420 + (dockCount - 1) * gap);
          const dockStartX = sx + (sw - dockTotalW) / 2;
          const dockCardW = (dockTotalW - (dockCount - 1) * gap) / dockCount;
          if (idx < count - 1) {
            return {
              x: dockStartX + idx * (dockCardW + gap),
              y: sy,
              w: dockCardW,
              h: dockH,
              scale: 0.98,
              emphasis: 0.45,
              role: 'dock',
            };
          }
          const hw = Math.min(sw * 0.66, Number(opts.heroW ?? 980));
          const hh = Math.min(sh - dockH - gap * 1.4, Number(opts.heroH ?? 380));
          return {
            x: sx + (sw - hw) / 2,
            y: sy + dockH + gap * 1.4 + Math.max(0, (sh - dockH - gap * 1.4 - hh) / 2),
            w: hw,
            h: hh,
            scale: 1.02,
            emphasis: 1.0,
            role: 'hero',
          };
        }
        // Default left vertical dock rail + right hero stage
        const dockW = clamp(sw * 0.30, 380, 480);
        const dockGap = Number(opts.dockGap ?? 18);
        const maxDockH = Number(opts.dockCardH ?? 138);
        const dockCardH = Math.min(maxDockH, (sh - (dockCount - 1) * dockGap) / dockCount);
        const dockStackH = dockCount * dockCardH + (dockCount - 1) * dockGap;
        const dockStartY = sy + (sh - dockStackH) / 2;
        if (idx < count - 1) {
          return {
            x: sx,
            y: dockStartY + idx * (dockCardH + dockGap),
            w: dockW,
            h: dockCardH,
            scale: 0.98,
            emphasis: 0.45,
            role: 'dock',
          };
        }
        const heroX = sx + dockW + gap * 1.5;
        const heroW = sw - dockW - gap * 1.5;
        const heroH = Math.min(sh * 0.78, Number(opts.heroH ?? 410));
        return {
          x: heroX,
          y: sy + (sh - heroH) / 2,
          w: heroW,
          h: heroH,
          scale: 1.02,
          emphasis: 1.0,
          role: 'hero',
        };
      }

      if (mode === 'accordion_stack') {
        if (isSettled) {
          const eqH = (sh - (N - 1) * gap) / N;
          return {
            x: sx,
            y: sy + idx * (eqH + gap),
            w: sw,
            h: eqH,
            scale: 1.0,
            emphasis: 0.92,
            role: 'settled',
          };
        }
        const activeH = Number(opts.activeH ?? Math.min(sh * 0.44, 232));
        const compactH = count === 1
          ? activeH
          : Number(opts.compactH ?? Math.min(148, (sh - activeH - (count - 1) * gap) / (count - 1)));
        const stackH = (count - 1) * compactH + activeH + (count - 1) * gap;
        const startY = sy + Math.max(0, (sh - stackH) / 2);
        const isAct = idx === count - 1;
        const y = startY + idx * (compactH + gap);
        return {
          x: sx + (isAct ? -6 : 6),
          y,
          w: sw + (isAct ? 6 : -6),
          h: isAct ? activeH : compactH,
          scale: isAct ? 1.018 : 0.988,
          emphasis: isAct ? 1.0 : 0.48,
          role: isAct ? 'hero' : 'dock',
        };
      }

      // Default: 'center_grow_row'
      if (isSettled) {
        const cardW = (sw - (N - 1) * gap) / N;
        const cardH = Number(opts.settledH ?? Math.min(sh * 0.62, 230));
        const y = sy + Number(opts.settledYOffset ?? (sh - cardH) / 2);
        return {
          x: sx + idx * (cardW + gap),
          y,
          w: cardW,
          h: cardH,
          scale: 1.0,
          emphasis: 0.95,
          role: 'settled',
        };
      }
      const spanRatio = count === 1 ? 0.46 : (count === 2 ? 0.72 : (count === 3 ? 0.90 : 1.0));
      const rowW = Math.min(sw, sw * spanRatio);
      const rowX = sx + (sw - rowW) / 2;
      const cardW = (rowW - (count - 1) * gap) / count;
      const cardH = count === 1
        ? Number(opts.singleH ?? Math.min(sh * 0.76, 290))
        : (count === 2 ? Number(opts.pairH ?? Math.min(sh * 0.68, 256)) : Number(opts.rowH ?? Math.min(sh * 0.62, 224)));
      const baseY = sy + (sh - cardH) / 2;
      const isAct = idx === count - 1;
      return {
        x: rowX + idx * (cardW + gap),
        y: baseY + (count > 1 ? (isAct ? -10 : 6) : 0),
        w: cardW,
        h: cardH,
        scale: isAct ? (count === 1 ? 1.03 : 1.04) : 0.97,
        emphasis: isAct ? 1.0 : 0.48,
        role: isAct ? 'hero' : 'dock',
      };
    }

    const liftY = Number(opts.liftY ?? 0);
    const liftAt = opts.liftAt != null ? Number(opts.liftAt) : null;
    const liftDur = Math.max(0.12, Number(opts.liftDur ?? 0.56));
    const liftOffset = (liftY !== 0 && liftAt != null)
      ? liftY * easeFn(clamp((sT - liftAt) / liftDur))
      : 0;

    let highestVisible = -1;
    for (let i = 0; i < N; i++) {
      if (sT >= Number(items[i].at ?? 0)) highestVisible = i;
    }

    return items.map((item, idx) => {
      const at = Number(item.at ?? 0);
      if (sT < at) {
        return {
          id: item.id || `card_${idx + 1}`,
          index: idx,
          visible: false,
          enterP: 0,
          x: sx, y: sy, w: 0, h: 0, cx: sx, cy: sy,
          scale: 0.9, emphasis: 0, role: 'hidden', isActive: false, item,
        };
      }
      const enterP = clamp((sT - at) / enterDur);
      let cur = layoutForState(idx + 1, idx);
      for (let s = idx + 2; s <= totalStates; s++) {
        const u = easeFn(clamp((sT - stateTime(s)) / reflowDur));
        if (u <= 0) break;
        const next = layoutForState(s, idx);
        cur = {
          x: lerp(cur.x, next.x, u),
          y: lerp(cur.y, next.y, u),
          w: lerp(cur.w, next.w, u),
          h: lerp(cur.h, next.h, u),
          scale: lerp(cur.scale, next.scale, u),
          emphasis: lerp(cur.emphasis, next.emphasis, u),
          role: u >= 0.5 ? next.role : cur.role,
        };
      }
      const yFinal = cur.y + liftOffset;
      return {
        id: item.id || `card_${idx + 1}`,
        index: idx,
        visible: true,
        enterP,
        x: cur.x,
        y: yFinal,
        w: cur.w,
        h: cur.h,
        cx: cur.x + cur.w / 2,
        cy: yFinal + cur.h / 2,
        scale: cur.scale,
        emphasis: cur.emphasis,
        role: cur.role,
        isActive: !hasSettle ? (idx === highestVisible) : (sT < settleAt && idx === highestVisible),
        item,
      };
    });
  }

  /**
   * v9.1.0: Convert intuitive stage focus stops [{ at, focusX, focusY, zoom, hold?, holdUntil?, ease? }]
   * into exact `evalCamera` keyframes so cameras genuinely push onto active concepts and pull back.
   */
  function buildFocusCamera(stops = [], opts = {}) {
    const defaultWeight = Number(opts.weight ?? 0.62);
    const maxPanX = Number(opts.maxPanX ?? 190);
    const maxPanY = Number(opts.maxPanY ?? 110);
    return (stops || []).map(st => {
      const zoom = Number(st.zoom ?? 1);
      const fx = st.focusX != null ? Number(st.focusX) : 960;
      const fy = st.focusY != null ? Number(st.focusY) : 540;
      const weight = st.weight != null ? Number(st.weight) : defaultWeight;
      const targetX = st.screenX != null ? Number(st.screenX) : 960;
      const targetY = st.screenY != null ? Number(st.screenY) : 540;
      const rawX = (fx - 960) - (targetX - 960) / Math.max(0.5, zoom);
      const rawY = (fy - 540) - (targetY - 540) / Math.max(0.5, zoom);
      const kf = {
        at: Number(st.at ?? 0),
        x: Number(clamp(rawX * weight, -maxPanX, maxPanX).toFixed(1)),
        y: Number(clamp(rawY * weight, -maxPanY, maxPanY).toFixed(1)),
        zoom,
        ease: st.ease || 'easeInOutQuart',
      };
      if (st.hold != null) kf.hold = st.hold;
      if (st.holdUntil != null) kf.holdUntil = st.holdUntil;
      if (st.rot != null) kf.rot = st.rot;
      if (st.shakeAmp != null) kf.shakeAmp = st.shakeAmp;
      return kf;
    });
  }

  global.DirectorStage = {
    VERSION: '3.1.0',
    buildSceneIndex,
    buildNavSegments,
    resolveTimeline,
    phraseTime,
    INTENTIONAL_CAMERA_MODES,
    steadyCamera,
    kenBurnsCamera,
    evalShotCuts,
    evalTransformChain,
    evalSceneExit,
    evalSharedAnchor,
    evalCamera,
    buildFocusCamera,
    CHOREOGRAPHY_MODES,
    evalPhaseSwap,
    evalHeroToHeader,
    evalStageSplit,
    evalReflowCards,
    detectDecorativeEnglish,
    createFrameAuditor,
    partitionSceneFrames,
    mergeFrameAudits,
    overlapArea,
    TRANSITION_SFX_DEFAULTS,
    TRANSITION_FRAME_DEFAULTS,
    normalizeTransitionSpec,
    inferSceneTransition,
    planSceneTransitions,
    bridgeProgress,
  };
})(window);
