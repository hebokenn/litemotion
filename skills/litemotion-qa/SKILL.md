---
name: litemotion-qa
description: LiteMotion Visual & Semantic QA — enforces 1080p headless Chrome DOM geometry/luma/anti-PPT audit followed by mandatory independent blind review with zero coding history.
---

# LiteMotion Visual & Semantic QA (`litemotion-qa`)

> **Separation of Powers**: Run after every 1–2 scenes — never wait until the entire episode is coded. If the audit script exits non-zero or produces no contact sheets, stop immediately and fix before advancing.

## 1. Hard Audit Command

```bash
litemotion audit \
  --html path/to/dist/preview_<scene_id>.html \
  --scene <scene_id> \
  --visual-bible path/to/visual_bible.json \
  --lines path/to/lines.json \
  --scenes-dir path/to/scenes \
  --out-json path/to/dist/qa_<scene_id>.json
```

## 2. Automated Gate Checks (Fail = Hard Stop)

- **Code & asset hygiene**: No CSS `transition`, `@keyframes`, `Math.random()`, `height: 100%` on character stages, or unapproved media assets.
- **1080p DOM geometry & anti-PPT**:
  - `TEXT_OVERFLOW`, `LOGO_ZONE_COLLISION` (`x > 1672, y < 86`), `CARD_OVERLAP`, `PROGRESS_BAR_TRUNCATION`;
  - `STATIC_PPT_SCENE`, `EXCESSIVE_CARD_WALL`, `FLOATING_CARD_ON_HERO`, `HARD_CUT_PPT_SWITCH`;
  - `MISSING_MOTION_PRIMITIVES` (`< 2` real primitives), `STATIC_FREEZE` (> 2.5s static), `SPOTLIGHT_BACKWARD_JUMP`;
  - `THEME_DRIFT` (diverging from `visual_bible.json` polarity), `FAKE_M4_BOX_WALL`.
- **Contact sheets**: `contact_sheets` must be non-empty.

## 3. Independent Blind Review Protocol (Mandatory)

After `litemotion audit` returns `ok: true`, **never** let the coding agent self-certify. Spawn an independent reviewer **without any prior coding history**, passing only:
1. The scene's contact sheet (`contact_sheet_<scene_id>.png`) and/or full scene JS;
2. The scene's verbatim lines from `lines.json`;
3. These **5 PASS/FAIL criteria**:
   - **Anti-PPT craft**: Borderless open-stage / cinematic layout with zero floating card walls;
   - **Temporal progression**: Clear spatial, focal, or graphic evolution across Start / Mid / End frames;
   - **Narration alignment (zero spoilers / zero hallucinated copy)**: Every headline, number, and stamp matches the spoken lines verbatim with zero premature reveals;
   - **Word-level sync**: All `DS.phraseTime` keywords exist verbatim in `lines.json`, with `Number.isFinite` guards;
   - **Readability & safe zones**: Zero clipping, zero logo/subtitle collisions, and proper character lip-sync if actors are present.

If any item is `FAIL`, fix the scene, rebuild, and re-run `litemotion audit` + blind review before advancing.

## Final Checklist
- [ ] `qa_<scene_id>.json` reports `ok: true` and `error_count: 0`
- [ ] `contact_sheets` is non-empty and visually inspected
- [ ] Independent blind reviewer (zero coding history) returned `PASS` on all 5 criteria
