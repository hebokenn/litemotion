---
name: litemotion-storyboard
description: LiteMotion Storyboard & Motion Planner — authors the single source-of-truth storyboard_spec_<scene_id>.json and human brief before coding any scene, enforced by validate-storyboard.
---

# LiteMotion Storyboard Planner (`litemotion-storyboard`)

> **Single Source of Truth**: `storyboard_spec_<scene_id>.json` is the binding contract before writing scene JS. Never code a scene until validation exits `0`.

## 1. Hard Validator Command

```bash
litemotion validate-storyboard \
  --spec path/to/storyboard_spec_<scene_id>.json \
  --lines path/to/lines.json \
  --all-specs-dir path/to/director_dir
```
Fix all errors until exit code is `0` before entering layout/motion coding.

## 2. Required Fields per Shot (2–5 Shots per Scene)

1. **`staging_and_coordinates` (`bg` / `mg` / `fg`)**: Explicit three-layer spatial plan with balanced composition.
2. **`entrances_and_exits`**: Explicit entry timing/motion and exit clearing for every visual element.
3. **`camera_and_depth`**: Explicit push/pull zoom, horizontal pan (`WM.cameraRig`), `Rack Focus`, or shake cues.
4. **`disney_principles` (>= 3)**: Mapped to concrete `window.MotionChoreo` primitives (`anticipationScale`, `squashStretchStyle`, `followThroughLag`, `pathFlowStyle`, `kenBurnsStyle`).
5. **`transition_to_next`**: Continuous physical transition (camera pan, morph, rack focus, directional matte wipe) — **never** "hard cut" or plain fade.
6. **Anti-repetition & actor bindings**:
   - `layout_signature`: must never repeat across adjacent shots;
   - `shell_mode`: `fullbleed` / `open_stage` (default) / `shell` (episode-wide `shell` <= 30%);
   - `speaking_actors`: exact match to non-narrator `speaker_id` values in `lines.json` (`[]` if none).
7. **2.5s anti-freeze focus shift**: Any shot > 12s must plan mid-beat focal shifts (e.g., `WM.cameraRig`, `MC.multiPointSpotlight`, `MC.stepRelayTrack`).

## 3. Examples (`❌ Wrong` vs `✅ Right`)

- **Shot prompt (`ai_video_prompt`)**
  - ❌ Wrong: `"Show six KPI cards fading in one by one"`
  - ✅ Right: `"On a light dot-grid open stage, a hexagonal SVG radar expands on the left while borderless metric rows on the right focus-scale to 1.03x on each spoken keyword"`
- **Media semantics**
  - ❌ Wrong: Using a generic empty office photo to illustrate a specific software workflow
  - ✅ Right: Use a bespoke animated SVG mechanism diagram or real screen capture matching the narration

## Final Checklist
- [ ] `litemotion validate-storyboard` exits `0` (0 vague prompts, 0 adjacent layout duplicates, 0 mismatched actor IDs)
- [ ] All media asset IDs exist in the approved asset list and match beat semantics
- [ ] Human-readable `storyboard_brief_<scene_id>.md` written alongside JSON
