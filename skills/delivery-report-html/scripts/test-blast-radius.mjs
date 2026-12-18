import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { CANONICAL_DIMENSIONS, renderBlastRadius } from './render-blast-radius.mjs';

const sampleBlastRadius = () => ({
  overallLevel: 'MEDIUM',
  summary: '修改集中在任务查询谓词与弹窗组件，跨模块影响收敛。',
  whatItDoes: {
    summary: '修复 Stage 组合谓词外层别名并新增重复任务创建/编辑/删除流程。',
    implicitChanges: ['旧任务可空 series_id 保持单条完成语义，不触发批量联动。'],
  },
  affectedModules: [
    {
      id: 'mod-1',
      menuPath: '客户管理 > 详情页（Contact/Company/Deal）> 任务活动',
      moduleName: '客户详情 · 重复任务',
      changeSide: 'FULLSTACK',
      sourceKind: 'FRONTEND_MENU',
      impactLevel: 'MEDIUM',
      businessImpact: '客户详情页新增重复任务创建、编辑与 Single/Future 删除',
      verificationStatus: 'PASS',
      routes: ['/leads/contactDetails', '/deals/details'],
      apis: ['POST /api/crm/tasks', 'DELETE /api/crm/tasks'],
      menuEvidence: 'src/router/leads.ts + ActivityCard.vue',
      acIds: ['AC-UI-DETAIL'],
    },
    {
      id: 'mod-2',
      menuPath: '商机管理 > Pipeline 阶段视图 > 任务选择弹窗',
      moduleName: 'Pipeline 任务候选分页',
      changeSide: 'BACKEND_ONLY',
      sourceKind: 'API_REVERSE_MAP',
      impactLevel: 'HIGH',
      businessImpact: '纯后端 SQL 别名修复，反查前端路由后确认覆盖 Pipeline 候选列表与移动端分页',
      verificationStatus: 'PASS',
      routes: ['/deals/pipeline'],
      apis: ['GET /api/crm/tasks/v2', 'GET /api/crm/tasks/v2/mobile-tasks'],
      menuEvidence: 'TasksV2Service -> apis/customer/overview.ts -> PipelineView.vue',
      acIds: ['AC-STAGE'],
    },
  ],
  dimensions: [
    { key: 'backendModules', score: 48, metric: '1 核心服务 · 6 方法 · 跨实体联动', items: ['TasksV2Service.cs:773'] },
    { key: 'apiContracts', score: 50, metric: '3 个现有 tasks/v2 接口兼容', items: ['GET /api/crm/tasks/v2 兼容旧参数'] },
    { key: 'frontendPages', score: 56, metric: '共享表单覆盖 6 页面入口 · 详情与弹窗', items: ['Contact/Company/Deal 详情页 ActivityCard'] },
    { key: 'dataPersistence', score: 32, metric: '0 新增迁移 · 单事务软删一致性', items: ['sales_tasks 新增可空字段与过滤索引'] },
    { key: 'hiddenDependencies', score: 35, metric: '3 项隐性边界已识别并实证闭环', items: ['子查询外层别名在 PostgreSQL 下敏感'] },
    { key: 'unverifiedExposure', score: 10, metric: '0 项 Unproven · 全部实证', items: ['关键安全事实均达 L4/L5'] },
  ],
  safetyFacts: [
    {
      id: 'SF-1',
      claim: '旧数据 series_id 为 NULL 时列表与完成接口保持原单任务行为',
      proofLevel: 'L4',
      proofSummary: '单测覆盖空字段投影与单条完成断言，8/8 通过',
      codeRefs: ['Services/TasksV2Service.cs:773'],
      verificationMethod: 'dotnet test --filter TasksV2ServiceTests',
      executionOutput: 'Passed! - Failed: 0, Passed: 8, Skipped: 0',
    },
    {
      id: 'SF-2',
      claim: '真实浏览器三详情页与 Pipeline 入口无 500 报错',
      proofLevel: 'L5',
      proofSummary: 'Playwright 实机复现返回 HTTP 200',
      codeRefs: ['components/activity/activityTask.vue:120'],
      verificationMethod: 'Playwright E2E on staging',
      executionOutput: 'GET /api/crm/tasks/v2 -> 200 OK',
    },
  ],
  risks: [
    {
      id: 'R-1',
      title: '目标分支 dev2 存在合并冲突',
      mechanism: '基于 release 开发，直接合入 dev2 时可能覆盖近期改动',
      locations: ['Services/TasksV2Service.cs:773'],
      likelihood: 'HIGH',
      severity: 'MEDIUM',
      howToVerify: '人工解冲突后重跑 targeted tests',
      verificationResult: '待人工解冲突后验证',
    },
  ],
  clearedRisks: [
    {
      title: '旧任务完成接口误联动同系列任务',
      reason: 'CompleteTask 仅按单条 taskId 更新，未引入 seriesId 批量条件',
      locations: ['Services/TasksV2Service.cs:912'],
      evidence: '源码核对 + 动态实测 AC-7 通过',
    },
  ],
  beforeMerge: [
    {
      title: '解冲突后验证 Stage 谓词单测',
      goal: '确保 PostgreSQL 别名修复未被冲突覆盖',
      script: 'dotnet test --filter StagePredicateTests',
      expectedResult: '全部通过且 0 警告',
    },
  ],
});

test('renders 560x352 6-axis radar SVG, legend, business modules, and clean non-dangling labels', () => {
  const acIndexById = new Map([['AC-UI-DETAIL', 0], ['AC-STAGE', 1]]);
  const { sectionHtml, templates, normalized } = renderBlastRadius(sampleBlastRadius(), {}, { hasImpactGraphs: true, acIndexById });
  assert.equal(normalized.dimensions.length, 6);
  assert.equal(normalized.affectedModules.length, 2);
  assert.match(sectionHtml, /viewBox="0 0 560 352"/);
  assert.match(sectionHtml, /class="radar-legend"/);
  // Ensure no truncated metric ends with dangling separator " ·…" or " ·</text>"
  assert.ok(!/·\s*(?:…)?<\/text>/.test(sectionHtml), 'metric label should not end with dangling middle dot');
  for (const d of CANONICAL_DIMENSIONS) {
    assert.match(sectionHtml, new RegExp(`data-drawer="br-dim-${d.key}"`));
  }
  // Business modules strip & source badges
  assert.match(sectionHtml, /受影响业务模块/);
  assert.match(sectionHtml, /前端菜单直连/);
  assert.match(sectionHtml, /后端反查菜单/);
  assert.match(sectionHtml, /data-drawer="br-mod-0"/);
  assert.match(sectionHtml, /data-drawer="br-mod-1"/);
  // Linked AC button in module drawer
  const mod0 = templates.find((t) => t.id === 'br-mod-0');
  assert.ok(mod0 && mod0.html.includes('data-drawer="ac-0"'));
});

test('enforces L1-L5 proof requirements, score bounds, and module sourceKind', () => {
  const badL4 = sampleBlastRadius();
  badL4.safetyFacts[0].verificationMethod = '';
  badL4.safetyFacts[0].executionOutput = '';
  assert.throws(() => renderBlastRadius(badL4), /with L4 requires verificationMethod or executionOutput/);

  const badL2 = sampleBlastRadius();
  badL2.safetyFacts[0].proofLevel = 'L2';
  badL2.safetyFacts[0].codeRefs = [];
  assert.throws(() => renderBlastRadius(badL2), /codeRefs/);

  const badScore = sampleBlastRadius();
  badScore.dimensions[0].score = 120;
  assert.throws(() => renderBlastRadius(badScore), /0 and 100/);

  const badLevel = sampleBlastRadius();
  badLevel.safetyFacts[0].proofLevel = 'L9';
  assert.throws(() => renderBlastRadius(badLevel), /proofLevel invalid/);

  const badSource = sampleBlastRadius();
  badSource.affectedModules[0].sourceKind = 'MADE_UP';
  assert.throws(() => renderBlastRadius(badSource), /sourceKind invalid/);
});

test('gracefully derives fallback 6-axis radar and fallback business modules for legacy inputs', () => {
  const legacy = {
    subtitle: 'Legacy report without blastRadius',
    impact: { backend: ['Service A'], database: [], frontend: ['Contact Details Page'], adjacent: ['Module C'] },
    acMatrix: [{ id: 'AC-1', qaStatus: 'PASS' }],
  };
  const { sectionHtml, normalized } = renderBlastRadius(undefined, legacy);
  assert.equal(normalized.isFallback, true);
  assert.equal(normalized.dimensions.length, 6);
  assert.ok(normalized.affectedModules.length >= 1);
  assert.match(sectionHtml, /自动估算/);
  assert.match(sectionHtml, /自动推导/);
  assert.match(sectionHtml, /UNPROVEN/);
});

test('escapes XSS payloads and redacts credentials across radar, modules, and drawers', () => {
  const br = sampleBlastRadius();
  br.whatItDoes.summary = '<script>alert(1)</script> Bearer abcdefgh123456 afp_secret999';
  br.affectedModules[0].businessImpact = '<img src=x onerror=alert(2)> token=secretval123';
  br.beforeMerge[0].script = 'curl -H "Authorization: Bearer supersecrettoken123" https://example.com';
  const { sectionHtml, templates } = renderBlastRadius(br);
  const combined = sectionHtml + templates.map((t) => t.html).join('');
  assert.ok(!combined.includes('<script>alert(1)</script>'));
  assert.ok(!combined.includes('<img src=x onerror=alert(2)>'));
  assert.ok(!combined.includes('abcdefgh123456'));
  assert.ok(!combined.includes('afp_secret999'));
  assert.ok(!combined.includes('secretval123'));
  assert.ok(!combined.includes('supersecrettoken123'));
  assert.match(combined, /&lt;script&gt;/);
});

test('full builder integrates radar hero, business modules, drawer impact graphs, and valid inline JS', () => {
  const dir = mkdtempSync(join(tmpdir(), 'delivery-blast-test-'));
  const input = join(dir, 'input.json');
  const output = join(dir, 'report.html');
  writeFileSync(input, JSON.stringify({
    title: 'Blast Radius Builder Test',
    acMatrix: [{ id: 'AC-UI-DETAIL', feature: 'Detail flow', qaStatus: 'PASS' }],
    blastRadius: sampleBlastRadius(),
  }));
  execFileSync(process.execPath, [fileURLToPath(new URL('./build-delivery-report.mjs', import.meta.url)), '--input', input, '--output', output]);
  const html = readFileSync(output, 'utf8');
  assert.match(html, /class="radar-svg"/);
  assert.match(html, /id="tpl-br-mod-0"/);
  assert.match(html, /id="tpl-br-risks"/);
  assert.match(html, /id="tpl-impact-graphs"/);
  assert.ok(!/<script[^>]+src=|<link[^>]+href="https?:/i.test(html));
  for (const match of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) new Script(match[1]);
});
