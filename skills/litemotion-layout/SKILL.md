---
name: litemotion-layout
description: LiteMotion Layout & Visual Aesthetics — enforces visual bible theme polarity, borderless open-stage typography, safe zones, and anti-PPT media rules.
---

# LiteMotion Layout & Visual Aesthetics (`litemotion-layout`)

> **Stage**: After `litemotion validate-storyboard` passes. `runtime/layout-aesthetics.css` is automatically inlined by `litemotion build`.

## 1. Five Layout Red Lines

1. **Obey `visual_bible.json`**: Match the episode's `theme` (`light` / `dark`) and `canvas_bg` (e.g., `#F4F6FA`) across every scene. Never drift dark on a light episode (`THEME_DRIFT`).
2. **Borderless open stage (anti-card wall)**: Default to `open_stage` or `fullbleed` (`renderSceneShell` <= 30% of episode). Never stack rounded white/frosted cards on top of full-bleed photos (`FLOATING_CARD_ON_HERO`) or build boxed card grids (`EXCESSIVE_CARD_WALL`).
3. **Safe zones & display typography**:
   - Keep the top-right corner (`x > 1672, y < 86`) clear for optional brand logos; constrain header titles with `max-width: calc(100% - 260px)`;
   - Any text with `font-size >= 40px` must use `line-height >= 1.38` (recommended `1.42`) with adequate padding to prevent `TEXT_OVERFLOW`;
   - Keep bottom progress-bar chapter labels concise (<= 5 CJK chars / 2–3 short words).
4. **Media isolation (`M1`–`M4`)**:
   - **M1 Full-bleed photo/video (`.vla-hero-bleed`)**: Full bleed + directional scrim + borderless display typography;
   - **M2 Character stage**: `WM.storeStage` or dialogue staging — never paste cartoon vectors directly onto real photographs;
   - **M3 Split-screen device spotlight**: `.vla-split-m3` + spotlight dim/highlight;
   - **M4 Logic mechanism (`.vla-mechanism-stage`)**: Real geometry (radars, curves, rails, balances, gauges) with short node labels (<= 6 chars) — never rounded `<rect>` text-box walls.
5. **Character stage bindings**: Match `actor.id` verbatim to `lines.json` `speaker_id`, pass explicit numeric pixel `height` (e.g., `660`), and keep characters grounded at 1:1 aspect ratio.

## 2. Examples (`❌ Wrong` vs `✅ Right`)

- **Hero photo overlay**
  - ❌ Wrong: 5 rounded `background: rgba(255,255,255,0.92)` cards floating on top of a hero image
  - ✅ Right: Soft light frosted rack-focus overlay (`MC.kenBurnsStyle` + light gradient scrim) with borderless SVG spine and clean typography
- **Mechanism diagram**
  - ❌ Wrong: 4 rounded SVG `<rect>` boxes stuffed with two-line paragraphs
  - ✅ Right: Continuous SVG energy rail / expanding radar whose `data-state` flips live on spoken keywords

## Final Checklist
- [ ] Background polarity matches `visual_bible.json`; all `>= 40px` text uses `line-height >= 1.38`
- [ ] Top-right `x > 1672, y < 86` is clear; headers use `max-width: calc(100% - 260px)`
- [ ] Zero floating cards on M1, zero fake box walls on M4
- [ ] Any character stage uses exact `speaker_id` and explicit pixel `height`
