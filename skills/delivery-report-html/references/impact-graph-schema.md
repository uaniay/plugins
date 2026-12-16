# SVG API / 页面功能影响图输入

在 report-data.json 顶层新增 impactGraphs 数组，通常后端和前端各一张。与现有 impact 摘要互补。脚本仅验证并展示提供的数据，不会自行查询 MCP；Agent 必须先遵循 project-knowledge 获取真实回执并核实源码。此处的字段名属于报告协议，不是 MCP 参数。

## 每张图的字段

- kind：backend 或 frontend。
- status：complete、partial、unavailable。complete 仅指声明范围静态追溯完成，不表示回归通过；要求所有仓库版本 matched、无 gaps、所有修改节点有入口路径。无法证明版本一致时用 partial。
- summary：本次分析结论，非空文本。
- repositories：非空数组，每项 repo、projectPath、baseSha、finalSha、graphVersion、versionStatus 均为非空字符串。versionStatus 使用 matched / mismatched / unknown；缺失版本写 unknown，不能伪造 SHA。
- queries：非空数组，每项 tool、projectPath、time、parameters、result 均为非空字符串，记录实际查询及回执摘要。失败也记录真实尝试；parameters 是脱敏参数文本，不含认证信息。
- gaps：覆盖限制字符串数组。partial/unavailable 必须写明原因，包含缺边、未匹配修改点、未知版本、未取尽分页或路径未追到入口。complete 必须为空。
- nodes：节点数组，id（图内唯一，建议 repo:symbol）、kind、label、repo、location、changed（布尔）。kind 为 api / method / page / feature / component / other。location 为真实源码位置；api 还需 httpMethod 和完整 route，page 需 route。被修改节点 changed=true。未定位到符号时保留文件级节点并披露精度限制。
- edges：关系数组，每项 id（唯一）、from、to、relation、origin（extracted / inferred / source）、sourceVerified（布尔）、evidence（非空文本，指向真实回执/源码及位置）。from/to 引用节点 ID，保留真实调用、渲染、使用等关系方向；不能因影响传播方向相反而反转边。接口实现和跨仓库契约桥接分别标明实际关系及补证。
- impacts：入口到修改点的路径数组，每项 entryId、changedId、edgeIds（有序边 ID 数组）、reason、verification、evidence（证据字符串数组）。后端入口必须是 api；前端入口必须是 page，路径经过 feature 节点。路径须沿边连续到 changed=true 的节点，不能把无向最短关联当调用路径。
- verification：passed / failed / unverified / not-applicable。passed 必须附最终版本已执行测试证据；仅查询到关系不能写 passed。reason 必须解释本次 diff 如何可能影响该入口，含条件或 props 分支限制；不确定时明确说明。

同一修改点可以有多个入口及多条相关路径，不能只保留一个最短路径。追溯采用反向查询，图的边保留实际使用方向。前端须通过源码确认组件被实际渲染及对应页面功能，不能只凭 import 断言；后端补查接口实现、DI、路由特性/约定及基类，确认真实 API。

## 展示与预算

每图最多 80 节点、160 边、160 条影响路径，最多 6 图。超过预算时渲染器报错，不静默截断。先选择与变更有关且可追溯的精简子图；如果省略节点/路径则标 partial 并披露数量/范围，不能声称全量。未知入口的修改点仍保留在节点及缺口中。

SVG 及证据表由同一份数据生成，图按入口方向分列，支持循环和共享节点，无拖拽。点击节点展开源码位置及关系证据。黄色表示实际修改；虚线表示源码未核实关系。完整 origin、证据与测试状态在明细中保留。缺失图数据的旧输入可生成报告，但显示“未提供图谱分析数据”。整个 HTML 仍离线自包含、无 CDN、≤8 MB。

## 最小可运行示例

scripts/test-impact-graphs.mjs 中的 fixture(kind) 提供后端和前端完整合成输入；仅用于测试和理解字段，严禁作为 CRM 真实证据。生成真实报告前必须替换为本次查询所得节点、关系、版本、位置、影响原因及验证结果。

执行脚本回归：

```bash
node <skill-dir>/scripts/test-impact-graphs.mjs
```
