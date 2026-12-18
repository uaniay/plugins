# 变更影响范围分析（Blast Radius）与 L1–L5 实证规范

在代码变更发布或进入交付审阅之前，找出它可能破坏系统中其他哪些部分。**列出代码调用方不是终点**——Agent 几秒就能 `grep` 出直接调用方；真正的目标是发现 **grep 无法直接揭示的破坏性影响**，并用可运行证据证明结论。

---

## 1. 核心原则：不要轻信自己编写的分析报告

一份听起来再合理的影响范围分析报告，如果没有证据支撑，就没有价值。不要只交付文字推断——找出整个安全性判断所依赖的一两个**关键事实（Key Safety Facts）**，并在合理成本内达到尽可能高的验证等级，明确标明最终达到哪一级：

| 等级 | 含义 | 证明价值 | 脚本强校验规则 |
| --- | --- | --- | --- |
| **`L1`** | 仅口头声明 | 无证明价值（页面标红警示） | 仅作未实证警示 |
| **`L2`** | 指出具体代码位置 | 提供真实 `file:line` 或第三方库真实源码 | 必须填写非空 `codeRefs` |
| **`L3`** | 证明异常路径不可达 | 逐步分析故障执行路径并证明无法到达 | 需在 `proofSummary` / `verificationMethod` 给出推演路径 |
| **`L4`** | 实际运行代码 | 编写脚本或测试调用真实代码（判断错了测试必挂） | 必须填写 `verificationMethod` 或 `executionOutput` |
| **`L5`** | 实际运行的应用程序中复现验证 | 在受控运行环境/真实浏览器/真实接口验证 | 必须填写 `verificationMethod` 或 `executionOutput` |
| **`UNPROVEN`** | 尚未证明 | 无法证明时**必须**显式标记，绝不包装成安全结论 | 页面标红并在雷达「未验证敞口」维度反映 |

> **L4 快速实践**：通常只需一个小型验证脚本——导入项目实际锁定的依赖或业务函数，直接调用所担心的路径，并保留真实执行输出（已脱敏）。

---

## 2. 六步执行流程

1. **阅读代码变更（What it does）**
   - 阅读完整 Diff 与新增/修改/删除符号，拉取相关 PR 与提交记录；
   - 特别识别 **Diff 中没有直接表达出来的隐含行为变化**（如默认空值、排序/过滤语义、事务边界、事件发布时机）。
2. **找出决定变更安全性的关键事实**
   - 找出 1–3 个“一旦成立即可一次性排除大部分风险”的关键事实，把主要时间投入到验证这些事实，而不是罗列大量未经确认的可能性。
3. **分析 grep 无法覆盖的隐性影响**
   - 必要时阅读被调用第三方库的真实源码，核查：
     - 锁定依赖版本与是否存在本地补丁；
     - 代码实际执行时机、Microtask（微任务）、组件卸载与资源清理、框架生命周期差异；
   - 追踪纯符号搜索看不见的跨边界影响：
     - API 返回的 JSON 数据契约；
     - 数据库表/列/索引与历史空值；
     - 网络传输协议与序列化格式；
     - 其他服务/其他编程语言读取同一份数据的消费者；
     - Feature Flag（功能开关）；
     - 位于调用链下游三层之外的代码。
4. **如实评估每一项风险（Risks）与已排除风险（Cleared）**
   - 确认风险写明：故障如何发生、真实 `file:line`、可能性（`LOW/MEDIUM/HIGH`）、严重程度（`LOW/MEDIUM/HIGH/CRITICAL`）、验证方法与实测结果；
   - 已排查且确认不会发生的风险单独归入 `clearedRisks`，附排查依据与 `file:line`；
   - 搜索后确实没有调用方/关联方也是有效结论，**严禁编造调用方或 API**。
5. **实跑证明关键事实**
   - 编写脚本或定向单测执行真实代码，记录真实运行输出（已脱敏）填入 `safetyFacts[].executionOutput`。
6. **大型/高影响变更策略**
   - 影响面广或涉及核心基础链路时，可将同一问题交由多视角/多模型独立复核后合并真实问题；交付前移除敏感信息并精简废话（unslop）。

---

## 3. 面向业务的受影响模块归属（按前端菜单 / 后端反查 4 级规范）

为了同时服务**业务审阅**（一眼看懂影响了系统里的哪些菜单功能），`blastRadius.affectedModules[]` 必须把代码改动翻译为业务可读的菜单路径或业务域，并严格遵守以下 **4 级溯源优先级**（严禁凭猜测编造前端菜单）：

| 优先级 | `sourceKind` | 适用场景与溯源方式 | 页面展示角标 |
| --- | --- | --- | --- |
| 1 | `FRONTEND_MENU` | 改动涉及前端：直接核查前端路由表（`router/**`）、菜单配置与 i18n 文案，写出真实菜单路径（如 `客户管理 > 详情页 > 任务活动`） | `前端菜单直连` |
| 2 | `API_REVERSE_MAP` | **仅改后端未改前端**：沿 `后端改动方法 → 现有 API 路径 → 前端 API 封装（apis/**）→ 页面组件（views/**）→ 路由/菜单定义` 跨仓反查真实前端菜单 | `后端反查菜单` |
| 3 | `BACKEND_DOMAIN` | 纯后台无前端界面（定时 Job / MQ / 邮件通知 / Webhook / OpenAPI）：按 Controller 路由前缀、Swagger Tag、Service 业务目录或 `.devloop/` 模块表归类，并明确写无前端菜单 | `纯后台·无菜单` |
| 4 | `GLOBAL` / `UNCONFIRMED` | 命中全局拦截器/公共基座时标 `GLOBAL` 并列核心一级菜单；缺源码或动态路由无法静查时标 `UNCONFIRMED` 并计入雷达「未验证敞口」 | `全局/公共模块` / `菜单待确认` |

> **写作约束**：每张模块卡片的 `businessImpact` 用业务听得懂的一句话说明（如“客户详情页新增重复任务创建/编辑/删除，普通任务不受影响”），技术路径与代码映射依据放入 `menuEvidence` / `routes` / `apis`，由右侧抽屉承载。

---

## 4. 映射到 `report-data.json`（6 维爆炸半径雷达图 + 业务模块）

`scripts/render-blast-radius.mjs` 固定渲染以下 **6 维工程全景雷达图**（`score: 0~100`，分值越高代表该维度爆炸半径越大/风险越集中）；每维 `metric` 请保持精简短语（建议 ≤ 12 个汉字，避免冗长句子）：

| `dimensions[].key` | 中文轴标签 | 评估内容 | 评分参考（0–100） |
| --- | --- | --- | --- |
| `backendModules` | 业务服务/后端 | 修改/连带的服务、类、方法数量与跨模块耦合度 | 0=无；20=单方法；50=跨服务；80+=核心公共层 |
| `apiContracts` | API 契约 | 受影响现有 API 数量、请求/响应 JSON 兼容面 | 0=无；30=仅新增可选字段；60=多现有接口；85+=破坏性契约 |
| `frontendPages` | 前端菜单/页面 | 受影响路由、页面功能、共享组件/弹窗覆盖面 | 0=无；30=单页局部；60=多详情页/通用组件；85+=全局布局/拦截器 |
| `dataPersistence` | 数据与表结构 | 库表迁移、可空列/历史数据兼容、索引、缓存/状态 | 0=无；30=纯查询；55=新增可空列/索引；85+=数据回填/破坏性变更 |
| `hiddenDependencies` | 隐性跨层依赖 | SQL 别名、三方库行为、微任务/清理、开关、跨服务/三层外下游 | 0=已核查无；35=1 处可控隐含语义；70+=多处跨边界隐性耦合 |
| `unverifiedExposure` | 未验证敞口 | `UNPROVEN`/L1 关键事实、未达 L4/L5 的风险、图谱覆盖缺口 | 0~15=关键事实均达 L4/L5 且无缺口；50+=存在未实证或覆盖不足 |

### 完整 JSON 结构示例

```json
"blastRadius": {
  "overallLevel": "MEDIUM",
  "summary": "改动集中在任务查询谓词与复用弹窗，核心安全事实已达 L4/L5 实证。",
  "whatItDoes": {
    "summary": "修复有效 Stage 组合谓词别名并支持重复任务创建/编辑/删除。",
    "implicitChanges": [
      "旧任务可空 series_id 保持单条完成语义，不会触发批量联动。"
    ]
  },
  "affectedModules": [
    {
      "id": "mod-1",
      "menuPath": "客户管理 > 详情页（Contact/Company/Deal）> 任务活动",
      "moduleName": "客户详情 · 重复任务",
      "changeSide": "FULLSTACK",
      "sourceKind": "FRONTEND_MENU",
      "impactLevel": "MEDIUM",
      "businessImpact": "客户详情页新增重复任务创建/编辑/删除，普通任务不受影响",
      "verificationStatus": "PASS",
      "routes": ["/leads/contactDetails", "/leads/companiesdetails", "/deals/details"],
      "apis": ["POST /api/crm/tasks", "DELETE /api/crm/tasks"],
      "menuEvidence": "src/router/leads.ts + ActivityCard.vue",
      "acIds": ["AC-UI-DETAIL"]
    },
    {
      "id": "mod-2",
      "menuPath": "商机管理 > Pipeline 阶段视图 > 任务选择弹窗",
      "moduleName": "Pipeline 任务候选分页",
      "changeSide": "BACKEND_ONLY",
      "sourceKind": "API_REVERSE_MAP",
      "impactLevel": "HIGH",
      "businessImpact": "纯后端查询谓词修复，反查前端路由确认覆盖 Pipeline 候选列表分页",
      "verificationStatus": "PASS",
      "routes": ["/deals/pipeline"],
      "apis": ["GET /api/crm/tasks/v2"],
      "menuEvidence": "TasksV2Service -> apis/customer/overview.ts -> PipelineView.vue",
      "acIds": ["AC-STAGE"]
    }
  ],
  "dimensions": [
    { "key": "backendModules", "score": 45, "metric": "2 服务 · 3 方法", "items": ["Services/TasksV2Service.cs:773"] },
    { "key": "apiContracts", "score": 50, "metric": "2 个现有接口", "items": ["GET /api/crm/tasks/v2 向后兼容"] },
    { "key": "frontendPages", "score": 40, "metric": "3 详情页 · 1 弹窗", "items": ["Contact/Company/Deal 详情页 ActivityCard"] },
    { "key": "dataPersistence", "score": 55, "metric": "1 迁移 · 3 可空列", "items": ["sales_tasks 新增可空字段与过滤索引"] },
    { "key": "hiddenDependencies", "score": 30, "metric": "1 项 SQL 别名隐含", "items": ["PostgreSQL 子查询外层别名绑定"] },
    { "key": "unverifiedExposure", "score": 15, "metric": "0 项 Unproven", "items": ["关键安全事实均达 L4/L5"] }
  ],
  "safetyFacts": [
    {
      "id": "SF-1",
      "claim": "旧数据可空列不破坏现有列表查询与单条完成逻辑",
      "proofLevel": "L4",
      "proofSummary": "定向单测 8/8 通过",
      "codeRefs": ["Services/TasksV2Service.cs:773"],
      "verificationMethod": "dotnet test --filter TasksV2ServiceTests",
      "executionOutput": "Passed! - Failed: 0, Passed: 8, Skipped: 0"
    }
  ],
  "risks": [
    {
      "id": "R-1",
      "title": "合入目标分支前存在内容冲突",
      "mechanism": "人工解冲突时若误覆盖谓词别名会复发 42P01 500",
      "locations": ["Services/TasksV2Service.cs:773"],
      "likelihood": "MEDIUM",
      "severity": "MEDIUM",
      "howToVerify": "解冲突后重跑 Stage 谓词单测",
      "verificationResult": "待人工解冲突后执行"
    }
  ],
  "clearedRisks": [
    {
      "title": "旧任务完成接口误联动系列实例",
      "reason": "CompleteTask 仅按单条 taskId 更新，未引入 seriesId 条件",
      "locations": ["Services/TasksV2Service.cs:912"],
      "evidence": "源码核对 + AC-7 动态实测通过"
    }
  ],
  "beforeMerge": [
    {
      "title": "解冲突后验证 Stage 谓词单测",
      "goal": "确认 PostgreSQL 别名修复完整保留",
      "script": "dotnet test --filter StagePredicateTests",
      "expectedResult": "全部通过且无 42P01 异常"
    }
  ]
}
```
