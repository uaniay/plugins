# Delivery Report HTML 数据 Schema 与视觉风格约束

## 1. 视觉风格约束（工程审阅风，禁止花哨失真）

所有通过本 Skill 产出的交付报告严格遵守以下统一样式规范（已固化在 `scripts/build-delivery-report.mjs` 中，调用方不得随意破坏）：

1. **克制的亮色工程配色**：
   - 画布 `#f8fafc`，卡片 `#ffffff`，辅助表头/折叠底色 `#f1f5f9`，细边框 `1px solid #e2e8f0`；
   - 主文字 `#0f172a`，次级 `#334155`，弱提示 `#64748b`；
   - 仅 4 种语义状态色：通过（绿 `#059669` / `#ecfdf5`）、提醒/冲突/P2（琥珀 `#b45309` / `#fffbeb`）、失败/阻断/P0-P1（红 `#dc2626` / `#fef2f2`）、主交互高亮（蓝 `#2563eb` / `#eff6ff`）。
   - **严禁**：炫彩渐变、霓虹暗黑炫技风、过度阴影、满屏表情符号堆砌、外部字体/CDN 依赖。
2. **信息层次与默认折叠原则**：
   - **首屏 30 秒可读**：顶部粘性总览头展示「总体结论 + PR 直达按钮 + 最终 SHA + 人工关注提醒」，下方 4 个 Tab 切换（总览与影响范围 / AC 验收矩阵 / UI 回归截图 / 审查与运行日志）；
   - **详情默认折叠**：完整 Plan、每条 AC 的详细证据、审查 Finding 详情、长日志全部默认折叠（`<details>`），点击即可平滑展开；
   - **截图原图清晰可见**：回归截图不打马赛克，画廊与 AC 详情内展示缩略图，点击触发全屏灯箱放大（支持键盘左右切图与 `Esc` 关闭）。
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


## 3. 图谱影响分析

遵循 [graph-impact-analysis.md](./graph-impact-analysis.md)。沿用 impact 字符串数组、plan.fullText 与 attentionBanner.items 显示调用链、验证状态、版本及覆盖缺口。新增 impactGraphs 按 [impact-graph-schema.md](./impact-graph-schema.md) 填写，输出离线 SVG 关系图和同源明细。
