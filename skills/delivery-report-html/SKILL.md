---
name: delivery-report-html
description: 将多角色研发交付结果（需求目标、Plan、影响范围、PR 与 CI 状态、代码审查、AC 验收矩阵、UI 回归截图与脱敏日志）汇总编译为单一、自包含、可交互的 HTML 交付审阅报告。供 Leader 在 PR 交付收口阶段调用，严禁手写大段 HTML，必须通过内置渲染脚本生成并作为当前节点的 `delivery-report.html` 产物输出。
---

# Delivery Report HTML（单一自包含交互式交付报告规范）

## 适用场景与核心原则

当需求完成实现、静态审查、动态 QA 并已创建目标 PR，准备在根任务向人类做最终交付汇总时，使用本 Skill 生成 **唯一一份单一自包含交互式 `.html` 交付审阅报告** 并保存为当前工作区根目录的 `./delivery-report.html`（作为节点正式 HTML 产物）。

### 5 条硬约束
1. **单一产物、绝不嵌套**：只输出 1 份独立的 `.html` 交付报告；严禁在 HTML 内嵌 PDF、严禁同时生成多套重复格式的报告。
2. **绝不手写 HTML/CSS**：禁止靠 LLM 临时拼写数百行 HTML 代码；必须将交付数据整理为结构化 JSON，调用同目录脚本 `scripts/build-delivery-report.mjs` 渲染，保证每份报告风格、配色、交互与安全脱敏 100% 稳定一致。
3. **只汇总最终验收版本（Final SHA）**：多轮返工时，只采集最终通过版本对应的 Plan、审查结论、QA 报告、关键 UI 截图与核心日志，禁止把历史废弃轮次的十几 MB 旧日志全量塞进报告。
4. **不限制截图数量，严格安全脱敏**：截图数量完全由业务复杂度和实际 UI 操作过程自然决定（可少可多，不按张数截断、也不因默认体积上限丢弃流程画面；仅在显式传入 `--max-bytes` 时启用体积预算）；脚本自动跳过敏感配置文件（如 `appsettings*.json`、`.env*`、`storageState*.json`）并对全部文本执行凭据二次脱敏。**正常业务页面的回归截图无需打马赛克**，保持清晰对人类可见。
5. **视觉优先、概要为主、详情全进抽屉（首屏 30 秒可审完）**：
   - 顶部仅保留单行紧凑结论头（结论徽章 + 标题 + PR 直达按钮 +「概况/待处理」抽屉入口）与 4 个 Tab；如有 `attentionBanner`，仅在顶部展示单行截断提醒条，点击「查看详情」滑出右侧详情抽屉；
   - **首屏与各 Tab 极致简洁、兼顾业务与研发（不限制截图数量）**：首屏依次呈现 4 张可点击 KPI 概要卡、**影响范围与爆炸半径焦点区**（顶部按前端菜单/后端反查归类的「受影响业务模块」卡片让业务一眼看懂，下方左栏 6 维离线 SVG 雷达图 + 右栏 L1–L5 关键安全事实/风险/已排除/合并前验证速览，原有后端/前端 SVG 调用链图谱收进右侧宽抽屉供下钻查看）、**测试验证流程焦点区**（横向步骤链 + 各验收环节代表画面），底部收口为「需求范围 / 实施方案 / 仓库与 PR」3 张极简入口卡；`测试流程` Tab 按验收步骤完整保留全部实测画面，不设固定张数，画面数量完全随业务复杂度与实际 UI 操作过程自然决定；
   - **所有长文本与明细全部收进右侧滑出详情抽屉（或折叠块）**：完整 Scope/影响列表、完整 Plan 原文、每条 AC 的入口/步骤/预期/实际/API 证据、审查 Finding 说明、完整脱敏日志、以及 SVG 影响图的明细表与节点回执均默认不铺平在页面中，点击条目、流程步骤或图谱节点即可在右侧抽屉查看（支持上一条/下一条切换与一键复制），过程画面支持点击全屏灯箱按步骤前后切换放大。
   - **写作精炼要求**：生成 `report-data.json` 时，`title`、`verdictNote`、`acMatrix[].feature`、`screenshots[].title`、`reviewFindings[].title`、`logs[].title` 均应简明扼要（单行可读），`acMatrix[].screenshotIds` 应按测试执行顺序关联对应过程画面，`screenshots[].group` 按测试流程阶段命名，将详尽上下文放入对应的 `detail` / `steps` / `actual` / `fullText` / `content` 字段，由详情抽屉承载。

---

## 标准执行步骤（4 步）

### Step 1：采集下游最终版本素材
在当前 LOOP 运行工作区中，读取最终交付链条各上游节点的最新产物与证据：
- **需求与契约**：`feature-entry-spec.md`（功能与入口契约表与 Scope Lock）；
- **实现与方案**：`plan.md`、`impl-report.md` 及最终构建/单测日志；
- **独立审查**：`review.md`（仅取最终 SHA 对应结论与 P0/P1/P2 清单）；
- **动态验收**：`test-report.md` 及 `qa-evidence/` 中的最终轮截图与脱敏日志（如存在 `.zip` 证据包，渲染脚本也支持直接从 `.zip` 内提取指定条目）；
- **PR 交付**：`delivery-report.md`（PR 链接、源/目标分支、最终 SHA、CI 状态、是否存在目标分支合并冲突提示）。

### Step 1a：图谱溯源 + Blast Radius 6 维爆炸半径与 L1–L5 实证（必做）
1. **图谱静态溯源**：以各仓库 Base SHA → Final SHA 实际 diff 为起点，遵循 project-knowledge Skill，通过当前已配置的 graphify MCP 定位修改文件/类/方法节点并获取上下游调用和依赖。后端必须反向追溯到现有 API 并确认 HTTP 方法及完整路由；前端必须反向追溯到页面、路由和页面中的具体功能。两跳只是初始查询，继续到入口或明确记录未完成原因，不能只取单条最短路径。执行及回执要求见 [references/graph-impact-analysis.md](./references/graph-impact-analysis.md)。
2. **Blast Radius 爆炸半径、业务菜单模块归属与 L1–L5 实证**：严格遵循 [references/blast-radius-analysis.md](./references/blast-radius-analysis.md)，将受影响范围按「前端菜单直查 → 纯后端 API 跨仓反查前端菜单 → 纯后台无菜单业务域 → 全局/待确认」4 级规则归类写入 `blastRadius.affectedModules[]`（面向业务展示，严禁编造菜单）；同时排查**非 Grep 隐性影响**（JSON 契约、DB 字段与历史空值、三方库源码/锁定版本/补丁、微任务与组件卸载清理、Feature Flag、跨服务/三层外下游），为 1–3 个关键安全事实提供 `L1`–`L5` 实证（无法证明显式标 `UNPROVEN`），输出完整 `blastRadius` 写入 `report-data.json`。

### Step 2：组装结构化 `report-data.json`
按 [references/schema-and-style-guide.md](./references/schema-and-style-guide.md) 的 JSON Schema 写入 `report-data.json`，确保：
- 每条核心 AC 明确绑定对应的功能点、入口坐标、审查结论、QA 结论、截图引用与关键脱敏 API/DB 摘要；
- 影响范围按 **后端服务/API、数据库/迁移、前端页面/路由、受影响相邻模块** 清晰归类；
- 明确标注 **需人工关注事项**（如目标分支合并冲突、待确认 CI、环境外豁免或 `Follow-up` 后续建议）。

### Step 3：运行内置脚本生成单文件 HTML
```bash
node <skill-dir>/scripts/build-delivery-report.mjs \
  --input ./report-data.json \
  --output ./delivery-report.html
```
脚本会自动完成：
- 从本地路径或 `.zip` 归档内读取关键 PNG/JPG/WebP 截图并转为 Base64 内嵌（确保下载后离线双击零裂图）；
- 自动拦截敏感文件名并对全部日志与字段做二次脱敏；
- 超长日志自动保留首尾核心摘要；
- 校验 HTML 结构完整性，默认完整内嵌所有流程截图（不限制张数；仅在显式传入 `--max-bytes` 时启用体积预算裁剪）。

### Step 4：核验输出产物并在交付总览中引用
1. 确认当前工作区根目录已生成非空的 `./delivery-report.html`（平台会自动归档为本节点的 `delivery-report-html` 产物）；
2. 在 `delivery-summary.md` 中给出一句话交付结论、PR 直达链接、保留测试数据、人工待办提醒以及 `delivery-report.html` 查阅说明，随后提交 `pass` 完成收口。

---

## 视觉风格与数据 Schema 参考

详见 [references/schema-and-style-guide.md](./references/schema-and-style-guide.md)。

## 图谱结果写入与核验

将实际修改、直接潜在影响和间接潜在影响分类写入现有 impact.backend/database/frontend/adjacent 字符串数组，含调用链、代码位置、影响原因与回归验证状态。在 plan.fullText 保留原 Plan 并追加图谱版本、查询回执和关系证据；覆盖不足时保留原待办并追加 attentionBanner.items。关系已核实不等于回归通过。交付前检查这些内容均可在 HTML 对应详情抽屉或折叠区中完整查看。必须按 references/impact-graph-schema.md 填写 impactGraphs；脚本生成内嵌 SVG 与默认折叠/抽屉可查的同源明细，点击图中节点可在右侧详情抽屉查看证据，离线可用，不依赖 CDN。

## SVG 影响图与脚本核验

读取 [references/impact-graph-schema.md](./references/impact-graph-schema.md)。后端图覆盖 API → 方法调用链 → 修改方法，前端图覆盖页面 → 具体功能 → 组件使用链 → 修改组件。所有图谱关系由真实查询回执支持，源码补证保留位置及说明；不能用示例节点冒充真实结果。分析反向追溯，图中箭头保留真实调用/使用方向。检查接口实现和 DI、组件实际渲染及 props 条件，分别描述潜在影响与最终回归验证。

每个修改点均应有入口路径或覆盖缺口；无路径不等于无影响。图谱版本未知/不匹配时必须标 partial。追溯完成仅表示声明范围的静态追溯完成，不代表测试通过。超出展示预算时生成有依据的精简子图并明示省略，不能静默截断。修改脚本后运行 `node --test <skill-dir>/scripts/test-impact-graphs.mjs <skill-dir>/scripts/test-blast-radius.mjs`。
