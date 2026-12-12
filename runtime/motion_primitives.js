/**
 * video-motion-choreography · 可复用帧级确定性动效原语库 (v2.0)
 * 严禁依赖不可控的 CSS transition，全部由 (localT / progress) 确定性计算，
 * 保证 16:9 交互预演与 headless Chrome 逐帧导出 100% 一致。
 */
(function (root) {
  function clamp01(v) {
    return Math.max(0, Math.min(1, Number(v) || 0));
  }

  function easeOutCubic(p) {
    const t = clamp01(p);
    return 1 - Math.pow(1 - t, 3);
  }

  function easeInOutCubic(p) {
    const t = clamp01(p);
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  /** 带轻微过冲回弹的物理弹簧缓动（适合章印、真机框、卡片落位） */
  function springOut(p, overshoot = 1.35) {
    const t = clamp01(p);
    if (t === 0 || t === 1) return t;
    const c1 = overshoot;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  }

  /** 错峰入场进度计算 */
  function staggerProgress(localT, index, stepSec = 0.11, durationSec = 0.42) {
    const start = Math.max(0, index) * stepSec;
    return clamp01((localT - start) / Math.max(0.05, durationSec));
  }

  /** 同步上报活跃镜头状态给渲染底座审计（修复 steadyCamera 硬编码问题） */
  function reportCameraState(state) {
    if (typeof window !== 'undefined' && state) {
      window.__ACTIVE_CAMERA_STATE__ = {
        mode: state.mode || 'shot_cuts',
        scale: Number(state.scale ?? 1),
        tx: Number(state.tx ?? 0),
        ty: Number(state.ty ?? 0),
        moving: Boolean(state.moving ?? (Math.abs((state.scale ?? 1) - 1) > 0.001 || Math.abs(state.tx ?? 0) > 0.5 || Math.abs(state.ty ?? 0) > 0.5)),
      };
    }
    return state;
  }

  /** 遮罩揭示（Matte Reveal）：支持 up / down / left / right */
  function matteRevealStyle(p, dir = 'up', distPx = 30) {
    const e = easeOutCubic(p);
    const inv = 1 - e;
    let clip = `inset(0% 0% ${Math.round(inv * 100)}% 0%)`;
    let tx = 0;
    let ty = inv * distPx;
    if (dir === 'down') {
      clip = `inset(${Math.round(inv * 100)}% 0% 0% 0%)`;
      ty = -inv * distPx;
    } else if (dir === 'left') {
      clip = `inset(0% ${Math.round(inv * 100)}% 0% 0%)`;
      tx = inv * distPx;
      ty = 0;
    } else if (dir === 'right') {
      clip = `inset(0% 0% 0% ${Math.round(inv * 100)}%)`;
      tx = -inv * distPx;
      ty = 0;
    }
    return `clip-path:${clip};transform:translate3d(${tx.toFixed(1)}px,${ty.toFixed(1)}px,0);opacity:${Math.min(1, e * 1.4).toFixed(3)};`;
  }

  /** 弹簧卡片入场样式（位移 + 缩放 + 透明度，彻底告别纯淡入） */
  function springCardStyle(p, distY = 36) {
    const s = springOut(p, 1.15);
    const e = easeOutCubic(p);
    const ty = (1 - s) * distY;
    const sc = 0.93 + 0.07 * s;
    return `transform:translate3d(0,${ty.toFixed(1)}px,0) scale(${sc.toFixed(4)});opacity:${Math.min(1, e * 1.5).toFixed(3)};`;
  }

  /** 侧向滑入并轻抬（适合对话浮层、手机真机框、分栏对比） */
  function elevatedSlideStyle(p, dir = 'left', distPx = 44) {
    const e = easeOutCubic(p);
    const inv = 1 - e;
    const tx = dir === 'left' ? -inv * distPx : (dir === 'right' ? inv * distPx : 0);
    const ty = dir === 'up' ? inv * distPx : (dir === 'down' ? -inv * distPx : inv * 8);
    const sc = 0.96 + 0.04 * e;
    return `transform:translate3d(${tx.toFixed(1)}px,${ty.toFixed(1)}px,0) scale(${sc.toFixed(4)});opacity:${Math.min(1, e * 1.45).toFixed(3)};`;
  }

  /** M1 纯实景镜头缓推（Ken Burns）并自动上报真实镜头运动 */
  function kenBurnsStyle(sceneProgress, scaleFrom = 1.0, scaleTo = 1.055, panXPx = -20, panYPx = -6) {
    const e = easeInOutCubic(sceneProgress);
    const sc = scaleFrom + (scaleTo - scaleFrom) * e;
    const tx = panXPx * e;
    const ty = panYPx * e;
    reportCameraState({ mode: 'ken_burns', scale: sc, tx, ty, moving: true });
    return `transform:translate3d(${tx.toFixed(1)}px,${ty.toFixed(1)}px,0) scale(${sc.toFixed(4)});transform-origin:center center;`;
  }

  /** 真机局部聚光灯聚焦放大样式 */
  function spotlightLensStyle(p, zoomTo = 1.08, focusYOffsetPx = -12) {
    const e = easeOutCubic(p);
    const sc = 1 + (zoomTo - 1) * e;
    const ty = focusYOffsetPx * e;
    reportCameraState({ mode: 'shot_cuts', scale: sc, tx: 0, ty, moving: e > 0.01 });
    return `transform:translate3d(0,${ty.toFixed(1)}px,0) scale(${sc.toFixed(4)});transform-origin:center center;`;
  }

  /** 贴字红笔删除线进度（写入 CSS 变量 --strike-progress） */
  function strikeProgress(localT, durationSec = 0.36) {
    return Number(easeOutCubic(localT / Math.max(0.05, durationSec)).toFixed(4));
  }

  /** 关键词扫光底色样式 */
  function highlightWipeStyle(p, bgColor = 'rgba(245, 198, 72, 0.42)') {
    const pct = (easeOutCubic(p) * 100).toFixed(1);
    return `background:linear-gradient(90deg, ${bgColor} 0%, ${bgColor} ${pct}%, transparent ${pct}%);border-radius:6px;padding:0 6px;`;
  }

  /** 焦点牵引（讲解到当前项时突出抬升，其余轻压） */
  function spotlightFocus(isActive, dimmedOpacity = 0.72) {
    return isActive
      ? 'opacity:1;transform:translate3d(0,-6px,0) scale(1.015);'
      : `opacity:${dimmedOpacity};transform:translate3d(0,0,0) scale(0.99);`;
  }

  /** 结尾收束清场：outroProgress 0->1 时前序元素平滑淡出并轻收 */
  function outroClearStyle(outroProgress) {
    const e = easeOutCubic(outroProgress);
    const op = Math.max(0, 1 - e * 1.25);
    const sc = 1 - 0.04 * e;
    return `opacity:${op.toFixed(3)};transform:scale(${sc.toFixed(4)});pointer-events:none;`;
  }

  /* ========================================================================
     M4 语义级机制状态原语（v2.1 · 承接编剧 visual_script.state_beats）
     ======================================================================== */

  /** SVG 路径电流/光轨逐段导通与断电回退 */
  function pathFlowStyle(progress, totalLength = 320, glowColor = 'rgba(34, 197, 94, 0.72)') {
    const e = easeInOutCubic(progress);
    const len = Math.max(1, Number(totalLength) || 320);
    const offset = (1 - e) * len;
    const glow = e > 0.05 ? `drop-shadow(0 0 ${(4 + 8 * e).toFixed(1)}px ${glowColor})` : 'none';
    return `stroke-dasharray:${len.toFixed(1)};stroke-dashoffset:${offset.toFixed(1)};filter:${glow};opacity:${(0.28 + 0.72 * e).toFixed(3)};`;
  }

  /** 机械开关拨动、过冲回弹与断开回弹抖动 */
  function switchToggleStyle(isOn, transitionP = 1) {
    const p = clamp01(transitionP);
    if (isOn) {
      const s = springOut(p, 1.35);
      const tx = (s * 34).toFixed(1);
      const sc = (1 + 0.06 * Math.sin(p * Math.PI)).toFixed(4);
      return `transform:translate3d(${tx}px,0,0) scale(${sc});filter:drop-shadow(0 0 ${(10 * p).toFixed(1)}px rgba(34,197,94,0.55));`;
    }
    const recoil = Math.sin(p * Math.PI * 2.5) * (1 - p) * 5;
    const tx = ((1 - easeOutCubic(p)) * 34 + recoil).toFixed(1);
    return `transform:translate3d(${tx}px,0,0) scale(0.98);filter:grayscale(${(0.75 * p).toFixed(2)});`;
  }

  /** 输出闸门/指示灯状态切换：open（绿灯波纹）/ blocked（红锁微震）/ idle（待机） */
  function gateLockStyle(status = 'idle', pulseP = 0) {
    const p = clamp01(pulseP);
    if (status === 'open') {
      const ring = (6 + 18 * easeOutCubic(p)).toFixed(1);
      const sc = (1 + 0.04 * springOut(p, 1.1)).toFixed(4);
      return `transform:scale(${sc});box-shadow:0 0 0 ${ring}px rgba(34,197,94,${(0.28 * (1 - p)).toFixed(3)}), 0 12px 32px rgba(34,197,94,0.34);filter:none;`;
    }
    if (status === 'blocked') {
      const shake = (Math.sin(p * Math.PI * 4) * (1 - p) * 7).toFixed(1);
      return `transform:translate3d(${shake}px,0,0) scale(0.985);box-shadow:0 0 0 4px rgba(220,38,38,0.35), 0 10px 26px rgba(220,38,38,0.22);filter:saturate(0.9);`;
    }
    return 'transform:scale(0.97);opacity:0.62;filter:grayscale(0.65);';
  }

  /** 液位池、进度条或阈值仪表盘的物理涨落 */
  function gaugeLevelStyle(fromPct = 0, toPct = 100, p = 1) {
    const e = easeInOutCubic(p);
    const val = Math.max(0, Math.min(100, Number(fromPct) + (Number(toPct) - Number(fromPct)) * e));
    return `height:${val.toFixed(1)}%;transition:none;`;
  }

  /** 物理蓄力微抬 -> 极速砸章落印 -> 落点阻尼回弹 */
  function stampImpactStyle(p) {
    const t = clamp01(p);
    if (t < 0.25) {
      const lift = easeOutCubic(t / 0.25);
      return `transform:translate3d(0,${(-18 * lift).toFixed(1)}px,0) scale(${(1.24 + 0.08 * lift).toFixed(4)}) rotate(-6deg);opacity:${(0.35 + 0.65 * lift).toFixed(3)};`;
    }
    const impactP = (t - 0.25) / 0.75;
    const s = springOut(impactP, 1.45);
    const sc = 1.32 - 0.32 * s;
    const rot = -6 + 3 * Math.min(1, s);
    return `transform:translate3d(0,0,0) scale(${sc.toFixed(4)}) rotate(${rot.toFixed(2)}deg);opacity:1;`;
  }

  /** 砸章/阻断瞬间的舞台微震（自动上报镜头运动） */
  function cameraShakeStyle(p, amplitudePx = 6) {
    const t = clamp01(p);
    const decay = 1 - t;
    const dx = Math.sin(t * Math.PI * 5) * decay * amplitudePx;
    const dy = Math.cos(t * Math.PI * 4) * decay * (amplitudePx * 0.6);
    reportCameraState({ mode: 'camera_shake', scale: 1, tx: dx, ty: dy, moving: decay > 0.05 });
    return `transform:translate3d(${dx.toFixed(1)}px,${dy.toFixed(1)}px,0);`;
  }

  /** 正反分屏对比推演：side = 'good'（抬升聚焦）| 'bad'（轻压灰化） */
  function splitCompareStyle(p, side = 'good') {
    const e = easeOutCubic(p);
    if (side === 'bad') {
      return `transform:translate3d(${(-8 * e).toFixed(1)}px,${(6 * e).toFixed(1)}px,0) scale(${(1 - 0.04 * e).toFixed(4)});opacity:${(1 - 0.42 * e).toFixed(3)};filter:grayscale(${(0.75 * e).toFixed(2)});`;
    }
    return `transform:translate3d(${(8 * e).toFixed(1)}px,${(-8 * e).toFixed(1)}px,0) scale(${(1 + 0.03 * e).toFixed(4)});opacity:1;box-shadow:0 20px 48px rgba(34,197,94,${(0.18 * e).toFixed(3)});`;
  }

  /* ========================================================================
     通用物理原子原语（v2.2 · 百搭任意定制隐喻，不锁死题材）
     ======================================================================== */

  /** 3D 透视翻转：axis = 'Y' | 'X'，p 从 0->1 完成 0->180deg 翻转 */
  function flip3DStyle(p, axis = 'Y', perspectivePx = 1100) {
    const e = easeInOutCubic(p);
    const deg = (180 * e).toFixed(1);
    const fn = axis === 'X' ? 'rotateX' : 'rotateY';
    return `transform:perspective(${perspectivePx}px) ${fn}(${deg}deg);transform-style:preserve-3d;backface-visibility:hidden;`;
  }

  /** 天平倾角 / 杠杆摆动 / 指针偏转（带弹簧过冲阻尼） */
  function tiltBalanceStyle(targetDeg = 12, p = 1) {
    const s = springOut(p, 1.3);
    const deg = (Number(targetDeg) * s).toFixed(2);
    return `transform:rotate(${deg}deg);transform-origin:center center;`;
  }

  /** 波纹扩散 / 雷达脉冲 / 声波涟漪 */
  function rippleBurstStyle(p, color = 'rgba(34, 197, 94, 0.55)') {
    const e = easeOutCubic(p);
    const sc = (0.7 + 1.15 * e).toFixed(4);
    const op = Math.max(0, 1 - e).toFixed(3);
    return `transform:scale(${sc});opacity:${op};border-color:${color};pointer-events:none;`;
  }

  /** 多米诺连锁推倒 / 阶梯递进（可配合 blockedIndex 在中途截断） */
  function dominoChainStyle(localT, index = 0, stepSec = 0.14, durationSec = 0.34, maxTiltDeg = 28) {
    const p = staggerProgress(localT, index, stepSec, durationSec);
    const s = springOut(p, 1.2);
    const deg = (maxTiltDeg * s).toFixed(2);
    const tx = (10 * s).toFixed(1);
    return `transform:translate3d(${tx}px,0,0) rotate(${deg}deg);transform-origin:bottom center;`;
  }

  /** 飞轮循环 / 轨道公转定位 */
  function orbitPositionStyle(angleDeg = 0, radiusX = 180, radiusY = 120) {
    const rad = (Number(angleDeg) * Math.PI) / 180;
    const x = (Math.cos(rad) * radiusX).toFixed(1);
    const y = (Math.sin(rad) * radiusY).toFixed(1);
    return `transform:translate3d(${x}px,${y}px,0);`;
  }

  /** 确定性数值滚动计数（用于金额、百分比、温度计、倒计时） */
  function countUpValue(from = 0, to = 100, p = 1, decimals = 0) {
    const e = easeOutCubic(p);
    const val = Number(from) + (Number(to) - Number(from)) * e;
    return decimals > 0 ? val.toFixed(decimals) : String(Math.round(val));
  }

  /* ========================================================================
     迪士尼 12 动画法则确定性原语（v3.0 · 承接 video-storyboard-animator）
     ======================================================================== */

  /** 预备动作 Anticipation：先 22% 时间反向微缩/下压蓄力，再 78% 疾速弹性冲出 */
  function anticipationScale(p, dipScale = 0.88, overshoot = 1.45) {
    const t = clamp01(p);
    if (t <= 0) return { scale: 0.001, ty: 18, opacity: 0 };
    if (t < 0.22) {
      const a = easeInOutCubic(t / 0.22);
      return {
        scale: 0.72 + (dipScale - 0.72) * (1 - a) + (dipScale - 0.06) * a,
        ty: 14 + 8 * a,
        opacity: Math.min(1, a * 2.2),
      };
    }
    const launch = (t - 0.22) / 0.78;
    const s = springOut(launch, overshoot);
    return {
      scale: dipScale + (1 - dipScale) * s,
      ty: 22 * (1 - s),
      opacity: 1,
    };
  }

  /** 挤压与拉伸 Squash & Stretch：落位瞬间产生可感知的弹性形变并阻尼回稳 */
  function squashStretchStyle(p, distY = 48, squashX = 1.12, squashY = 0.88) {
    const t = clamp01(p);
    if (t <= 0) return `transform:translate3d(0,${distY}px,0) scale(0.85,1.15);opacity:0;`;
    if (t < 0.55) {
      const fly = easeOutCubic(t / 0.55);
      const ty = distY * (1 - fly);
      const stretch = Math.sin(fly * Math.PI);
      const sx = 1 - 0.08 * stretch;
      const sy = 1 + 0.12 * stretch;
      return `transform:translate3d(0,${ty.toFixed(1)}px,0) scale(${sx.toFixed(4)},${sy.toFixed(4)});opacity:${Math.min(1, fly * 2.0).toFixed(3)};`;
    }
    const settle = (t - 0.55) / 0.45;
    const damp = Math.exp(-4.2 * settle) * Math.sin(settle * Math.PI * 1.5);
    const sx = 1 + (squashX - 1) * damp;
    const sy = 1 + (squashY - 1) * damp;
    return `transform:translate3d(0,0,0) scale(${sx.toFixed(4)},${sy.toFixed(4)});opacity:1;`;
  }

  /** 弧线运动 Arcs：沿二次贝塞尔曲线 (p0 -> ctrl -> p1) 平滑移动，告别呆板直线 */
  function arcTransformStyle(p, p0 = [0, 60], ctrl = [40, -30], p1 = [0, 0], scaleFrom = 0.92, scaleTo = 1.0) {
    const t = easeInOutCubic(p);
    const u = 1 - t;
    const x = u * u * p0[0] + 2 * u * t * ctrl[0] + t * t * p1[0];
    const y = u * u * p0[1] + 2 * u * t * ctrl[1] + t * t * p1[1];
    const sc = scaleFrom + (scaleTo - scaleFrom) * springOut(p, 1.15);
    const op = Math.min(1, clamp01(p) * 2.2);
    return `transform:translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0) scale(${sc.toFixed(4)});opacity:${op.toFixed(3)};`;
  }

  /** 跟随与重叠动作 Follow Through：副元素滞后 lagSec 后启动并带轻微惯性过冲 */
  function followThroughLag(localT, startSec = 0, lagSec = 0.11, durationSec = 0.42) {
    return clamp01((Number(localT) - Number(startSec) - Number(lagSec)) / Math.max(0.05, Number(durationSec)));
  }

  /** 景深拉焦 Rack Focus：背景实景由清晰平滑过渡到浅景深虚化与微压暗 */
  function rackFocusStyle(p, maxBlurPx = 7, dimTo = 0.62) {
    const e = easeInOutCubic(p);
    const blur = (maxBlurPx * e).toFixed(2);
    const bright = (1 - (1 - dimTo) * e).toFixed(3);
    return `filter:blur(${blur}px) brightness(${bright});`;
  }


  /* ========================================================================
     口播中段全程跟焦原语（v3.1 · 严禁“开场动一下、中间全静止”）
     ======================================================================== */

  function subBeatCue(steps, num, frac = 0, fallbackStart = 0, fallbackDur = 6) {
    const hit = Array.isArray(steps) ? steps[num - 1] : (steps && (steps[num] || steps[String(num)]));
    const st = (hit && Number.isFinite(hit.speechStart)) ? hit.speechStart : ((hit && Number.isFinite(hit.start)) ? hit.start : Number(fallbackStart));
    const en = (hit && Number.isFinite(hit.speechEnd)) ? hit.speechEnd : ((hit && Number.isFinite(hit.end)) ? hit.end : (st + Number(fallbackDur)));
    return st + Math.max(0.2, en - st) * clamp01(frac);
  }

  function beatWindow(sT, startSec, endSec, rampSec = 0.34) {
    const r = Math.max(0.08, Math.min(Number(rampSec) || 0.34, Math.max(0.16, (endSec - startSec) * 0.4)));
    if (sT <= startSec - r || sT >= endSec + r) return 0;
    const enterP = clamp01((sT - (startSec - r * 0.5)) / r);
    const exitP = clamp01(((endSec + r * 0.5) - sT) / r);
    return easeInOutCubic(Math.min(enterP, exitP));
  }

  function activeFocusState(focusW, anyFocusW = 0, opts = {}) {
    const fw = clamp01(focusW);
    const aw = clamp01(Math.max(fw, anyFocusW));
    const dimW = Math.max(0, aw - fw);
    const focusScale = Number(opts.focusScale ?? 1.18);
    const idleScale = Number(opts.idleScale ?? 0.90);
    const idleOpacity = Number(opts.idleOpacity ?? 0.32);
    const shiftX = Number(opts.shiftX ?? 0);
    const shiftY = Number(opts.shiftY ?? -10);
    const dimShiftX = Number(opts.dimShiftX ?? 0);
    const dimShiftY = Number(opts.dimShiftY ?? 4);
    const scale = 1 + (focusScale - 1) * fw + (idleScale - 1) * dimW;
    const tx = shiftX * fw + dimShiftX * dimW;
    const ty = shiftY * fw + dimShiftY * dimW;
    const opacity = 1 - (1 - idleOpacity) * dimW;
    const blur = (Number(opts.dimBlurPx ?? 0) * dimW).toFixed(2);
    return {
      fw, dimW, scale, tx, ty, opacity, blur,
      transform: `translate3d(${tx.toFixed(1)}px,${ty.toFixed(1)}px,0) scale(${scale.toFixed(4)})`,
      svgTransform: `translate(${tx.toFixed(1)},${ty.toFixed(1)}) scale(${scale.toFixed(4)})`,
    };
  }


  /* ========================================================================
     四大电影镜头语法组件（v3.2 · 开箱即用，告别每场从零手搓）
     ======================================================================== */

  /** 1. 左右双边推拉对比镜：全景 -> 推近左放大+右退暗 -> 推近右放大+左退暗 -> 拉回 */
  function splitFocusCompare(sT, steps, stepNum, opts = {}) {
    const l0 = subBeatCue(steps, stepNum, opts.leftStartFrac ?? 0.16, opts.fallbackStart ?? 0, opts.fallbackDur ?? 8);
    const l1 = subBeatCue(steps, stepNum, opts.leftEndFrac ?? 0.54, opts.fallbackStart ?? 0, opts.fallbackDur ?? 8);
    const r0 = subBeatCue(steps, stepNum, opts.rightStartFrac ?? 0.56, opts.fallbackStart ?? 0, opts.fallbackDur ?? 8);
    const r1 = subBeatCue(steps, stepNum, opts.rightEndFrac ?? 0.92, opts.fallbackStart ?? 0, opts.fallbackDur ?? 8);
    const ramp = Number(opts.rampSec ?? 0.40);
    const leftFocusW = beatWindow(sT, l0, l1, ramp);
    const rightFocusW = beatWindow(sT, r0, r1, ramp);
    const anyW = Math.max(leftFocusW, rightFocusW);
    const shiftX = Number(opts.shiftX ?? 145);
    const leftSt = activeFocusState(leftFocusW, anyW, {
      focusScale: opts.focusScale ?? 1.15, idleScale: opts.idleScale ?? 0.86,
      idleOpacity: opts.idleOpacity ?? 0.28, shiftX, shiftY: -8, dimShiftX: -60, dimShiftY: 10, dimBlurPx: 2.0,
    });
    const rightSt = activeFocusState(rightFocusW, anyW, {
      focusScale: opts.focusScale ?? 1.15, idleScale: opts.idleScale ?? 0.86,
      idleOpacity: opts.idleOpacity ?? 0.28, shiftX: -shiftX, shiftY: -8, dimShiftX: 60, dimShiftY: 10, dimBlurPx: 2.0,
    });
    return { leftFocusW, rightFocusW, anyW, leftSt, rightSt, vsOpacity: (1 - 0.82 * anyW).toFixed(3), l0, l1, r0, r1 };
  }

  /** 2. 多要点逐项夺焦镜（3–6 项并列）：自动切分时段，讲到第 k 项放大 1.22x，其余退暗 */
  function multiPointSpotlight(sT, steps, stepNum, count = 4, opts = {}) {
    const n = Math.max(1, Number(count) || 1);
    const startFrac = Number(opts.startFrac ?? 0.08);
    const endFrac = Number(opts.endFrac ?? 0.96);
    const span = Math.max(0.1, endFrac - startFrac) / n;
    const ramp = Number(opts.rampSec ?? 0.26);
    const weights = [];
    for (let i = 0; i < n; i++) {
      const a = subBeatCue(steps, stepNum, startFrac + i * span, opts.fallbackStart ?? 0, opts.fallbackDur ?? 8);
      const b = subBeatCue(steps, stepNum, startFrac + (i + 1) * span, opts.fallbackStart ?? 0, opts.fallbackDur ?? 8);
      weights.push(beatWindow(sT, a, b, ramp));
    }
    const anyW = Math.max(0, ...weights);
    return weights.map((w) => ({
      w,
      isFocused: w > 0.2,
      state: activeFocusState(w, anyW, {
        focusScale: opts.focusScale ?? 1.22,
        idleScale: opts.idleScale ?? 0.88,
        idleOpacity: opts.idleOpacity ?? 0.30,
        shiftY: opts.shiftY ?? -12,
      }),
    }));
  }

  /** 3. 动态让位双轨镜：主体 A 先居中满屏，主体 B 入场时 A 平滑上推让位 */
  function stepRelayTrack(sT, startA, startB, opts = {}) {
    const splitP = easeInOutCubic(clamp01((sT - (startB - 0.25)) / Number(opts.splitDur ?? 0.65)));
    const centerY = Number(opts.centerY ?? 485);
    const topY = Number(opts.topY ?? 312);
    const primaryY = centerY * (1 - splitP) + topY * splitP;
    const primaryScale = Number(opts.soloScale ?? 1.06) - (Number(opts.soloScale ?? 1.06) - 1.0) * splitP;
    const secondaryInP = clamp01((sT - startB) / Number(opts.enterDur ?? 0.55));
    return { splitP, primaryY, primaryScale, secondaryInP };
  }

  /** 4. 实景拉焦过渡镜：确保 Shot 1 门头 100% 锐利 0px 模糊，拉焦后平滑进入霜白浅色舞台 */
  function heroRackFocus(sT, rackStartSec, opts = {}) {
    const rackP = clamp01((sT - rackStartSec) / Number(opts.dur ?? 0.72));
    const eased = easeInOutCubic(rackP);
    return {
      rackP,
      imgBlurPx: (Number(opts.maxImgBlur ?? 14) * rackP).toFixed(2),
      frostDisplay: rackP > 0.005 ? "block" : "none",
      frostOpacity: (Number(opts.maxFrostOpacity ?? 0.88) * eased).toFixed(3),
      frostBlurPx: (Number(opts.maxFrostBlur ?? 12) * eased).toFixed(2),
      scrimOpacity: (Number(opts.scrimBase ?? 0.56) * (1 - rackP)).toFixed(3),
    };
  }

  const api = {
    VERSION: '3.2.0',
    clamp01,
    easeOutCubic,
    easeInOutCubic,
    springOut,
    staggerProgress,
    reportCameraState,
    matteRevealStyle,
    springCardStyle,
    elevatedSlideStyle,
    kenBurnsStyle,
    spotlightLensStyle,
    strikeProgress,
    highlightWipeStyle,
    spotlightFocus,
    outroClearStyle,
    pathFlowStyle,
    switchToggleStyle,
    gateLockStyle,
    gaugeLevelStyle,
    stampImpactStyle,
    cameraShakeStyle,
    splitCompareStyle,
    flip3DStyle,
    tiltBalanceStyle,
    rippleBurstStyle,
    dominoChainStyle,
    orbitPositionStyle,
    countUpValue,
    anticipationScale,
    squashStretchStyle,
    arcTransformStyle,
    followThroughLag,
    rackFocusStyle,
    subBeatCue,
    beatWindow,
    activeFocusState,
    splitFocusCompare,
    multiPointSpotlight,
    stepRelayTrack,
    heroRackFocus,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.MotionChoreo = api;
})(typeof window !== 'undefined' ? window : globalThis);
