# LiteMotion

**Zero-build HTML/SVG/JS programmatic motion video engine built for AI coding agents.**

Write one vanilla JS file per scene (`registerScene`), bind animations directly to spoken words (`DS.phraseTime`), assemble a single self-contained `preview_all.html` in <1 second with zero npm build step, and render deterministic 1080p MP4s with automated visual QA.

> **Source-Available License**: Free for personal & noncommercial use ([PolyForm Noncommercial 1.0.0](./LICENSE)). Commercial use requires a commercial license ([COMMERCIAL_LICENSE.md](./COMMERCIAL_LICENSE.md)).

## Why LiteMotion?

| Capability | LiteMotion | React-based Video Frameworks (e.g. Remotion) |
| --- | --- | --- |
| **Build step** | **Zero-build** (vanilla JS → single `preview_all.html`) | Webpack / Bundler / TypeScript build |
| **Dependencies** | Zero runtime npm dependencies (Node 18+ stdlib) | React + CLI + bundler dependency tree |
| **Audio-visual sync** | **Phrase-anchored** (`DS.phraseTime(line, 'keyword')`) | Manual frame math (`useCurrentFrame()`) |
| **Camera & choreography** | Built-in `WM.cameraRig` + `MotionChoreo` primitives | Custom per-project setup |
| **AI Agent QA loop** | Built-in script/storyboard validators, stage gates & 1080p Chrome DOM audit | External tooling required |

## Quickstart (30 Seconds)

```bash
# 1. Validate the example script & storyboard spec
npm run demo:validate

# 2. Build the standalone interactive HTML preview
npm run demo

# 3. Open in Chrome (macOS)
open -a "Google Chrome" examples/hello-litemotion/dist/preview_all.html
```

## Architecture

```text
litemotion/
├── bin/litemotion.mjs         # Unified CLI (build / preview / render / audit / styles / validate-*)
├── runtime/                   # Zero-build browser runtime
│   ├── director_v11_dom_base.html
│   ├── director_stage.js      # Timeline partitioner & DS.phraseTime word-level sync
│   ├── web_motion_v10.js      # WM.cameraRig continuous camera & stage primitives
│   ├── motion_primitives.js   # MotionChoreo (pathFlow, activeFocus, stampImpact, outroClear...)
│   ├── layout-aesthetics.css  # Surface textures & typographic tokens
│   └── style-presets.json     # Built-in visual medium presets
├── cli/
│   ├── build_scene_preview.mjs          # Modular scene assembler + Stage Gate enforcement
│   ├── build_live_preview.mjs           # Interactive 60fps HTML preview player
│   ├── render_director_incremental.mjs  # Headless Chrome frame capture + FFmpeg MP4 encoder
│   ├── audit_asset_and_geometry.mjs     # 1080p DOM overlap, luma, overflow & contact-sheet QA
│   └── manage_styles.mjs                # Local custom visual style manager
├── validators/
│   ├── validate_script.py               # Hard validator for narration lines JSON
│   └── validate_storyboard.py           # Hard validator for storyboard spec JSON
├── skills/                              # Ready-to-use AI Agent Skills (Claude Code / Codex / Cursor)
└── examples/hello-litemotion/           # Minimal 2-station cameraRig demo
```

## AI Agent Skills

LiteMotion ships with 6 slimmed, engineering-hardened Skills in [`skills/`](./skills/README.md) (`litemotion-director`, `litemotion-scriptwriter`, `litemotion-storyboard`, `litemotion-layout`, `litemotion-motion`, `litemotion-qa`), each under 60 lines with CLI validator gates and independent blind-review protocols:

```bash
cp -R skills/litemotion-* /path/to/your-project/.agents/skills/
```

## Authoring a Scene

Every scene is a plain JS file registering a deterministic `render(st, t, steps, env)` function:

```js
registerScene('SC01', function (st, t, steps, env) {
  const MC = window.MotionChoreo;
  const WM = (env && env.WM) || window.WebMotion;
  const DS = window.DirectorStage;
  const sT = st.sceneT;

  const ln1 = steps[0]?.line;
  const hitAt = DS.phraseTime(ln1, '关键词', st.sceneStart || 0, 0.08);
  const flow = MC.pathFlowStyle(MC.clamp01((sT - hitAt) / 0.8), 640);

  return `<div style="width:1920px;height:1080px;background:#F4F6FA;">...</div>`;
});
```

## 1080p Visual QA & Rendering

```bash
# Run 1080p headless Chrome DOM geometry + anti-PPT audit (requires Chrome installed locally)
node bin/litemotion.mjs audit \
  --html examples/hello-litemotion/dist/preview_SC01.html \
  --scene SC01 \
  --visual-bible examples/hello-litemotion/visual_bible.json \
  --out-json examples/hello-litemotion/dist/qa_SC01.json
```

## License

- **Personal & Noncommercial**: [PolyForm Noncommercial License 1.0.0](./LICENSE)
- **Commercial**: Requires a separate commercial license — see [COMMERCIAL_LICENSE.md](./COMMERCIAL_LICENSE.md)
- **Third-Party Attributions**: See [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)
