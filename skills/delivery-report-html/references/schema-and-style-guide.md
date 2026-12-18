# Delivery Report HTML 数据 Schema 与视觉风格约束

## 1. 视觉风格约束（工程审阅风，禁止花哨失真）

所有通过本 Skill 产出的交付报告严格遵守以下统一样式规范（已固化在 `scripts/build-delivery-report.mjs` 中，调用方不得随意破坏）：

1. **克制的亮色工程配色**：
   - 画布 `#f8fafc`，卡片 `#ffffff`，辅助表头/折叠底色 `#f1f5f9`，细边框 `1px solid #e2e8f0`；
   - 主文字 `#0f172a`，次级 `#334155`，弱提示 `#64748b`；
   - 仅 4 种语义状态色：通过（绿 `#059669` / `#ecfdf5`）、提醒/冲突/P2（琥珀 `#b45309` / `#fffbeb`）、失败/阻断/P0-P1（红 `#dc2626` / `#fef2f2`）、主交互高亮（蓝 `#2563eb` / `#eff6ff`）。
   - **严禁**：炫彩渐变、霓虹暗黑炫技风、过度阴影、满屏表情符号堆砌、外部字体/CDN 依赖。
2. **视觉优先与概要/详情分层原则**：
   - **首屏与各 Tab 只展示概要和图**：
     - 顶部粘性单行头仅放「结论徽章 + 标题 + PR 直达按钮 + 概况/待处理抽屉按钮」及 4 个 Tab（`总览` / `AC 验收` / `测试流程` / `审查与日志`）；`attentionBanner` 收敛为单行截断提醒条，点击右侧按钮在抽屉查看全部事项；
     - `总览` Tab 聚焦两大核心：4 张可点击 KPI 概要卡 + **影响范围与爆炸半径**（顶部「受影响业务模块（按前端菜单/后端反查）」卡片条 + 左栏 6 维离线 SVG 雷达图 + 右栏 L1–L5 关键安全事实/风险/已排除/合并前验证速览，原有后端/前端 SVG 调用链图谱收进右侧宽抽屉供按需下钻）+ **测试验证流程**（横向步骤条 + 各环节代表画面），底部收口为 3 张极简入口卡（需求范围 / 实施方案 / 仓库与 PR）；
     - `AC 验收` 与 `审查与日志` Tab 仅展示极简单行条目（AC 行附带迷你预览画面，不显示截图张数），不平铺长路径、步骤、说明或日志正文；
     - `测试流程` Tab 按验收步骤顺序完整呈现端到端验证链路与全部过程画面（每张画面仅标步骤号与单行标题）；**不限制截图数量**，画面数量完全由业务复杂度与实际 UI 操作步骤自然决定（默认全量内嵌、不截断）；完整说明与路由统一放在全屏灯箱底部栏展示；
   - **详情统一由右侧滑出抽屉（Slide-Over Drawer）与折叠块承载**：
     - 点击任意概要卡、PR 详情、AC 行、审查条目、日志条目、SVG 影响图节点或「影响明细/节点回执」按钮，从右侧平滑滑出详情抽屉展示完整结构化内容（列表条目支持 `← 上一条` / `下一条 →` 连续审阅，代码块支持一键复制，`Esc` 或点击遮罩关闭）；
     - SVG 影响图下方的「API / 页面功能影响明细」与「节点、关系与查询证据」默认折叠（`<details>`），并支持在宽抽屉中查看；
   - **截图原图清晰可见、零重复内嵌**：
     - 回归截图不打马赛克，同一张图的 Base64 Data URI 在单文件 HTML 内仅存储 1 份（由多视图复用，避免体积膨胀）；点击任意缩略图（含抽屉内缩略图）均触发最顶层全屏灯箱放大（支持 `1:1 / 适应`、键盘 `←/→` 切图与 `Esc` 关闭）。
3. **安全与离线可用**：
   - 零外链 CSS/JS/字体，零内嵌 PDF；
   - 所有正文与日志字段经过严格 HTML 转义；
   - 所有选入报告的截图以 Base64 Data URI 内嵌，单文件下载到本地离线双击即可完整查看。

---

## 2. `report-data.json` 标准输入结构

```json
{
  "title": "工单号 + 需求标题（纯业务描述，不含内部敏感路径）",
  "subtitle": "一句话交付摘要（做了什么、核心验证结果）",
  "verdict": "PASS",
  "verdictNote": "双仓 PR 已创建，静动态核心验收均已通过",
  "generatedAt": "2026-12-11T18:30:00+08:00",
  "meta": [
    { "label": "关联工单", "value": "PROJ-1234" },
    { "label": "交付阶段", "value": "PR Ready（未合并/未部署）" }
  ],
  "attentionBanner": {
    "level": "warn",
    "title": "待人工处理事项",
    "items": [
      "PR 相对目标分支存在内容冲突，需人工在代码托管平台解冲突并合并",
      "远端 CI 仍在进行中，请以代码托管平台最新回执为准"
    ]
  },
  "pullRequests": [
    {
      "repo": "后端仓库",
      "branch": "feat/example-branch",
      "baseBranch": "release",
      "targetBranch": "dev2",
      "headSha": "e52f795d0d57f11558cc030de31070867ee127a7",
      "prLabel": "PR #101",
      "prUrl": "https://example.com/pr/101",
      "status": "OPEN",
      "ciStatus": "INPROGRESS",
      "conflictNote": "与目标分支存在内容冲突，待人工处理"
    }
  ],
  "scope": {
    "goals": ["核心业务目标 1", "核心业务目标 2"],
    "nonGoals": ["明确本轮不做项 1"],
    "followUps": ["P2 / 范围外后续建议 1"]
  },
  "impact": {
    "backend": ["服务/Controller/查询改动摘要"],
    "database": ["EF/SQL 迁移与索引变更摘要（无则留空数组）"],
    "frontend": ["页面路由、组件与交互入口改动摘要"],
    "adjacent": ["受影响相邻模块与回归核验范围"]
  },
  "plan": {
    "summaryBullets": ["核心实施要点 1", "核心实施要点 2"],
    "fullText": "完整 Plan 文本（默认折叠，点击展开）"
  },
  "acMatrix": [
    {
      "id": "AC-1",
      "feature": "功能名称",
      "entry": "菜单 -> 详情页 -> Tab -> 触发按钮（或直达路由）",
      "reviewStatus": "PASS",
      "qaStatus": "PASS",
      "preconditions": "账号权限与数据前置状态",
      "steps": "真实执行步骤摘要",
      "expected": "预期 UI 与数据结果",
      "actual": "实际观测结果",
      "screenshotIds": ["shot-ac1"],
      "evidenceSnippet": "该步骤对应的脱敏 API 请求/响应或 DB 查询摘要",
      "attachmentUrl": "/api/attachments/xxx/content"
    }
  ],
  "screenshots": [
    {
      "id": "shot-ac1",
      "group": "核心交互场景",
      "title": "AC-1 页面操作终态截图",
      "caption": "展示列表更新与状态徽章",
      "route": "/module/detail",
      "path": "./evidence/ac1.png",
      "zipPath": "./evidence.zip",
      "entry": "screenshots/ac1.png"
    }
  ],
  "reviewFindings": [
    {
      "severity": "P2",
      "status": "NON_BLOCKING",
      "title": "建议项标题",
      "location": "src/service/ExampleService.cs:120",
      "detail": "具体说明与处理结论"
    }
  ],
  "logs": [
    {
      "id": "log-unit",
      "category": "后端单测与构建",
      "title": "dotnet build & targeted test（8/8 通过）",
      "status": "PASS",
      "summary": "Build 0 error；目标单测 8/8 通过",
      "path": "./logs/test.log",
      "zipPath": "./evidence.zip",
      "entry": "logs/api-evidence.json",
      "content": "也可直接传内联脱敏文本",
      "attachmentUrl": "/api/attachments/yyy/content"
    }
  ]
}
```

### 字段读取优先级说明
- **截图来源**：优先读取 `path`（本地文件）；若提供 `zipPath` + `entry` 则直接从 `.zip` 包内读取指定条目（支持无外部依赖纯 Node 解压）；也可直接传 `dataUri`。
- **日志来源**：优先读取 `content`；否则读 `path` 或 `zipPath` + `entry`，自动执行敏感词二次脱敏与长度裁剪（单段默认上限 24 KB，保留头尾关键行）。
- **脱敏黑名单**：脚本自动拒绝读取文件名命中 `appsettings`、`.env`、`storageState`、`secret`、`credential`、`cookie`、`.pem`、`.key` 的任何文件。


## 3. 爆炸半径雷达图与图谱影响分析

- **6 维爆炸半径、业务菜单模块与 L1–L5 实证**：遵循 [blast-radius-analysis.md](./blast-radius-analysis.md)，填写 `blastRadius`（`overallLevel`、`whatItDoes`、`affectedModules[]`、6 维 `dimensions`、`safetyFacts`、`risks`、`clearedRisks`、`beforeMerge`），输出首屏业务模块卡片条 + 离线 6 维 SVG 雷达图与右侧证据抽屉。
- **图谱调用链溯源**：遵循 [graph-impact-analysis.md](./graph-impact-analysis.md) 与 [impact-graph-schema.md](./impact-graph-schema.md)，沿用 `impact`、`plan.fullText`、`attentionBanner.items` 与 `impactGraphs` 输出离线 SVG 调用链图谱与同源明细（默认收进「调用链图谱 →」右侧宽抽屉，并支持从雷达图对应维度直达）。
