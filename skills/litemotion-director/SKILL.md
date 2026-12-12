---
name: litemotion-director
description: LiteMotion Director Hub — orchestrates script, storyboard, layout, motion, and 1080p QA in strict serial stages with <=2 scenes/batch throttling and hard script gates.
---

# LiteMotion Director Hub (`litemotion-director`)

> **Role**: Pipeline conductor and stage-gate controller. Keep this file focused on order, batch throttling, and handoffs; load each specialized sub-skill only when entering its stage.

## 1. Strict Serial Pipeline

| Step | Action & Artifact | Authoritative Skill / CLI Gate |
| :---: | :--- | :--- |
| **1** | Confirm visual preferences, brand logo safe zone & media whitelist | This skill |
| **2** | Synthesize audio & generate `aligned_timeline.json` (audio-first) | Audio / TTS tool |
| **3** | Lock episode `visual_bible.json` (`theme`, `canvas_bg`, palette) | `../litemotion-layout/SKILL.md` |
| **4** | Author `storyboard_spec_<scene_id>.json` + human brief | `../litemotion-storyboard/SKILL.md` + `litemotion validate-storyboard` |
| **5** | Layout & open-stage composition (zero floating cards) | `../litemotion-layout/SKILL.md` |
| **6** | Continuous camera (`WM.cameraRig`) & `DS.phraseTime` choreography | `../litemotion-motion/SKILL.md` |
| **7** | Build preview + 1080p DOM audit + **independent blind review** | `../litemotion-qa/SKILL.md` + `litemotion build` / `litemotion audit` |
| **8** | Assemble full `preview_all.html` & render 1080p MP4 | `litemotion build` / `litemotion render` |

## 2. Hard Stage Gates (Enforced by CLI)

1. **Batch limit <= 2 scenes**: Never code more than 2 scenes in one turn; `litemotion build --scenes ...` rejects batches > 2 unless `--force` is passed.
2. **No code without validated storyboard**: Every target scene must pass `litemotion validate-storyboard` (exit code `0`) and have `storyboard_spec_<scene_id>.json` before building.
3. **Hard Stop on Red QA**: If the previous scene's `qa_<prev_id>.json` is not `ok: true` with non-empty `contact_sheets`, stop and fix before moving forward.
4. **Preserve versions**: When revising a scene, keep `_v1.js` intact, create `_v2.js`, and update `selected` / `candidates` in `state.json`.
5. **Zero spoilers & zero hallucinated copy**: Only display facts spoken in the current beat; bind real audio and captions for full-episode previews.

## Final Checklist
- [ ] `visual_bible.json` and `aligned_timeline.json` locked before scene coding
- [ ] Batch size <= 2 scenes and every scene passed `litemotion validate-storyboard` (exit `0`)
- [ ] `litemotion build` passed stage gates and `litemotion audit` returned `ok: true`
- [ ] Independent blind-review sub-agent (zero coding history) passed all 5 checks
