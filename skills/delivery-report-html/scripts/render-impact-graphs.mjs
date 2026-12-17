// Offline SVG renderer. Data is evidence supplied by the agent, never a graph query itself.
const kinds = new Set(['api', 'method', 'page', 'feature', 'component', 'other']);
const statuses = new Set(['complete', 'partial', 'unavailable']);
const origins = new Set(['extracted', 'inferred', 'source']);
const verifications = new Set(['passed', 'failed', 'unverified', 'not-applicable']);
const clean = value => String(value ?? '')
  .replace(/(Bearer\s+)[A-Za-z0-9._\-+/=]{8,}/gi, '$1***')
  .replace(/\bafp_[A-Za-z0-9_-]+/g, '***')
  .replace(/((?:password|token|api_key|secret|authorization)\s*[:=]\s*)[^\s,;]+/gi, '$1***');
const esc = value => clean(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const requireText = (value, label) => { if (typeof value !== 'string' || !value.trim()) throw Error(`impactGraphs: ${label} must be nonempty text`); };

export function renderImpactGraphs(graphs) {
  if (graphs === undefined) {
    return '<div class="card card-compact impact-empty"><div class="impact-empty-row"><strong>API / 页面功能影响图</strong><span class="muted">未提供图谱分析数据，影响范围未完成确认。</span></div></div>';
  }
  if (!Array.isArray(graphs) || graphs.length > 6) throw Error('impactGraphs must be an array of at most 6 graphs');
  if (!graphs.length) {
    return '<div class="card card-compact impact-empty"><div class="impact-empty-row"><strong>API / 页面功能影响图</strong><span class="muted">未提供图谱分析数据，不能据此判断无影响。</span></div></div>';
  }
  const html = graphs.map((g, gi) => {
    if (!['backend', 'frontend'].includes(g.kind) || !statuses.has(g.status)) throw Error('impactGraphs: invalid kind/status');
    requireText(g.summary, 'summary');
    if (!Array.isArray(g.repositories) || !g.repositories.length) throw Error('impactGraphs: repositories required');
    for (const r of g.repositories) for (const key of ['repo', 'baseSha', 'finalSha', 'projectPath', 'graphVersion', 'versionStatus']) requireText(r[key], `repository.${key}`);
    if (!Array.isArray(g.queries) || !Array.isArray(g.gaps) || !Array.isArray(g.nodes) || !Array.isArray(g.edges) || !Array.isArray(g.impacts)) throw Error('impactGraphs: queries/gaps/nodes/edges/impacts must be arrays');
    if (!g.queries.length) throw Error('impactGraphs: record a query receipt or failed attempt');
    for (const q of g.queries) for (const key of ['tool', 'projectPath', 'time', 'parameters', 'result']) requireText(q[key], `query.${key}`);
    if (g.nodes.length > 80 || g.edges.length > 160 || g.impacts.length > 160) throw Error('impactGraphs: display budget exceeded; supply a scoped graph and disclose omissions');
    if (g.status !== 'complete' && !g.gaps.length) throw Error('impactGraphs: incomplete analysis must disclose gaps');
    if (g.status === 'complete' && (g.gaps.length || g.repositories.some(r => r.versionStatus !== 'matched'))) throw Error('impactGraphs: complete requires matched versions and no gaps');
    const nodes = new Map();
    g.nodes.forEach((n, i) => {
      for (const key of ['id', 'label', 'repo', 'location']) requireText(n[key], `node.${key}`);
      if (nodes.has(n.id) || !kinds.has(n.kind) || typeof n.changed !== 'boolean') throw Error('impactGraphs: duplicate node or invalid kind/changed');
      if (!g.repositories.some(r => r.repo === n.repo)) throw Error('impactGraphs: node repository missing');
      if (n.kind === 'api' && (!/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(n.httpMethod || '') || !String(n.route || '').startsWith('/'))) throw Error('impactGraphs: API needs httpMethod and full route');
      if (n.kind === 'page') requireText(n.route, 'page.route');
      nodes.set(n.id, { ...n, index: i });
    });
    const edges = new Map();
    g.edges.forEach(e => {
      for (const key of ['id', 'relation', 'evidence']) requireText(e[key], `edge.${key}`);
      if (edges.has(e.id) || !nodes.has(e.from) || !nodes.has(e.to) || !origins.has(e.origin) || typeof e.sourceVerified !== 'boolean') throw Error('impactGraphs: invalid edge reference/origin/verification');
      edges.set(e.id, e);
    });
    g.impacts.forEach(p => {
      const entry = nodes.get(p.entryId), changed = nodes.get(p.changedId);
      if (!entry || !changed?.changed || entry.kind !== (g.kind === 'backend' ? 'api' : 'page')) throw Error('impactGraphs: impact must connect an API/page to a changed node');
      requireText(p.reason, 'impact.reason');
      if (!verifications.has(p.verification) || !Array.isArray(p.evidence) || (p.verification === 'passed' && !p.evidence.length)) throw Error('impactGraphs: invalid verification or passed without evidence');
      if (!Array.isArray(p.edgeIds) || !p.edgeIds.length) throw Error('impactGraphs: impact requires a directed edge path');
      let current = entry.id; const visited = [current];
      for (const id of p.edgeIds) { const e = edges.get(id); if (!e || e.from !== current) throw Error('impactGraphs: disconnected or reversed impact path'); current = e.to; visited.push(current); }
      if (current !== changed.id) throw Error('impactGraphs: path does not reach changed node');
      if (g.kind === 'frontend' && !visited.some(id => nodes.get(id).kind === 'feature')) throw Error('impactGraphs: frontend path needs a page feature');
    });
    if (g.status === 'complete' && (!g.nodes.length || !g.nodes.some(n => n.changed) || g.nodes.some(n => n.changed && !g.impacts.some(p => p.changedId === n.id)))) throw Error('impactGraphs: untraced changed nodes require partial status and gaps');
    const prefix = `impact-${gi}`;
    // Breadth-first lanes preserve directed edges, tolerate cycles and multiple entry points.
    const depth = new Map(); const queue = [];
    for (const n of nodes.values()) if (n.kind === (g.kind === 'backend' ? 'api' : 'page')) { depth.set(n.id, 0); queue.push(n.id); }
    for (let k = 0; k < queue.length; k++) for (const e of edges.values()) if (e.from === queue[k] && !depth.has(e.to)) { depth.set(e.to, Math.min(8, depth.get(e.from) + 1)); queue.push(e.to); }
    const lanes = new Map(); const positions = new Map();
    for (const n of nodes.values()) { const col = depth.get(n.id) ?? 9; const row = lanes.get(col) || 0; lanes.set(col, row + 1); positions.set(n.id, { x: 24 + col * 270, y: 26 + row * 112 }); }
    const width = Math.max(540, ...Array.from(positions.values(), p => p.x + 250));
    const height = Math.max(152, ...Array.from(positions.values(), p => p.y + 96));
    const nodeTitle = n => n.kind === 'api' ? `${n.httpMethod} ${n.route}` : n.kind === 'page' ? `${n.label} (${n.route})` : n.label;
    const svgEdges = [...edges.values()].map(e => {
      const a = positions.get(e.from), b = positions.get(e.to);
      const x1 = a.x + 220, y1 = a.y + 35, x2 = b.x, y2 = b.y + 35;
      return `<g><title>${esc(e.relation)} · ${esc(e.origin)} · ${e.sourceVerified ? '源码已核实' : '源码未核实'} · ${esc(e.evidence)}</title><path d="M ${x1} ${y1} C ${x1 + 35} ${y1}, ${x2 - 35} ${y2}, ${x2} ${y2}" fill="none" stroke="${e.sourceVerified ? '#64748b' : '#b45309'}" stroke-width="1.5" ${e.sourceVerified ? '' : 'stroke-dasharray="5 4"'} marker-end="url(#${prefix}-arrow)"/><text x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 - 6}" text-anchor="middle" font-size="10" fill="#475569">${esc(clean(e.relation).slice(0, 22))}</text></g>`;
    }).join('');
    const svgNodes = [...nodes.values()].map(n => {
      const p = positions.get(n.id), title = nodeTitle(n);
      return `<a href="#${prefix}-node-${n.index}" data-impact-target="${prefix}-node-${n.index}" class="impact-svg-node"><g><title>${esc(title)} · ${esc(n.repo)} · ${esc(n.location)}</title><rect x="${p.x}" y="${p.y}" width="220" height="72" rx="8" fill="${n.changed ? '#fffbeb' : '#eff6ff'}" stroke="${n.changed ? '#b45309' : '#2563eb'}" stroke-width="1.5"/><text x="${p.x + 10}" y="${p.y + 20}" font-size="11" fill="${n.changed ? '#92400e' : '#1d4ed8'}" font-weight="600">${esc(n.kind)}${n.changed ? ' · 本次修改' : ''}</text><text x="${p.x + 10}" y="${p.y + 43}" font-size="12" fill="#0f172a" font-weight="600">${esc(clean(title).slice(0, 27))}</text><text x="${p.x + 10}" y="${p.y + 60}" font-size="10" fill="#64748b">${esc(clean(n.label).slice(0, 29))}</text></g></a>`;
    }).join('');
    const list = values => values.length ? `<ul class="clean-list">${values.map(v => `<li>${esc(v)}</li>`).join('')}</ul>` : '<p class="muted">无记录</p>';
    const uniqueEntries = new Set(g.impacts.map(p => p.entryId));
    const changedCount = g.nodes.filter(n => n.changed).length;
    const impactRows = g.impacts.map(p => `<tr><td class="mono">${esc(nodeTitle(nodes.get(p.entryId)))}</td><td>${esc(nodes.get(p.changedId).label)}</td><td>${esc(p.reason)}</td><td><span class="badge badge-${p.verification === 'passed' ? 'ok' : p.verification === 'failed' ? 'err' : 'warn'}">${esc(p.verification)}</span>${list(p.evidence)}</td><td class="mono">${esc([p.entryId, ...p.edgeIds.map(id => edges.get(id).to)].map(id => nodes.get(id).label).join(' → '))}</td></tr>`).join('');
    const graphTitle = g.kind === 'backend' ? '后端方法 → 现有 API 影响图' : '前端组件 → 页面功能影响图';
    const statusBadge = g.status === 'complete'
      ? '<span class="badge badge-ok">静态追溯完成</span>'
      : `<span class="badge badge-warn">影响分析不完整 (${esc(g.status)})</span>`;
    const gapsBlock = g.gaps.length
      ? `<details class="impact-gaps" role="note"><summary><strong>覆盖限制 (${g.gaps.length})</strong><span class="muted">${esc(g.gaps[0])}</span></summary><div class="impact-gaps-body">${list(g.gaps)}</div></details>`
      : '';
    const detailTableHtml = impactRows
      ? `<div class="table-wrap"><table class="impact-table"><thead><tr><th>入口</th><th>修改点</th><th>潜在影响原因</th><th>验证状态与证据</th><th>完整路径</th></tr></thead><tbody>${impactRows}</tbody></table></div>`
      : '<p class="muted">尚未确认任何入口影响路径；查看覆盖限制与查询回执。</p>';
    const nodeEvidenceHtml = [...nodes.values()].map(n => `<details class="fold impact-node-detail" id="${prefix}-node-${n.index}" data-node-title="${esc(nodeTitle(n))}" data-node-kind="${esc(n.kind)}" data-node-changed="${n.changed ? '1' : '0'}"><summary>${esc(nodeTitle(n))}${n.changed ? ' · 修改' : ''}</summary><div class="fold-body"><div class="kv-line"><strong>仓库与位置：</strong><code class="mono">${esc(n.repo)} · ${esc(n.location)}</code></div>${list([...edges.values()].filter(e => e.from === n.id || e.to === n.id).map(e => `${nodes.get(e.from).label} → ${nodes.get(e.to).label} [${e.relation}/${e.origin}] ${e.sourceVerified ? '源码已核实' : '源码未核实'}：${e.evidence}`))}</div></details>`).join('');
    return `<div class="card impact-card" data-impact-graph="${prefix}">
      <div class="card-head">
        <div class="impact-head-left">
          <h3>${graphTitle}</h3>
          ${statusBadge}
          <span class="chip">${uniqueEntries.size} 个候选${g.kind === 'backend' ? ' API' : '页面'}</span>
          <span class="chip">${changedCount} 个修改节点</span>
        </div>
        <div class="impact-head-actions">
          <button type="button" class="btn btn-sm" data-impact-drawer="${prefix}-impacts" data-impact-drawer-title="${esc(graphTitle)} · 影响明细">影响明细 (${g.impacts.length}) →</button>
          <button type="button" class="btn btn-sm" data-impact-drawer="${prefix}-evidence" data-impact-drawer-title="${esc(graphTitle)} · 节点与查询回执">节点与回执 →</button>
        </div>
      </div>
      <p class="impact-summary">${esc(g.summary)}</p>
      ${gapsBlock}
      ${nodes.size ? `<div class="impact-svg-wrap"><svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${g.kind === 'backend' ? 'API 调用' : '页面功能使用'}关系图" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><defs><marker id="${prefix}-arrow" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto"><path d="M0,0 L0,6 L8,3 z" fill="#64748b"/></marker></defs>${svgEdges}${svgNodes}</svg></div><div class="impact-legend"><span class="legend-dot legend-changed"></span>修改节点<span class="legend-dot legend-ref"></span>关联节点<span class="legend-dash"></span>虚线=待核实 · 点击图中任意节点可在右侧查看源码与调用证据</div>` : '<p class="muted">没有可展示的节点，不能据此判断无影响。</p>'}
      <div class="impact-folds">
        <details class="fold impact-fold" id="${prefix}-impacts"><summary><span>API / 页面功能影响明细</span><span class="chip">${g.impacts.length} 条路径</span></summary><div class="fold-body">${detailTableHtml}</div></details>
        <details class="fold impact-fold" id="${prefix}-evidence"><summary><span>节点、关系与查询证据</span><span class="chip">${nodes.size} 节点 · ${g.queries.length} 查询</span></summary><div class="fold-body">${nodeEvidenceHtml}<h4 class="drawer-subh">版本基线</h4>${list(g.repositories.map(r => `${r.repo} (${r.projectPath}) · ${r.baseSha} → ${r.finalSha} · graph=${r.graphVersion} · ${r.versionStatus}`))}<h4 class="drawer-subh">MCP 查询回执</h4>${list(g.queries.map(q => `${q.time} · ${q.tool} · ${q.projectPath} · ${q.parameters} · ${q.result}`))}</div></details>
      </div>
    </div>`;
  }).join('');
  return html;
}
