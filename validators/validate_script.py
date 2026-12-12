#!/usr/bin/env python3
"""Stage 3 script validation gate for course-scriptwriter.

Validates lines.json (and optional script_package.json) before Gate 3 / Stage 4:
- Required beat fields (id, scene_id, role, speaker_id, text, caption_chunks)
- Zero speaker-name prefixes leaked into spoken text (e.g. "店长：...")
- Caption chunk length sanity (visual characters)
- Storyboard fuel fields (visual_intent, emphasis_words)
- Logic-mechanism visual_script integrity & cross-scene metaphor deduplication
"""
import argparse
import json
import re
import sys
from pathlib import Path

ROLE_PREFIX_RE = re.compile(r'^\s*[\u4e00-\u9fffA-Za-z0-9_（）()]{1,12}\s*[：:]\s*')
VAGUE_INTENT_WORDS = {'展示要点', '展示内容', '呈现文字', '文字展示', '展示卡片', '淡入呈现'}
FORBIDDEN_SOURCE_REF_RE = re.compile(r'(见上表|见下图|参照文档第|如PPT第|见原件第|前面提过的那个表)')


def visual_len(text: str) -> float:
    length = 0.0
    for ch in text.strip():
        if ord(ch) > 127:
            length += 1.0
        elif ch.isspace():
            length += 0.25
        else:
            length += 0.55
    return length


def load_lines(path: Path) -> list:
    raw = json.loads(path.read_text(encoding='utf-8'))
    if isinstance(raw, list):
        return raw
    if isinstance(raw, dict):
        if isinstance(raw.get('lines'), list):
            return raw['lines']
        if isinstance(raw.get('beats'), list):
            return raw['beats']
    raise ValueError(f'无法识别 lines.json 结构: {path}')


def validate_script(lines_path: Path, package_path: Path = None, allow_legacy_fields: bool = False) -> dict:
    beats = load_lines(lines_path)
    errors = []
    warnings = []
    seen_ids = set()
    scene_ids = []
    metaphors = {}

    if not beats:
        errors.append('lines.json 为空，至少需要 1 条口播台词')

    for idx, b in enumerate(beats, 1):
        if not isinstance(b, dict):
            errors.append(f'第 {idx} 条记录不是对象')
            continue

        bid = str(b.get('id') or '').strip()
        sid = str(b.get('scene_id') or b.get('scene') or '').strip()
        role = str(b.get('role') or '').strip()
        speaker_id = str(b.get('speaker_id') or '').strip()
        text = str(b.get('text') or '').strip()

        if not bid:
            errors.append(f'第 {idx} 条缺少 id')
        elif bid in seen_ids:
            errors.append(f'重复的台词 id: {bid}')
        else:
            seen_ids.add(bid)

        if not sid:
            errors.append(f'{bid or f"#{idx}"} 缺少 scene_id')
        elif sid not in scene_ids:
            scene_ids.append(sid)

        if not role or not speaker_id:
            errors.append(f'{bid or f"#{idx}"} 缺少 role 或 speaker_id')

        if not text:
            errors.append(f'{bid or f"#{idx}"} 口播 text 为空')
        else:
            m = ROLE_PREFIX_RE.match(text)
            if m:
                prefix = m.group(0).strip()
                if not re.match(r'^第[一二三四五六七八九十\d]+[步条类讲节项]', prefix):
                    if any(k in prefix for k in ('店员', '店长', '顾客', '客户', '经理', '主管', '旁白', '员工', '顾问', '师', '工', '（', '(')):
                        errors.append(f'{bid}: 口播 text 混入了角色名前缀 "{prefix}"，必须剥离到 speaker_id/speaker_label')
            if FORBIDDEN_SOURCE_REF_RE.search(text):
                errors.append(f'{bid}: 口播出现脱离原件听不懂的指代（{FORBIDDEN_SOURCE_REF_RE.search(text).group(0)}），违反“零源文件自足”红线')

        chunks = b.get('caption_chunks')
        if not isinstance(chunks, list) or not chunks:
            errors.append(f'{bid}: 缺少非空 caption_chunks 短字幕切分数组')
        else:
            for c_idx, ch in enumerate(chunks, 1):
                if not isinstance(ch, str) or not ch.strip():
                    errors.append(f'{bid}: caption_chunks[{c_idx}] 为空')
                    continue
                vlen = visual_len(ch)
                if vlen > 24:
                    errors.append(f'{bid}: caption_chunks[{c_idx}] 过长（{vlen:.1f} 视觉字 > 24）："{ch}"')
                elif vlen > 19:
                    warnings.append(f'{bid}: caption_chunks[{c_idx}] 偏长（{vlen:.1f} 视觉字，建议 8–16 字）："{ch}"')

        # Storyboard fuel fields
        vi = str(b.get('visual_intent') or '').strip()
        ew = b.get('emphasis_words')
        if not vi:
            msg = f'{bid}: 缺少 visual_intent（画面视觉意图）'
            (warnings if allow_legacy_fields else errors).append(msg)
        elif vi in VAGUE_INTENT_WORDS or len(vi) < 6:
            errors.append(f'{bid}: visual_intent 过于空泛 ("{vi}")，必须写具体视觉变化')

        if not isinstance(ew, list) or not (1 <= len(ew) <= 5):
            msg = f'{bid}: 缺少 emphasis_words（1–3 个重音关键词数组）'
            (warnings if allow_legacy_fields else errors).append(msg)

        # Optional visual_script check on beat level
        vs = b.get('visual_script')
        if isinstance(vs, dict):
            _check_visual_script(sid or bid, vs, metaphors, errors, warnings)

    if package_path and package_path.is_file():
        pkg = json.loads(package_path.read_text(encoding='utf-8'))
        for sc in pkg.get('scenes') or []:
            if isinstance(sc, dict) and isinstance(sc.get('visual_script'), dict):
                _check_visual_script(str(sc.get('scene_id') or sc.get('id') or 'unknown'), sc['visual_script'], metaphors, errors, warnings)

    return {
        'schema': 'litemotion-script-check/1',
        'ok': len(errors) == 0,
        'beat_count': len(beats),
        'scene_count': len(scene_ids),
        'error_count': len(errors),
        'warning_count': len(warnings),
        'errors': errors,
        'warnings': warnings,
    }


def _check_visual_script(sid: str, vs: dict, metaphors: dict, errors: list, warnings: list):
    met = str(vs.get('metaphor') or '').strip()
    if not met:
        errors.append(f'{sid}: visual_script 缺少 metaphor（物理隐喻名）')
    else:
        norm = met.lower()
        if norm in metaphors and metaphors[norm] != sid:
            errors.append(f'{sid}: 物理隐喻 "{met}" 与场次 {metaphors[norm]} 重复，违反整课隐喻去重红线')
        else:
            metaphors[norm] = sid

    entities = vs.get('entities') or []
    for ent in entities:
        label = str(ent.get('label') if isinstance(ent, dict) else ent).strip()
        if visual_len(label) > 8:
            errors.append(f'{sid}: visual_script.entities 标签过长（"{label}" > 8 视觉字，建议 ≤ 6 字）')
        elif visual_len(label) > 6:
            warnings.append(f'{sid}: visual_script.entities 标签略长（"{label}" > 6 视觉字）')

    state_beats = vs.get('state_beats') or []
    if len(state_beats) < 2:
        errors.append(f'{sid}: visual_script.state_beats 少于 2 个状态翻转（当前 {len(state_beats)}）')


def main():
    ap = argparse.ArgumentParser(description='Validate Stage 3 lines.json / script_package.json')
    ap.add_argument('--lines', type=Path, required=True, help='Path to lines.json or epXX_lines.json')
    ap.add_argument('--package', type=Path, default=None, help='Optional path to script_package.json')
    ap.add_argument('--allow-legacy-fields', action='store_true', help='Downgrade missing visual_intent/emphasis_words to warnings for legacy approved scripts')
    args = ap.parse_args()
    res = validate_script(args.lines, args.package, allow_legacy_fields=args.allow_legacy_fields)
    print(json.dumps(res, ensure_ascii=False, indent=2))
    sys.exit(0 if res['ok'] else 1)


if __name__ == '__main__':
    main()
