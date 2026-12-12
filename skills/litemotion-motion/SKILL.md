---
name: litemotion-motion
description: LiteMotion Motion & Choreography — enforces deterministic frame-driven animation, continuous camera motion (WM.cameraRig), word-level sync (DS.phraseTime), and monotonic focus latching.
---

# LiteMotion Motion & Choreography (`litemotion-motion`)

> **Stage**: After layout is defined. `runtime/motion_primitives.js` (`window.MotionChoreo`) and `runtime/web_motion_v10.js` (`window.WebMotion`) are automatically inlined. Every visual property must be a pure function of `(frame, t)`.

## 1. Five Motion Red Lines

1. **Zero hard cuts & zero fake motion**: Never use `if (phase === N) return ...` or `>= 2` `display: none` page flips. Every scene must invoke `>= 2` real `MotionChoreo` primitives or `WM.*` physical components with actual DOM `transform` / SVG changes.
2. **Strictly deterministic**: Never use CSS `transition`, `@keyframes`, `Math.random()`, or `requestAnimationFrame` inside scene renderers.
3. **Keep speaking actors on screen**: When `speaking_actors` is non-empty, keep the actor visible and lip-synced throughout the speech window; never hard-cut away to a text slide mid-sentence.
4. **2.5s anti-freeze + phrase-anchored sync**: Any scene >= 12s must show visible focal or geometric progression at least every 2.5s. Trigger multi-point beats with `DS.phraseTime(line, 'keyword', st.sceneStart, 0.08)` (with a `Number.isFinite` fallback guard) — never uniform duration splitting.
5. **Monotonic focus latching**: Sequential indices must never jump backward at the end of a beat; latch on the final active item until the beat ends.

## 2. Examples (`❌ Wrong` vs `✅ Right`)

- **Scene transitions**
  - ❌ Wrong: `if (sT < t2) return htmlA; else return htmlB;`
  - ✅ Right: `WM.cameraRig(camKeyframes, sT, worldHtml, ...)` continuous horizontal pan, or `0.50s` overlapping fade/translate transition (`outroClearStyle` + `matteRevealStyle`)
- **Word-level timing**
  - ❌ Wrong: `const idx = Math.floor(frac * 4);`
  - ✅ Right: `const hitAt = DS.phraseTime(line, 'keyword', st.sceneStart || 0, 0.08);`
- **Safe `phraseAt` helper**
  - ❌ Wrong: Returning `DS.phraseTime(...)` directly without checking `Number.isFinite`
  - ✅ Right: `const v = DS.phraseTime(ln, phrase, st.sceneStart || 0, leadPad); return Number.isFinite(v) ? v : fallback;`

## 3. Core Primitives (`window.MotionChoreo`)

- **Camera & Focus**: `WM.cameraRig`, `activeFocusState`, `kenBurnsStyle`, `rackFocusStyle`, `cameraShakeStyle`.
- **Disney Physics**: `anticipationScale`, `squashStretchStyle`, `arcTransformStyle`, `followThroughLag`, `stampImpactStyle`.
- **Reveals & Diagrams**: `pathFlowStyle`, `matteRevealStyle`, `highlightWipeStyle`, `strikeProgress`, `countUpValue`, `outroClearStyle`.

## Final Checklist
- [ ] Zero `if (phase === N)` hard cuts, zero `display:none` page flips, zero CSS `transition`
- [ ] `>= 2` real `MotionChoreo` / `WM.*` primitives with no 2.5s static freeze
- [ ] Multi-point cues bound via `DS.phraseTime` with `Number.isFinite` fallback; monotonic focus latching
- [ ] Ending beats clear cleanly with `outroClearStyle` when `clear_stage_at_end: true`
