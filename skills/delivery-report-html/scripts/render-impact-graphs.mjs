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
  if (graphs === undefined) return '<div class="card"><h3>API / 页面功能影响图</h3><p>未提供图谱分析数据，影响范围未完成确认。</p></div>';
  if (!Array.isArray(graphs) || graphs.length > 6) throw Error('impactGraphs must be an array of at most 6 graphs');
  if (!graphs.length) return '<div class="card"><h3>API / 页面功能影响图</h3><p>未提供图谱分析数据，不能据此判断无影响。</p></div>';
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
      nodes.set(n.id, {...n, index:i});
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
    if (g.status === 'complete' && (!g.nodes.length || !g.nodes.some(n=>n.changed) || g.nodes.some(n=>n.changed && !g.impacts.some(p=>p.changedId===n.id)))) throw Error('impactGraphs: untraced changed nodes require partial status and gaps');
    const prefix = `impact-${gi}`;
    // Breadth-first lanes preserve directed edges, tolerate cycles and multiple entry points.
    const depth = new Map(); const queue = [];
    for (const n of nodes.values()) if (n.kind === (g.kind === 'backend' ? 'api' : 'page')) { depth.set(n.id, 0); queue.push(n.id); }
    for (let k = 0; k < queue.length; k++) for (const e of edges.values()) if (e.from === queue[k] && !depth.has(e.to)) { depth.set(e.to, Math.min(8, depth.get(e.from) + 1)); queue.push(e.to); }
    const lanes = new Map(); const positions = new Map();
    for (const n of nodes.values()) { const col = depth.get(n.id) ?? 9; const row = lanes.get(col) || 0; lanes.set(col, row + 1); positions.set(n.id, {x:24 + col * 270, y:30 + row * 115}); }
    const width = Math.max(540, ...Array.from(positions.values(), p => p.x + 250));
    const height = Math.max(160, ...Array.from(positions.values(), p => p.y + 100));
    const nodeTitle = n => n.kind === 'api' ? `${n.httpMethod} ${n.route}` : n.kind === 'page' ? `${n.label} (${n.route})` : n.label;
    const svgEdges = [...edges.values()].map(e => { const a=positions.get(e.from), b=positions.get(e.to); const x1=a.x+220, y1=a.y+35, x2=b.x, y2=b.y+35; return `<g><title>${esc(e.relation)} · ${esc(e.origin)} · ${e.sourceVerified ? '源码已核实' : '源码未核实'} · ${esc(e.evidence)}</title><path d="M ${x1} ${y1} C ${x1+35} ${y1}, ${x2-35} ${y2}, ${x2} ${y2}" fill="none" stroke="${e.sourceVerified ? '#64748b' : '#b45309'}" ${e.sourceVerified ? '' : 'stroke-dasharray="5 4"'} marker-end="url(#${prefix}-arrow)"/><text x="${(x1+x2)/2}" y="${(y1+y2)/2-6}" font-size="10" fill="#334155">${esc(clean(e.relation).slice(0,22))}</text></g>`; }).join('');
    const svgNodes = [...nodes.values()].map(n => { const p=positions.get(n.id), title=nodeTitle(n); return `<a href="#${prefix}-node-${n.index}" data-impact-target="${prefix}-node-${n.index}"><g><title>${esc(title)} · ${esc(n.repo)} · ${esc(n.location)}</title><rect x="${p.x}" y="${p.y}" width="220" height="72" rx="8" fill="${n.changed ? '#fffbeb' : '#eff6ff'}" stroke="${n.changed ? '#b45309' : '#2563eb'}"/><text x="${p.x+10}" y="${p.y+20}" font-size="11" fill="#334155">${esc(n.kind)}${n.changed ? ' · 本次修改' : ''}</text><text x="${p.x+10}" y="${p.y+43}" font-size="12" fill="#0f172a">${esc(clean(title).slice(0,27))}</text><text x="${p.x+10}" y="${p.y+60}" font-size="10" fill="#64748b">${esc(clean(n.label).slice(0,29))}</text></g></a>`; }).join('');
    const list = values => values.length ? `<ul>${values.map(v=>`<li>${esc(v)}</li>`).join('')}</ul>` : '<p>无记录</p>';
    const uniqueEntries = new Set(g.impacts.map(p => p.entryId));
    const impactRows = g.impacts.map(p => `<tr><td>${esc(nodeTitle(nodes.get(p.entryId)))}</td><td>${esc(nodes.get(p.changedId).label)}</td><td>${esc(p.reason)}</td><td>${esc(p.verification)}${list(p.evidence)}</td><td>${esc([p.entryId, ...p.edgeIds.map(id => edges.get(id).to)].map(id=>nodes.get(id).label).join(' → '))}</td></tr>`).join('');
    return `<div class="card"><h3>${g.kind === 'backend' ? '后端方法 → 现有 API' : '前端组件 → 页面功能'}影响图</h3><p><strong>${g.status === 'complete' ? '已完成本次声明范围的静态追溯（不代表回归通过）' : '影响分析不完整'}</strong> · ${uniqueEntries.size} 个候选${g.kind === 'backend' ? ' API' : '页面'} · ${g.nodes.filter(n=>n.changed).length} 个修改节点</p><p>${esc(g.summary)}</p>${g.gaps.length ? `<div role="note"><strong>覆盖限制</strong>${list(g.gaps)}</div>` : ''}<p>箭头表示标注的调用/使用方向；黄色为修改节点，虚线为尚未通过源码核实的关系。点击节点查看证据。</p>${nodes.size ? `<div style="overflow:auto;max-height:650px;border:1px solid #e2e8f0"><svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${g.kind === 'backend' ? 'API 调用' : '页面功能使用'}关系图" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><defs><marker id="${prefix}-arrow" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto"><path d="M0,0 L0,6 L8,3 z" fill="#64748b"/></marker></defs>${svgEdges}${svgNodes}</svg></div>` : '<p>没有可展示的节点，不能据此判断无影响。</p>'}<h4>API / 页面功能影响明细</h4>${impactRows ? `<div style="overflow:auto"><table><thead><tr><th>入口</th><th>修改点</th><th>潜在影响原因</th><th>验证状态与证据</th><th>完整路径</th></tr></thead><tbody>${impactRows}</tbody></table></div>` : '<p>尚未确认任何入口影响路径；查看覆盖限制与查询回执。</p>'}<details><summary>节点、关系与查询证据</summary>${[...nodes.values()].map(n=>`<details id="${prefix}-node-${n.index}"><summary>${esc(nodeTitle(n))}${n.changed ? ' · 修改' : ''}</summary><p>${esc(n.repo)} · ${esc(n.location)}</p>${list([...edges.values()].filter(e=>e.from===n.id||e.to===n.id).map(e=>`${nodes.get(e.from).label} → ${nodes.get(e.to).label} [${e.relation}/${e.origin}] ${e.sourceVerified ? '源码已核实' : '源码未核实'}：${e.evidence}`))}</details>`).join('')}<h4>版本基线</h4>${list(g.repositories.map(r=>`${r.repo} (${r.projectPath}) · ${r.baseSha} → ${r.finalSha} · graph=${r.graphVersion} · ${r.versionStatus}`))}<h4>MCP 查询回执</h4>${list(g.queries.map(q=>`${q.time} · ${q.tool} · ${q.projectPath} · ${q.parameters} · ${q.result}`))}</details></div>`;
  }).join('');
  return html;
}
