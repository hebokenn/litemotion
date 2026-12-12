# LiteMotion AI Agent Skills

Ready-to-use, slimmed engineering Skills designed for **Claude Code**, **Codex**, **Cursor**, and other AI coding agents. Each `SKILL.md` is kept under 80 lines with hard validator commands, `❌ vs ✅` examples, stage gates, and independent blind-review separation.

## Included Skills

| Skill | Stage | Responsibility | Hard Gate |
| --- | --- | --- | --- |
| `litemotion-director` | Orchestration | Serial pipeline, ≤2 scenes/batch throttling, stage gates | `litemotion build` |
| `litemotion-scriptwriter` | Script | Self-contained narration JSON + visual cues | `litemotion validate-script` + Blind Review |
| `litemotion-storyboard` | Storyboard | Single source-of-truth `storyboard_spec_<id>.json` | `litemotion validate-storyboard` |
| `litemotion-layout` | Layout | Visual bible polarity, borderless open-stage, safe zones | `litemotion audit` |
| `litemotion-motion` | Motion | Continuous camera (`WM.cameraRig`), `DS.phraseTime` sync, anti-PPT | `litemotion audit` |
| `litemotion-qa` | Verification | 1080p headless Chrome DOM audit + independent blind review | `litemotion audit` + Blind Review |

## How to Install

Copy or symlink `skills/*` into your agent's skills directory (for example `.agents/skills/` or `.claude/skills/`):

```bash
mkdir -p .agents/skills
cp -R /path/to/litemotion/skills/litemotion-* .agents/skills/
```
