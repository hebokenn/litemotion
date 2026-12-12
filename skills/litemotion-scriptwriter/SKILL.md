---
name: litemotion-scriptwriter
description: LiteMotion Scriptwriter — converts outlines or source docs into self-contained spoken narration (lines.json + transcript.md) enforced by validate-script and independent blind review.
---

# LiteMotion Scriptwriter (`litemotion-scriptwriter`)

> **Scope**: Focus strictly on spoken clarity, pacing, speaker roles, and concrete visual cues. Do not write CSS, hex colors, or animation code here.

## 1. Non-Negotiable Red Lines

1. **Hard validator gate**: After generating or editing `lines.json`, run:
   ```bash
   litemotion validate-script --lines path/to/lines.json
   ```
   Fix all errors until exit code is `0`.
2. **Self-contained narration**: Assume viewers do not have the source PDF/deck. Never write dangling references like "see table above" or "as shown on page 12".
3. **Pure spoken text**: Keep speaker names out of `text`; put speaker identity only in `role`, `speaker_id`, and `speaker_label`.
4. **Feed the storyboard**: Every beat must include `caption_chunks` (8–16 visual CJK chars / concise phrasing), `visual_intent` (concrete visual change), and `emphasis_words` (1–3 keywords). For `logic_mechanism` scenes, provide a unique `visual_script` metaphor with zero repetition across the episode.

## 2. Examples (`❌ Wrong` vs `✅ Right`)

- **Spoken naturalness**
  - ❌ Wrong: `Next we will elaborate on the three core compliance principles shown in the table on page 12.`
  - ✅ Right: `Don't ignore negative feedback or argue in public. Follow a five-step loop: inspect, reply fast, verify internally, contact privately, and close the loop.`
- **Speaker separation**
  - ❌ Wrong: `"text": "Host: First, make sure every scene has a single focal point."`
  - ✅ Right: `"role": "host", "speaker_id": "host", "speaker_label": "Host", "text": "First, make sure every scene has a single focal point."`
- **Concrete `visual_intent`**
  - ❌ Wrong: `"visual_intent": "Show three key rules"`
  - ✅ Right: `"visual_intent": "Left vague copy gets struck through in red while right concrete reply highlights word-by-word"`

## 3. Independent Blind Review (Separation of Generation & Review)

Before handoff, run an independent reviewer (without source docs or drafting history) on `transcript.md` only:
1. Is every sentence immediately understandable without reading any source document?
2. Does it sound like natural spoken instruction rather than corporate prose?
3. Do `logic_mechanism` beats convey their logic through concrete visual state changes?

## Final Checklist
- [ ] `litemotion validate-script` exits `0` (0 role prefixes, 0 oversized captions, 0 duplicate metaphors)
- [ ] Every beat includes concrete `visual_intent` and `emphasis_words`
- [ ] Independent blind review completed with zero unresolved clarity defects
