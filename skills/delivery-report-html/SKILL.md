---
name: delivery-report-html
description: 将多角色研发交付结果（需求目标、Plan、影响范围、PR 与 CI 状态、代码审查、AC 验收矩阵、UI 回归截图与脱敏日志）汇总编译为单一、自包含、可交互的 HTML 交付审阅报告。供 Leader 在 PR 交付收口阶段调用，严禁手写大段 HTML，必须通过内置渲染脚本生成并上传至根任务附件。
---

# Delivery Report HTML（单一自包含交互式交付报告规范）

## 适用场景与核心原则

当需求完成实现、静态审查、动态 QA 并已创建目标 PR，准备在根任务向人类做最终交付汇总时，使用本 Skill 生成 **唯一一份单一自包含交互式 `.html` 交付审阅报告** 并上传到根任务附件。

### 5 条硬约束
1. **单一产物、绝不嵌套**：只输出 1 份独立的 `.html` 交付报告；严禁在 HTML 内嵌 PDF、严禁同时生成多套重复格式的报告。
2. **绝不手写 HTML/CSS**：禁止靠 LLM 临时拼写数百行 HTML 代码；必须将交付数据整理为结构化 JSON，调用同目录脚本 `scripts/build-delivery-report.mjs` 渲染，保证每份报告风格、配色、交互与安全脱敏 100% 稳定一致。
3. **只汇总最终验收版本（Final SHA）**：多轮返工时，只采集最终通过版本对应的 Plan、审查结论、QA 报告、关键 UI 截图与核心日志，禁止把历史废弃轮次的十几 MB 旧日志全量塞进报告。
4. **严格控制体积（≤ 8 MB）与安全脱敏**：Paperclip 默认单附件上限为 10 MB；脚本自动将总报告控制在 8 MB 安全线内，自动跳过敏感配置文件（如 `appsettings*.json`、`.env*`、`storageState*.json`）并对全部文本执行凭据二次脱敏。**正常业务页面的回归截图无需打马赛克**，保持清晰对人类可见。
5. **交互清晰、首屏 30 秒可审完**：默认展示顶部交付结论卡 + PR 直达入口 + 精简摘要；完整 Plan、每条 AC 的详细步骤/证据、审查明细与运行日志默认折叠（点击展开），UI 截图支持点击全屏灯箱放大。

---

## 标准执行步骤（4 步）

### Step 1：采集下游最终版本素材
在根任务上下文中，通过 Paperclip API 读取最终交付链条中各子任务的最新文档与附件：
- **需求与契约**：根任务交接文档 / 功能与入口契约表；
- **实现与方案**：实现主任务的 `plan`、`impl-report` 及最终自检日志；
- **独立审查**：审查子任务的最终 `review` 文档（仅取最终 SHA 对应结论与 P0/P1/P2 清单）；
- **动态验收**：QA 子任务的最终 `test-report` 文档及最终轮证据附件（若截图/日志打包在 `.zip` 中，下载该 `.zip` 即可，渲染脚本支持直接从 `.zip` 内提取指定条目）；
- **PR 交付**：交付子任务的 `delivery-report` 文档（PR 链接、源/目标分支、最终 SHA、CI 状态、是否存在目标分支合并冲突提示）。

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
- 超长日志自动保留首尾核心摘要并保留原 Paperclip 附件链接；
- 校验输出文件大小（默认上限 8 MB）与 HTML 结构完整性。

### Step 4：上传到根任务附件并在根任务总结中引用
1. 通过 Paperclip 附件上传接口（`POST /api/companies/:companyId/issues/:rootIssueId/attachments`，`Content-Type: text/html`）上传 `delivery-report.html`，等待保存回执并核对非零大小与可访问链接；
2. 在根任务最终交付评论中给出一句话结论、PR 链接、人工待办提醒以及该 **交付审阅报告 HTML 附件直达链接**，随后按收口规则将根任务标记为 `done`。

---

## 视觉风格与数据 Schema 参考

详见 [references/schema-and-style-guide.md](./references/schema-and-style-guide.md)。
