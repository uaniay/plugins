#!/usr/bin/env node
/**
 * build-delivery-report.mjs
 * Zero-dependency single-file interactive HTML delivery report builder.
 *
 * Features:
 * - Pure-Node ZIP entry reader (no external packages or unzip binary required)
 * - Sensitive filename blocklist + secondary credential redaction
 * - Size budget protection (default 8 MB, safely under Paperclip's 10 MB attachment limit)
 * - Clean light-mode engineering dashboard: sticky header, 4 tabs, collapsible <details>,
 *   AC filter/search, full-screen screenshot lightbox, searchable logs
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { renderImpactGraphs } from './render-impact-graphs.mjs';

const DEFAULT_MAX_BYTES = 8 * 1024 * 1024; // 8 MB safety ceiling (< 10 MB Paperclip limit)
const MAX_LOG_CHARS = 24_000;

const BLOCKED_FILENAME_RE = /(?:^|[\\/])(?:\.env(?:\.|$)|appsettings[^\\/]*\.json$|storage[-_]?state[^\\/]*\.json$|.*(?:secret|credential|cookie|private[-_]?key|id_rsa).*|\S+\.(?:pem|key|pfx|p12))$/i;

function parseArgs(argv) {
  const args = { input: null, output: null, maxBytes: DEFAULT_MAX_BYTES };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--input' || k === '-i') args.input = argv[++i];
    else if (k === '--output' || k === '-o') args.output = argv[++i];
    else if (k === '--max-bytes') args.maxBytes = Number(argv[++i]) || DEFAULT_MAX_BYTES;
  }
  if (!args.input || !args.output) {
    console.error('Usage: node build-delivery-report.mjs --input <report-data.json> --output <report.html> [--max-bytes 8388608]');
    process.exit(2);
  }
  return args;
}

function isBlockedFilename(name) {
  return BLOCKED_FILENAME_RE.test(String(name || '').trim());
}

function redactText(input) {
  return String(input ?? '')
    .replace(/(Bearer\s+)[A-Za-z0-9._\-+/=]{8,}/gi, '$1***')
    .replace(/(Basic\s+)[A-Za-z0-9._\-+/=]{8,}/gi, '$1***')
    .replace(/\b(xox[baprs]-[A-Za-z0-9-]{10,}|xapp-[A-Za-z0-9-]{10,}|ghp_[A-Za-z0-9]{20,}|ATATT[A-Za-z0-9_\-=]{15,})\b/g, '***')
    .replace(/(__Secure-paperclip[^\s;,"']+=)[^\s;,"']+/gi, '$1***')
    .replace(/("?(?:password|passwd|pwd|token|accessToken|refreshToken|apiKey|api_key|authorization|cookie|secret|signingSecret|clientSecret|connectionString)"?\s*[:=]\s*"?)[^",;\r\n}]+/gi, '$1***');
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeUrl(url) {
  const s = String(url ?? '').trim();
  if (!s) return '';
  if (/^(https?:\/\/|\/api\/|\/[A-Za-z0-9_-]+\/)/i.test(s)) return s;
  return '';
}

function truncateLog(text, maxChars = MAX_LOG_CHARS) {
  const clean = redactText(text);
  if (clean.length <= maxChars) return { text: clean, truncated: false, totalChars: clean.length };
  const headLen = Math.floor(maxChars * 0.55);
  const tailLen = Math.floor(maxChars * 0.4);
  const omitted = clean.length - headLen - tailLen;
  return {
    text: `${clean.slice(0, headLen)}\n\n... [已自动裁剪 ${omitted} 字符以控制报告体积，完整内容请查看原始附件] ...\n\n${clean.slice(-tailLen)}`,
    truncated: true,
    totalChars: clean.length,
  };
}

// ---------- Pure-Node ZIP Central Directory Reader ----------
const zipCache = new Map();

function loadZipIndex(zipFilePath) {
  const resolved = path.resolve(zipFilePath);
  if (zipCache.has(resolved)) return zipCache.get(resolved);
  const buf = fs.readFileSync(resolved);

  // Locate End of Central Directory (EOCD) signature 0x06054b50
  const minPos = Math.max(0, buf.length - 65557);
  let eocdPos = -1;
  for (let p = buf.length - 22; p >= minPos; p--) {
    if (buf.readUInt32LE(p) === 0x06054b50) {
      eocdPos = p;
      break;
    }
  }
  if (eocdPos < 0) throw new Error(`Invalid ZIP archive (EOCD not found): ${zipFilePath}`);

  const totalEntries = buf.readUInt16LE(eocdPos + 10);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);

  const entries = new Map();
  let offset = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error(`Corrupt ZIP central directory header in ${zipFilePath}`);
    }
    const compressionMethod = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const uncompressedSize = buf.readUInt32LE(offset + 24);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localHeaderOffset = buf.readUInt32LE(offset + 42);
    const entryName = buf.toString('utf8', offset + 46, offset + 46 + nameLen).replace(/\\/g, '/');

    entries.set(entryName, {
      entryName,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    offset += 46 + nameLen + extraLen + commentLen;
  }

  const index = { buf, entries };
  zipCache.set(resolved, index);
  return index;
}

function readZipEntry(zipFilePath, entryName) {
  const { buf, entries } = loadZipIndex(zipFilePath);
  const normalized = String(entryName || '').replace(/\\/g, '/').replace(/^\.\//, '');
  let meta = entries.get(normalized);
  if (!meta) {
    // Allow suffix match if caller omitted top-level folder
    for (const [k, v] of entries.entries()) {
      if (k === normalized || k.endsWith(`/${normalized}`)) {
        meta = v;
        break;
      }
    }
  }
  if (!meta) throw new Error(`Entry "${entryName}" not found in ZIP "${zipFilePath}"`);

  const lh = meta.localHeaderOffset;
  if (buf.readUInt32LE(lh) !== 0x04034b50) {
    throw new Error(`Corrupt ZIP local header for "${entryName}"`);
  }
  const nameLen = buf.readUInt16LE(lh + 26);
  const extraLen = buf.readUInt16LE(lh + 28);
  const dataStart = lh + 30 + nameLen + extraLen;
  const compressed = buf.subarray(dataStart, dataStart + meta.compressedSize);

  if (meta.compressionMethod === 0) return Buffer.from(compressed);
  if (meta.compressionMethod === 8) return zlib.inflateRawSync(compressed);
  throw new Error(`Unsupported ZIP compression method ${meta.compressionMethod} for "${entryName}"`);
}

function inferImageMime(filename) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/png';
}

function statusClass(status) {
  const s = String(status || '').toUpperCase();
  if (['PASS', 'PASSED', 'APPROVE', 'APPROVED', 'DONE', 'OPEN', 'SUCCESS', 'SUCCESSFUL', 'OK'].includes(s)) return 'ok';
  if (['FAIL', 'FAILED', 'BLOCKED', 'ERROR', 'P0', 'P1', 'REWORK', 'CRITICAL'].includes(s)) return 'err';
  if (['WARN', 'WARNING', 'PENDING', 'INPROGRESS', 'IN_PROGRESS', 'P2', 'ENV_OUT_OF_SCOPE', 'FOLLOW_UP', 'CONFLICT', 'PARTIAL'].includes(s)) return 'warn';
  return 'info';
}

function badge(label, status) {
  if (!label) return '';
  return `<span class="badge badge-${statusClass(status || label)}">${escapeHtml(label)}</span>`;
}

function resolveBinaryAsset(item, baseDir) {
  if (item.dataUri && String(item.dataUri).startsWith('data:image/')) {
    return { dataUri: item.dataUri, bytes: Buffer.byteLength(item.dataUri, 'utf8') };
  }
  const checkName = item.entry || item.path || item.title || '';
  if (isBlockedFilename(checkName)) {
    throw new Error(`Blocked sensitive file refused for embedding: ${checkName}`);
  }
  let buf;
  let nameForMime = checkName;
  if (item.path) {
    const p = path.isAbsolute(item.path) ? item.path : path.resolve(baseDir, item.path);
    buf = fs.readFileSync(p);
    nameForMime = p;
  } else if (item.zipPath && item.entry) {
    const zp = path.isAbsolute(item.zipPath) ? item.zipPath : path.resolve(baseDir, item.zipPath);
    buf = readZipEntry(zp, item.entry);
    nameForMime = item.entry;
  } else {
    return null;
  }
  const mime = inferImageMime(nameForMime);
  const dataUri = `data:${mime};base64,${buf.toString('base64')}`;
  return { dataUri, bytes: Buffer.byteLength(dataUri, 'utf8'), rawBytes: buf.length };
}

function resolveLogText(item, baseDir) {
  if (typeof item.content === 'string' && item.content.length > 0) {
    return truncateLog(item.content);
  }
  const checkName = item.entry || item.path || '';
  if (checkName && isBlockedFilename(checkName)) {
    return {
      text: `[安全拦截] 敏感配置文件 "${path.basename(checkName)}" 已被自动排除，不会写入交付报告。`,
      truncated: false,
      totalChars: 0,
    };
  }
  if (item.path) {
    const p = path.isAbsolute(item.path) ? item.path : path.resolve(baseDir, item.path);
    return truncateLog(fs.readFileSync(p, 'utf8'));
  }
  if (item.zipPath && item.entry) {
    const zp = path.isAbsolute(item.zipPath) ? item.zipPath : path.resolve(baseDir, item.zipPath);
    return truncateLog(readZipEntry(zp, item.entry).toString('utf8'));
  }
  return { text: '', truncated: false, totalChars: 0 };
}

function formatKB(bytes) {
  if (!bytes) return '0 KB';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function buildHtml(data, baseDir, maxBytes) {
  const warnings = [];
  const impactGraphsHtml = renderImpactGraphs(data.impactGraphs);
  const imageBudget = Math.max(1024 * 1024, maxBytes - 900 * 1024); // reserve ~900KB for markup + logs
  let usedImageBytes = 0;

  // 1. Resolve screenshots within budget
  const screenshots = [];
  const screenshotMap = new Map();
  for (const raw of data.screenshots || []) {
    const id = raw.id || `shot-${screenshots.length + 1}`;
    let embedded = null;
    let skippedReason = null;
    try {
      const resolved = resolveBinaryAsset(raw, baseDir);
      if (resolved) {
        if (usedImageBytes + resolved.bytes <= imageBudget) {
          usedImageBytes += resolved.bytes;
          embedded = resolved;
        } else {
          skippedReason = `超出报告体积预算（${formatKB(imageBudget)}），请查看原始附件`;
          warnings.push(`Screenshot "${raw.title || id}" omitted due to size budget`);
        }
      }
    } catch (err) {
      skippedReason = err.message;
      warnings.push(`Screenshot "${raw.title || id}" error: ${err.message}`);
    }
    const item = {
      id,
      group: raw.group || '回归截图',
      title: raw.title || id,
      caption: raw.caption || '',
      route: raw.route || '',
      dataUri: embedded ? embedded.dataUri : null,
      rawBytes: embedded?.rawBytes || 0,
      attachmentUrl: safeUrl(raw.attachmentUrl),
      skippedReason,
    };
    screenshots.push(item);
    screenshotMap.set(id, item);
  }

  // 2. Resolve logs
  const logs = (data.logs || []).map((raw, idx) => {
    const resolved = resolveLogText(raw, baseDir);
    return {
      id: raw.id || `log-${idx + 1}`,
      category: raw.category || '运行日志',
      title: raw.title || `日志 #${idx + 1}`,
      status: raw.status || 'INFO',
      summary: redactText(raw.summary || ''),
      text: resolved.text,
      truncated: resolved.truncated,
      attachmentUrl: safeUrl(raw.attachmentUrl),
    };
  });

  // 3. Stats
  const acList = data.acMatrix || [];
  const acPass = acList.filter((a) => statusClass(a.qaStatus) === 'ok').length;
  const acWarn = acList.filter((a) => statusClass(a.qaStatus) === 'warn').length;
  const acFail = acList.filter((a) => statusClass(a.qaStatus) === 'err').length;
  const prs = data.pullRequests || [];
  const findings = data.reviewFindings || [];
  const p01Count = findings.filter((f) => ['P0', 'P1'].includes(String(f.severity || '').toUpperCase())).length;
  const p2Count = findings.length - p01Count;

  // 4. Render sections
  const prButtonsHtml = prs
    .map((pr) => {
      const url = safeUrl(pr.prUrl);
      const label = `${pr.repo || 'Repo'} ${pr.prLabel || 'PR'}`;
      return url
        ? `<a class="btn btn-primary" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)} ↗</a>`
        : `<span class="badge badge-info">${escapeHtml(label)}</span>`;
    })
    .join('');

  const metaHtml = (data.meta || [])
    .map((m) => `<span class="meta-chip"><strong>${escapeHtml(m.label)}</strong> ${escapeHtml(m.value)}</span>`)
    .join('');

  const attention = data.attentionBanner;
  const attentionHtml =
    attention && Array.isArray(attention.items) && attention.items.length > 0
      ? `<section class="banner banner-${statusClass(attention.level || 'warn')}">
          <div class="banner-title">${escapeHtml(attention.title || '待人工关注事项')}</div>
          <ul>${attention.items.map((it) => `<li>${escapeHtml(redactText(it))}</li>`).join('')}</ul>
        </section>`
      : '';

  const prCardsHtml = prs
    .map((pr) => {
      const shaShort = String(pr.headSha || '').slice(0, 12);
      const url = safeUrl(pr.prUrl);
      return `<div class="pr-card">
        <div class="pr-card-head">
          <div>
            <div class="pr-repo">${escapeHtml(pr.repo || 'Repository')}</div>
            <div class="pr-branch mono">${escapeHtml(pr.branch || '-')} → ${escapeHtml(pr.targetBranch || '-')}</div>
          </div>
          <div class="pr-badges">
            ${badge(pr.status || 'OPEN', pr.status || 'OPEN')}
            ${pr.ciStatus ? badge(`CI: ${pr.ciStatus}`, pr.ciStatus) : ''}
          </div>
        </div>
        <div class="pr-meta">
          <span>基线: <code class="mono">${escapeHtml(pr.baseBranch || '-')}</code></span>
          <span>HEAD: <code class="mono copyable" data-copy="${escapeHtml(pr.headSha || '')}" title="点击复制完整 SHA">${escapeHtml(shaShort || '-')}</code></span>
          ${url ? `<a class="link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(pr.prLabel || '查看 PR')} ↗</a>` : ''}
        </div>
        ${pr.conflictNote ? `<div class="pr-note">${escapeHtml(pr.conflictNote)}</div>` : ''}
      </div>`;
    })
    .join('');

  const scope = data.scope || {};
  const renderList = (arr, emptyText) =>
    arr && arr.length
      ? `<ul class="clean-list">${arr.map((x) => `<li>${escapeHtml(redactText(x))}</li>`).join('')}</ul>`
      : `<div class="muted">${escapeHtml(emptyText)}</div>`;

  const impact = data.impact || {};
  const impactCols = [
    { title: '后端服务与 API', items: impact.backend, empty: '无后端改动' },
    { title: '数据库与迁移', items: impact.database, empty: '无数据库结构改动' },
    { title: '前端页面与交互入口', items: impact.frontend, empty: '无前端改动' },
    { title: '相邻模块与回归面', items: impact.adjacent, empty: '无额外相邻模块影响' },
  ];

  const impactHtml = impactCols
    .map(
      (c) => `<div class="subcard">
        <h4>${escapeHtml(c.title)}</h4>
        ${renderList(c.items, c.empty)}
      </div>`
    )
    .join('');

  const plan = data.plan || {};
  const planHtml = `<div class="card">
    <div class="card-head"><h3>Plan 摘要与完整方案</h3></div>
    ${renderList(plan.summaryBullets, '暂无摘要条目')}
    ${
      plan.fullText
        ? `<details class="fold" style="margin-top:12px;">
            <summary>展开完整 Plan 原文（点击查看细节）</summary>
            <pre class="code-block">${escapeHtml(redactText(plan.fullText))}</pre>
          </details>`
        : ''
    }
  </div>`;

  // Tab 2: AC Matrix (accordion rows)
  const acRowsHtml = acList
    .map((ac, idx) => {
      const linkedShots = (ac.screenshotIds || [])
        .map((sid) => screenshotMap.get(sid))
        .filter(Boolean);
      const qClass = statusClass(ac.qaStatus);
      const searchText = [ac.id, ac.feature, ac.entry, ac.preconditions, ac.expected, ac.actual, ac.qaStatus]
        .join(' ')
        .toLowerCase();
      const thumbHtml = linkedShots.length
        ? `<div class="mini-gallery">${linkedShots
            .map((s) =>
              s.dataUri
                ? `<figure class="mini-shot" data-lightbox="${escapeHtml(s.id)}">
                    <img src="${s.dataUri}" alt="${escapeHtml(s.title)}" loading="lazy" />
                    <figcaption>${escapeHtml(s.title)}</figcaption>
                  </figure>`
                : `<div class="muted">截图未内嵌：${escapeHtml(s.title)}（${escapeHtml(s.skippedReason || '')}）</div>`
            )
            .join('')}</div>`
        : '';

      return `<details class="ac-item" data-status="${escapeHtml(qClass)}" data-search="${escapeHtml(searchText)}">
        <summary class="ac-summary">
          <span class="ac-id mono">${escapeHtml(ac.id || `AC-${idx + 1}`)}</span>
          <span class="ac-main">
            <span class="ac-feature">${escapeHtml(ac.feature || '')}</span>
            ${ac.entry ? `<span class="ac-entry mono">${escapeHtml(ac.entry)}</span>` : ''}
          </span>
          <span class="ac-badges">
            ${ac.reviewStatus ? badge(`审: ${ac.reviewStatus}`, ac.reviewStatus) : ''}
            ${badge(`测: ${ac.qaStatus || 'N/A'}`, ac.qaStatus || 'N/A')}
            ${linkedShots.length ? `<span class="chip">${linkedShots.length} 图</span>` : ''}
          </span>
        </summary>
        <div class="ac-body">
          <div class="kv-grid">
            ${ac.preconditions ? `<div><span class="kv-k">前置条件</span><div class="kv-v">${escapeHtml(redactText(ac.preconditions))}</div></div>` : ''}
            ${ac.steps ? `<div><span class="kv-k">执行操作</span><div class="kv-v">${escapeHtml(redactText(ac.steps))}</div></div>` : ''}
            ${ac.expected ? `<div><span class="kv-k">预期结果</span><div class="kv-v">${escapeHtml(redactText(ac.expected))}</div></div>` : ''}
            ${ac.actual ? `<div><span class="kv-k">实际观察</span><div class="kv-v">${escapeHtml(redactText(ac.actual))}</div></div>` : ''}
          </div>
          ${thumbHtml}
          ${
            ac.evidenceSnippet
              ? `<details class="fold fold-nested">
                  <summary>查看同操作 API / DB 证据摘要</summary>
                  <pre class="code-block">${escapeHtml(redactText(ac.evidenceSnippet))}</pre>
                </details>`
              : ''
          }
          ${
            safeUrl(ac.attachmentUrl)
              ? `<div style="margin-top:8px;"><a class="link" href="${escapeHtml(safeUrl(ac.attachmentUrl))}" target="_blank" rel="noopener noreferrer">查看原始证据附件 ↗</a></div>`
              : ''
          }
        </div>
      </details>`;
    })
    .join('');

  // Tab 3: Screenshots grouped
  const groupOrder = [];
  const groupMap = new Map();
  for (const s of screenshots) {
    if (!groupMap.has(s.group)) {
      groupMap.set(s.group, []);
      groupOrder.push(s.group);
    }
    groupMap.get(s.group).push(s);
  }
  const galleryHtml = groupOrder.length
    ? groupOrder
        .map((g) => {
          const cards = groupMap
            .get(g)
            .map((s) => {
              if (!s.dataUri) {
                return `<div class="shot-card shot-missing">
                  <div class="shot-title">${escapeHtml(s.title)}</div>
                  <div class="muted">${escapeHtml(s.skippedReason || '无图像数据')}</div>
                  ${s.attachmentUrl ? `<a class="link" href="${escapeHtml(s.attachmentUrl)}" target="_blank" rel="noopener noreferrer">打开原附件 ↗</a>` : ''}
                </div>`;
              }
              return `<figure class="shot-card" data-lightbox="${escapeHtml(s.id)}">
                <div class="shot-img-wrap"><img src="${s.dataUri}" alt="${escapeHtml(s.title)}" loading="lazy" /></div>
                <figcaption>
                  <div class="shot-title">${escapeHtml(s.title)}</div>
                  ${s.caption ? `<div class="shot-cap">${escapeHtml(s.caption)}</div>` : ''}
                  <div class="shot-meta">
                    ${s.route ? `<code class="mono">${escapeHtml(s.route)}</code>` : ''}
                    <span class="muted">${formatKB(s.rawBytes)} · 点击放大</span>
                  </div>
                </figcaption>
              </figure>`;
            })
            .join('');
          return `<div class="card">
            <div class="card-head"><h3>${escapeHtml(g)}</h3><span class="muted">${groupMap.get(g).length} 张</span></div>
            <div class="gallery-grid">${cards}</div>
          </div>`;
        })
        .join('')
    : `<div class="card"><div class="muted">本次交付未附带 UI 回归截图（例如纯后端变更）。</div></div>`;

  // Tab 4: Review findings & logs
  const findingsHtml = findings.length
    ? findings
        .map(
          (f) => `<details class="fold log-searchable" data-search="${escapeHtml(`${f.severity} ${f.title} ${f.location} ${f.detail}`.toLowerCase())}">
            <summary>
              ${badge(f.severity || 'P2', f.severity || 'P2')}
              ${f.status ? badge(f.status, f.status) : ''}
              <span class="fold-title">${escapeHtml(f.title || '')}</span>
              ${f.location ? `<code class="mono muted">${escapeHtml(f.location)}</code>` : ''}
            </summary>
            <div class="fold-body">${escapeHtml(redactText(f.detail || ''))}</div>
          </details>`
        )
        .join('')
    : `<div class="muted">无未解决阻断项（P0/P1 = 0）。</div>`;

  const logsHtml = logs.length
    ? logs
        .map(
          (l) => `<details class="fold log-searchable" data-search="${escapeHtml(`${l.category} ${l.title} ${l.summary} ${l.text.slice(0, 4000)}`.toLowerCase())}">
            <summary>
              ${badge(l.status, l.status)}
              <span class="chip">${escapeHtml(l.category)}</span>
              <span class="fold-title">${escapeHtml(l.title)}</span>
              ${l.summary ? `<span class="muted" style="margin-left:auto;font-weight:400;">${escapeHtml(l.summary)}</span>` : ''}
            </summary>
            <div class="fold-body">
              ${l.text ? `<pre class="code-block">${escapeHtml(l.text)}</pre>` : '<div class="muted">无内联日志正文</div>'}
              ${l.attachmentUrl ? `<div style="margin-top:8px;"><a class="link" href="${escapeHtml(l.attachmentUrl)}" target="_blank" rel="noopener noreferrer">查看完整原始附件 ↗</a></div>` : ''}
            </div>
          </details>`
        )
        .join('')
    : `<div class="muted">无附加运行日志。</div>`;

  // Lightbox index payload (minimal metadata, image src read from DOM img)
  const lightboxPayload = screenshots
    .filter((s) => s.dataUri)
    .map((s) => ({ id: s.id, title: s.title, caption: s.caption, route: s.route }));

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(data.title || 'Delivery Report')}</title>
<style>
:root{
  --bg:#f8fafc;--surface:#ffffff;--subtle:#f1f5f9;--border:#e2e8f0;
  --text:#0f172a;--text-2:#334155;--muted:#64748b;
  --accent:#2563eb;--accent-bg:#eff6ff;--accent-bd:#bfdbfe;
  --ok:#059669;--ok-bg:#ecfdf5;--ok-bd:#a7f3d0;
  --warn:#b45309;--warn-bg:#fffbeb;--warn-bd:#fde68a;
  --err:#dc2626;--err-bg:#fef2f2;--err-bd:#fecaca;
  --radius:10px;--shadow:0 1px 2px rgba(15,23,42,.05);
}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:var(--bg);color:var(--text);font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px}
.muted{color:var(--muted)}
a.link{color:var(--accent);text-decoration:none;font-weight:500}
a.link:hover{text-decoration:underline}

.topbar{position:sticky;top:0;z-index:30;background:rgba(255,255,255,.94);backdrop-filter:blur(8px);border-bottom:1px solid var(--border)}
.topbar-inner{max-width:1240px;margin:0 auto;padding:14px 20px 0}
.header-row{display:flex;gap:16px;align-items:flex-start;justify-content:space-between;flex-wrap:wrap}
.title-wrap{min-width:260px;flex:1}
.title-line{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
h1{margin:0;font-size:19px;font-weight:700;letter-spacing:-.01em}
.subtitle{margin:4px 0 8px;color:var(--text-2);font-size:13.5px}
.meta-row{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px}
.meta-chip{background:var(--subtle);border:1px solid var(--border);border-radius:6px;padding:2px 8px;font-size:12px;color:var(--text-2)}
.meta-chip strong{color:var(--text);font-weight:600;margin-right:4px}
.header-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.btn{display:inline-flex;align-items:center;gap:6px;padding:7px 12px;border-radius:7px;font-size:13px;font-weight:600;border:1px solid var(--border);background:var(--surface);color:var(--text);text-decoration:none;cursor:pointer;transition:.15s}
.btn:hover{background:var(--subtle)}
.btn-primary{background:var(--accent);border-color:var(--accent);color:#fff}
.btn-primary:hover{background:#1d4ed8}

.tabs{display:flex;gap:4px;margin-top:6px;overflow-x:auto}
.tab{appearance:none;border:0;background:transparent;padding:10px 14px;font-size:13.5px;font-weight:600;color:var(--muted);cursor:pointer;border-bottom:2px solid transparent;display:inline-flex;align-items:center;gap:6px;white-space:nowrap}
.tab:hover{color:var(--text)}
.tab.active{color:var(--accent);border-bottom-color:var(--accent)}
.tab-count{background:var(--subtle);color:var(--text-2);border-radius:999px;padding:1px 7px;font-size:11.5px;font-weight:600}
.tab.active .tab-count{background:var(--accent-bg);color:var(--accent)}

.container{max-width:1240px;margin:0 auto;padding:18px 20px 56px}
.panel{display:none}
.panel.active{display:block}

.banner{border-radius:var(--radius);padding:12px 16px;margin-bottom:16px;border:1px solid var(--border)}
.banner-warn{background:var(--warn-bg);border-color:var(--warn-bd);color:#78350f}
.banner-err{background:var(--err-bg);border-color:var(--err-bd);color:#7f1d1d}
.banner-ok{background:var(--ok-bg);border-color:var(--ok-bd);color:#065f46}
.banner-info{background:var(--accent-bg);border-color:var(--accent-bd);color:#1e3a8a}
.banner-title{font-weight:700;margin-bottom:4px;font-size:13.5px}
.banner ul{margin:0;padding-left:18px;font-size:13px}

.kpi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;margin-bottom:16px}
.kpi{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:14px 16px;box-shadow:var(--shadow)}
.kpi-label{font-size:12px;color:var(--muted);font-weight:600}
.kpi-val{font-size:22px;font-weight:700;margin:4px 0 2px;letter-spacing:-.02em}
.kpi-sub{font-size:12px;color:var(--text-2)}

.card{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:16px 18px;margin-bottom:16px;box-shadow:var(--shadow)}
.card-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px;flex-wrap:wrap}
.card-head h3{margin:0;font-size:15px;font-weight:700}
.grid-2{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px}
.subcard{background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:12px 14px}
.subcard h4{margin:0 0 8px;font-size:13px;font-weight:700;color:var(--text)}
.clean-list{margin:0;padding-left:18px;color:var(--text-2);font-size:13.5px}
.clean-list li{margin:4px 0}

.pr-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:12px}
.pr-card{background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:12px 14px}
.pr-card-head{display:flex;justify-content:space-between;gap:10px;align-items:flex-start}
.pr-repo{font-weight:700;font-size:14px}
.pr-branch{color:var(--text-2);margin-top:2px;word-break:break-all}
.pr-badges{display:flex;gap:6px;flex-wrap:wrap}
.pr-meta{display:flex;gap:14px;flex-wrap:wrap;margin-top:8px;font-size:12.5px;color:var(--text-2);align-items:center}
.pr-note{margin-top:8px;padding:6px 10px;border-radius:6px;background:var(--warn-bg);border:1px solid var(--warn-bd);color:#78350f;font-size:12.5px}
.copyable{cursor:pointer;background:var(--surface);border:1px solid var(--border);padding:1px 6px;border-radius:5px}
.copyable:hover{border-color:var(--accent);color:var(--accent)}

.badge{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;font-size:11.5px;font-weight:600;border:1px solid transparent;white-space:nowrap}
.badge-ok{color:var(--ok);background:var(--ok-bg);border-color:var(--ok-bd)}
.badge-warn{color:var(--warn);background:var(--warn-bg);border-color:var(--warn-bd)}
.badge-err{color:var(--err);background:var(--err-bg);border-color:var(--err-bd)}
.badge-info{color:var(--accent);background:var(--accent-bg);border-color:var(--accent-bd)}
.chip{background:var(--subtle);border:1px solid var(--border);color:var(--text-2);border-radius:6px;padding:1px 7px;font-size:11.5px;font-weight:500}

.toolbar{display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap;margin-bottom:12px}
.filter-group{display:flex;gap:6px;flex-wrap:wrap}
.pill{border:1px solid var(--border);background:var(--surface);color:var(--text-2);border-radius:999px;padding:4px 12px;font-size:12.5px;font-weight:600;cursor:pointer}
.pill.active{background:var(--accent-bg);border-color:var(--accent-bd);color:var(--accent)}
.search-input{padding:6px 11px;border:1px solid var(--border);border-radius:7px;font-size:13px;min-width:240px;background:var(--surface);color:var(--text)}
.search-input:focus{outline:none;border-color:var(--accent)}

details.ac-item{border:1px solid var(--border);border-radius:8px;margin-bottom:8px;background:var(--surface);overflow:hidden}
details.ac-item[open]{border-color:#cbd5e1;box-shadow:0 2px 6px rgba(15,23,42,.04)}
summary.ac-summary{list-style:none;cursor:pointer;padding:11px 14px;display:flex;align-items:center;gap:12px;flex-wrap:wrap}
summary.ac-summary::-webkit-details-marker{display:none}
summary.ac-summary:hover{background:var(--bg)}
.ac-id{font-weight:700;color:var(--accent);min-width:64px}
.ac-main{flex:1;min-width:220px;display:flex;flex-direction:column;gap:2px}
.ac-feature{font-weight:600;color:var(--text)}
.ac-entry{color:var(--muted);font-size:12px;word-break:break-all}
.ac-badges{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.ac-body{border-top:1px solid var(--border);padding:14px 16px;background:var(--bg)}
.kv-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px;margin-bottom:10px}
.kv-k{display:block;font-size:11.5px;font-weight:700;color:var(--muted);margin-bottom:2px;text-transform:uppercase}
.kv-v{font-size:13px;color:var(--text-2);background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:8px 10px;white-space:pre-wrap;word-break:break-word}

details.fold{border:1px solid var(--border);border-radius:8px;background:var(--surface);margin-bottom:8px;overflow:hidden}
details.fold-nested{margin-top:10px}
details.fold>summary{cursor:pointer;padding:10px 14px;font-weight:600;font-size:13px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;background:var(--subtle)}
details.fold>summary:hover{background:#e2e8f0}
.fold-title{color:var(--text)}
.fold-body{padding:12px 14px;font-size:13px;color:var(--text-2);white-space:pre-wrap;word-break:break-word}
pre.code-block{margin:0;padding:12px;background:#0f172a;color:#e2e8f0;border-radius:6px;overflow:auto;max-height:420px;font:12px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre-wrap;word-break:break-word}

.mini-gallery{display:flex;gap:10px;flex-wrap:wrap;margin-top:10px}
.mini-shot{margin:0;width:220px;border:1px solid var(--border);border-radius:8px;overflow:hidden;background:var(--surface);cursor:zoom-in}
.mini-shot img{display:block;width:100%;height:126px;object-fit:cover;background:#e2e8f0}
.mini-shot figcaption{padding:6px 8px;font-size:12px;color:var(--text-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

.gallery-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(310px,1fr));gap:14px}
.shot-card{margin:0;border:1px solid var(--border);border-radius:9px;overflow:hidden;background:var(--bg);cursor:zoom-in;transition:transform .12s,box-shadow .12s}
.shot-card:hover{transform:translateY(-1px);box-shadow:0 4px 12px rgba(15,23,42,.08)}
.shot-missing{cursor:default;padding:14px}
.shot-img-wrap{background:#e2e8f0;aspect-ratio:16/10;overflow:hidden}
.shot-img-wrap img{width:100%;height:100%;object-fit:cover;display:block}
.shot-card figcaption{padding:10px 12px;background:var(--surface);border-top:1px solid var(--border)}
.shot-title{font-weight:600;font-size:13.5px;color:var(--text)}
.shot-cap{font-size:12.5px;color:var(--text-2);margin-top:2px}
.shot-meta{display:flex;justify-content:space-between;gap:8px;margin-top:6px;font-size:11.5px;align-items:center;flex-wrap:wrap}

.lightbox{position:fixed;inset:0;z-index:100;background:rgba(15,23,42,.88);display:none;flex-direction:column;padding:16px}
.lightbox.open{display:flex}
.lb-bar{display:flex;justify-content:space-between;align-items:center;color:#f8fafc;gap:12px;margin-bottom:10px}
.lb-title{font-weight:600;font-size:14px}
.lb-actions{display:flex;gap:8px}
.lb-btn{background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.22);color:#fff;border-radius:6px;padding:6px 12px;cursor:pointer;font-size:13px}
.lb-btn:hover{background:rgba(255,255,255,.22)}
.lb-stage{flex:1;overflow:auto;display:flex;align-items:center;justify-content:center}
.lb-stage img{max-width:100%;max-height:100%;border-radius:6px;box-shadow:0 12px 40px rgba(0,0,0,.5)}
.lb-stage.actual img{max-width:none;max-height:none}
.lb-cap{color:#cbd5e1;font-size:12.5px;text-align:center;margin-top:8px}

.footer{text-align:center;color:var(--muted);font-size:12px;margin-top:24px}
</style>
</head>
<body>
<header class="topbar">
  <div class="topbar-inner">
    <div class="header-row">
      <div class="title-wrap">
        <div class="title-line">
          ${badge(data.verdict || 'PASS', data.verdict || 'PASS')}
          <h1>${escapeHtml(data.title || '交付审阅报告')}</h1>
        </div>
        ${data.subtitle ? `<div class="subtitle">${escapeHtml(redactText(data.subtitle))}</div>` : ''}
        <div class="meta-row">
          ${metaHtml}
          <span class="meta-chip"><strong>生成时间</strong> ${escapeHtml(data.generatedAt || new Date().toISOString())}</span>
        </div>
      </div>
      <div class="header-actions">${prButtonsHtml}</div>
    </div>
    <nav class="tabs" role="tablist">
      <button class="tab active" data-tab="overview">总览与影响范围</button>
      <button class="tab" data-tab="ac">AC 验收矩阵 <span class="tab-count">${acList.length}</span></button>
      <button class="tab" data-tab="shots">UI 回归截图 <span class="tab-count">${screenshots.length}</span></button>
      <button class="tab" data-tab="logs">审查与运行日志 <span class="tab-count">${findings.length + logs.length}</span></button>
    </nav>
  </div>
</header>

<main class="container">
  ${attentionHtml}

  <section class="panel active" id="panel-overview">
    <div class="kpi-grid">
      <div class="kpi">
        <div class="kpi-label">总体交付结论</div>
        <div class="kpi-val">${escapeHtml(data.verdict || 'PASS')}</div>
        <div class="kpi-sub">${escapeHtml(data.verdictNote || '')}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">AC 验收覆盖</div>
        <div class="kpi-val">${acPass} / ${acList.length}</div>
        <div class="kpi-sub">通过 ${acPass} · 豁免/注意 ${acWarn} · 失败 ${acFail}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">代码审查结论</div>
        <div class="kpi-val">P0/P1: ${p01Count}</div>
        <div class="kpi-sub">非阻断建议 (P2/Follow-up): ${p2Count}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">交付证据资产</div>
        <div class="kpi-val">${screenshots.length} 图 · ${logs.length} 日志</div>
        <div class="kpi-sub">已内嵌截图 ${formatKB(usedImageBytes)}（离线可看）</div>
      </div>
    </div>

    ${prs.length ? `<div class="card"><div class="card-head"><h3>代码仓库与 Pull Requests</h3></div><div class="pr-grid">${prCardsHtml}</div></div>` : ''}

    <div class="card">
      <div class="card-head"><h3>需求目标与范围边界（Scope Lock）</h3></div>
      <div class="grid-2">
        <div class="subcard"><h4>核心目标</h4>${renderList(scope.goals, '未填写')}</div>
        <div class="subcard"><h4>明确非目标 / 范围外</h4>${renderList(scope.nonGoals, '无')}</div>
      </div>
      ${scope.followUps && scope.followUps.length ? `<div class="subcard" style="margin-top:12px;"><h4>后续建议（Follow-up / P2）</h4>${renderList(scope.followUps, '无')}</div>` : ''}
    </div>

    <div class="card">
      <div class="card-head"><h3>系统影响范围</h3></div>
      <div class="grid-2">${impactHtml}</div>
    </div>

    ${impactGraphsHtml}

    ${planHtml}
  </section>

  <section class="panel" id="panel-ac">
    <div class="card">
      <div class="toolbar">
        <div class="filter-group">
          <button class="pill active" data-ac-filter="all">全部 (${acList.length})</button>
          <button class="pill" data-ac-filter="ok">通过 (${acPass})</button>
          <button class="pill" data-ac-filter="warn">豁免 / 注意 (${acWarn})</button>
          <button class="pill" data-ac-filter="err">失败 (${acFail})</button>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <input class="search-input" id="ac-search" type="search" placeholder="筛选 AC 编号、功能、入口..." />
          <button class="btn" id="ac-expand-all">全部展开</button>
          <button class="btn" id="ac-collapse-all">全部折叠</button>
        </div>
      </div>
      ${acRowsHtml || '<div class="muted">暂无 AC 记录。</div>'}
    </div>
  </section>

  <section class="panel" id="panel-shots">
    ${galleryHtml}
  </section>

  <section class="panel" id="panel-logs">
    <div class="card">
      <div class="toolbar">
        <h3 style="margin:0;font-size:15px;">代码审查 Finding 与运行日志</h3>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <input class="search-input" id="log-search" type="search" placeholder="搜索日志、文件路径、报错关键字..." />
          <button class="btn" id="log-expand-all">全部展开</button>
          <button class="btn" id="log-collapse-all">全部折叠</button>
        </div>
      </div>
      <h4 style="margin:8px 0 8px;font-size:13px;color:var(--muted);">独立代码审查发现</h4>
      ${findingsHtml}
      <h4 style="margin:18px 0 8px;font-size:13px;color:var(--muted);">构建、单测与动态验收日志（已脱敏）</h4>
      ${logsHtml}
    </div>
  </section>

  <footer class="footer">单文件离线自包含交付审阅报告 · 所有敏感凭据与配置均已脱敏过滤</footer>
</main>

<div class="lightbox" id="lightbox" role="dialog" aria-modal="true">
  <div class="lb-bar">
    <div class="lb-title" id="lb-title"></div>
    <div class="lb-actions">
      <button class="lb-btn" id="lb-prev">← 上一张</button>
      <button class="lb-btn" id="lb-next">下一张 →</button>
      <button class="lb-btn" id="lb-zoom">1:1 / 适应窗口</button>
      <button class="lb-btn" id="lb-close">关闭 (Esc)</button>
    </div>
  </div>
  <div class="lb-stage" id="lb-stage"><img id="lb-img" alt="" /></div>
  <div class="lb-cap" id="lb-cap"></div>
</div>

<script>
(() => {
  document.querySelectorAll('[data-impact-target]').forEach((link) => {
    link.addEventListener('click', () => {
      const target = document.getElementById(link.dataset.impactTarget);
      for (let el = target; el; el = el.parentElement) if (el.tagName === 'DETAILS') el.open = true;
      if (target) target.scrollIntoView({block:'nearest'});
    });
  });
  // Tabs
  const tabs = document.querySelectorAll('.tab');
  const panels = document.querySelectorAll('.panel');
  function activateTab(name) {
    tabs.forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    panels.forEach((p) => p.classList.toggle('active', p.id === 'panel-' + name));
  }
  tabs.forEach((t) => t.addEventListener('click', () => activateTab(t.dataset.tab)));

  // Copy SHA
  document.querySelectorAll('.copyable').forEach((el) => {
    el.addEventListener('click', () => {
      const v = el.dataset.copy;
      if (!v) return;
      navigator.clipboard?.writeText(v).then(() => {
        const old = el.textContent;
        el.textContent = '已复制';
        setTimeout(() => { el.textContent = old; }, 1000);
      }).catch(() => {});
    });
  });

  // AC filter & search
  let activeFilter = 'all';
  const acItems = Array.from(document.querySelectorAll('.ac-item'));
  const acSearch = document.getElementById('ac-search');
  function applyAcFilter() {
    const q = (acSearch?.value || '').trim().toLowerCase();
    acItems.forEach((el) => {
      const okFilter = activeFilter === 'all' || el.dataset.status === activeFilter;
      const okSearch = !q || (el.dataset.search || '').includes(q);
      el.style.display = okFilter && okSearch ? '' : 'none';
    });
  }
  document.querySelectorAll('[data-ac-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeFilter = btn.dataset.acFilter;
      document.querySelectorAll('[data-ac-filter]').forEach((b) => b.classList.toggle('active', b === btn));
      applyAcFilter();
    });
  });
  acSearch?.addEventListener('input', applyAcFilter);
  document.getElementById('ac-expand-all')?.addEventListener('click', () => acItems.forEach((d) => { if (d.style.display !== 'none') d.open = true; }));
  document.getElementById('ac-collapse-all')?.addEventListener('click', () => acItems.forEach((d) => { d.open = false; }));

  // Log search & expand/collapse
  const logItems = Array.from(document.querySelectorAll('.log-searchable'));
  const logSearch = document.getElementById('log-search');
  logSearch?.addEventListener('input', () => {
    const q = logSearch.value.trim().toLowerCase();
    logItems.forEach((el) => {
      el.style.display = !q || (el.dataset.search || '').includes(q) ? '' : 'none';
    });
  });
  document.getElementById('log-expand-all')?.addEventListener('click', () => logItems.forEach((d) => { if (d.style.display !== 'none') d.open = true; }));
  document.getElementById('log-collapse-all')?.addEventListener('click', () => logItems.forEach((d) => { d.open = false; }));

  // Lightbox
  const lbMeta = ${JSON.stringify(lightboxPayload)};
  const lb = document.getElementById('lightbox');
  const lbImg = document.getElementById('lb-img');
  const lbTitle = document.getElementById('lb-title');
  const lbCap = document.getElementById('lb-cap');
  const lbStage = document.getElementById('lb-stage');
  let lbIdx = -1;

  function findImgSrcById(id) {
    const host = document.querySelector('[data-lightbox="' + CSS.escape(id) + '"] img');
    return host ? host.getAttribute('src') : '';
  }
  function openLightbox(id) {
    const idx = lbMeta.findIndex((x) => x.id === id);
    if (idx < 0) return;
    lbIdx = idx;
    renderLightbox();
    lb.classList.add('open');
  }
  function renderLightbox() {
    const item = lbMeta[lbIdx];
    if (!item) return;
    lbImg.src = findImgSrcById(item.id);
    lbTitle.textContent = (lbIdx + 1) + ' / ' + lbMeta.length + ' · ' + item.title;
    lbCap.textContent = [item.caption, item.route].filter(Boolean).join(' · ');
    lbStage.classList.remove('actual');
  }
  document.querySelectorAll('[data-lightbox]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      openLightbox(el.dataset.lightbox);
    });
  });
  document.getElementById('lb-close')?.addEventListener('click', () => lb.classList.remove('open'));
  document.getElementById('lb-prev')?.addEventListener('click', () => { if (lbMeta.length) { lbIdx = (lbIdx - 1 + lbMeta.length) % lbMeta.length; renderLightbox(); } });
  document.getElementById('lb-next')?.addEventListener('click', () => { if (lbMeta.length) { lbIdx = (lbIdx + 1) % lbMeta.length; renderLightbox(); } });
  document.getElementById('lb-zoom')?.addEventListener('click', () => lbStage.classList.toggle('actual'));
  lb?.addEventListener('click', (e) => { if (e.target === lb || e.target === lbStage) lb.classList.remove('open'); });
  document.addEventListener('keydown', (e) => {
    if (!lb.classList.contains('open')) return;
    if (e.key === 'Escape') lb.classList.remove('open');
    else if (e.key === 'ArrowLeft') document.getElementById('lb-prev')?.click();
    else if (e.key === 'ArrowRight') document.getElementById('lb-next')?.click();
  });
})();
</script>
</body>
</html>`;

  const byteSize = Buffer.byteLength(html, 'utf8');
  return { html, byteSize, warnings, embeddedImages: screenshots.filter((s) => s.dataUri).length, totalScreenshots: screenshots.length };
}

const args = parseArgs(process.argv.slice(2));
const inputPath = path.resolve(args.input);
const outputPath = path.resolve(args.output);
const baseDir = path.dirname(inputPath);
const rawJson = JSON.parse(fs.readFileSync(inputPath, 'utf8'));

const result = buildHtml(rawJson, baseDir, args.maxBytes);
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, result.html, 'utf8');

console.log(JSON.stringify({
  ok: true,
  output: outputPath,
  byteSize: result.byteSize,
  sizeHuman: formatKB(result.byteSize),
  withinLimit: result.byteSize <= args.maxBytes,
  embeddedImages: result.embeddedImages,
  totalScreenshots: result.totalScreenshots,
  warnings: result.warnings,
}, null, 2));

if (result.byteSize > args.maxBytes) {
  console.error(`ERROR: Output size ${formatKB(result.byteSize)} exceeds budget ${formatKB(args.maxBytes)}`);
  process.exit(1);
}
