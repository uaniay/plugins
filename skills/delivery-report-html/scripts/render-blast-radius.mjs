// Offline 6-axis Blast Radius Radar Chart + L1-L5 Safety Fact / Risk evidence renderer.
// Zero external dependencies; strict HTML escaping and credential redaction.

export const CANONICAL_DIMENSIONS = [
  { key: 'backendModules', label: '后端模块', graphKind: 'backend' },
  { key: 'apiContracts', label: 'API 契约', graphKind: 'backend' },
  { key: 'frontendPages', label: '前端页面', graphKind: 'frontend' },
  { key: 'dataPersistence', label: '数据与持久化', graphKind: 'backend' },
  { key: 'hiddenDependencies', label: '隐性/非Grep依赖', graphKind: null },
  { key: 'unverifiedExposure', label: '未验证敞口', graphKind: null },
];

const PROOF_LEVELS = {
  L5: { label: 'L5 实机验证', cls: 'ok', rank: 5 },
  L4: { label: 'L4 实跑代码', cls: 'ok', rank: 4 },
  L3: { label: 'L3 路径证明', cls: 'info', rank: 3 },
  L2: { label: 'L2 代码定位', cls: 'warn', rank: 2 },
  L1: { label: 'L1 仅口头声明', cls: 'err', rank: 1 },
  UNPROVEN: { label: 'Unproven 尚未证明', cls: 'err', rank: 0 },
};

const OVERALL_LEVELS = {
  LOW: { label: '低风险 · 局部可控', cls: 'ok', stroke: '#059669', fill: 'rgba(5, 150, 105, 0.16)' },
  MEDIUM: { label: '中风险 · 需关注边界', cls: 'warn', stroke: '#d97706', fill: 'rgba(217, 119, 6, 0.18)' },
  HIGH: { label: '高风险 · 影响面广', cls: 'err', stroke: '#dc2626', fill: 'rgba(220, 38, 38, 0.18)' },
  CRITICAL: { label: '极高风险 · 合并前必验', cls: 'err', stroke: '#b91c1c', fill: 'rgba(185, 28, 28, 0.22)' },
};

const RISK_LEVEL_CLS = {
  LOW: 'ok',
  MEDIUM: 'warn',
  HIGH: 'err',
  CRITICAL: 'err',
};

const clean = (value) =>
  String(value ?? '')
    .replace(/(Bearer\s+)[A-Za-z0-9._\-+/=]{8,}/gi, '$1***')
    .replace(/(Basic\s+)[A-Za-z0-9._\-+/=]{8,}/gi, '$1***')
    .replace(/\bafp_[A-Za-z0-9_-]+/g, '***')
    .replace(/\b(xox[baprs]-[A-Za-z0-9-]{10,}|xapp-[A-Za-z0-9-]{10,}|ghp_[A-Za-z0-9]{20,}|ATATT[A-Za-z0-9_\-=]{15,})\b/g, '***')
    .replace(/(__Secure-paperclip[^\s;,"']+=)[^\s;,"']+/gi, '$1***')
    .replace(/("?(?:password|passwd|pwd|token|accessToken|refreshToken|apiKey|api_key|authorization|cookie|secret|signingSecret|clientSecret|connectionString)"?\s*[:=]\s*"?)[^",;\r\n}]+/gi, '$1***');

const esc = (value) =>
  clean(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function clampScore(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function levelToScore(level) {
  const n = Number(level);
  if (!Number.isFinite(n)) return null;
  return clampScore(n * 20);
}

function normalizeOverallLevel(level, dims, safetyFacts, risks) {
  const upper = String(level || '').toUpperCase();
  if (OVERALL_LEVELS[upper]) return upper;
  const maxScore = Math.max(0, ...dims.map((d) => d.score));
  const hasCritical = risks.some((r) => String(r.severity || '').toUpperCase() === 'CRITICAL');
  const hasUnproven = safetyFacts.some((f) => ['UNPROVEN', 'L1'].includes(String(f.proofLevel || '').toUpperCase()));
  if (hasCritical || maxScore >= 85) return 'CRITICAL';
  if (maxScore >= 65 || (hasUnproven && maxScore >= 50)) return 'HIGH';
  if (maxScore >= 35 || hasUnproven) return 'MEDIUM';
  return 'LOW';
}

function deriveFallbackBlastRadius(data) {
  const impact = data?.impact || {};
  const graphs = Array.isArray(data?.impactGraphs) ? data.impactGraphs : [];
  const acList = Array.isArray(data?.acMatrix) ? data.acMatrix : [];

  const beGraph = graphs.find((g) => g.kind === 'backend');
  const feGraph = graphs.find((g) => g.kind === 'frontend');
  const beItems = impact.backend || [];
  const dbItems = impact.database || [];
  const feItems = impact.frontend || [];
  const adjItems = impact.adjacent || [];

  const beApiCount = beGraph ? new Set((beGraph.impacts || []).map((p) => p.entryId)).size : 0;
  const beChangedCount = beGraph ? (beGraph.nodes || []).filter((n) => n.changed).length : 0;
  const fePageCount = feGraph ? new Set((feGraph.impacts || []).map((p) => p.entryId)).size : 0;
  const unverifiedImpacts = graphs.reduce(
    (sum, g) => sum + (g.impacts || []).filter((p) => p.verification === 'unverified' || p.verification === 'failed').length,
    0
  );
  const gapCount = graphs.reduce((sum, g) => sum + (g.gaps || []).length, 0);
  const acWarnFail = acList.filter((a) => !['PASS', 'PASSED', 'OK'].includes(String(a.qaStatus || '').toUpperCase())).length;

  const scoreFromCount = (n, step = 18, base = 0) => (n > 0 ? clampScore(base + n * step) : 0);

  const dims = [
    {
      key: 'backendModules',
      label: '后端模块',
      score: clampScore(Math.max(scoreFromCount(beItems.length, 22, 15), scoreFromCount(beChangedCount, 24, 15))),
      metric: beChangedCount ? `${beChangedCount} 修改节点 · ${beItems.length} 项` : `${beItems.length} 项改动`,
      items: beItems.length ? beItems : ['未登记显式后端模块改动'],
    },
    {
      key: 'apiContracts',
      label: 'API 契约',
      score: beApiCount ? scoreFromCount(beApiCount, 20, 15) : scoreFromCount(beItems.length, 15, 10),
      metric: beApiCount ? `${beApiCount} 个候选 API` : (beItems.length ? '待图谱确认 API' : '无直接 API 影响'),
      items: beGraph
        ? (beGraph.impacts || []).map((p) => `候选入口 ${p.entryId}：${p.reason}（${p.verification}）`)
        : beItems,
    },
    {
      key: 'frontendPages',
      label: '前端页面',
      score: clampScore(Math.max(scoreFromCount(feItems.length, 22, 15), scoreFromCount(fePageCount, 22, 15))),
      metric: fePageCount ? `${fePageCount} 个受影响页面` : `${feItems.length} 项前端影响`,
      items: feItems.length ? feItems : ['无前端页面改动'],
    },
    {
      key: 'dataPersistence',
      label: '数据与持久化',
      score: scoreFromCount(dbItems.length, 28, 20),
      metric: dbItems.length ? `${dbItems.length} 项数据/迁移` : '无库表结构改动',
      items: dbItems.length ? dbItems : ['无数据库或迁移变更'],
    },
    {
      key: 'hiddenDependencies',
      label: '隐性/非Grep依赖',
      score: scoreFromCount(adjItems.length + gapCount, 20, 15),
      metric: adjItems.length ? `${adjItems.length} 项相邻回归面` : (gapCount ? `${gapCount} 项图谱缺口` : '未专项排查'),
      items: [...adjItems, ...(gapCount ? [`图谱覆盖存在 ${gapCount} 处缺口，需关注非 Grep 隐性依赖`] : [])],
    },
    {
      key: 'unverifiedExposure',
      label: '未验证敞口',
      score: clampScore(45 + unverifiedImpacts * 12 + acWarnFail * 10 + gapCount * 10),
      metric: '未附 L1-L5 实证',
      items: [
        '当前报告未提供结构化 blastRadius（L1–L5 关键安全事实实证），雷达分值由 impact/图谱自动估算。',
        ...(unverifiedImpacts ? [`影响图谱中存在 ${unverifiedImpacts} 条未验证/失败路径。`] : []),
        ...(acWarnFail ? [`AC 矩阵中有 ${acWarnFail} 项非 PASS 状态（含豁免/注意项）。`] : []),
      ],
    },
  ];

  return {
    isFallback: true,
    overallLevel: normalizeOverallLevel(null, dims, [{ proofLevel: 'UNPROVEN' }], []),
    summary: '基于现有影响范围与图谱自动估算（未补充 Blast Radius L1–L5 专项实证）',
    whatItDoes: {
      summary: data?.subtitle || data?.verdictNote || '详见需求范围与实施方案抽屉',
      implicitChanges: [],
    },
    dimensions: dims,
    safetyFacts: [
      {
        id: 'SF-AUTO',
        claim: '尚未提供结构化 Blast Radius 关键安全事实与 L4/L5 实跑证明',
        proofLevel: 'UNPROVEN',
        proofSummary: '请在 report-data.json 中补充 blastRadius.safetyFacts 与验证证据',
        codeRefs: [],
        verificationMethod: '',
        executionOutput: '',
      },
    ],
    risks: [],
    clearedRisks: [],
    beforeMerge: [],
  };
}

export function normalizeBlastRadius(raw, fallbackData) {
  if (!raw || typeof raw !== 'object') {
    return deriveFallbackBlastRadius(fallbackData);
  }

  const rawDims = Array.isArray(raw.dimensions) ? raw.dimensions : [];
  const rawDimMap = new Map();
  for (const d of rawDims) {
    if (!d || typeof d !== 'object') continue;
    if (d.key) rawDimMap.set(d.key, d);
  }

  const dimensions = CANONICAL_DIMENSIONS.map((canon) => {
    const src = rawDimMap.get(canon.key);
    if (!src) {
      return {
        key: canon.key,
        label: canon.label,
        graphKind: canon.graphKind,
        score: 0,
        metric: '无影响',
        items: [],
      };
    }
    const rawScore = src.score !== undefined ? src.score : levelToScore(src.level);
    if (rawScore !== null && rawScore !== undefined && (!Number.isFinite(Number(rawScore)) || Number(rawScore) < 0 || Number(rawScore) > 100)) {
      throw new Error(`blastRadius.dimensions.${canon.key}.score must be a number between 0 and 100`);
    }
    const score = clampScore(rawScore ?? 0);
    const items = Array.isArray(src.items) ? src.items.filter(Boolean).map(String) : [];
    return {
      key: canon.key,
      label: typeof src.label === 'string' && src.label.trim() ? src.label.trim() : canon.label,
      graphKind: canon.graphKind,
      score,
      metric: typeof src.metric === 'string' && src.metric.trim() ? src.metric.trim() : (items.length ? `${items.length} 项` : '无影响'),
      items,
    };
  });

  const safetyFacts = (Array.isArray(raw.safetyFacts) ? raw.safetyFacts : []).map((f, idx) => {
    if (!f || typeof f !== 'object' || !String(f.claim || '').trim()) {
      throw new Error(`blastRadius.safetyFacts[${idx}].claim must be nonempty text`);
    }
    const proofLevel = String(f.proofLevel || 'UNPROVEN').toUpperCase();
    if (!PROOF_LEVELS[proofLevel]) {
      throw new Error(`blastRadius.safetyFacts[${idx}].proofLevel invalid: ${f.proofLevel}`);
    }
    const codeRefs = Array.isArray(f.codeRefs) ? f.codeRefs.filter(Boolean).map(String) : [];
    const verificationMethod = String(f.verificationMethod || '').trim();
    const executionOutput = String(f.executionOutput || '').trim();
    if (proofLevel === 'L2' && !codeRefs.length) {
      throw new Error(`blastRadius.safetyFacts[${idx}] with L2 requires at least one file:line in codeRefs`);
    }
    if ((proofLevel === 'L4' || proofLevel === 'L5') && !verificationMethod && !executionOutput) {
      throw new Error(`blastRadius.safetyFacts[${idx}] with ${proofLevel} requires verificationMethod or executionOutput`);
    }
    return {
      id: String(f.id || `SF-${idx + 1}`),
      claim: String(f.claim).trim(),
      proofLevel,
      proofSummary: String(f.proofSummary || '').trim(),
      codeRefs,
      verificationMethod,
      executionOutput,
    };
  });

  const risks = (Array.isArray(raw.risks) ? raw.risks : []).map((r, idx) => {
    if (!r || typeof r !== 'object' || !String(r.title || '').trim()) {
      throw new Error(`blastRadius.risks[${idx}].title must be nonempty text`);
    }
    const likelihood = String(r.likelihood || 'MEDIUM').toUpperCase();
    const severity = String(r.severity || 'MEDIUM').toUpperCase();
    if (!RISK_LEVEL_CLS[likelihood] || !RISK_LEVEL_CLS[severity]) {
      throw new Error(`blastRadius.risks[${idx}] likelihood/severity must be LOW|MEDIUM|HIGH|CRITICAL`);
    }
    return {
      id: String(r.id || `R-${idx + 1}`),
      title: String(r.title).trim(),
      mechanism: String(r.mechanism || '').trim(),
      locations: Array.isArray(r.locations) ? r.locations.filter(Boolean).map(String) : [],
      likelihood,
      severity,
      howToVerify: String(r.howToVerify || '').trim(),
      verificationResult: String(r.verificationResult || '').trim(),
    };
  });

  const clearedRisks = (Array.isArray(raw.clearedRisks) ? raw.clearedRisks : []).map((c, idx) => ({
    title: String(c?.title || `已排除风险 #${idx + 1}`).trim(),
    reason: String(c?.reason || '').trim(),
    locations: Array.isArray(c?.locations) ? c.locations.filter(Boolean).map(String) : [],
    evidence: String(c?.evidence || '').trim(),
  }));

  const beforeMerge = (Array.isArray(raw.beforeMerge) ? raw.beforeMerge : []).map((b, idx) => ({
    title: String(b?.title || `验证步骤 #${idx + 1}`).trim(),
    goal: String(b?.goal || '').trim(),
    script: String(b?.script || b?.command || '').trim(),
    expectedResult: String(b?.expectedResult || '').trim(),
  }));

  const whatItDoes = {
    summary: String(raw.whatItDoes?.summary || raw.summary || fallbackData?.subtitle || '').trim(),
    implicitChanges: Array.isArray(raw.whatItDoes?.implicitChanges)
      ? raw.whatItDoes.implicitChanges.filter(Boolean).map(String)
      : [],
  };

  const overallLevel = normalizeOverallLevel(raw.overallLevel, dimensions, safetyFacts, risks);

  return {
    isFallback: false,
    overallLevel,
    summary: String(raw.summary || whatItDoes.summary || '').trim(),
    whatItDoes,
    dimensions,
    safetyFacts,
    risks,
    clearedRisks,
    beforeMerge,
  };
}

function pointColor(score, defaultStroke) {
  if (score >= 70) return '#dc2626';
  if (score >= 45) return '#d97706';
  return defaultStroke;
}

function renderRadarSvg(br) {
  const W = 460;
  const H = 316;
  const cx = 230;
  const cy = 160;
  const R = 92;
  const dims = br.dimensions;
  const n = dims.length;
  const theme = OVERALL_LEVELS[br.overallLevel] || OVERALL_LEVELS.MEDIUM;

  const angleAt = (i) => -Math.PI / 2 + (i * 2 * Math.PI) / n;
  const pt = (i, ratio) => {
    const a = angleAt(i);
    return { x: +(cx + R * ratio * Math.cos(a)).toFixed(1), y: +(cy + R * ratio * Math.sin(a)).toFixed(1) };
  };

  // Concentric polygons (20, 40, 60, 80, 100)
  const rings = [0.2, 0.4, 0.6, 0.8, 1.0]
    .map((ratio, ri) => {
      const pts = dims.map((_, i) => {
        const p = pt(i, ratio);
        return `${p.x},${p.y}`;
      }).join(' ');
      return `<polygon points="${pts}" fill="${ri === 4 ? '#f8fafc' : 'none'}" stroke="${ri === 4 ? '#94a3b8' : '#e2e8f0'}" stroke-width="${ri === 4 ? 1.2 : 1}" />`;
    })
    .join('');

  // Ring tick labels along top axis
  const ticks = [40, 80, 100]
    .map((v) => {
      const y = +(cy - R * (v / 100) + 3).toFixed(1);
      return `<text x="${cx + 4}" y="${y}" font-size="9" fill="#94a3b8">${v}</text>`;
    })
    .join('');

  // Radial axis lines
  const axes = dims
    .map((_, i) => {
      const p = pt(i, 1);
      return `<line x1="${cx}" y1="${cy}" x2="${p.x}" y2="${p.y}" stroke="#cbd5e1" stroke-width="1" />`;
    })
    .join('');

  // Data polygon (minimum 6% visual footprint so 0 still anchors cleanly)
  const dataPoints = dims
    .map((d, i) => {
      const p = pt(i, Math.max(0.06, d.score / 100));
      return `${p.x},${p.y}`;
    })
    .join(' ');

  // Clickable vertices + axis labels
  const verticesAndLabels = dims
    .map((d, i) => {
      const vp = pt(i, Math.max(0.06, d.score / 100));
      const lp = pt(i, 1.15);
      const pCol = pointColor(d.score, theme.stroke);
      let anchor = 'middle';
      let lx = lp.x;
      let ly = lp.y;
      if (i === 0) {
        anchor = 'middle';
        ly = cy - R - 26;
      } else if (i === 3) {
        anchor = 'middle';
        ly = cy + R + 18;
      } else if (i === 1 || i === 2) {
        anchor = 'start';
        lx = pt(i, 1).x + 12;
        ly = pt(i, 1).y + (i === 1 ? -4 : 8);
      } else {
        anchor = 'end';
        lx = pt(i, 1).x - 12;
        ly = pt(i, 1).y + (i === 5 ? -4 : 8);
      }
      const metricShort = clean(d.metric).slice(0, 15);
      return `<g class="radar-axis-group" data-drawer="br-dim-${esc(d.key)}" data-drawer-title="爆炸半径 · ${esc(d.label)}（${d.score}/100）" data-drawer-tag="${esc(d.label)}" role="button" tabindex="0">
        <title>${esc(d.label)}：${d.score}/100 · ${esc(d.metric)}（点击查看明细）</title>
        <circle cx="${vp.x}" cy="${vp.y}" r="14" fill="transparent" />
        <circle class="radar-dot" cx="${vp.x}" cy="${vp.y}" r="5" fill="#ffffff" stroke="${pCol}" stroke-width="2.4" />
        <text class="radar-label" x="${lx}" y="${ly}" text-anchor="${anchor}" font-size="11.5" font-weight="700" fill="#0f172a">${esc(d.label)} <tspan fill="${pCol}">${d.score}</tspan></text>
        <text x="${lx}" y="${ly + 14}" text-anchor="${anchor}" font-size="10" fill="#64748b">${esc(metricShort)}</text>
      </g>`;
    })
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" class="radar-svg" role="img" aria-label="6 维变更爆炸半径雷达图" viewBox="0 0 ${W} ${H}">
    ${rings}
    ${axes}
    ${ticks}
    <polygon points="${dataPoints}" fill="${theme.fill}" stroke="${theme.stroke}" stroke-width="2.2" stroke-linejoin="round" />
    ${verticesAndLabels}
  </svg>`;
}

export function renderBlastRadius(rawBlastRadius, fallbackData, opts = {}) {
  const br = normalizeBlastRadius(rawBlastRadius, fallbackData);
  const theme = OVERALL_LEVELS[br.overallLevel] || OVERALL_LEVELS.MEDIUM;
  const hasImpactGraphs = Boolean(opts.hasImpactGraphs);
  const templates = [];
  const addTpl = (id, html) => templates.push({ id, html });

  const renderBulletList = (arr, empty) =>
    arr && arr.length
      ? `<ul class="clean-list">${arr.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`
      : `<div class="muted">${esc(empty)}</div>`;

  // 1. Register drawer for each radar dimension
  for (const d of br.dimensions) {
    const graphJump =
      hasImpactGraphs && d.graphKind
        ? `<div class="drawer-section"><button type="button" class="btn btn-sm btn-primary" data-open-impact-graphs="${d.graphKind}">查看${d.graphKind === 'backend' ? '后端 API' : '前端页面'}调用链图谱 →</button></div>`
        : '';
    addTpl(
      `br-dim-${d.key}`,
      `<div class="drawer-section">
        <div class="drawer-kv-row">
          <span class="badge badge-${d.score >= 70 ? 'err' : d.score >= 45 ? 'warn' : 'ok'}">爆炸指数 ${d.score} / 100</span>
          <span class="chip">${esc(d.metric)}</span>
        </div>
      </div>
      ${graphJump}
      <div class="drawer-section">
        <h4 class="drawer-subh">受影响范围与核查依据 (${d.items.length})</h4>
        ${renderBulletList(d.items, '该维度未发现直接受影响项')}
      </div>`
    );
  }

  // 2. Register drawer for each Safety Fact
  const unprovenCount = br.safetyFacts.filter((f) => f.proofLevel === 'UNPROVEN' || f.proofLevel === 'L1').length;
  const safetyFactRows = br.safetyFacts
    .map((f, idx) => {
      const pl = PROOF_LEVELS[f.proofLevel] || PROOF_LEVELS.UNPROVEN;
      const tplId = `br-sf-${idx}`;
      addTpl(
        tplId,
        `<div class="drawer-section">
          <div class="drawer-kv-row">
            <span class="badge badge-${pl.cls}">${esc(pl.label)}</span>
            <span class="chip mono">${esc(f.id)}</span>
          </div>
          <p class="drawer-lead">${esc(f.claim)}</p>
          ${f.proofSummary ? `<p class="drawer-text">${esc(f.proofSummary)}</p>` : ''}
        </div>
        ${
          f.codeRefs.length
            ? `<div class="drawer-section">
                <h4 class="drawer-subh">代码定位（file:line）</h4>
                <div class="meta-row">${f.codeRefs.map((ref) => `<code class="mono copyable" data-copy="${esc(ref)}" title="点击复制">${esc(ref)}</code>`).join('')}</div>
              </div>`
            : ''
        }
        ${
          f.verificationMethod
            ? `<div class="drawer-section">
                <div class="drawer-subh-row">
                  <h4 class="drawer-subh" style="margin:0;">验证方式 / 脚本</h4>
                  <button type="button" class="btn btn-sm copy-block-btn">复制</button>
                </div>
                <pre class="code-block">${esc(f.verificationMethod)}</pre>
              </div>`
            : ''
        }
        ${
          f.executionOutput
            ? `<div class="drawer-section">
                <div class="drawer-subh-row">
                  <h4 class="drawer-subh" style="margin:0;">真实运行输出（已脱敏）</h4>
                  <button type="button" class="btn btn-sm copy-block-btn">复制</button>
                </div>
                <pre class="code-block">${esc(f.executionOutput)}</pre>
              </div>`
            : ''
        }`
      );
      return `<button type="button" class="sf-row" data-drawer="${tplId}" data-drawer-group="br-sf" data-drawer-title="${esc(`${f.id} · ${f.claim}`)}" data-drawer-tag="${esc(pl.label)}">
        <span class="badge badge-${pl.cls}">${esc(f.proofLevel)}</span>
        <span class="sf-claim" title="${esc(f.claim)}">${esc(f.claim)}</span>
        <span class="row-chevron">实证 →</span>
      </button>`;
    })
    .join('');

  // 3. Register drawer for Risks
  const highRiskCount = br.risks.filter((r) => ['HIGH', 'CRITICAL'].includes(r.severity)).length;
  addTpl(
    'br-risks',
    br.risks.length
      ? br.risks
          .map(
            (r) => `<div class="drawer-section pr-drawer-item">
              <div class="drawer-kv-row">
                <span class="chip mono">${esc(r.id)}</span>
                <span class="badge badge-${RISK_LEVEL_CLS[r.severity]}">严重度: ${esc(r.severity)}</span>
                <span class="badge badge-${RISK_LEVEL_CLS[r.likelihood]}">可能性: ${esc(r.likelihood)}</span>
              </div>
              <p class="drawer-lead">${esc(r.title)}</p>
              ${r.locations.length ? `<div class="meta-row" style="margin-top:8px;">${r.locations.map((loc) => `<code class="mono copyable" data-copy="${esc(loc)}" title="点击复制">${esc(loc)}</code>`).join('')}</div>` : ''}
              <div class="kv-grid" style="margin-top:10px;">
                ${r.mechanism ? `<div><span class="kv-k">故障机制</span><div class="kv-v">${esc(r.mechanism)}</div></div>` : ''}
                ${r.howToVerify ? `<div><span class="kv-k">验证方式</span><div class="kv-v">${esc(r.howToVerify)}</div></div>` : ''}
                ${r.verificationResult ? `<div><span class="kv-k">实测结果</span><div class="kv-v">${esc(r.verificationResult)}</div></div>` : ''}
              </div>
            </div>`
          )
          .join('')
      : '<div class="muted">本次变更未发现未决高危风险（请结合「已排除风险」与关键安全事实核验）。</div>'
  );

  // 4. Register drawer for Cleared Risks
  addTpl(
    'br-cleared',
    br.clearedRisks.length
      ? br.clearedRisks
          .map(
            (c) => `<div class="drawer-section pr-drawer-item">
              <div class="drawer-kv-row"><span class="badge badge-ok">已排除</span><strong>${esc(c.title)}</strong></div>
              ${c.locations.length ? `<div class="meta-row" style="margin-top:6px;">${c.locations.map((loc) => `<code class="mono copyable" data-copy="${esc(loc)}">${esc(loc)}</code>`).join('')}</div>` : ''}
              ${c.reason ? `<p class="drawer-text">${esc(c.reason)}</p>` : ''}
              ${c.evidence ? `<div class="kv-v" style="margin-top:6px;">${esc(c.evidence)}</div>` : ''}
            </div>`
          )
          .join('')
      : '<div class="muted">未登记已排除风险项。</div>'
  );

  // 5. Register drawer for What It Does (implicit changes) & Before Merge scripts
  addTpl(
    'br-merge',
    `<div class="drawer-section">
      <h4 class="drawer-subh">变更内容与隐含行为变化（What it does）</h4>
      <p class="drawer-lead">${esc(br.whatItDoes.summary || '详见实施方案')}</p>
      ${
        br.whatItDoes.implicitChanges.length
          ? `<div style="margin-top:8px;">${renderBulletList(br.whatItDoes.implicitChanges, '')}</div>`
          : '<div class="muted" style="margin-top:6px;">无额外隐含行为变化。</div>'
      }
    </div>
    <div class="drawer-section">
      <h4 class="drawer-subh">合并前最低成本验证（Before you merge）</h4>
      ${
        br.beforeMerge.length
          ? br.beforeMerge
              .map(
                (b) => `<div class="drawer-section pr-drawer-item">
                  <strong>${esc(b.title)}</strong>
                  ${b.goal ? `<p class="drawer-text">${esc(b.goal)}</p>` : ''}
                  ${
                    b.script
                      ? `<div class="drawer-subh-row" style="margin-top:8px;"><span class="kv-k" style="margin:0;">验证命令 / 脚本</span><button type="button" class="btn btn-sm copy-block-btn">复制脚本</button></div><pre class="code-block">${esc(b.script)}</pre>`
                      : ''
                  }
                  ${b.expectedResult ? `<div class="kv-v" style="margin-top:6px;">预期：${esc(b.expectedResult)}</div>` : ''}
                </div>`
              )
              .join('')
          : '<div class="muted">未附加额外合并前验证脚本。</div>'
      }
    </div>`
  );

  const radarSvg = renderRadarSvg(br);

  const sectionHtml = `<div class="card blast-card">
    <div class="card-head">
      <div class="head-left">
        <h3>影响范围与爆炸半径</h3>
        <span class="badge badge-${theme.cls}">${esc(theme.label)}</span>
        ${br.isFallback ? '<span class="badge badge-warn">自动估算</span>' : ''}
        ${unprovenCount ? `<span class="badge badge-err">未实证 ${unprovenCount}</span>` : ''}
      </div>
      <div class="head-left">
        ${hasImpactGraphs ? '<button type="button" class="btn btn-sm" data-open-impact-graphs="all">调用链图谱 →</button>' : ''}
        <button type="button" class="btn btn-sm" data-drawer="impact" data-drawer-title="系统影响范围明细" data-drawer-tag="Impact">影响文本明细 →</button>
      </div>
    </div>
    <div class="blast-grid">
      <div class="blast-radar-col">
        ${radarSvg}
        <div class="blast-radar-hint">点击雷达图任意维度查看受影响明细${hasImpactGraphs ? '与调用链溯源' : ''}</div>
      </div>
      <div class="blast-facts-col">
        ${br.whatItDoes.summary ? `<div class="blast-what" title="${esc(br.whatItDoes.summary)}">${esc(br.whatItDoes.summary)}</div>` : ''}
        <div class="blast-subhead">
          <span>保证安全性的关键事实（L1–L5 实证）</span>
          <span class="muted">点击查看代码定位与实跑输出</span>
        </div>
        <div class="sf-list">
          ${safetyFactRows || '<div class="muted" style="font-size:12.5px;">未登记关键安全事实。</div>'}
        </div>
        <div class="blast-pills">
          <button type="button" class="blast-pill ${highRiskCount ? 'blast-pill-err' : ''}" data-drawer="br-risks" data-drawer-title="变更风险评估（Risks）" data-drawer-tag="Risks">
            <span class="blast-pill-k">确认风险</span>
            <strong class="blast-pill-v">${br.risks.length}${highRiskCount ? ` (${highRiskCount} 高)` : ''}</strong>
            <span class="row-chevron">→</span>
          </button>
          <button type="button" class="blast-pill" data-drawer="br-cleared" data-drawer-title="已排除风险（Cleared）" data-drawer-tag="Cleared">
            <span class="blast-pill-k">已排除</span>
            <strong class="blast-pill-v">${br.clearedRisks.length}</strong>
            <span class="row-chevron">→</span>
          </button>
          <button type="button" class="blast-pill" data-drawer="br-merge" data-drawer-title="隐含行为与合并前验证" data-drawer-tag="Verify">
            <span class="blast-pill-k">合并前验证</span>
            <strong class="blast-pill-v">${br.beforeMerge.length + br.whatItDoes.implicitChanges.length}</strong>
            <span class="row-chevron">→</span>
          </button>
        </div>
      </div>
    </div>
  </div>`;

  return { sectionHtml, templates, normalized: br };
}
