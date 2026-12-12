// SC01.js — LiteMotion minimal 2-station WM.cameraRig + DS.phraseTime demo
registerScene('SC01', function (st, t, steps, env) {
  const MC = window.MotionChoreo;
  const WM = (env && env.WM) || window.WebMotion;
  const DS = window.DirectorStage;
  const sT = st.sceneT;
  const clamp01 = MC.clamp01;
  const easeIO = MC.easeInOutCubic;

  const getLine = (num) => {
    const hit = Array.isArray(steps) ? steps[num - 1] : (steps && (steps[num] || steps[String(num)]));
    return hit && hit.line ? hit.line : null;
  };
  const phraseAt = (num, phrase, fallback, leadPad = 0.08) => {
    const ln = getLine(num);
    if (DS && typeof DS.phraseTime === 'function' && ln) {
      const v = DS.phraseTime(ln, phrase, st.sceneStart || 0, leadPad);
      if (Number.isFinite(v)) return v;
    }
    return fallback;
  };
  const activeByTimes = (now, times) => {
    let idx = -1;
    for (let i = 0; i < times.length; i++) {
      if (now >= times[i]) idx = i;
    }
    return idx;
  };

  const t1 = atStep(steps, 1, 0);
  const t2 = atStep(steps, 2, 6.2);
  const t3 = atStep(steps, 3, 12.6);
  const t3End = endStep(steps, 3, st.sceneDur || 18.0);

  const camKeyframes = [
    { at: 0, x: 960, y: 490, zoom: 1.0, rotate: 0 },
    { at: t1 + 0.25, dur: Math.max(1.5, t2 - t1 - 0.8), x: 985, y: 490, zoom: 1.028, ease: 'linear' },
    { at: t2 - 0.55, dur: 0.55, x: 3200, y: 490, zoom: 1.0, ease: 'appleInOut' },
    { at: t2 + 0.1, dur: Math.max(2.0, t3End - t2 - 0.2), x: 3225, y: 488, zoom: 1.026, ease: 'linear' },
  ];

  // Station 1 phrase cues
  const s1Times = [
    phraseAt(1, '零构建', t1 + 2.0),
    phraseAt(1, '一秒生成', t1 + 4.2),
  ];
  const s1Idx = activeByTimes(sT, s1Times);

  // Station 2 phrase cues
  const s2Times = [
    phraseAt(2, '词级卡点', t2 + 0.6),
    phraseAt(2, '连续摄影机', t2 + 2.5),
    phraseAt(2, '矢量光轨', t2 + 4.2),
  ];
  const s2Idx = activeByTimes(sT, s2Times);
  const railP = clamp01((sT - s2Times[0]) / Math.max(1.5, s2Times[2] - s2Times[0]));
  const railFlow = MC.pathFlowStyle(railP, 1280, 'rgba(37, 99, 235, 0.45)');

  // Beat 3 QA bus + stamp + outro clear
  const qaAt = phraseAt(3, '脚本门禁', t3 + 0.6);
  const stampAt = phraseAt(3, '开箱即用', t3 + 3.4);
  const qaP = easeIO(clamp01((sT - qaAt) / 0.65));
  const stampCss = MC.stampImpactStyle(clamp01((sT - stampAt) / 0.45));
  const outroClear = clamp01((sT - Math.max(t3 + 3.6, t3End - 0.95)) / 0.8);

  const pillars = [
    { no: '01', title: '词级卡点', sub: 'DS.phraseTime 精准对齐口播', x: 264, col: '#2563EB' },
    { no: '02', title: '连续摄影机', sub: 'WM.cameraRig 物理平滑推拉', x: 864, col: '#059669' },
    { no: '03', title: '矢量光轨', sub: 'MotionChoreo 原语告别静态卡片', x: 1464, col: '#D97706' },
  ];

  const worldHtml = `
    <!-- Station 1: Intro -->
    <div style="position:absolute;left:0;top:0;width:1920px;height:980px;">
      <div style="position:absolute;left:120px;top:164px;max-width:1460px;">
        <div style="font-size:22px;font-weight:900;letter-spacing:0.16em;color:#2563EB;line-height:1.42;">LITEMOTION · ZERO-BUILD ENGINE</div>
        <div style="font-size:60px;font-weight:900;color:#0F172A;line-height:1.42;margin-top:8px;">面向 AI Agent 的零构建动态视频引擎</div>
      </div>

      <div style="position:absolute;left:120px;right:120px;top:404px;display:grid;grid-template-columns:1fr 1fr;gap:64px;">
        ${[
          { no: '01', title: '零构建 · 零依赖', desc: '纯原生 HTML / SVG / JS，无需 Webpack 或 TypeScript 编译' },
          { no: '02', title: '一秒生成交互预览', desc: '单文件 preview_all.html 双击即播，自带配音与时间轴' },
        ].map((item, i) => {
          const act = i === s1Idx;
          const done = s1Idx > i;
          const f = MC.activeFocusState(act ? 1 : 0, 1, { focusScale: 1.03, idleScale: 0.96, idleOpacity: done ? 0.85 : 0.35, shiftY: -8 });
          return `<div style="border-left:8px solid ${act ? '#2563EB' : (done ? '#059669' : '#CBD5E1')};padding:10px 0 10px 32px;transform:${f.transform};opacity:${f.opacity.toFixed(3)};">
            <div style="font-size:24px;font-weight:900;color:${act ? '#2563EB' : '#64748B'};">${done ? '✓' : item.no}</div>
            <div style="font-size:42px;font-weight:900;color:#0F172A;line-height:1.42;margin-top:8px;">${item.title}</div>
            <div style="font-size:26px;font-weight:700;color:#475569;line-height:1.5;margin-top:12px;">${item.desc}</div>
          </div>`;
        }).join('')}
      </div>
    </div>

    <!-- Station 2: 3 Pillars + QA Gate -->
    <div style="position:absolute;left:2240px;top:0;width:1920px;height:980px;">
      <div style="position:absolute;left:96px;top:128px;max-width:1460px;">
        <div style="font-size:20px;font-weight:900;letter-spacing:0.14em;color:#2563EB;line-height:1.42;">ARCHITECTURE · THREE PILLARS</div>
        <div style="font-size:48px;font-weight:900;color:#0F172A;line-height:1.42;margin-top:4px;">声画词级同步 · 连续运镜 · 自动质检</div>
      </div>

      <div style="position:absolute;left:96px;top:290px;width:1728px;height:210px;">
        <svg viewBox="0 0 1728 210" style="width:1728px;height:210px;overflow:visible;">
          <line x1="264" y1="105" x2="1464" y2="105" stroke="#CBD5E1" stroke-width="8" stroke-linecap="round"/>
          <line x1="264" y1="105" x2="1464" y2="105" stroke="#2563EB" stroke-width="8" stroke-linecap="round" style="${railFlow}"/>
          ${pillars.map((p, i) => {
            const act = i === s2Idx;
            const done = s2Idx > i;
            const col = act ? p.col : (done ? '#059669' : '#94A3B8');
            return `<g>
              ${act ? `<circle cx="${p.x}" cy="105" r="46" fill="rgba(37,99,235,0.14)"/>` : ''}
              <circle cx="${p.x}" cy="105" r="${act ? 34 : 26}" fill="${act || done ? col : '#FFFFFF'}" stroke="${col}" stroke-width="4"/>
              <text x="${p.x}" y="113" text-anchor="middle" fill="${act || done ? '#FFFFFF' : '#64748B'}" font-size="22" font-weight="900">${done ? '✓' : p.no}</text>
            </g>`;
          }).join('')}
        </svg>
      </div>

      <div style="position:absolute;left:96px;right:96px;top:510px;display:grid;grid-template-columns:repeat(3, 1fr);gap:52px;">
        ${pillars.map((p, i) => {
          const act = i === s2Idx;
          const done = s2Idx > i;
          const f = MC.activeFocusState(act ? 1 : 0, 1, { focusScale: 1.04, idleScale: 0.96, idleOpacity: done ? 0.85 : 0.36, shiftY: -6 });
          return `<div style="border-left:6px solid ${act ? p.col : (done ? '#059669' : '#CBD5E1')};padding:6px 0 6px 24px;transform:${f.transform};opacity:${f.opacity.toFixed(3)};">
            <div style="font-size:34px;font-weight:900;color:#0F172A;line-height:1.42;">${p.title}</div>
            <div style="font-size:24px;font-weight:700;color:#475569;line-height:1.45;margin-top:8px;">${p.sub}</div>
          </div>`;
        }).join('')}
      </div>

      <div style="position:absolute;left:96px;right:96px;top:734px;display:flex;align-items:center;justify-content:space-between;border-top:2px solid rgba(148,163,184,0.35);padding-top:24px;opacity:${qaP.toFixed(3)};">
        <div style="font-size:28px;font-weight:900;color:#0F172A;line-height:1.42;">
          脚本门禁 + 1080p 无头 Chrome 自动视觉质检
        </div>
        <div style="padding:8px 22px;border:3.5px solid #059669;border-radius:10px;color:#059669;font-size:24px;font-weight:900;letter-spacing:0.08em;${sT >= stampAt ? stampCss : 'opacity:0;'}">
          ✓ 稳定可控 · 开箱即用
        </div>
      </div>
    </div>
  `;

  return `
    <div class="vla-surface-dotgrid" style="position:absolute;inset:0;width:1920px;height:1080px;overflow:hidden;background:#F4F6FA;font-family:'PingFang SC','SF Pro Display',sans-serif;${outroClear > 0.01 ? MC.outroClearStyle(outroClear) : ''}">
      ${WM.cameraRig(camKeyframes, sT, worldHtml, {
        viewW: 1920,
        viewH: 1080,
        worldW: 4160,
        worldH: 980,
        clip: true,
      })}
    </div>
  `;
});
