#!/usr/bin/env node
/**
 * build-delivery-report.mjs
 * Zero-dependency single-file interactive HTML delivery report builder.
 *
 * Design principles:
 * - Visual-first & summary-only overview + tabs: KPI summary, featured screenshots,
 *   interactive SVG impact graphs, compact 1-line rows across AC / Review / Logs
 * - All verbose text, full Plan, AC steps/evidence, review findings, logs & graph details
 *   live in a unified Right Slide-Over Detail Drawer (or collapsed <details>)
 * - Zero Base64 image duplication: each embedded image is stored once and hydrated by reference
 * - No hardcoded screenshot count limit: embeds all flow screenshots (optional --max-bytes cap)
 * - Pure-Node ZIP entry reader, sensitive filename blocklist, credential redaction
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { renderImpactGraphs } from './render-impact-graphs.mjs';
import { renderBlastRadius } from './render-blast-radius.mjs';

const DEFAULT_MAX_BYTES = 0; // 0 = no hard screenshot drop limit; pass --max-bytes to enforce a ceiling
const MAX_LOG_CHARS = 24_000;

const BLOCKED_FILENAME_RE = /(?:^|[\\/])(?:\.env(?:\.|$)|appsettings[^\\/]*\.json$|storage[-_]?state[^\\/]*\.json$|.*(?:secret|credential|cookie|private[-_]?key|id_rsa).*|\S+\.(?:pem|key|pfx|p12))$/i;

function parseArgs(argv) {
  const args = { input: null, output: null, maxBytes: DEFAULT_MAX_BYTES };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--input' || k === '-i') args.input = argv[++i];
    else if (k === '--output' || k === '-o') args.output = argv[++i];
    else if (k === '--max-bytes') args.maxBytes = Number(argv[++i]) || 0;
  }
  if (!args.input || !args.output) {
    console.error('Usage: node build-delivery-report.mjs --input <report-data.json> --output <report.html> [--max-bytes 0]');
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
    .replace(/\bafp_[A-Za-z0-9_-]+/g, '***')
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

function safeJsonForScript(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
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

function shortLocation(loc) {
  const s = String(loc || '').trim();
  if (!s) return '';
  const parts = s.replace(/\\/g, '/').split('/');
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : s;
}

// ---------- Pure-Node ZIP Central Directory Reader ----------
const zipCache = new Map();

function loadZipIndex(zipFilePath) {
  const resolved = path.resolve(zipFilePath);
  if (zipCache.has(resolved)) return zipCache.get(resolved);
  const buf = fs.readFileSync(resolved);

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
    return { dataUri: item.dataUri, bytes: Buffer.byteLength(item.dataUri, 'utf8'), rawBytes: Math.round(item.dataUri.length * 0.75) };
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
  const impactGraphCount = Array.isArray(data.impactGraphs) ? data.impactGraphs.length : 0;
  const enforceBudget = Number.isFinite(maxBytes) && maxBytes > 0;
  const imageBudget = enforceBudget ? Math.max(1024 * 1024, maxBytes - 900 * 1024) : Infinity;
  let usedImageBytes = 0;

  // 1. Resolve all screenshots (no count limit; only enforce budget when --max-bytes > 0)
  const screenshots = [];
  const screenshotMap = new Map();
  for (const raw of data.screenshots || []) {
    const id = raw.id || `shot-${screenshots.length + 1}`;
    let embedded = null;
    let skippedReason = null;
    try {
      const resolved = resolveBinaryAsset(raw, baseDir);
      if (resolved) {
        if (!enforceBudget || usedImageBytes + resolved.bytes <= imageBudget) {
          usedImageBytes += resolved.bytes;
          embedded = resolved;
        } else {
          skippedReason = `超出显式指定的体积上限（${formatKB(imageBudget)}），请查看原始附件`;
          warnings.push(`Screenshot "${raw.title || id}" omitted due to explicit --max-bytes budget`);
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
      caption: redactText(raw.caption || ''),
      route: raw.route || '',
      dataUri: embedded ? embedded.dataUri : null,
      rawBytes: embedded?.rawBytes || 0,
      attachmentUrl: safeUrl(raw.attachmentUrl),
      skippedReason,
    };
    screenshots.push(item);
    screenshotMap.set(id, item);
  }
  const embeddedShots = screenshots.filter((s) => s.dataUri);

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
  const acTotal = acList.length;
  const acPctPass = acTotal ? Math.round((acPass / acTotal) * 100) : 0;
  const acPctWarn = acTotal ? Math.round((acWarn / acTotal) * 100) : 0;
  const acPctFail = acTotal ? Math.max(0, 100 - acPctPass - acPctWarn) : 0;

  const prs = data.pullRequests || [];
  const findings = data.reviewFindings || [];
  const p01Count = findings.filter((f) => ['P0', 'P1'].includes(String(f.severity || '').toUpperCase())).length;
  const p2Count = findings.length - p01Count;

  // Map screenshot ID -> owning AC for test-flow presentation
  const shotToAc = new Map();
  acList.forEach((ac, idx) => {
    const acId = ac.id || `AC-${idx + 1}`;
    for (const sid of ac.screenshotIds || []) {
      if (!shotToAc.has(sid)) {
        shotToAc.set(sid, { acId, feature: ac.feature || '', qaStatus: ac.qaStatus || 'N/A', drawerId: `ac-${idx}` });
      }
    }
  });

  // Collector for inert <template id="tpl-..."> drawer payloads
  const drawerTemplates = [];
  function registerDrawer(id, bodyHtml) {
    drawerTemplates.push(`<template id="tpl-${escapeHtml(id)}">${bodyHtml}</template>`);
  }

  const renderList = (arr, emptyText) =>
    arr && arr.length
      ? `<ul class="clean-list">${arr.map((x) => `<li>${escapeHtml(redactText(x))}</li>`).join('')}</ul>`
      : `<div class="muted">${escapeHtml(emptyText)}</div>`;

  // 4. Header & Attention / Brief Drawer
  const prButtonsHtml = prs
    .map((pr) => {
      const url = safeUrl(pr.prUrl);
      const label = `${pr.repo || 'Repo'} ${pr.prLabel || 'PR'}`;
      return url
        ? `<a class="btn btn-primary btn-sm" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)} ↗</a>`
        : `<span class="badge badge-info">${escapeHtml(label)}</span>`;
    })
    .join('');

  const metaList = data.meta || [];
  const firstMeta = metaList[0];
  const attention = data.attentionBanner;
  const attentionItems = attention && Array.isArray(attention.items) ? attention.items.filter(Boolean) : [];
  const attentionLevel = statusClass(attention?.level || 'warn');

  registerDrawer(
    'brief',
    `<div class="drawer-section">
      <div class="drawer-kv-row">
        ${badge(data.verdict || 'PASS', data.verdict || 'PASS')}
        <span class="muted">生成时间：${escapeHtml(data.generatedAt || new Date().toISOString())}</span>
      </div>
      ${data.verdictNote ? `<p class="drawer-lead">${escapeHtml(redactText(data.verdictNote))}</p>` : ''}
      ${data.subtitle ? `<p class="drawer-text">${escapeHtml(redactText(data.subtitle))}</p>` : ''}
    </div>
    ${
      metaList.length
        ? `<div class="drawer-section">
            <h4 class="drawer-subh">交付元信息</h4>
            <div class="meta-row">${metaList.map((m) => `<span class="meta-chip"><strong>${escapeHtml(m.label)}</strong> ${escapeHtml(m.value)}</span>`).join('')}</div>
          </div>`
        : ''
    }
    ${
      attentionItems.length
        ? `<div class="drawer-section">
            <h4 class="drawer-subh">${escapeHtml(attention?.title || '待人工关注事项')} (${attentionItems.length})</h4>
            <div class="banner banner-${attentionLevel}" style="margin:0;">
              <ul>${attentionItems.map((it) => `<li>${escapeHtml(redactText(it))}</li>`).join('')}</ul>
            </div>
          </div>`
        : ''
    }`
  );

  const briefTriggerHtml = attentionItems.length
    ? `<button type="button" class="btn btn-sm btn-warn" data-drawer="brief" data-drawer-title="交付概况与待办提醒" data-drawer-tag="概况">⚠ 待处理 (${attentionItems.length})</button>`
    : `<button type="button" class="btn btn-sm" data-drawer="brief" data-drawer-title="交付概况" data-drawer-tag="概况">概况</button>`;

  const alertStripHtml = attentionItems.length
    ? `<div class="alert-strip alert-${attentionLevel}">
        <span class="alert-strip-badge">${escapeHtml(attention?.title || '待关注')}</span>
        <span class="alert-strip-text">${escapeHtml(redactText(attentionItems[0]))}${attentionItems.length > 1 ? `（共 ${attentionItems.length} 项）` : ''}</span>
        <button type="button" class="alert-strip-btn" data-drawer="brief" data-drawer-title="交付概况与待办提醒" data-drawer-tag="提醒">查看详情 →</button>
      </div>`
    : '';

  // 5. Overview: Test Verification Flow (stepper + representative process visuals, no screenshot count)
  const flowStepperHtml = acList.length
    ? `<div class="flow-stepper">${acList
        .map((ac, idx) => {
          const acId = ac.id || `AC-${idx + 1}`;
          const st = statusClass(ac.qaStatus);
          return `<button type="button" class="flow-node flow-node-${st}" data-drawer="ac-${idx}" data-drawer-group="ac" data-drawer-title="${escapeHtml(`${acId} · ${ac.feature || ''}`)}" data-drawer-tag="${escapeHtml(acId)}" title="${escapeHtml(ac.feature || acId)}">
            <span class="flow-step-num">${String(idx + 1).padStart(2, '0')}</span>
            <span class="flow-dot flow-dot-${st}"></span>
            <span class="flow-node-id mono">${escapeHtml(acId)}</span>
            <span class="flow-node-text">${escapeHtml(ac.feature || '')}</span>
          </button>`;
        })
        .join('<span class="flow-arrow" aria-hidden="true">→</span>')}</div>`
    : '';

  // Show representative visuals for every AC step on overview (no fixed count cap);
  // if no AC links screenshots, show all embedded flow visuals directly.
  const pickedFlowShots = [];
  const pickedIds = new Set();
  for (const ac of acList) {
    for (const sid of ac.screenshotIds || []) {
      const s = screenshotMap.get(sid);
      if (s && s.dataUri && !pickedIds.has(s.id)) {
        pickedIds.add(s.id);
        pickedFlowShots.push(s);
        break;
      }
    }
  }
  if (!pickedFlowShots.length) {
    for (const s of embeddedShots) {
      pickedIds.add(s.id);
      pickedFlowShots.push(s);
    }
  }

  const featuredShotsHtml =
    acList.length || pickedFlowShots.length
      ? `<div class="card">
          <div class="card-head">
            <div class="head-left">
              <h3>测试验证流程</h3>
              <span class="chip">${acTotal ? `覆盖 ${acTotal} 个验收环节` : '动态实测链路'}</span>
            </div>
            <button type="button" class="btn btn-sm" data-goto-tab="shots">查看完整测试流程 →</button>
          </div>
          ${flowStepperHtml}
          ${
            pickedFlowShots.length
              ? `<div class="featured-grid" style="${flowStepperHtml ? 'margin-top:12px;' : ''}">
                  ${pickedFlowShots
                    .map((s, i) => {
                      const owner = shotToAc.get(s.id);
                      const tagLabel = owner ? owner.acId : `Step ${String(i + 1).padStart(2, '0')}`;
                      return `<figure class="shot-tile" data-lightbox="${escapeHtml(s.id)}">
                        <div class="shot-img-wrap">
                          <span class="shot-step-tag mono">${escapeHtml(tagLabel)}</span>
                          <img data-shot-ref="${escapeHtml(s.id)}" alt="${escapeHtml(s.title)}" loading="lazy" />
                        </div>
                        <figcaption><span class="shot-tile-title">${escapeHtml(s.title)}</span><span class="shot-zoom-icon" aria-hidden="true">⤢</span></figcaption>
                      </figure>`;
                    })
                    .join('')}
                </div>`
              : ''
          }
        </div>`
      : '';

  // 6. Overview: Unified PR Drawer (keeps Overview ultra-clean; PR quick links are already in Topbar)
  registerDrawer(
    'prs',
    prs.length
      ? prs
          .map((pr) => {
            const url = safeUrl(pr.prUrl);
            return `<div class="drawer-section pr-drawer-item">
              <div class="drawer-kv-row" style="justify-content:space-between;">
                <strong>${escapeHtml(pr.repo || 'Repository')}</strong>
                <div class="drawer-kv-row">
                  ${badge(pr.status || 'OPEN', pr.status || 'OPEN')}
                  ${pr.ciStatus ? badge(`CI: ${pr.ciStatus}`, pr.ciStatus) : ''}
                  ${url ? `<a class="btn btn-primary btn-sm" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(pr.prLabel || '打开 PR')} ↗</a>` : ''}
                </div>
              </div>
              <div class="kv-grid" style="margin-top:8px;">
                <div><span class="kv-k">分支方向</span><div class="kv-v mono">${escapeHtml(pr.branch || '-')} → ${escapeHtml(pr.targetBranch || '-')}</div></div>
                <div><span class="kv-k">开发基线</span><div class="kv-v mono">${escapeHtml(pr.baseBranch || '-')}</div></div>
                <div><span class="kv-k">HEAD SHA</span><div class="kv-v mono"><span class="copyable" data-copy="${escapeHtml(pr.headSha || '')}" title="点击复制">${escapeHtml(pr.headSha || '-')}</span></div></div>
              </div>
              ${pr.conflictNote ? `<div class="pr-note" style="margin-top:8px;">${escapeHtml(redactText(pr.conflictNote))}</div>` : ''}
            </div>`;
          })
          .join('')
      : '<div class="muted">暂无关联 PR 记录。</div>'
  );

  // 7. Overview: Impact summary strip (paired with SVG Impact Graphs) + 3 compact bottom entry cards (Scope / Plan / PRs)
  const scope = data.scope || {};
  const scopeGoals = scope.goals || [];
  const scopeNonGoals = scope.nonGoals || [];
  const scopeFollowUps = scope.followUps || [];
  registerDrawer(
    'scope',
    `<div class="drawer-section"><h4 class="drawer-subh">核心目标 (${scopeGoals.length})</h4>${renderList(scopeGoals, '未填写')}</div>
     <div class="drawer-section"><h4 class="drawer-subh">明确非目标 / 范围外 (${scopeNonGoals.length})</h4>${renderList(scopeNonGoals, '无')}</div>
     ${scopeFollowUps.length ? `<div class="drawer-section"><h4 class="drawer-subh">后续建议 Follow-up / P2 (${scopeFollowUps.length})</h4>${renderList(scopeFollowUps, '无')}</div>` : ''}`
  );

  const impact = data.impact || {};
  const impactCols = [
    { key: '后端', title: '后端服务与 API', items: impact.backend || [], empty: '无后端改动' },
    { key: 'DB', title: '数据库与迁移', items: impact.database || [], empty: '无数据库结构改动' },
    { key: '前端', title: '前端页面与交互入口', items: impact.frontend || [], empty: '无前端改动' },
    { key: '相邻', title: '相邻模块与回归面', items: impact.adjacent || [], empty: '无额外相邻模块影响' },
  ];
  const impactTotalCount = impactCols.reduce((sum, c) => sum + c.items.length, 0);
  const impactPreviewItems = impactCols.flatMap((c) => c.items.slice(0, 1).map((txt) => `[${c.key}] ${txt}`)).slice(0, 2);
  registerDrawer(
    'impact',
    impactCols
      .map(
        (c) => `<div class="drawer-section"><h4 class="drawer-subh">${escapeHtml(c.title)} (${c.items.length})</h4>${renderList(c.items, c.empty)}</div>`
      )
      .join('')
  );

  const impactGraphsList = Array.isArray(data.impactGraphs) ? data.impactGraphs : [];
  const graphFilterBarHtml =
    impactGraphsList.length > 1
      ? `<div class="filter-group" style="margin-bottom:12px;">
          <button type="button" class="pill active" data-graph-filter="all">全部图谱</button>
          ${impactGraphsList
            .map(
              (g, i) => `<button type="button" class="pill" data-graph-filter="${escapeHtml(g.kind)}-${i}" data-graph-kind="${escapeHtml(g.kind)}">${g.kind === 'backend' ? '后端 API 调用链' : '前端页面使用链'}</button>`
            )
            .join('')}
        </div>`
      : '';

  registerDrawer(
    'impact-graphs',
    `${graphFilterBarHtml}<div class="impact-graphs-drawer-wrap">${impactGraphsHtml}</div>`
  );

  const acIndexById = new Map();
  acList.forEach((ac, idx) => {
    acIndexById.set(ac.id || `AC-${idx + 1}`, idx);
  });

  const blast = renderBlastRadius(data.blastRadius, data, {
    hasImpactGraphs: impactGraphsList.length > 0,
    acIndexById,
  });
  for (const t of blast.templates) registerDrawer(t.id, t.html);
  const impactHeroHtml = blast.sectionHtml;

  const plan = data.plan || {};
  const planBullets = plan.summaryBullets || [];
  const planFullClean = plan.fullText ? redactText(plan.fullText) : '';
  registerDrawer(
    'plan',
    `<div class="drawer-section"><h4 class="drawer-subh">核心实施要点 (${planBullets.length})</h4>${renderList(planBullets, '暂无摘要条目')}</div>
     ${
       planFullClean
         ? `<div class="drawer-section">
              <div class="drawer-subh-row">
                <h4 class="drawer-subh" style="margin:0;">完整实施方案原文</h4>
                <button type="button" class="btn btn-sm copy-block-btn">复制全文</button>
              </div>
              <pre class="code-block code-block-tall">${escapeHtml(planFullClean)}</pre>
            </div>`
         : ''
     }`
  );

  function renderPreviewBullets(items, fallback) {
    const sliced = (items || []).filter(Boolean).slice(0, 2);
    if (!sliced.length) return `<div class="muted preview-empty">${escapeHtml(fallback)}</div>`;
    return `<ul class="preview-list">${sliced.map((x) => `<li>${escapeHtml(redactText(x))}</li>`).join('')}</ul>`;
  }

  const prPreviewItems = prs.map((pr) => `${pr.repo || 'Repo'} · ${pr.branch || '-'} → ${pr.targetBranch || '-'}${pr.conflictNote ? '（有冲突）' : ''}`);
  const prConflictCount = prs.filter((p) => p.conflictNote).length;

  const summaryCardsHtml = `<div class="summary-cards-grid">
    <div class="summary-card" data-drawer="scope" data-drawer-title="需求目标与范围边界（Scope Lock）" data-drawer-tag="Scope">
      <div class="summary-card-head">
        <h4>需求范围</h4>
        <span class="link-btn">详情 →</span>
      </div>
      <div class="summary-chips">
        <span class="chip">目标 ${scopeGoals.length}</span>
        <span class="chip">非目标 ${scopeNonGoals.length}</span>
        ${scopeFollowUps.length ? `<span class="chip">后续 ${scopeFollowUps.length}</span>` : ''}
      </div>
      ${renderPreviewBullets(scopeGoals, '未填写范围目标')}
    </div>
    <div class="summary-card" data-drawer="plan" data-drawer-title="实施方案（Plan）" data-drawer-tag="Plan">
      <div class="summary-card-head">
        <h4>实施方案</h4>
        <span class="link-btn">${planFullClean ? '完整 Plan →' : '详情 →'}</span>
      </div>
      <div class="summary-chips">
        <span class="chip">要点 ${planBullets.length}</span>
        ${planFullClean ? '<span class="chip">含完整方案</span>' : ''}
      </div>
      ${renderPreviewBullets(planBullets, '暂无 Plan 摘要')}
    </div>
    <div class="summary-card" data-drawer="prs" data-drawer-title="代码仓库与 Pull Requests" data-drawer-tag="PR">
      <div class="summary-card-head">
        <h4>仓库与 PR</h4>
        <span class="link-btn">详情 →</span>
      </div>
      <div class="summary-chips">
        <span class="chip">${prs.length} 个 PR</span>
        ${prConflictCount ? `<span class="badge badge-warn">冲突 ${prConflictCount}</span>` : ''}
      </div>
      ${renderPreviewBullets(prPreviewItems, '无关联 PR')}
    </div>
  </div>`;

  // 8. Tab 2: AC Matrix (compact 1-line rows + inline mini thumbnails + slide-over detail drawer)
  const acRowsHtml = acList
    .map((ac, idx) => {
      const acId = ac.id || `AC-${idx + 1}`;
      const drawerId = `ac-${idx}`;
      const linkedShots = (ac.screenshotIds || []).map((sid) => screenshotMap.get(sid)).filter(Boolean);
      const qClass = statusClass(ac.qaStatus);
      const searchText = [acId, ac.feature, ac.entry, ac.preconditions, ac.expected, ac.actual, ac.qaStatus]
        .join(' ')
        .toLowerCase();

      const inlineThumbs = linkedShots
        .filter((s) => s.dataUri)
        .map(
          (s) => `<button type="button" class="row-thumb" data-lightbox="${escapeHtml(s.id)}" title="点击放大：${escapeHtml(s.title)}"><img data-shot-ref="${escapeHtml(s.id)}" alt="${escapeHtml(s.title)}" loading="lazy" /></button>`
        )
        .join('');

      const drawerShotsHtml = linkedShots.length
        ? `<div class="drawer-section">
            <h4 class="drawer-subh">验证过程画面 (${linkedShots.length})</h4>
            <div class="drawer-shot-grid">${linkedShots
              .map((s) =>
                s.dataUri
                  ? `<figure class="shot-tile" data-lightbox="${escapeHtml(s.id)}">
                      <div class="shot-img-wrap"><img data-shot-ref="${escapeHtml(s.id)}" alt="${escapeHtml(s.title)}" /></div>
                      <figcaption><span class="shot-tile-title">${escapeHtml(s.title)}</span><span class="shot-zoom-icon" aria-hidden="true">⤢</span></figcaption>
                    </figure>`
                  : `<div class="muted">画面未内嵌：${escapeHtml(s.title)}（${escapeHtml(s.skippedReason || '')}）</div>`
              )
              .join('')}</div>
          </div>`
        : '';

      const acAttachUrl = safeUrl(ac.attachmentUrl);
      registerDrawer(
        drawerId,
        `<div class="drawer-section">
          <div class="drawer-kv-row">
            ${ac.reviewStatus ? badge(`审查: ${ac.reviewStatus}`, ac.reviewStatus) : ''}
            ${badge(`动态 QA: ${ac.qaStatus || 'N/A'}`, ac.qaStatus || 'N/A')}
            ${acAttachUrl ? `<a class="link" href="${escapeHtml(acAttachUrl)}" target="_blank" rel="noopener noreferrer">原始证据附件 ↗</a>` : ''}
          </div>
          ${ac.entry ? `<div class="drawer-entry-box"><span class="kv-k">验证入口</span><code class="mono copyable" data-copy="${escapeHtml(ac.entry)}" title="点击复制">${escapeHtml(ac.entry)}</code></div>` : ''}
          <div class="kv-grid" style="margin-top:12px;">
            ${ac.preconditions ? `<div><span class="kv-k">前置条件</span><div class="kv-v">${escapeHtml(redactText(ac.preconditions))}</div></div>` : ''}
            ${ac.steps ? `<div><span class="kv-k">执行操作</span><div class="kv-v">${escapeHtml(redactText(ac.steps))}</div></div>` : ''}
            ${ac.expected ? `<div><span class="kv-k">预期结果</span><div class="kv-v">${escapeHtml(redactText(ac.expected))}</div></div>` : ''}
            ${ac.actual ? `<div><span class="kv-k">实际观察</span><div class="kv-v">${escapeHtml(redactText(ac.actual))}</div></div>` : ''}
          </div>
        </div>
        ${drawerShotsHtml}
        ${
          ac.evidenceSnippet
            ? `<div class="drawer-section">
                <div class="drawer-subh-row">
                  <h4 class="drawer-subh" style="margin:0;">API / DB 证据摘要</h4>
                  <button type="button" class="btn btn-sm copy-block-btn">复制</button>
                </div>
                <pre class="code-block">${escapeHtml(redactText(ac.evidenceSnippet))}</pre>
              </div>`
            : ''
        }`
      );

      return `<div class="list-row ac-row" data-status="${escapeHtml(qClass)}" data-search="${escapeHtml(searchText)}" data-drawer="${drawerId}" data-drawer-group="ac" data-drawer-title="${escapeHtml(`${acId} · ${ac.feature || ''}`)}" data-drawer-tag="${escapeHtml(acId)}">
        <span class="row-id mono">${escapeHtml(acId)}</span>
        <span class="row-title" title="${escapeHtml(ac.feature || '')}">${escapeHtml(ac.feature || '')}</span>
        <span class="row-right">
          ${inlineThumbs ? `<span class="row-thumbs">${inlineThumbs}</span>` : ''}
          ${ac.reviewStatus ? badge(`审:${ac.reviewStatus}`, ac.reviewStatus) : ''}
          ${badge(`测:${ac.qaStatus || 'N/A'}`, ac.qaStatus || 'N/A')}
          <span class="row-chevron">详情 →</span>
        </span>
      </div>`;
    })
    .join('');

  // 9. Tab 3: Test Flow Timeline & Visuals (canonical single copy of Base64 src per image, zero screenshot counting)
  const canonicalRendered = new Set();
  function renderCanonicalShotTile(s, stepBadge) {
    if (!s.dataUri) {
      return `<div class="shot-tile shot-missing">
        <div class="shot-tile-title">${escapeHtml(s.title)}</div>
        <div class="muted" style="font-size:12px;margin-top:4px;">${escapeHtml(s.skippedReason || '无图像数据')}</div>
        ${s.attachmentUrl ? `<a class="link" style="font-size:12px;margin-top:6px;display:inline-block;" href="${escapeHtml(s.attachmentUrl)}" target="_blank" rel="noopener noreferrer">打开原附件 ↗</a>` : ''}
      </div>`;
    }
    const isCanonical = !canonicalRendered.has(s.id);
    if (isCanonical) canonicalRendered.add(s.id);
    const imgTag = isCanonical
      ? `<img data-shot-id="${escapeHtml(s.id)}" src="${s.dataUri}" alt="${escapeHtml(s.title)}" loading="lazy" />`
      : `<img data-shot-ref="${escapeHtml(s.id)}" alt="${escapeHtml(s.title)}" loading="lazy" />`;
    return `<figure class="shot-tile" data-lightbox="${escapeHtml(s.id)}">
      <div class="shot-img-wrap">
        ${stepBadge ? `<span class="shot-step-tag mono">${escapeHtml(stepBadge)}</span>` : ''}
        ${imgTag}
      </div>
      <figcaption>
        <span class="shot-tile-title" title="${escapeHtml(s.title)}">${escapeHtml(s.title)}</span>
        <span class="shot-zoom-icon" aria-hidden="true">⤢</span>
      </figcaption>
    </figure>`;
  }

  const flowTimelineCards = acList
    .map((ac, idx) => {
      const acId = ac.id || `AC-${idx + 1}`;
      const linked = (ac.screenshotIds || []).map((sid) => screenshotMap.get(sid)).filter(Boolean);
      const stepNum = String(idx + 1).padStart(2, '0');
      const st = statusClass(ac.qaStatus);
      return `<div class="flow-stage">
        <div class="flow-stage-head">
          <div class="head-left">
            <span class="flow-stage-num flow-stage-num-${st}">${stepNum}</span>
            <span class="row-id mono" style="min-width:auto;">${escapeHtml(acId)}</span>
            <h3 class="flow-stage-title">${escapeHtml(ac.feature || '')}</h3>
            ${badge(ac.qaStatus || 'N/A', ac.qaStatus || 'N/A')}
          </div>
          <button type="button" class="btn btn-sm" data-drawer="ac-${idx}" data-drawer-group="ac" data-drawer-title="${escapeHtml(`${acId} · ${ac.feature || ''}`)}" data-drawer-tag="${escapeHtml(acId)}">步骤与证据详情 →</button>
        </div>
        ${
          linked.length
            ? `<div class="gallery-grid" style="margin-top:10px;">${linked.map((s, si) => renderCanonicalShotTile(s, `${stepNum}.${si + 1}`)).join('')}</div>`
            : `<div class="muted flow-stage-note">${escapeHtml(redactText(ac.actual || ac.steps || '该环节通过 API / 静态或边界核验完成，点击右侧查看详情。'))}</div>`
        }
      </div>`;
    })
    .join('');

  // Remaining shots not referenced by any AC, grouped by scene/group
  const unlinkedOrder = [];
  const unlinkedGroups = new Map();
  for (const s of screenshots) {
    if (canonicalRendered.has(s.id)) continue;
    if (!unlinkedGroups.has(s.group)) {
      unlinkedGroups.set(s.group, []);
      unlinkedOrder.push(s.group);
    }
    unlinkedGroups.get(s.group).push(s);
  }
  const extraFlowGroupsHtml = unlinkedOrder
    .map((g, gi) => {
      const cards = unlinkedGroups
        .get(g)
        .map((s, si) => renderCanonicalShotTile(s, `${String(acList.length + gi + 1).padStart(2, '0')}.${si + 1}`))
        .join('');
      return `<div class="card">
        <div class="card-head">
          <div class="head-left"><h3>${acList.length ? `补充验证场景 · ${escapeHtml(g)}` : escapeHtml(g)}</h3></div>
          <span class="muted" style="font-size:12px;">点击画面放大查看流程细节</span>
        </div>
        <div class="gallery-grid">${cards}</div>
      </div>`;
    })
    .join('');

  const galleryHtml =
    flowTimelineCards || extraFlowGroupsHtml
      ? `${flowTimelineCards ? `<div class="card"><div class="card-head"><div class="head-left"><h3>端到端测试验证链路</h3><span class="chip">${acTotal} 个验收步骤</span></div><span class="muted" style="font-size:12px;">按执行顺序呈现各环节画面，点击画面放大、点右侧看步骤明细</span></div><div class="flow-timeline">${flowTimelineCards}</div></div>` : ''}${extraFlowGroupsHtml}`
      : `<div class="card"><div class="muted">本次交付未附带可视化测试流程画面（例如纯后端变更）。</div></div>`;

  // 10. Tab 4: Review findings & logs (compact 1-line rows -> Right Slide-Over Drawer)
  const findingsRowsHtml = findings
    .map((f, idx) => {
      const drawerId = `finding-${idx}`;
      const locShort = shortLocation(f.location);
      const searchText = `${f.severity || ''} ${f.status || ''} ${f.title || ''} ${f.location || ''} ${f.detail || ''}`.toLowerCase();
      registerDrawer(
        drawerId,
        `<div class="drawer-section">
          <div class="drawer-kv-row">
            ${badge(f.severity || 'P2', f.severity || 'P2')}
            ${f.status ? badge(f.status, f.status) : ''}
          </div>
          ${f.location ? `<div class="drawer-entry-box"><span class="kv-k">代码位置</span><code class="mono copyable" data-copy="${escapeHtml(f.location)}" title="点击复制">${escapeHtml(f.location)}</code></div>` : ''}
          <div class="drawer-body-text">${escapeHtml(redactText(f.detail || '无补充说明'))}</div>
        </div>`
      );
      return `<div class="list-row log-row" data-log-kind="finding" data-search="${escapeHtml(searchText)}" data-drawer="${drawerId}" data-drawer-group="logs" data-drawer-title="${escapeHtml(f.title || '审查发现')}" data-drawer-tag="审查 ${escapeHtml(f.severity || 'P2')}">
        <span class="row-left-tags">
          ${badge(f.severity || 'P2', f.severity || 'P2')}
          ${f.status ? badge(f.status, f.status) : ''}
        </span>
        <span class="row-title" title="${escapeHtml(f.title || '')}">${escapeHtml(f.title || '')}</span>
        <span class="row-right">
          ${locShort ? `<code class="mono muted row-loc">${escapeHtml(locShort)}</code>` : ''}
          <span class="row-chevron">详情 →</span>
        </span>
      </div>`;
    })
    .join('');

  const logsRowsHtml = logs
    .map((l, idx) => {
      const drawerId = `log-${idx}`;
      const searchText = `${l.category} ${l.title} ${l.summary} ${l.text.slice(0, 4000)}`.toLowerCase();
      registerDrawer(
        drawerId,
        `<div class="drawer-section">
          <div class="drawer-kv-row">
            ${badge(l.status, l.status)}
            <span class="chip">${escapeHtml(l.category)}</span>
            ${l.truncated ? '<span class="badge badge-warn">超长已首尾裁剪</span>' : ''}
            ${l.attachmentUrl ? `<a class="link" href="${escapeHtml(l.attachmentUrl)}" target="_blank" rel="noopener noreferrer">查看完整原始附件 ↗</a>` : ''}
          </div>
          ${l.summary ? `<p class="drawer-lead">${escapeHtml(l.summary)}</p>` : ''}
        </div>
        <div class="drawer-section">
          <div class="drawer-subh-row">
            <h4 class="drawer-subh" style="margin:0;">脱敏日志内容</h4>
            ${l.text ? '<button type="button" class="btn btn-sm copy-block-btn">复制日志</button>' : ''}
          </div>
          ${l.text ? `<pre class="code-block code-block-tall">${escapeHtml(l.text)}</pre>` : '<div class="muted">无内联日志正文</div>'}
        </div>`
      );
      return `<div class="list-row log-row" data-log-kind="log" data-search="${escapeHtml(searchText)}" data-drawer="${drawerId}" data-drawer-group="logs" data-drawer-title="${escapeHtml(l.title)}" data-drawer-tag="${escapeHtml(l.category)}">
        <span class="row-left-tags">
          ${badge(l.status, l.status)}
          <span class="chip">${escapeHtml(l.category)}</span>
        </span>
        <span class="row-title" title="${escapeHtml(l.title)}">${escapeHtml(l.title)}</span>
        <span class="row-right">
          <span class="row-chevron">详情 →</span>
        </span>
      </div>`;
    })
    .join('');

  // Lightbox metadata (no screenshot counting or file-size clutter)
  const lightboxPayload = embeddedShots.map((s) => {
    const owner = shotToAc.get(s.id);
    return {
      id: s.id,
      stepLabel: owner ? owner.acId : s.group,
      title: s.title,
      caption: s.caption,
      route: s.route,
      attachmentUrl: s.attachmentUrl,
    };
  });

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
html,body{margin:0;padding:0;background:var(--bg);color:var(--text);font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}
body.overlay-open{overflow:hidden}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px}
.muted{color:var(--muted)}
a.link{color:var(--accent);text-decoration:none;font-weight:500;font-size:13px}
a.link:hover{text-decoration:underline}

/* Slim Sticky Topbar */
.topbar{position:sticky;top:0;z-index:30;background:rgba(255,255,255,.95);backdrop-filter:blur(8px);border-bottom:1px solid var(--border)}
.topbar-inner{max-width:1240px;margin:0 auto;padding:10px 20px 0}
.header-row{display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap}
.title-line{display:flex;align-items:center;gap:8px;min-width:0;flex:1}
h1{margin:0;font-size:17px;font-weight:700;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.header-actions{display:flex;gap:6px;flex-wrap:wrap;align-items:center;flex-shrink:0}
.btn{display:inline-flex;align-items:center;gap:5px;padding:6px 11px;border-radius:7px;font-size:12.5px;font-weight:600;border:1px solid var(--border);background:var(--surface);color:var(--text);text-decoration:none;cursor:pointer;transition:.15s;line-height:1.2}
.btn:hover:not(:disabled){background:var(--subtle)}
.btn:disabled{opacity:.42;cursor:not-allowed}
.btn-sm{padding:5px 10px;font-size:12px}
.btn-primary{background:var(--accent);border-color:var(--accent);color:#fff}
.btn-primary:hover{background:#1d4ed8}
.btn-warn{background:var(--warn-bg);border-color:var(--warn-bd);color:var(--warn)}
.btn-warn:hover{background:#fef3c7}
.link-btn{appearance:none;border:0;background:transparent;color:var(--accent);font-size:12.5px;font-weight:600;cursor:pointer;padding:2px 4px;border-radius:5px}
.link-btn:hover{background:var(--accent-bg)}

.tabs{display:flex;gap:4px;margin-top:6px;overflow-x:auto}
.tab{appearance:none;border:0;background:transparent;padding:8px 13px;font-size:13px;font-weight:600;color:var(--muted);cursor:pointer;border-bottom:2px solid transparent;display:inline-flex;align-items:center;gap:6px;white-space:nowrap}
.tab:hover{color:var(--text)}
.tab.active{color:var(--accent);border-bottom-color:var(--accent)}
.tab-count{background:var(--subtle);color:var(--text-2);border-radius:999px;padding:1px 7px;font-size:11px;font-weight:600}
.tab.active .tab-count{background:var(--accent-bg);color:var(--accent)}

.container{max-width:1240px;margin:0 auto;padding:14px 20px 48px}
.panel{display:none}
.panel.active{display:block}

/* Compact 1-line Alert Strip */
.alert-strip{display:flex;align-items:center;gap:10px;padding:8px 12px;border-radius:8px;border:1px solid var(--border);margin-bottom:14px;font-size:12.5px}
.alert-warn{background:var(--warn-bg);border-color:var(--warn-bd);color:#78350f}
.alert-err{background:var(--err-bg);border-color:var(--err-bd);color:#7f1d1d}
.alert-ok{background:var(--ok-bg);border-color:var(--ok-bd);color:#065f46}
.alert-info{background:var(--accent-bg);border-color:var(--accent-bd);color:#1e3a8a}
.alert-strip-badge{font-weight:700;white-space:nowrap;flex-shrink:0}
.alert-strip-text{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.alert-strip-btn{appearance:none;border:0;background:rgba(255,255,255,.72);color:inherit;font-weight:600;font-size:12px;padding:3px 9px;border-radius:6px;cursor:pointer;white-space:nowrap;flex-shrink:0}
.alert-strip-btn:hover{background:#fff}

/* Clickable KPI Cards */
.kpi-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:14px}
@media (max-width:860px){.kpi-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
.kpi{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:12px 14px;box-shadow:var(--shadow);cursor:pointer;transition:border-color .15s,transform .12s;text-align:left}
.kpi:hover{border-color:#93c5fd;transform:translateY(-1px)}
.kpi-top{display:flex;align-items:center;justify-content:space-between;gap:6px}
.kpi-label{font-size:11.5px;color:var(--muted);font-weight:600}
.kpi-arrow{font-size:11.5px;color:var(--muted)}
.kpi-val{font-size:20px;font-weight:700;margin:3px 0 2px;letter-spacing:-.02em}
.kpi-sub{font-size:12px;color:var(--text-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mini-bar{display:flex;height:5px;border-radius:999px;overflow:hidden;background:var(--subtle);margin-top:6px;gap:1px}
.mini-bar .seg-ok{background:var(--ok)}.mini-bar .seg-warn{background:#d97706}.mini-bar .seg-err{background:var(--err)}

/* Cards & Grids */
.card{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:14px 16px;margin-bottom:14px;box-shadow:var(--shadow)}
.card-compact{padding:10px 14px}
.card-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;flex-wrap:wrap}
.head-left,.impact-head-left{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.card-head h3{margin:0;font-size:14.5px;font-weight:700}

/* Visual Shot Tiles & Test Flow Timeline */
.flow-stepper{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.flow-node{display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg);color:var(--text);font-size:12.5px;cursor:pointer;max-width:340px;transition:border-color .14s,background .14s}
.flow-node:hover{border-color:#93c5fd;background:var(--accent-bg)}
.flow-step-num{font-size:11px;font-weight:700;color:var(--muted)}
.flow-dot{width:7px;height:7px;border-radius:999px;flex-shrink:0}
.flow-dot-ok{background:var(--ok)}.flow-dot-warn{background:#d97706}.flow-dot-err{background:var(--err)}.flow-dot-info{background:var(--accent)}
.flow-node-id{font-weight:700;color:var(--accent);flex-shrink:0}
.flow-node-text{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--text-2)}
.flow-arrow{color:var(--muted);font-size:12px;font-weight:600}
.flow-timeline{display:flex;flex-direction:column;gap:14px}
.flow-stage{border:1px solid var(--border);border-radius:9px;padding:12px 14px;background:var(--bg)}
.flow-stage-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.flow-stage-num{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:999px;font-size:11.5px;font-weight:700;flex-shrink:0}
.flow-stage-num-ok{background:var(--ok-bg);color:var(--ok);border:1px solid var(--ok-bd)}
.flow-stage-num-warn{background:var(--warn-bg);color:var(--warn);border:1px solid var(--warn-bd)}
.flow-stage-num-err{background:var(--err-bg);color:var(--err);border:1px solid var(--err-bd)}
.flow-stage-num-info{background:var(--accent-bg);color:var(--accent);border:1px solid var(--accent-bd)}
.flow-stage-title{margin:0;font-size:14px;font-weight:700;color:var(--text)}
.flow-stage-note{font-size:12.5px;margin-top:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* Blast Radius Radar + Business Modules + Core Evidence Hero */
.blast-card{padding:14px 16px}
.mod-section{margin-bottom:12px;padding-bottom:12px;border-bottom:1px solid var(--border)}
.mod-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:8px}
.mod-card{display:flex;flex-direction:column;gap:6px;width:100%;text-align:left;padding:9px 11px;border:1px solid var(--border);border-radius:8px;background:var(--bg);cursor:pointer;transition:border-color .14s,background .14s,transform .12s;color:var(--text)}
.mod-card:hover{border-color:#93c5fd;background:#f8fbff;transform:translateY(-1px)}
.mod-card-top{display:flex;align-items:center;gap:7px;width:100%}
.mod-dot{width:8px;height:8px;border-radius:999px;flex-shrink:0}
.mod-dot-ok{background:var(--ok)}.mod-dot-warn{background:#d97706}.mod-dot-err{background:var(--err)}
.mod-path{flex:1;min-width:0;font-size:13px;font-weight:700;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mod-card-tags{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.mod-impact{font-size:12px;color:var(--text-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.blast-grid{display:grid;grid-template-columns:minmax(360px,49%) 1fr;gap:16px;align-items:center}
@media (max-width:920px){.blast-grid{grid-template-columns:1fr}}
.blast-radar-col{display:flex;flex-direction:column;align-items:center;justify-content:center;background:var(--bg);border:1px solid var(--border);border-radius:9px;padding:10px 8px 9px}
.radar-svg{width:100%;max-width:520px;height:auto;display:block}
.radar-axis-group{cursor:pointer}
.radar-axis-group:hover .radar-dot{r:6.8}
.radar-axis-group:hover .radar-label{fill:var(--accent)}
.radar-legend{display:flex;align-items:center;justify-content:center;gap:10px;flex-wrap:wrap;font-size:11.5px;color:var(--text-2);margin-top:4px}
.rleg-dot{display:inline-block;width:8px;height:8px;border-radius:999px;margin-right:4px;vertical-align:middle}
.rleg-ok{background:var(--ok)}.rleg-warn{background:#d97706}.rleg-err{background:var(--err)}
.blast-facts-col{display:flex;flex-direction:column;gap:10px;min-width:0}
.blast-what{font-size:13px;color:var(--text-2);background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:8px 11px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.blast-subhead{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;font-weight:700;color:var(--muted);flex-wrap:wrap}
.sf-list{display:flex;flex-direction:column;gap:6px}
.sf-row{display:flex;align-items:center;gap:8px;width:100%;text-align:left;padding:8px 10px;border:1px solid var(--border);border-radius:8px;background:var(--surface);cursor:pointer;transition:border-color .14s,background .14s}
.sf-row:hover{border-color:#93c5fd;background:#f8fbff}
.sf-claim{flex:1;min-width:0;font-size:13px;font-weight:600;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.blast-pills{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
@media (max-width:560px){.blast-pills{grid-template-columns:1fr}}
.blast-pill{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:8px 10px;border:1px solid var(--border);border-radius:8px;background:var(--bg);cursor:pointer;transition:border-color .14s,background .14s;color:var(--text)}
.blast-pill:hover{border-color:#93c5fd;background:var(--accent-bg)}
.blast-pill-err{background:var(--err-bg);border-color:var(--err-bd)}
.blast-pill-k{font-size:12px;color:var(--muted);font-weight:600}
.blast-pill-v{font-size:13px;font-weight:700;margin-left:auto}
.drawer-back-bar{margin-bottom:12px;padding-bottom:10px;border-bottom:1px solid var(--border)}
.pr-drawer-item{padding-bottom:14px;border-bottom:1px solid var(--border)}
.pr-drawer-item:last-child{border-bottom:0;padding-bottom:0}
.featured-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px}
.gallery-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:12px}
.drawer-shot-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px}
.shot-tile{margin:0;border:1px solid var(--border);border-radius:8px;overflow:hidden;background:var(--bg);cursor:zoom-in;transition:transform .12s,box-shadow .12s,border-color .12s}
.shot-tile:hover{transform:translateY(-1px);box-shadow:0 4px 12px rgba(15,23,42,.08);border-color:#93c5fd}
.shot-tile:hover .shot-zoom-icon{color:var(--accent)}
.shot-missing{cursor:default;padding:12px}
.shot-img-wrap{position:relative;background:#e2e8f0;aspect-ratio:16/10;overflow:hidden}
.shot-step-tag{position:absolute;top:7px;left:7px;background:rgba(15,23,42,.74);color:#f8fafc;padding:2px 7px;border-radius:5px;font-size:11px;font-weight:600;backdrop-filter:blur(4px)}
.shot-img-wrap img{width:100%;height:100%;object-fit:cover;display:block}
.shot-tile figcaption{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:7px 10px;background:var(--surface);border-top:1px solid var(--border)}
.shot-tile-title{font-weight:600;font-size:12.5px;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.shot-zoom-icon{color:var(--muted);font-size:12px;flex-shrink:0}

/* Impact Graphs */
.impact-empty-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:13px}
.impact-head-actions{display:flex;gap:6px;flex-wrap:wrap}
.impact-summary{margin:0 0 8px;font-size:12.5px;color:var(--text-2)}
.impact-gaps{margin:0 0 8px;border:1px solid var(--warn-bd);background:var(--warn-bg);border-radius:7px;padding:6px 10px;font-size:12.5px;color:#78350f}
.impact-gaps>summary{cursor:pointer;display:flex;align-items:center;gap:8px;list-style:none}
.impact-gaps>summary::-webkit-details-marker{display:none}
.impact-gaps-body{margin-top:6px;padding-top:6px;border-top:1px solid var(--warn-bd)}
.impact-svg-wrap{overflow:auto;max-height:340px;border:1px solid var(--border);border-radius:8px;background:#f8fafc}
.impact-svg-node{cursor:pointer}
.impact-svg-node:hover rect{stroke-width:2.4;filter:drop-shadow(0 2px 4px rgba(37,99,235,.15))}
.impact-legend{display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:11.5px;color:var(--muted);margin-top:7px}
.legend-dot{display:inline-block;width:10px;height:10px;border-radius:3px;vertical-align:middle;margin-right:-4px}
.legend-changed{background:#fffbeb;border:1.5px solid #b45309}
.legend-ref{background:#eff6ff;border:1.5px solid #2563eb}
.legend-dash{display:inline-block;width:14px;height:0;border-top:2px dashed #b45309;vertical-align:middle;margin-right:-4px}
.impact-folds{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:8px;margin-top:10px}
.impact-fold{margin-bottom:0 !important}
.table-wrap{overflow:auto}
.impact-table{width:100%;border-collapse:collapse;font-size:12.5px}
.impact-table th,.impact-table td{border:1px solid var(--border);padding:7px 9px;text-align:left;vertical-align:top}
.impact-table th{background:var(--subtle);font-weight:600;white-space:nowrap}

/* Compact PR Strip */
.pr-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:10px}
.pr-card{background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:10px 12px}
.pr-card-head{display:flex;justify-content:space-between;gap:8px;align-items:flex-start}
.pr-title-col{min-width:0;flex:1}
.pr-repo{font-weight:700;font-size:13.5px}
.pr-branch{color:var(--text-2);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pr-badges{display:flex;gap:5px;flex-wrap:wrap;flex-shrink:0}
.pr-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:8px;padding-top:7px;border-top:1px solid var(--border);font-size:12px}
.pr-foot-actions{display:flex;align-items:center;gap:10px}
.pr-note{padding:8px 10px;border-radius:6px;background:var(--warn-bg);border:1px solid var(--warn-bd);color:#78350f;font-size:12.5px}

/* 3 Summary Entry Cards (Scope / Impact / Plan) */
.summary-cards-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-bottom:14px}
@media (max-width:860px){.summary-cards-grid{grid-template-columns:1fr}}
.summary-card{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:12px 14px;box-shadow:var(--shadow);cursor:pointer;transition:border-color .15s,transform .12s;display:flex;flex-direction:column;gap:7px}
.summary-card:hover{border-color:#93c5fd;transform:translateY(-1px)}
.summary-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.summary-card-head h4{margin:0;font-size:13.5px;font-weight:700}
.summary-chips{display:flex;gap:5px;flex-wrap:wrap}
.preview-list{margin:0;padding-left:16px;color:var(--text-2);font-size:12.5px}
.preview-list li{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin:2px 0}
.preview-empty{font-size:12.5px}

/* Badges, Chips, Toolbars */
.badge{display:inline-flex;align-items:center;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:600;border:1px solid transparent;white-space:nowrap}
.badge-ok{color:var(--ok);background:var(--ok-bg);border-color:var(--ok-bd)}
.badge-warn{color:var(--warn);background:var(--warn-bg);border-color:var(--warn-bd)}
.badge-err{color:var(--err);background:var(--err-bg);border-color:var(--err-bd)}
.badge-info{color:var(--accent);background:var(--accent-bg);border-color:var(--accent-bd)}
.chip{background:var(--subtle);border:1px solid var(--border);color:var(--text-2);border-radius:6px;padding:1px 7px;font-size:11px;font-weight:500;white-space:nowrap}
.meta-row{display:flex;gap:6px;flex-wrap:wrap}
.meta-chip{background:var(--subtle);border:1px solid var(--border);border-radius:6px;padding:2px 8px;font-size:12px;color:var(--text-2)}
.meta-chip strong{color:var(--text);font-weight:600;margin-right:4px}

.toolbar{display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap;margin-bottom:12px}
.filter-group{display:flex;gap:6px;flex-wrap:wrap}
.pill{border:1px solid var(--border);background:var(--surface);color:var(--text-2);border-radius:999px;padding:4px 11px;font-size:12px;font-weight:600;cursor:pointer}
.pill.active{background:var(--accent-bg);border-color:var(--accent-bd);color:var(--accent)}
.search-input{padding:6px 10px;border:1px solid var(--border);border-radius:7px;font-size:12.5px;min-width:220px;background:var(--surface);color:var(--text)}
.search-input:focus{outline:none;border-color:var(--accent)}

/* Compact 1-Line Clickable Rows (AC + Review + Logs) */
.list-stack{display:flex;flex-direction:column;gap:6px}
.list-row{display:flex;align-items:center;gap:10px;padding:9px 12px;border:1px solid var(--border);border-radius:8px;background:var(--surface);cursor:pointer;transition:border-color .14s,background .14s;min-height:46px}
.list-row:hover{border-color:#93c5fd;background:#f8fbff}
.row-id{font-weight:700;color:var(--accent);min-width:68px;flex-shrink:0}
.row-left-tags{display:flex;align-items:center;gap:5px;flex-shrink:0}
.row-title{flex:1;min-width:0;font-weight:600;font-size:13.5px;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.row-right{display:flex;align-items:center;gap:6px;flex-shrink:0}
.row-thumbs{display:flex;align-items:center;gap:4px;max-width:220px;overflow-x:auto;scrollbar-width:none}
.row-thumbs::-webkit-scrollbar{display:none}
.row-thumb{padding:0;border:1px solid var(--border);border-radius:4px;overflow:hidden;width:46px;height:28px;background:#e2e8f0;cursor:zoom-in;flex-shrink:0}
.row-thumb img{width:100%;height:100%;object-fit:cover;display:block}
.row-thumb:hover{border-color:var(--accent)}
.row-loc{max-width:200px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.row-chevron{font-size:12px;font-weight:600;color:var(--accent);white-space:nowrap;margin-left:4px}

/* Collapsible details (impact graph & fallback) */
details.fold{border:1px solid var(--border);border-radius:8px;background:var(--surface);margin-bottom:8px;overflow:hidden}
details.fold>summary{cursor:pointer;padding:8px 12px;font-weight:600;font-size:12.5px;display:flex;align-items:center;justify-content:space-between;gap:8px;background:var(--subtle);list-style:none}
details.fold>summary::-webkit-details-marker{display:none}
details.fold>summary:hover{background:#e2e8f0}
.fold-body{padding:10px 12px;font-size:12.5px;color:var(--text-2)}

/* Drawer & Reusable Detail Blocks */
.clean-list{margin:0;padding-left:18px;color:var(--text-2);font-size:13px}
.clean-list li{margin:4px 0}
.banner{border-radius:8px;padding:10px 14px;border:1px solid var(--border)}
.banner-warn{background:var(--warn-bg);border-color:var(--warn-bd);color:#78350f}
.banner-err{background:var(--err-bg);border-color:var(--err-bd);color:#7f1d1d}
.banner-ok{background:var(--ok-bg);border-color:var(--ok-bd);color:#065f46}
.banner-info{background:var(--accent-bg);border-color:var(--accent-bd);color:#1e3a8a}
.banner ul{margin:0;padding-left:18px;font-size:13px}
.kv-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px}
.kv-k{display:block;font-size:11px;font-weight:700;color:var(--muted);margin-bottom:3px;text-transform:uppercase;letter-spacing:.02em}
.kv-v{font-size:13px;color:var(--text-2);background:var(--bg);border:1px solid var(--border);border-radius:6px;padding:8px 10px;white-space:pre-wrap;word-break:break-word}
.kv-line{margin-bottom:8px;font-size:12.5px}
.copyable{cursor:pointer;background:var(--surface);border:1px solid var(--border);padding:2px 6px;border-radius:5px;display:inline-block;word-break:break-all}
.copyable:hover{border-color:var(--accent);color:var(--accent)}
pre.code-block{margin:0;padding:12px;background:#0f172a;color:#e2e8f0;border-radius:7px;overflow:auto;max-height:380px;font:12px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre-wrap;word-break:break-word}
pre.code-block-tall{max-height:62vh}

/* Right Slide-Over Detail Drawer */
.drawer-backdrop{position:fixed;inset:0;z-index:80;background:rgba(15,23,42,.42);opacity:0;pointer-events:none;transition:opacity .18s ease}
.drawer-backdrop.open{opacity:1;pointer-events:auto}
.drawer{position:fixed;top:0;right:0;bottom:0;z-index:85;width:min(760px,95vw);background:var(--surface);box-shadow:-12px 0 36px rgba(15,23,42,.18);display:flex;flex-direction:column;transform:translateX(100%);transition:transform .2s cubic-bezier(.22,1,.36,1)}
.drawer.wide{width:min(960px,96vw)}
.drawer.open{transform:translateX(0)}
.drawer-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 16px;border-bottom:1px solid var(--border);background:var(--surface);flex-shrink:0}
.drawer-head-left{display:flex;align-items:center;gap:8px;min-width:0;flex:1}
.drawer-title{margin:0;font-size:15px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.drawer-actions{display:flex;align-items:center;gap:6px;flex-shrink:0}
.drawer-body{flex:1;overflow-y:auto;padding:16px 18px 28px}
.drawer-section{margin-bottom:16px}
.drawer-section:last-child{margin-bottom:0}
.drawer-subh{margin:0 0 8px;font-size:12.5px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.02em}
.drawer-subh-row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}
.drawer-kv-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.drawer-lead{margin:8px 0 0;font-size:14px;font-weight:600;color:var(--text)}
.drawer-text{margin:6px 0 0;font-size:13px;color:var(--text-2)}
.drawer-body-text{margin-top:10px;font-size:13.5px;color:var(--text-2);white-space:pre-wrap;word-break:break-word;background:var(--bg);border:1px solid var(--border);border-radius:7px;padding:10px 12px}
.drawer-entry-box{margin-top:10px}

/* Full-screen Lightbox (z-index above Drawer) */
.lightbox{position:fixed;inset:0;z-index:120;background:rgba(15,23,42,.92);display:none;flex-direction:column;padding:14px 18px}
.lightbox.open{display:flex}
.lb-bar{display:flex;justify-content:space-between;align-items:center;color:#f8fafc;gap:12px;margin-bottom:10px;flex-wrap:wrap}
.lb-title{font-weight:600;font-size:14px}
.lb-actions{display:flex;gap:6px;flex-wrap:wrap}
.lb-btn{background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.22);color:#fff;border-radius:6px;padding:5px 11px;cursor:pointer;font-size:12.5px;text-decoration:none}
.lb-btn:hover{background:rgba(255,255,255,.22)}
.lb-stage{flex:1;overflow:auto;display:flex;align-items:center;justify-content:center}
.lb-stage img{max-width:100%;max-height:100%;border-radius:6px;box-shadow:0 12px 40px rgba(0,0,0,.5)}
.lb-stage.actual img{max-width:none;max-height:none}
.lb-cap{color:#cbd5e1;font-size:12.5px;text-align:center;margin-top:8px;display:flex;justify-content:center;align-items:center;gap:10px;flex-wrap:wrap}
.lb-cap a{color:#93c5fd}

.footer{text-align:center;color:var(--muted);font-size:11.5px;margin-top:20px}
</style>
</head>
<body>
<header class="topbar">
  <div class="topbar-inner">
    <div class="header-row">
      <div class="title-line">
        ${badge(data.verdict || 'PASS', data.verdict || 'PASS')}
        <h1 title="${escapeHtml(data.title || '交付审阅报告')}">${escapeHtml(data.title || '交付审阅报告')}</h1>
        ${firstMeta ? `<span class="chip">${escapeHtml(firstMeta.value)}</span>` : ''}
      </div>
      <div class="header-actions">
        ${prButtonsHtml}
        ${briefTriggerHtml}
      </div>
    </div>
    <nav class="tabs" role="tablist">
      <button class="tab active" data-tab="overview">总览</button>
      <button class="tab" data-tab="ac">AC 验收 <span class="tab-count">${acTotal}</span></button>
      <button class="tab" data-tab="shots">测试流程 <span class="tab-count">${screenshots.length}</span></button>
      <button class="tab" data-tab="logs">审查与日志 <span class="tab-count">${findings.length + logs.length}</span></button>
    </nav>
  </div>
</header>

<main class="container">
  ${alertStripHtml}

  <section class="panel active" id="panel-overview">
    <div class="kpi-grid">
      <button type="button" class="kpi" data-drawer="brief" data-drawer-title="交付概况与待办提醒" data-drawer-tag="概况">
        <div class="kpi-top"><span class="kpi-label">交付结论</span><span class="kpi-arrow">详情 →</span></div>
        <div class="kpi-val">${escapeHtml(data.verdict || 'PASS')}</div>
        <div class="kpi-sub">${escapeHtml(redactText(data.verdictNote || data.subtitle || '点击查看交付概况'))}</div>
      </button>
      <button type="button" class="kpi" data-goto-tab="ac">
        <div class="kpi-top"><span class="kpi-label">AC 验收</span><span class="kpi-arrow">查看 →</span></div>
        <div class="kpi-val">${acPass} / ${acTotal}</div>
        <div class="kpi-sub">通过 ${acPass} · 注意 ${acWarn} · 失败 ${acFail}</div>
        ${acTotal ? `<div class="mini-bar"><span class="seg-ok" style="width:${acPctPass}%"></span><span class="seg-warn" style="width:${acPctWarn}%"></span><span class="seg-err" style="width:${acPctFail}%"></span></div>` : ''}
      </button>
      <button type="button" class="kpi" data-goto-tab="logs">
        <div class="kpi-top"><span class="kpi-label">代码审查</span><span class="kpi-arrow">查看 →</span></div>
        <div class="kpi-val">P0/P1: ${p01Count}</div>
        <div class="kpi-sub">建议 ${p2Count} · 日志 ${logs.length}</div>
      </button>
      <button type="button" class="kpi" data-goto-tab="shots">
        <div class="kpi-top"><span class="kpi-label">测试流程</span><span class="kpi-arrow">查看 →</span></div>
        <div class="kpi-val">${acTotal ? `${acTotal} 个验证环节` : (embeddedShots.length ? '动态实测完成' : '静态核验')}</div>
        <div class="kpi-sub">${impactGraphCount ? `含 ${impactGraphCount} 组影响图谱 · 点击查看流程` : '按步骤查看关键画面与验收链路'}</div>
      </button>
    </div>

    ${impactHeroHtml}

    ${featuredShotsHtml}

    ${summaryCardsHtml}
  </section>

  <section class="panel" id="panel-ac">
    <div class="card">
      <div class="toolbar">
        <div class="filter-group">
          <button type="button" class="pill active" data-ac-filter="all">全部 (${acTotal})</button>
          <button type="button" class="pill" data-ac-filter="ok">通过 (${acPass})</button>
          <button type="button" class="pill" data-ac-filter="warn">注意 (${acWarn})</button>
          <button type="button" class="pill" data-ac-filter="err">失败 (${acFail})</button>
        </div>
        <input class="search-input" id="ac-search" type="search" placeholder="筛选 AC 编号、功能、入口..." />
      </div>
      <div class="list-stack" id="ac-list">
        ${acRowsHtml || '<div class="muted">暂无 AC 记录。</div>'}
        <div class="muted empty-hint" id="ac-empty" style="display:none;padding:12px 4px;">无匹配的 AC 条目。</div>
      </div>
    </div>
  </section>

  <section class="panel" id="panel-shots">
    ${galleryHtml}
  </section>

  <section class="panel" id="panel-logs">
    <div class="card">
      <div class="toolbar">
        <div class="filter-group">
          <button type="button" class="pill active" data-log-filter="all">全部 (${findings.length + logs.length})</button>
          <button type="button" class="pill" data-log-filter="finding">代码审查 (${findings.length})</button>
          <button type="button" class="pill" data-log-filter="log">运行日志 (${logs.length})</button>
        </div>
        <input class="search-input" id="log-search" type="search" placeholder="搜索日志、文件路径、关键字..." />
      </div>
      <div class="list-stack" id="log-list">
        ${findingsRowsHtml}
        ${logsRowsHtml}
        ${!findings.length && !logs.length ? '<div class="muted">无审查发现或运行日志。</div>' : ''}
        <div class="muted empty-hint" id="log-empty" style="display:none;padding:12px 4px;">无匹配的审查发现或运行日志。</div>
      </div>
    </div>
  </section>

  <footer class="footer">单文件离线自包含交付审阅报告 · 点击任意条目或图谱节点查看详情 · 凭据已自动脱敏</footer>
</main>

<!-- Unified Right Slide-Over Detail Drawer -->
<div class="drawer-backdrop" id="drawer-backdrop"></div>
<aside class="drawer" id="drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title">
  <div class="drawer-head">
    <div class="drawer-head-left">
      <span class="chip" id="drawer-tag" style="display:none;"></span>
      <h3 class="drawer-title" id="drawer-title">详情</h3>
    </div>
    <div class="drawer-actions">
      <button type="button" class="btn btn-sm" id="drawer-prev" style="display:none;">← 上一条</button>
      <button type="button" class="btn btn-sm" id="drawer-next" style="display:none;">下一条 →</button>
      <button type="button" class="btn btn-sm" id="drawer-close">关闭 (Esc)</button>
    </div>
  </div>
  <div class="drawer-body" id="drawer-body"></div>
</aside>

<!-- Full-screen Screenshot Lightbox -->
<div class="lightbox" id="lightbox" role="dialog" aria-modal="true">
  <div class="lb-bar">
    <div class="lb-title" id="lb-title"></div>
    <div class="lb-actions">
      <button type="button" class="lb-btn" id="lb-prev">← 上一张</button>
      <button type="button" class="lb-btn" id="lb-next">下一张 →</button>
      <button type="button" class="lb-btn" id="lb-zoom">1:1 / 适应</button>
      <button type="button" class="lb-btn" id="lb-close">关闭 (Esc)</button>
    </div>
  </div>
  <div class="lb-stage" id="lb-stage"><img id="lb-img" alt="" /></div>
  <div class="lb-cap" id="lb-cap"></div>
</div>

<!-- Inert Detail Templates -->
${drawerTemplates.join('\n')}

<script>
(() => {
  // 1. Canonical shot image hydration (0 Base64 duplication)
  const shotSrcMap = new Map();
  document.querySelectorAll('img[data-shot-id]').forEach((img) => {
    shotSrcMap.set(img.dataset.shotId, img.getAttribute('src') || '');
  });
  function hydrateShotRefs(root) {
    (root || document).querySelectorAll('img[data-shot-ref]').forEach((img) => {
      const src = shotSrcMap.get(img.dataset.shotRef);
      if (src) img.setAttribute('src', src);
    });
  }
  hydrateShotRefs(document);

  // 2. Tabs & jump buttons
  const tabs = document.querySelectorAll('.tab');
  const panels = document.querySelectorAll('.panel');
  function activateTab(name) {
    tabs.forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    panels.forEach((p) => p.classList.toggle('active', p.id === 'panel-' + name));
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
  tabs.forEach((t) => t.addEventListener('click', () => activateTab(t.dataset.tab)));
  document.querySelectorAll('[data-goto-tab]').forEach((el) => {
    el.addEventListener('click', () => activateTab(el.dataset.gotoTab));
  });

  // 3. Copy helper (delegated)
  function copyText(text, triggerEl, labelText) {
    if (!text) return;
    navigator.clipboard?.writeText(text).then(() => {
      const old = triggerEl.textContent;
      triggerEl.textContent = labelText || '已复制';
      setTimeout(() => { triggerEl.textContent = old; }, 1100);
    }).catch(() => {});
  }
  document.addEventListener('click', (e) => {
    const copyEl = e.target.closest('.copyable');
    if (copyEl) {
      e.stopPropagation();
      copyText(copyEl.dataset.copy || copyEl.textContent, copyEl, '已复制');
      return;
    }
    const copyBtn = e.target.closest('.copy-block-btn');
    if (copyBtn) {
      e.stopPropagation();
      const pre = copyBtn.closest('.drawer-section')?.querySelector('pre.code-block');
      if (pre) copyText(pre.textContent, copyBtn, '已复制 ✓');
    }
  });

  // 4. Unified Right Slide-Over Detail Drawer
  const drawer = document.getElementById('drawer');
  const backdrop = document.getElementById('drawer-backdrop');
  const drawerTitle = document.getElementById('drawer-title');
  const drawerTag = document.getElementById('drawer-tag');
  const drawerBody = document.getElementById('drawer-body');
  const drawerPrev = document.getElementById('drawer-prev');
  const drawerNext = document.getElementById('drawer-next');
  let drawerNavList = [];
  let drawerNavIdx = -1;

  function syncOverlayLock() {
    const anyOpen = drawer.classList.contains('open') || lb.classList.contains('open');
    document.body.classList.toggle('overlay-open', anyOpen);
  }
  function updateDrawerNav() {
    const hasNav = drawerNavList.length > 1 && drawerNavIdx >= 0;
    drawerPrev.style.display = hasNav ? '' : 'none';
    drawerNext.style.display = hasNav ? '' : 'none';
    if (hasNav) {
      drawerPrev.disabled = drawerNavIdx <= 0;
      drawerNext.disabled = drawerNavIdx >= drawerNavList.length - 1;
    }
  }
  function showDrawerContent(title, tag, htmlContent, opts) {
    drawerTitle.textContent = title || '详情';
    if (tag) {
      drawerTag.textContent = tag;
      drawerTag.style.display = '';
    } else {
      drawerTag.style.display = 'none';
    }
    drawerBody.innerHTML = htmlContent || '';
    drawerBody.scrollTop = 0;
    drawer.classList.toggle('wide', Boolean(opts && opts.wide));
    hydrateShotRefs(drawerBody);
    drawer.classList.add('open');
    backdrop.classList.add('open');
    updateDrawerNav();
    syncOverlayLock();
  }
  function openDrawerFromTrigger(triggerEl) {
    const id = triggerEl.getAttribute('data-drawer');
    const tpl = document.getElementById('tpl-' + id);
    if (!tpl) return;
    const group = triggerEl.getAttribute('data-drawer-group') || '';
    if (group) {
      drawerNavList = Array.from(document.querySelectorAll('[data-drawer-group="' + CSS.escape(group) + '"]'))
        .filter((el) => el.style.display !== 'none');
      drawerNavIdx = drawerNavList.indexOf(triggerEl);
    } else {
      drawerNavList = [];
      drawerNavIdx = -1;
    }
    showDrawerContent(
      triggerEl.getAttribute('data-drawer-title'),
      triggerEl.getAttribute('data-drawer-tag'),
      tpl.innerHTML,
      { wide: id === 'plan' || id === 'impact-graphs' || id === 'br-risks' }
    );
  }
  function openImpactGraphsDrawer(preferredKind) {
    const tpl = document.getElementById('tpl-impact-graphs');
    if (!tpl) return;
    drawerNavList = [];
    drawerNavIdx = -1;
    showDrawerContent('API / 页面调用链图谱（静态溯源）', '调用链图谱', tpl.innerHTML, { wide: true });
    if (preferredKind && preferredKind !== 'all') {
      const targetBtn = drawerBody.querySelector('[data-graph-kind="' + CSS.escape(preferredKind) + '"]');
      if (targetBtn) targetBtn.click();
    }
  }
  function closeDrawer() {
    drawer.classList.remove('open');
    backdrop.classList.remove('open');
    syncOverlayLock();
  }
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-lightbox]')) return;
    const graphTrigger = e.target.closest('[data-open-impact-graphs]');
    if (graphTrigger) {
      e.preventDefault();
      e.stopPropagation();
      openImpactGraphsDrawer(graphTrigger.getAttribute('data-open-impact-graphs'));
      return;
    }
    const trigger = e.target.closest('[data-drawer]');
    if (trigger && !e.target.closest('a')) {
      e.preventDefault();
      openDrawerFromTrigger(trigger);
    }
  });
  document.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target && e.target.closest('.radar-axis-group')) {
      e.preventDefault();
      openDrawerFromTrigger(e.target.closest('.radar-axis-group'));
    }
  });
  drawerPrev.addEventListener('click', () => {
    if (drawerNavIdx > 0) openDrawerFromTrigger(drawerNavList[drawerNavIdx - 1]);
  });
  drawerNext.addEventListener('click', () => {
    if (drawerNavIdx >= 0 && drawerNavIdx < drawerNavList.length - 1) openDrawerFromTrigger(drawerNavList[drawerNavIdx + 1]);
  });
  document.getElementById('drawer-close').addEventListener('click', closeDrawer);
  backdrop.addEventListener('click', closeDrawer);

  // 5. Impact Graph SVG Node, Filter & Back-Navigation hooks (delegated for drawer rendering)
  document.addEventListener('click', (e) => {
    const filterBtn = e.target.closest('[data-graph-filter]');
    if (filterBtn && drawerBody.contains(filterBtn)) {
      e.stopPropagation();
      const val = filterBtn.getAttribute('data-graph-filter');
      drawerBody.querySelectorAll('[data-graph-filter]').forEach((b) => b.classList.toggle('active', b === filterBtn));
      drawerBody.querySelectorAll('.impact-card').forEach((card, i) => {
        const key = (card.querySelector('h3')?.textContent?.includes('前端') ? 'frontend' : 'backend') + '-' + i;
        card.style.display = val === 'all' || val === key ? '' : 'none';
      });
      return;
    }
    const nodeLink = e.target.closest('[data-impact-target]');
    if (nodeLink) {
      e.preventDefault();
      const targetId = nodeLink.getAttribute('data-impact-target');
      const target = drawerBody.querySelector('#' + CSS.escape(targetId)) || document.getElementById(targetId);
      if (!target) return;
      const body = target.querySelector('.fold-body');
      const title = target.getAttribute('data-node-title') || target.querySelector('summary')?.textContent || '图谱节点证据';
      const tag = (target.getAttribute('data-node-kind') || 'node') + (target.getAttribute('data-node-changed') === '1' ? ' · 本次修改' : '');
      const backBar = '<div class="drawer-back-bar"><button type="button" class="btn btn-sm" data-open-impact-graphs="all">← 返回调用链图谱</button></div>';
      drawerNavList = [];
      drawerNavIdx = -1;
      showDrawerContent(title, tag, backBar + (body ? body.innerHTML : target.innerHTML), { wide: false });
      return;
    }
    const detailBtn = e.target.closest('[data-impact-drawer]');
    if (detailBtn) {
      e.preventDefault();
      const targetId = detailBtn.getAttribute('data-impact-drawer');
      const target = drawerBody.querySelector('#' + CSS.escape(targetId)) || document.getElementById(targetId);
      if (!target) return;
      const body = target.querySelector('.fold-body');
      const backBar = '<div class="drawer-back-bar"><button type="button" class="btn btn-sm" data-open-impact-graphs="all">← 返回调用链图谱</button></div>';
      drawerNavList = [];
      drawerNavIdx = -1;
      showDrawerContent(detailBtn.getAttribute('data-impact-drawer-title') || '图谱详情', '影响图谱', backBar + (body ? body.innerHTML : target.innerHTML), { wide: true });
    }
  });

  // 6. AC filter & search
  let activeAcFilter = 'all';
  const acRows = Array.from(document.querySelectorAll('.ac-row'));
  const acSearch = document.getElementById('ac-search');
  const acEmpty = document.getElementById('ac-empty');
  function applyAcFilter() {
    const q = (acSearch?.value || '').trim().toLowerCase();
    let visible = 0;
    acRows.forEach((el) => {
      const okFilter = activeAcFilter === 'all' || el.dataset.status === activeAcFilter;
      const okSearch = !q || (el.dataset.search || '').includes(q);
      const show = okFilter && okSearch;
      el.style.display = show ? '' : 'none';
      if (show) visible++;
    });
    if (acEmpty && acRows.length) acEmpty.style.display = visible ? 'none' : '';
  }
  document.querySelectorAll('[data-ac-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeAcFilter = btn.dataset.acFilter;
      document.querySelectorAll('[data-ac-filter]').forEach((b) => b.classList.toggle('active', b === btn));
      applyAcFilter();
    });
  });
  acSearch?.addEventListener('input', applyAcFilter);

  // 7. Review & Log filter & search
  let activeLogFilter = 'all';
  const logRows = Array.from(document.querySelectorAll('.log-row'));
  const logSearch = document.getElementById('log-search');
  const logEmpty = document.getElementById('log-empty');
  function applyLogFilter() {
    const q = (logSearch?.value || '').trim().toLowerCase();
    let visible = 0;
    logRows.forEach((el) => {
      const okFilter = activeLogFilter === 'all' || el.dataset.logKind === activeLogFilter;
      const okSearch = !q || (el.dataset.search || '').includes(q);
      const show = okFilter && okSearch;
      el.style.display = show ? '' : 'none';
      if (show) visible++;
    });
    if (logEmpty && logRows.length) logEmpty.style.display = visible ? 'none' : '';
  }
  document.querySelectorAll('[data-log-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeLogFilter = btn.dataset.logFilter;
      document.querySelectorAll('[data-log-filter]').forEach((b) => b.classList.toggle('active', b === btn));
      applyLogFilter();
    });
  });
  logSearch?.addEventListener('input', applyLogFilter);

  // 8. Full-screen Screenshot Lightbox (delegated so Drawer thumbnails work too)
  const lbMeta = ${safeJsonForScript(lightboxPayload)};
  const lb = document.getElementById('lightbox');
  const lbImg = document.getElementById('lb-img');
  const lbTitle = document.getElementById('lb-title');
  const lbCap = document.getElementById('lb-cap');
  const lbStage = document.getElementById('lb-stage');
  let lbIdx = -1;

  function openLightbox(id) {
    const idx = lbMeta.findIndex((x) => x.id === id);
    if (idx < 0) return;
    lbIdx = idx;
    renderLightbox();
    lb.classList.add('open');
    syncOverlayLock();
  }
  function closeLightbox() {
    lb.classList.remove('open');
    syncOverlayLock();
  }
  function renderLightbox() {
    const item = lbMeta[lbIdx];
    if (!item) return;
    lbImg.src = shotSrcMap.get(item.id) || '';
    const prefixTitle = item.stepLabel ? (item.stepLabel + ' · ' + item.title) : item.title;
    lbTitle.textContent = (lbIdx + 1) + ' / ' + lbMeta.length + ' · ' + prefixTitle;
    lbCap.textContent = '';
    const infoParts = [item.caption, item.route].filter(Boolean);
    if (infoParts.length) {
      const span = document.createElement('span');
      span.textContent = infoParts.join(' · ');
      lbCap.appendChild(span);
    }
    if (item.attachmentUrl) {
      const a = document.createElement('a');
      a.href = item.attachmentUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = '打开原始附件 ↗';
      lbCap.appendChild(a);
    }
    lbStage.classList.remove('actual');
  }
  document.addEventListener('click', (e) => {
    const lbEl = e.target.closest('[data-lightbox]');
    if (lbEl) {
      e.preventDefault();
      e.stopPropagation();
      openLightbox(lbEl.dataset.lightbox);
    }
  });
  document.getElementById('lb-close').addEventListener('click', closeLightbox);
  document.getElementById('lb-prev').addEventListener('click', () => {
    if (lbMeta.length) { lbIdx = (lbIdx - 1 + lbMeta.length) % lbMeta.length; renderLightbox(); }
  });
  document.getElementById('lb-next').addEventListener('click', () => {
    if (lbMeta.length) { lbIdx = (lbIdx + 1) % lbMeta.length; renderLightbox(); }
  });
  document.getElementById('lb-zoom').addEventListener('click', () => lbStage.classList.toggle('actual'));
  lb.addEventListener('click', (e) => { if (e.target === lb || e.target === lbStage) closeLightbox(); });

  document.addEventListener('keydown', (e) => {
    if (lb.classList.contains('open')) {
      if (e.key === 'Escape') closeLightbox();
      else if (e.key === 'ArrowLeft') document.getElementById('lb-prev').click();
      else if (e.key === 'ArrowRight') document.getElementById('lb-next').click();
      return;
    }
    if (drawer.classList.contains('open')) {
      if (e.key === 'Escape') closeDrawer();
    }
  });
})();
</script>
</body>
</html>`;

  const byteSize = Buffer.byteLength(html, 'utf8');
  return { html, byteSize, warnings, embeddedImages: embeddedShots.length, totalScreenshots: screenshots.length };
}

const args = parseArgs(process.argv.slice(2));
const inputPath = path.resolve(args.input);
const outputPath = path.resolve(args.output);
const baseDir = path.dirname(inputPath);
const rawJson = JSON.parse(fs.readFileSync(inputPath, 'utf8'));

const result = buildHtml(rawJson, baseDir, args.maxBytes);
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, result.html, 'utf8');

const withinLimit = !args.maxBytes || result.byteSize <= args.maxBytes;
console.log(JSON.stringify({
  ok: true,
  output: outputPath,
  byteSize: result.byteSize,
  sizeHuman: formatKB(result.byteSize),
  withinLimit,
  embeddedImages: result.embeddedImages,
  totalScreenshots: result.totalScreenshots,
  warnings: result.warnings,
}, null, 2));

if (args.maxBytes > 0 && result.byteSize > args.maxBytes) {
  console.error(`ERROR: Output size ${formatKB(result.byteSize)} exceeds budget ${formatKB(args.maxBytes)}`);
  process.exit(1);
}
